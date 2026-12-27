import {
  MenuQuerySchema,
  SearchSchema,
  paiseToRupees,
  rupeesToPaise,
  type Dish,
  type MenuInput,
  type MenuOutput,
  type Restaurant,
  type SearchInput,
  type SearchOutput,
  type Task
} from '../../contracts/src/index.js';
import {
  DomainError,
  sha256Hex,
  type Actor,
  type CataloguePort,
  type DatabaseStore,
  type DishRecord,
  type ProfileRecord,
  type RestaurantRecord
} from '../../core/src/index.js';
import {
  compareDishesStable,
  compareRestaurantsStable,
  computeProfileTravelMinutes,
  isDishEligibleForPolicy,
  resolveEffectivePolicy,
  type EffectivePolicy
} from './policy.js';

export * from './policy.js';

const DEFAULT_PAGE_LIMIT = 20;
const CURSOR_PREFIX = 'cat_v1_';

interface CursorPayload {
  v: 1;
  offset: number;
  fp: string;
}

function encodeCursor(offset: number, fingerprint: string): string {
  const payload: CursorPayload = { v: 1, offset, fp: fingerprint };
  return `${CURSOR_PREFIX}${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`;
}

function decodeCursor(cursor: string, expectedFingerprint: string, totalCount: number): number {
  if (!cursor.startsWith(CURSOR_PREFIX)) {
    throw new DomainError('INVALID_INPUT', 'Malformed pagination cursor.');
  }
  const encoded = cursor.slice(CURSOR_PREFIX.length);
  if (encoded.length === 0) {
    throw new DomainError('INVALID_INPUT', 'Malformed pagination cursor.');
  }
  let parsed: unknown;
  try {
    const raw = Buffer.from(encoded, 'base64url').toString('utf8');
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new DomainError('INVALID_INPUT', 'Malformed pagination cursor.');
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    (parsed as Partial<CursorPayload>).v !== 1 ||
    typeof (parsed as Partial<CursorPayload>).offset !== 'number' ||
    !Number.isSafeInteger((parsed as Partial<CursorPayload>).offset) ||
    typeof (parsed as Partial<CursorPayload>).fp !== 'string'
  ) {
    throw new DomainError('INVALID_INPUT', 'Malformed pagination cursor.');
  }

  const payload = parsed as CursorPayload;
  if (payload.fp !== expectedFingerprint) {
    throw new DomainError('INVALID_INPUT', 'Pagination cursor does not match query filters.');
  }
  if (payload.offset <= 0 || payload.offset >= totalCount) {
    throw new DomainError('INVALID_INPUT', 'Pagination cursor offset is out of range.');
  }
  return payload.offset;
}

function canonicalizeTaskForFingerprint(task?: Task): Record<string, unknown> | null {
  if (!task) {
    return null;
  }
  return {
    diet: task.diet ?? null,
    exclude_allergens: task.exclude_allergens ?? null,
    max_total: task.max_total ?? null,
    exclusive: task.exclusive ?? false,
    max_eta: task.max_eta ?? null,
    min_spice: task.min_spice ?? null,
    max_spice: task.max_spice ?? null,
    cuisine: task.cuisine?.trim().toLowerCase() ?? null
  };
}

function buildCursorFingerprint(
  operation: 'search' | 'menu',
  actor: Actor,
  profile: ProfileRecord,
  policy: EffectivePolicy,
  params: Record<string, unknown>
): string {
  const canonical = {
    op: operation,
    owner: actor.owner,
    profileRev: profile.rev,
    policy,
    params
  };
  return sha256Hex(JSON.stringify(canonical)).slice(0, 24);
}

function toWireRestaurant(record: RestaurantRecord): Restaurant {
  // Never include untrusted raw description or internal coordinates/revisions on wire.
  return {
    restaurant_id: record.id,
    name: record.name,
    city: record.city,
    cuisine: record.cuisine,
    rating: record.rating,
    is_open: record.isOpen,
    open_hours: record.openHours
  };
}

function toWireDish(record: DishRecord, etaMinutes: number | null): Dish {
  return {
    dish_id: record.id,
    name: record.name,
    veg_type: record.vegType,
    jain_friendly: record.jainFriendly,
    allergens: [...record.allergens],
    restaurant_id: record.restaurantId,
    spice_level: record.spiceLevel,
    price: paiseToRupees(record.unitPricePaise),
    prep_minutes: record.prepMinutes,
    rating: record.rating,
    eta_minutes: etaMinutes
  };
}

function requireOnboardedProfile(profile: ProfileRecord | null): ProfileRecord {
  if (!profile || !profile.onboarded || !profile.city || !profile.diet) {
    throw new DomainError('PROFILE_REQUIRED', 'Complete profile onboarding before browsing.');
  }
  return profile;
}

function assertDestinationIfEtaFiltered(
  profile: ProfileRecord,
  maxEtaValues: Array<number | undefined>
): void {
  const hasEtaFilter = maxEtaValues.some((v) => v !== undefined);
  if (
    hasEtaFilter &&
    (profile.locationKind === 'UNSET' || profile.lat === null || profile.lng === null)
  ) {
    throw new DomainError(
      'DESTINATION_REQUIRED',
      'A delivery destination is required when filtering by max_eta.'
    );
  }
}

function matchesDishTaskCriteria(
  dish: DishRecord,
  etaMinutes: number | null,
  policy: EffectivePolicy,
  options: {
    vegOnly?: boolean;
    maxPricePaise?: number;
    maxEta?: number;
    task?: Task;
  }
): boolean {
  if (!dish.active) {
    return false;
  }
  if (!isDishEligibleForPolicy(dish, policy).ok) {
    return false;
  }
  if (options.vegOnly && dish.vegType !== 'veg') {
    return false;
  }
  if (options.maxPricePaise !== undefined && dish.unitPricePaise > options.maxPricePaise) {
    return false;
  }
  if (options.task?.max_total !== undefined) {
    const taskMaxPaise = rupeesToPaise(options.task.max_total);
    if (options.task.exclusive) {
      if (dish.unitPricePaise >= taskMaxPaise) {
        return false;
      }
    } else if (dish.unitPricePaise > taskMaxPaise) {
      return false;
    }
  }
  if (options.maxEta !== undefined && (etaMinutes === null || etaMinutes > options.maxEta)) {
    return false;
  }
  if (
    options.task?.max_eta !== undefined &&
    (etaMinutes === null || etaMinutes > options.task.max_eta)
  ) {
    return false;
  }
  if (options.task?.min_spice !== undefined && dish.spiceLevel < options.task.min_spice) {
    return false;
  }
  if (options.task?.max_spice !== undefined && dish.spiceLevel > options.task.max_spice) {
    return false;
  }
  return true;
}

function matchesCuisineFilter(restaurantCuisine: string, filterCuisine?: string): boolean {
  if (filterCuisine === undefined) {
    return true;
  }
  const normalized = filterCuisine.trim().toLowerCase();
  return restaurantCuisine.trim().toLowerCase() === normalized;
}

/**
 * Creates the read-only CataloguePort backed by DatabaseStore.
 */
export function createCatalogueService({ db }: { db: DatabaseStore }): CataloguePort {
  return {
    async searchRestaurants(actor: Actor, rawInput: SearchInput): Promise<SearchOutput> {
      const parsed = SearchSchema.safeParse(rawInput);
      if (!parsed.success) {
        throw new DomainError(
          'INVALID_INPUT',
          parsed.error.issues.map((issue) => issue.message).join('; ') || 'Invalid search input.'
        );
      }
      const input = parsed.data;

      return db.read(async (tx) => {
        const profile = requireOnboardedProfile(await tx.getProfileByOwner(actor.owner));
        if (input.city !== undefined && input.city !== profile.city) {
          throw new DomainError(
            'INVALID_INPUT',
            `Search city "${input.city}" does not match profile city "${profile.city}".`
          );
        }

        const policy = resolveEffectivePolicy(profile, input.task);
        assertDestinationIfEtaFiltered(profile, [input.max_eta, input.task?.max_eta]);

        const targetCity = input.city ?? profile.city!;
        const queryNeedle = input.query?.trim().toLowerCase();
        const maxPricePaise =
          input.max_price !== undefined ? rupeesToPaise(input.max_price) : undefined;

        const openRestaurants = (
          await tx.listRestaurantsByCity(targetCity, { openOnly: true })
        ).filter((r) => r.active && r.isOpen);

        const rankedEntries: Array<{
          restaurantId: string;
          bestEta: number | null;
          bestRating: number;
          bestUnitPricePaise: number;
          restaurant: Restaurant;
          matches: Dish[];
        }> = [];

        for (const restaurant of openRestaurants) {
          if (!matchesCuisineFilter(restaurant.cuisine, input.cuisine)) {
            continue;
          }
          if (!matchesCuisineFilter(restaurant.cuisine, input.task?.cuisine)) {
            continue;
          }
          if (input.min_rating !== undefined && restaurant.rating < input.min_rating) {
            continue;
          }

          const travelMinutes = computeProfileTravelMinutes(
            profile,
            restaurant.lat,
            restaurant.lng
          );
          const restaurantMatchesQuery =
            queryNeedle !== undefined && queryNeedle.length > 0
              ? restaurant.name.toLowerCase().includes(queryNeedle) ||
                restaurant.cuisine.toLowerCase().includes(queryNeedle)
              : false;

          const rawDishes = await tx.listDishesByRestaurant(restaurant.id);
          const eligibleDishes: Array<{
            id: string;
            restaurantId: string;
            etaMinutes: number | null;
            rating: number;
            unitPricePaise: number;
            wire: Dish;
          }> = [];

          for (const dish of rawDishes) {
            const etaMinutes = travelMinutes === null ? null : dish.prepMinutes + travelMinutes;
            const criteriaOptions: {
              vegOnly?: boolean;
              maxPricePaise?: number;
              maxEta?: number;
              task?: Task;
            } = {};
            if (input.veg_only !== undefined) criteriaOptions.vegOnly = input.veg_only;
            if (maxPricePaise !== undefined) criteriaOptions.maxPricePaise = maxPricePaise;
            if (input.max_eta !== undefined) criteriaOptions.maxEta = input.max_eta;
            if (input.task !== undefined) criteriaOptions.task = input.task;

            if (!matchesDishTaskCriteria(dish, etaMinutes, policy, criteriaOptions)) {
              continue;
            }
            if (
              queryNeedle !== undefined &&
              queryNeedle.length > 0 &&
              !restaurantMatchesQuery &&
              !dish.name.toLowerCase().includes(queryNeedle)
            ) {
              continue;
            }

            eligibleDishes.push({
              id: dish.id,
              restaurantId: dish.restaurantId,
              etaMinutes,
              rating: dish.rating,
              unitPricePaise: dish.unitPricePaise,
              wire: toWireDish(dish, etaMinutes)
            });
          }

          if (eligibleDishes.length === 0) {
            continue;
          }

          eligibleDishes.sort(compareDishesStable);
          const best = eligibleDishes[0]!;
          rankedEntries.push({
            restaurantId: restaurant.id,
            bestEta: best.etaMinutes,
            bestRating: best.rating,
            bestUnitPricePaise: best.unitPricePaise,
            restaurant: toWireRestaurant(restaurant),
            matches: eligibleDishes.map((entry) => entry.wire)
          });
        }

        rankedEntries.sort(compareRestaurantsStable);

        const fingerprint = buildCursorFingerprint('search', actor, profile, policy, {
          city: targetCity,
          cuisine: input.cuisine?.trim().toLowerCase() ?? null,
          query: queryNeedle ?? null,
          veg_only: input.veg_only ?? false,
          max_price: input.max_price ?? null,
          min_rating: input.min_rating ?? null,
          max_eta: input.max_eta ?? null,
          task: canonicalizeTaskForFingerprint(input.task)
        });

        const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
        const offset =
          input.cursor !== undefined
            ? decodeCursor(input.cursor, fingerprint, rankedEntries.length)
            : 0;
        const pageSlice = rankedEntries.slice(offset, offset + limit);
        const nextOffset = offset + pageSlice.length;
        const nextCursor =
          nextOffset < rankedEntries.length ? encodeCursor(nextOffset, fingerprint) : null;

        return {
          results: pageSlice.map((entry) => ({
            restaurant: entry.restaurant,
            matches: entry.matches
          })),
          next_cursor: nextCursor
        };
      });
    },

    async getMenu(actor: Actor, rawInput: MenuInput): Promise<MenuOutput> {
      const parsed = MenuQuerySchema.safeParse(rawInput);
      if (!parsed.success) {
        throw new DomainError(
          'INVALID_INPUT',
          parsed.error.issues.map((issue) => issue.message).join('; ') || 'Invalid menu query.'
        );
      }
      const input = parsed.data;

      return db.read(async (tx) => {
        const profile = requireOnboardedProfile(await tx.getProfileByOwner(actor.owner));
        const restaurant = await tx.getRestaurantById(input.restaurant_id);
        if (!restaurant || !restaurant.active) {
          throw new DomainError('NOT_FOUND', `Restaurant "${input.restaurant_id}" was not found.`);
        }

        const policy = resolveEffectivePolicy(profile, input.task);
        assertDestinationIfEtaFiltered(profile, [input.task?.max_eta]);

        const travelMinutes = computeProfileTravelMinutes(
          profile,
          restaurant.lat,
          restaurant.lng
        );
        const queryNeedle = input.query?.trim().toLowerCase();
        const cuisineMatches = matchesCuisineFilter(restaurant.cuisine, input.task?.cuisine);

        const rankedDishes: Array<{
          id: string;
          restaurantId: string;
          etaMinutes: number | null;
          rating: number;
          unitPricePaise: number;
          wire: Dish;
        }> = [];

        if (cuisineMatches) {
          const rawDishes = await tx.listDishesByRestaurant(restaurant.id);
          for (const dish of rawDishes) {
            const etaMinutes = travelMinutes === null ? null : dish.prepMinutes + travelMinutes;
            const criteriaOptions: { task?: Task } = {};
            if (input.task !== undefined) criteriaOptions.task = input.task;

            if (!matchesDishTaskCriteria(dish, etaMinutes, policy, criteriaOptions)) {
              continue;
            }
            if (
              queryNeedle !== undefined &&
              queryNeedle.length > 0 &&
              !dish.name.toLowerCase().includes(queryNeedle)
            ) {
              continue;
            }

            rankedDishes.push({
              id: dish.id,
              restaurantId: dish.restaurantId,
              etaMinutes,
              rating: dish.rating,
              unitPricePaise: dish.unitPricePaise,
              wire: toWireDish(dish, etaMinutes)
            });
          }
          rankedDishes.sort(compareDishesStable);
        }

        const fingerprint = buildCursorFingerprint('menu', actor, profile, policy, {
          restaurant_id: restaurant.id,
          query: queryNeedle ?? null,
          task: canonicalizeTaskForFingerprint(input.task)
        });

        const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
        const offset =
          input.cursor !== undefined
            ? decodeCursor(input.cursor, fingerprint, rankedDishes.length)
            : 0;
        const pageSlice = rankedDishes.slice(offset, offset + limit);
        const nextOffset = offset + pageSlice.length;
        const nextCursor =
          nextOffset < rankedDishes.length ? encodeCursor(nextOffset, fingerprint) : null;

        return {
          restaurant: toWireRestaurant(restaurant),
          dishes: pageSlice.map((entry) => entry.wire),
          next_cursor: nextCursor
        };
      });
    }
  };
}
