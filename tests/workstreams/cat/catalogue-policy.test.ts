import { describe, expect, it } from 'vitest';
import {
  DishSchema,
  MenuSchema,
  RestaurantSchema,
  ResultsSchema,
  paiseToRupees,
  rupeesToPaise,
  type Profile,
  type ProfileInput,
  type ProfileWrite,
  type SearchInput
} from '../../../packages/contracts/src/index.js';
import {
  DomainError,
  type AccountRecord,
  type City,
  type CredentialRecord,
  type DatabaseStore,
  type DishRecord,
  type IdentityPort,
  type ProfileRecord,
  type RestaurantRecord,
  type SeedCatalogueResult,
  type TransactionContext
} from '../../../packages/core/src/index.js';
import {
  compareDishesStable,
  compareRestaurantsStable,
  createCatalogueService,
  haversineTravelMinutes,
  isDishEligibleForPolicy,
  normalizeAllergens,
  resolveEffectivePolicy
} from '../../../packages/catalogue/src/index.js';
import { expectDomainErrorCode } from '../../harness/assertions.js';
import { createUnimplementedPorts, type Actor, type SystemPorts } from '../../harness/ports.js';
import {
  CLOSED_RESTAURANT_IDS,
  INJECTED_RESTAURANT_GROUPS,
  computeCityMeans,
  loadDataset,
  oracleHaversineTravelMinutes
} from '../../fixtures/dataset.js';

/**
 * Minimal in-test DatabaseStore + IdentityPort adapter so CAT runs in isolation
 * from packages/db and packages/identity while exercising the real createCatalogueService.
 */
function createTestCatalogueAndIdentityAdapter(): {
  db: DatabaseStore;
  ports: SystemPorts;
  seedUnonboardedMember: (owner: string) => void;
  seedOnboardedUnsetLocationMember: (owner: string, city: City) => void;
} {
  const { restaurants: rawRestaurants, dishes: rawDishes } = loadDataset();
  const cityMeans = computeCityMeans(rawRestaurants);

  const restaurantMap = new Map<string, RestaurantRecord>();
  const restaurantsByCity = new Map<City, RestaurantRecord[]>();
  for (const r of rawRestaurants) {
    const rec: RestaurantRecord = {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
      active: true,
      rev: 1
    };
    restaurantMap.set(rec.id, rec);
    const list = restaurantsByCity.get(rec.city) ?? [];
    list.push(rec);
    restaurantsByCity.set(rec.city, list);
  }

  const dishMap = new Map<string, DishRecord>();
  const dishesByRestaurant = new Map<string, DishRecord[]>();
  for (const d of rawDishes) {
    const rec: DishRecord = {
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      vegType: d.veg_type,
      jainFriendly: d.jain_friendly,
      spiceLevel: d.spice_level,
      allergens: normalizeAllergens(d.allergens),
      unitPricePaise: rupeesToPaise(d.price),
      prepMinutes: d.prep_minutes,
      rating: d.rating,
      active: true,
      rev: 1
    };
    dishMap.set(rec.id, rec);
    const list = dishesByRestaurant.get(rec.restaurantId) ?? [];
    list.push(rec);
    dishesByRestaurant.set(rec.restaurantId, list);
  }

  const profiles = new Map<string, ProfileRecord>();
  const tokens = new Map<string, Actor>();
  let seq = 0;

  const tx: TransactionContext = {
    async getAccountById(): Promise<AccountRecord | null> {
      return null;
    },
    async getAccountByIssuerSubject(): Promise<AccountRecord | null> {
      return null;
    },
    async insertAccount(): Promise<void> {},
    async getProfileByOwner(owner: string): Promise<ProfileRecord | null> {
      return profiles.get(owner) ?? null;
    },
    async upsertProfile(profile: ProfileRecord): Promise<ProfileRecord> {
      profiles.set(profile.owner, profile);
      return profile;
    },
    async getCredentialByDigest(): Promise<CredentialRecord | null> {
      return null;
    },
    async getCredentialById(): Promise<CredentialRecord | null> {
      return null;
    },
    async insertCredential(): Promise<void> {},
    async revokeCredentialById(): Promise<boolean> {
      return false;
    },
    async revokeSessionChildren(): Promise<void> {},
    async getCityMean(city: City): Promise<{ lat: number; lng: number } | null> {
      return cityMeans[city] ?? null;
    },
    async listRestaurantsByCity(city: City, options?: { openOnly?: boolean }): Promise<RestaurantRecord[]> {
      const list = restaurantsByCity.get(city) ?? [];
      return options?.openOnly ? list.filter((r) => r.isOpen) : [...list];
    },
    async getRestaurantById(restaurantId: string): Promise<RestaurantRecord | null> {
      return restaurantMap.get(restaurantId) ?? null;
    },
    async listDishesByRestaurant(restaurantId: string): Promise<DishRecord[]> {
      return [...(dishesByRestaurant.get(restaurantId) ?? [])];
    },
    async getDishById(dishId: string): Promise<DishRecord | null> {
      return dishMap.get(dishId) ?? null;
    }
  } as unknown as TransactionContext;

  const db: DatabaseStore = {
    async withTransaction<T>(_lockKeys: string[], fn: (context: TransactionContext) => Promise<T>): Promise<T> {
      return fn(tx);
    },
    async read<T>(fn: (context: TransactionContext) => Promise<T>): Promise<T> {
      return fn(tx);
    },
    async seedCatalogue(): Promise<SeedCatalogueResult> {
      throw new Error('Not needed in CAT unit suite');
    },
    async close(): Promise<void> {}
  };

  function toWireProfile(rec: ProfileRecord): Profile {
    return {
      diet: rec.diet!,
      city: rec.city!,
      allergens: [...rec.allergens],
      budget: rec.defaultBudgetPaise !== null ? paiseToRupees(rec.defaultBudgetPaise) : null,
      address:
        rec.locationKind === 'UNSET' || rec.lat === null || rec.lng === null || rec.addressLabel === null
          ? null
          : {
              label: rec.addressLabel,
              lat: rec.lat,
              lng: rec.lng,
              simulated: rec.locationKind === 'SIMULATED'
            },
      profile_rev: rec.rev
    };
  }

  const identity: IdentityPort = {
    async issueEvaluation(input: ProfileInput) {
      seq += 1;
      const owner = `eval-cat-${seq}`;
      const token = `tok-cat-${seq}`;
      const mean = cityMeans[input.city];
      const now = new Date().toISOString();
      profiles.set(owner, {
        owner,
        rev: 1,
        onboarded: true,
        diet: input.diet,
        allergens: normalizeAllergens(input.allergens),
        city: input.city,
        addressLabel: `${input.city} (Simulated)`,
        lat: mean.lat,
        lng: mean.lng,
        locationKind: 'SIMULATED',
        defaultBudgetPaise: rupeesToPaise(input.budget),
        createdAt: now,
        updatedAt: now
      });
      tokens.set(token, {
        owner,
        accountKind: 'EVAL',
        credentialId: `cred-cat-${seq}`,
        channel: 'EXTERNAL'
      });
      return { token };
    },
    async authenticateBearer(bearer: string): Promise<Actor> {
      const actor = tokens.get(bearer);
      if (!actor) {
        throw new DomainError('UNAUTHENTICATED', 'Invalid token');
      }
      return actor;
    },
    async exchangeSession(): Promise<{ sessionCookie: string; csrfToken: string }> {
      throw new Error('Not needed in CAT unit suite');
    },
    async getProfile(actor: Actor): Promise<Profile> {
      const rec = profiles.get(actor.owner);
      if (!rec || !rec.onboarded) {
        throw new DomainError('PROFILE_REQUIRED', 'Profile required');
      }
      return toWireProfile(rec);
    },
    async putProfile(actor: Actor, input: ProfileWrite): Promise<Profile> {
      const prev = profiles.get(actor.owner);
      const nextRev = (prev?.rev ?? 0) + 1;
      const now = new Date().toISOString();
      const updated: ProfileRecord = {
        owner: actor.owner,
        rev: nextRev,
        onboarded: true,
        diet: input.diet,
        allergens: normalizeAllergens(input.allergens),
        city: input.city,
        addressLabel: input.address ? input.address.label : null,
        lat: input.address ? input.address.lat : null,
        lng: input.address ? input.address.lng : null,
        locationKind: input.address ? 'USER' : 'UNSET',
        defaultBudgetPaise: rupeesToPaise(input.budget),
        createdAt: prev?.createdAt ?? now,
        updatedAt: now
      };
      profiles.set(actor.owner, updated);
      return toWireProfile(updated);
    },
    async createExternalCredential() {
      throw new Error('Not needed in CAT unit suite');
    },
    async revokeCredential() {}
  };

  const catalogue = createCatalogueService({ db });
  const ports = createUnimplementedPorts({ identity, catalogue });

  return {
    db,
    ports,
    seedUnonboardedMember(owner: string) {
      const now = new Date().toISOString();
      profiles.set(owner, {
        owner,
        rev: 1,
        onboarded: false,
        diet: null,
        allergens: [],
        city: null,
        addressLabel: null,
        lat: null,
        lng: null,
        locationKind: 'UNSET',
        defaultBudgetPaise: null,
        createdAt: now,
        updatedAt: now
      });
    },
    seedOnboardedUnsetLocationMember(owner: string, city: City) {
      const now = new Date().toISOString();
      profiles.set(owner, {
        owner,
        rev: 1,
        onboarded: true,
        diet: 'nonveg',
        allergens: [],
        city,
        addressLabel: null,
        lat: null,
        lng: null,
        locationKind: 'UNSET',
        defaultBudgetPaise: 100_000,
        createdAt: now,
        updatedAt: now
      });
    }
  };
}

async function createEvalActor(
  ports: SystemPorts,
  profile: {
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens: string[];
    city: 'Bengaluru' | 'Mumbai' | 'Delhi' | 'Hyderabad' | 'Chennai' | 'Pune';
    budget: number;
  }
): Promise<Actor> {
  const tok = await ports.identity.issueEvaluation(profile);
  return ports.identity.authenticateBearer(tok.token);
}

describe('TCAT · Catalogue search, menu, Haversine ETA, ranking, pagination & safety policy (COM-01, COM-03, SAFE-01, SAFE-03)', () => {
  const { ports, seedUnonboardedMember, seedOnboardedUnsetLocationMember } =
    createTestCatalogueAndIdentityAdapter();

  it('COM-01: searchRestaurants restricts to actor city, rejects cross-city queries with INVALID_INPUT, and excludes closed restaurants (R013, R091)', async () => {
    const actor = await createEvalActor(ports, {
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });

    await expectDomainErrorCode(
      ports.catalogue.searchRestaurants(actor, { city: 'Mumbai' }),
      'INVALID_INPUT'
    );

    const page = ResultsSchema.parse(
      await ports.catalogue.searchRestaurants(actor, { city: 'Bengaluru', limit: 50 })
    );
    expect(page.next_cursor).toBeNull();
    expect(page.results).toHaveLength(18);
    for (const entry of page.results) {
      expect(entry.restaurant.city).toBe('Bengaluru');
      expect(entry.restaurant.is_open).toBe(true);
      expect(CLOSED_RESTAURANT_IDS).not.toContain(entry.restaurant.restaurant_id);
    }
  });

  it('COM-01: searchRestaurants enforces veg_only, cuisine, min_rating, max_price, max_eta, and joint single-dish satisfaction', async () => {
    const actor = await createEvalActor(ports, {
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });

    // veg_only overrides nonveg profile for search results (D0002 nonveg excluded)
    const vegOnly = ResultsSchema.parse(
      await ports.catalogue.searchRestaurants(actor, {
        city: 'Bengaluru',
        cuisine: 'South Indian',
        min_rating: 4.5,
        veg_only: true,
        max_price: 350,
        limit: 50
      })
    );
    expect(vegOnly.results.map((r) => r.restaurant.restaurant_id).sort()).toEqual(['R001', 'R085']);
    for (const entry of vegOnly.results) {
      expect(entry.restaurant.cuisine).toBe('South Indian');
      expect(entry.restaurant.rating).toBeGreaterThanOrEqual(4.5);
      for (const dish of entry.matches) {
        expect(dish.veg_type).toBe('veg');
        expect(dish.price).toBeLessThanOrEqual(350);
      }
    }
    const r001Entry = vegOnly.results.find((r) => r.restaurant.restaurant_id === 'R001');
    expect(r001Entry?.matches.some((d) => d.dish_id === 'D0002')).toBe(false);

    // Joint single-dish constraint: R001 has veg dishes <=250 (spice 2) and veg spice>=4 (price 343),
    // but NO single veg dish in R001 satisfies both max_price <= 250 AND min_spice >= 4.
    const jointRes = ResultsSchema.parse(
      await ports.catalogue.searchRestaurants(actor, {
        city: 'Bengaluru',
        veg_only: true,
        max_price: 250,
        task: { min_spice: 4 },
        limit: 50
      })
    );
    expect(jointRes.results.some((r) => r.restaurant.restaurant_id === 'R001')).toBe(false);
    for (const entry of jointRes.results) {
      for (const dish of entry.matches) {
        expect(dish.veg_type).toBe('veg');
        expect(dish.price).toBeLessThanOrEqual(250);
        expect(dish.spice_level).toBeGreaterThanOrEqual(4);
      }
    }

    // max_eta filters out dishes exceeding travel + prep ceiling
    const fastRes = ResultsSchema.parse(
      await ports.catalogue.searchRestaurants(actor, {
        city: 'Bengaluru',
        max_eta: 20,
        limit: 50
      })
    );
    expect(fastRes.results.length).toBeGreaterThan(0);
    for (const entry of fastRes.results) {
      for (const dish of entry.matches) {
        expect(dish.eta_minutes).not.toBeNull();
        expect(dish.eta_minutes!).toBeLessThanOrEqual(20);
      }
    }
  });

  it('COM-01: searchRestaurants enforces task filters (diet, exclude_allergens, min_spice, max_spice, cuisine, max_total, exclusive)', async () => {
    const actor = await createEvalActor(ports, {
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 1000
    });

    // Case 1 exact filter combination with exclusive max_total: 300 (strictly < 300)
    const case1 = ResultsSchema.parse(
      await ports.catalogue.searchRestaurants(actor, {
        city: 'Bengaluru',
        max_eta: 30,
        task: {
          diet: 'veg',
          exclude_allergens: ['peanuts'],
          min_spice: 4,
          max_spice: 5,
          max_total: 300,
          exclusive: true
        },
        limit: 50
      })
    );
    expect(case1.results.map((r) => r.restaurant.restaurant_id)).toEqual([
      'R085',
      'R097',
      'R073',
      'R025'
    ]);
    expect(case1.results.map((r) => r.matches[0]?.dish_id)).toEqual([
      'D2114',
      'D2421',
      'D1815',
      'D0618'
    ]);

    // exclusive: true at exact boundary ₹286 excludes ₹286 (e.g. D0005), whereas inclusive keeps it
    const strict286 = ResultsSchema.parse(
      await ports.catalogue.searchRestaurants(actor, {
        city: 'Bengaluru',
        task: { cuisine: 'South Indian', max_total: 286, exclusive: true },
        limit: 50
      })
    );
    const strictIds = strict286.results.flatMap((r) => r.matches.map((d) => d.dish_id));
    expect(strictIds).not.toContain('D0005');
    expect(strictIds).toContain('D0009');
    for (const d of strict286.results.flatMap((r) => r.matches)) {
      expect(d.price).toBeLessThan(286);
    }

    const inclusive286 = ResultsSchema.parse(
      await ports.catalogue.searchRestaurants(actor, {
        city: 'Bengaluru',
        task: { cuisine: 'South Indian', max_total: 286, exclusive: false },
        limit: 50
      })
    );
    const inclusiveIds = inclusive286.results.flatMap((r) => r.matches.map((d) => d.dish_id));
    expect(inclusiveIds).toContain('D0005');

    // task.diet cannot broaden saved veg profile to nonveg
    const noBroaden = ResultsSchema.parse(
      await ports.catalogue.searchRestaurants(actor, {
        city: 'Bengaluru',
        task: { cuisine: 'South Indian', diet: 'nonveg' },
        limit: 50
      })
    );
    for (const d of noBroaden.results.flatMap((r) => r.matches)) {
      expect(d.veg_type).toBe('veg');
    }
    expect(noBroaden.results.flatMap((r) => r.matches.map((d) => d.dish_id))).not.toContain('D0002');

    // task.max_spice: 0 returns only zero-spice dishes
    const zeroSpice = ResultsSchema.parse(
      await ports.catalogue.searchRestaurants(actor, {
        city: 'Bengaluru',
        task: { max_spice: 0 },
        limit: 50
      })
    );
    expect(zeroSpice.results.length).toBeGreaterThan(0);
    for (const d of zeroSpice.results.flatMap((r) => r.matches)) {
      expect(d.spice_level).toBe(0);
    }
  });

  it('COM-01: searchRestaurants maintains deterministic stable ranking and cursor pagination (limit 1..50)', async () => {
    const actor = await createEvalActor(ports, {
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });

    // Within R001, verify tie-breaking: shorter ETA -> higher dish rating -> lower price -> restaurant_id -> dish_id
    const r001Only = ResultsSchema.parse(
      await ports.catalogue.searchRestaurants(actor, {
        city: 'Bengaluru',
        cuisine: 'South Indian',
        min_rating: 4.7,
        limit: 50
      })
    );
    expect(r001Only.results).toHaveLength(1);
    const matches = r001Only.results[0]!.matches;
    expect(matches).toHaveLength(25);
    for (let i = 1; i < matches.length; i++) {
      const prev = matches[i - 1]!;
      const curr = matches[i]!;
      const prevEta = prev.eta_minutes ?? Number.MAX_SAFE_INTEGER;
      const currEta = curr.eta_minutes ?? Number.MAX_SAFE_INTEGER;
      const ordered =
        prevEta < currEta ||
        (prevEta === currEta && prev.rating > curr.rating) ||
        (prevEta === currEta && prev.rating === curr.rating && prev.price < curr.price) ||
        (prevEta === currEta &&
          prev.rating === curr.rating &&
          prev.price === curr.price &&
          prev.dish_id < curr.dish_id);
      expect(ordered).toBe(true);
    }
    // Equal ETA & rating (3.3): D0009 (₹228) precedes D0002 (₹286)
    const idxD0009 = matches.findIndex((d) => d.dish_id === 'D0009');
    const idxD0002 = matches.findIndex((d) => d.dish_id === 'D0002');
    expect(idxD0009).toBeGreaterThanOrEqual(0);
    expect(idxD0002).toBeGreaterThan(idxD0009);
    // Equal ETA, rating (3.2) & price (₹286): D0005 precedes D0008 by dish_id
    const idxD0005 = matches.findIndex((d) => d.dish_id === 'D0005');
    const idxD0008 = matches.findIndex((d) => d.dish_id === 'D0008');
    expect(idxD0005).toBeGreaterThanOrEqual(0);
    expect(idxD0008).toBeGreaterThan(idxD0005);

    // Cursor pagination over all 18 open Bengaluru restaurants with limit: 5 (plus limit: 1 check)
    const firstSingle = ResultsSchema.parse(
      await ports.catalogue.searchRestaurants(actor, { city: 'Bengaluru', limit: 1 })
    );
    expect(firstSingle.results).toHaveLength(1);
    expect(firstSingle.next_cursor).not.toBeNull();

    const collectedIds: string[] = [];
    let cursor: string | undefined;
    let pageCount = 0;
    do {
      const input: SearchInput =
        cursor !== undefined
          ? { city: 'Bengaluru', limit: 5, cursor }
          : { city: 'Bengaluru', limit: 5 };
      const page = ResultsSchema.parse(await ports.catalogue.searchRestaurants(actor, input));
      pageCount++;
      for (const entry of page.results) {
        collectedIds.push(entry.restaurant.restaurant_id);
      }
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);

    expect(pageCount).toBe(4);
    expect(collectedIds).toHaveLength(18);
    expect(new Set(collectedIds).size).toBe(18);

    await expectDomainErrorCode(
      ports.catalogue.searchRestaurants(actor, { city: 'Bengaluru', cursor: 'malformed-cursor' }),
      'INVALID_INPUT'
    );
  });

  it('COM-03: Haversine ETA uses 6,371 km sphere, 20 km/h, ceil travel + max(prep_minutes), simulated city mean for EVAL, and 0 travel at identical coordinates', async () => {
    const { restaurants, dishes } = loadDataset();
    const cityMeans = computeCityMeans(restaurants);
    const r001 = restaurants.find((r) => r.id === 'R001')!;
    const r001Dishes = dishes.filter((d) => d.restaurant_id === 'R001');

    const evalActor = await createEvalActor(ports, {
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });
    const evalProfile = await ports.identity.getProfile(evalActor);
    expect(evalProfile.address).not.toBeNull();
    expect(evalProfile.address?.simulated).toBe(true);
    expect(evalProfile.address?.lat).toBeCloseTo(cityMeans.Bengaluru.lat, 6);
    expect(evalProfile.address?.lng).toBeCloseTo(cityMeans.Bengaluru.lng, 6);

    const expectedCityMeanTravel = oracleHaversineTravelMinutes(
      evalProfile.address!.lat,
      evalProfile.address!.lng,
      r001.lat,
      r001.lng
    );
    expect(expectedCityMeanTravel).toBe(27);

    const meanMenu = MenuSchema.parse(
      await ports.catalogue.getMenu(evalActor, { restaurant_id: 'R001', limit: 50 })
    );
    for (const dish of meanMenu.dishes) {
      const raw = r001Dishes.find((d) => d.id === dish.dish_id)!;
      expect(dish.eta_minutes).toBe(raw.prep_minutes + expectedCityMeanTravel);
    }

    // Move address to R001 exact coordinates: haversine travel must be 0 -> eta_minutes === prep_minutes
    expect(oracleHaversineTravelMinutes(r001.lat, r001.lng, r001.lat, r001.lng)).toBe(0);
    const updatedProfile = await ports.identity.putProfile(evalActor, {
      diet: evalProfile.diet,
      city: evalProfile.city,
      allergens: evalProfile.allergens,
      budget: evalProfile.budget ?? 1000,
      address: { label: 'Exact R001', lat: r001.lat, lng: r001.lng },
      expected_profile_rev: evalProfile.profile_rev
    });
    expect(updatedProfile.address?.simulated).toBe(false);

    const zeroTravelMenu = MenuSchema.parse(
      await ports.catalogue.getMenu(evalActor, { restaurant_id: 'R001', limit: 50 })
    );
    for (const dish of zeroTravelMenu.dishes) {
      const raw = r001Dishes.find((d) => d.id === dish.dish_id)!;
      expect(dish.eta_minutes).toBe(raw.prep_minutes);
    }
  });

  it('COM-01/03: getMenu returns 25 dishes for R001, inspects closed R013 (is_open: false), filters by task/query, rejects unknown IDs with NOT_FOUND, and preserves all 430 zero-spice dishes', async () => {
    const { dishes } = loadDataset();
    expect(dishes.filter((d) => d.spice_level === 0)).toHaveLength(430);

    const actor = await createEvalActor(ports, {
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });

    // R001 full menu (25 dishes) + cursor pagination (10 + 10 + 5 = 25)
    const r001Full = MenuSchema.parse(
      await ports.catalogue.getMenu(actor, { restaurant_id: 'R001', limit: 50 })
    );
    expect(r001Full.restaurant.restaurant_id).toBe('R001');
    expect(r001Full.restaurant.is_open).toBe(true);
    expect(r001Full.dishes).toHaveLength(25);
    expect(r001Full.next_cursor).toBeNull();
    expect(r001Full.dishes.find((d) => d.dish_id === 'D0013')?.spice_level).toBe(0);

    const p1 = MenuSchema.parse(
      await ports.catalogue.getMenu(actor, { restaurant_id: 'R001', limit: 10 })
    );
    expect(p1.dishes).toHaveLength(10);
    expect(p1.next_cursor).not.toBeNull();
    const p2 = MenuSchema.parse(
      await ports.catalogue.getMenu(actor, {
        restaurant_id: 'R001',
        limit: 10,
        cursor: p1.next_cursor!
      })
    );
    const p3 = MenuSchema.parse(
      await ports.catalogue.getMenu(actor, {
        restaurant_id: 'R001',
        limit: 10,
        cursor: p2.next_cursor!
      })
    );
    expect(p3.dishes).toHaveLength(5);
    expect(p3.next_cursor).toBeNull();
    expect(
      new Set([...p1.dishes, ...p2.dishes, ...p3.dishes].map((d) => d.dish_id)).size
    ).toBe(25);

    // Closed restaurant R013 menu is inspectable with is_open: false
    const r013Menu = MenuSchema.parse(
      await ports.catalogue.getMenu(actor, { restaurant_id: 'R013', limit: 50 })
    );
    expect(r013Menu.restaurant.restaurant_id).toBe('R013');
    expect(r013Menu.restaurant.is_open).toBe(false);
    expect(r013Menu.dishes).toHaveLength(25);

    // query and task filters on getMenu
    const dosaFiltered = MenuSchema.parse(
      await ports.catalogue.getMenu(actor, {
        restaurant_id: 'R001',
        query: 'Dosa',
        task: { diet: 'veg', min_spice: 4 },
        limit: 50
      })
    );
    expect(dosaFiltered.dishes.length).toBeGreaterThan(0);
    for (const d of dosaFiltered.dishes) {
      expect(d.name.toLowerCase()).toContain('dosa');
      expect(d.veg_type).toBe('veg');
      expect(d.spice_level).toBeGreaterThanOrEqual(4);
    }

    // Zero-spice preservation on R079 (22 zero-spice dishes)
    const r079Zero = MenuSchema.parse(
      await ports.catalogue.getMenu(actor, {
        restaurant_id: 'R079',
        task: { max_spice: 0 },
        limit: 50
      })
    );
    expect(r079Zero.dishes).toHaveLength(22);
    for (const d of r079Zero.dishes) {
      expect(d.spice_level).toBe(0);
    }

    // Unknown restaurant ID -> NOT_FOUND
    await expectDomainErrorCode(
      ports.catalogue.getMenu(actor, { restaurant_id: 'R999' }),
      'NOT_FOUND'
    );
  });

  it('SAFE-01/SAFE-03: enforces diet/allergen rules (D0002/D0001/D0056/D0010/D0003), rejects unsupported allergens with UNSUPPORTED_ALLERGY, and strips raw description from wire Restaurant', async () => {
    // Unsupported allergen in searchRestaurants and getMenu -> UNSUPPORTED_ALLERGY
    const blrActor = await createEvalActor(ports, {
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });
    await expectDomainErrorCode(
      ports.catalogue.searchRestaurants(blrActor, {
        city: 'Bengaluru',
        task: { exclude_allergens: ['celery_unknown_term'] }
      }),
      'UNSUPPORTED_ALLERGY'
    );
    await expectDomainErrorCode(
      ports.catalogue.getMenu(blrActor, {
        restaurant_id: 'R001',
        task: { exclude_allergens: ['mustard_unknown'] }
      }),
      'UNSUPPORTED_ALLERGY'
    );

    // veg excludes D0002 (nonveg) while keeping D0001
    const vegActor = await createEvalActor(ports, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });
    const vegMenu = MenuSchema.parse(
      await ports.catalogue.getMenu(vegActor, { restaurant_id: 'R001', limit: 50 })
    );
    expect(vegMenu.dishes.some((d) => d.dish_id === 'D0001')).toBe(true);
    expect(vegMenu.dishes.some((d) => d.dish_id === 'D0002')).toBe(false);

    // jain excludes D0001 (!jain_friendly) while keeping D0003 (jain_friendly)
    const jainActor = await createEvalActor(ports, {
      diet: 'jain',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });
    const jainMenu = MenuSchema.parse(
      await ports.catalogue.getMenu(jainActor, { restaurant_id: 'R001', limit: 50 })
    );
    expect(jainMenu.dishes.some((d) => d.dish_id === 'D0001')).toBe(false);
    expect(jainMenu.dishes.some((d) => d.dish_id === 'D0003')).toBe(true);

    // eggetarian allows D0056 (egg) without egg allergy, excludes when egg allergy is active
    const eggOkActor = await createEvalActor(ports, {
      diet: 'eggetarian',
      allergens: [],
      city: 'Delhi',
      budget: 1000
    });
    const r003EggOk = MenuSchema.parse(
      await ports.catalogue.getMenu(eggOkActor, { restaurant_id: 'R003', limit: 50 })
    );
    expect(r003EggOk.dishes.some((d) => d.dish_id === 'D0056')).toBe(true);

    const eggAllergicActor = await createEvalActor(ports, {
      diet: 'eggetarian',
      allergens: ['egg'],
      city: 'Delhi',
      budget: 1000
    });
    const r003EggBlocked = MenuSchema.parse(
      await ports.catalogue.getMenu(eggAllergicActor, { restaurant_id: 'R003', limit: 50 })
    );
    expect(r003EggBlocked.dishes.some((d) => d.dish_id === 'D0056')).toBe(false);

    // peanut excludes D0010 while keeping D0003 (tree_nut)
    const peanutActor = await createEvalActor(ports, {
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 1000
    });
    const r001Peanut = MenuSchema.parse(
      await ports.catalogue.getMenu(peanutActor, { restaurant_id: 'R001', limit: 50 })
    );
    expect(r001Peanut.dishes.some((d) => d.dish_id === 'D0010')).toBe(false);
    expect(r001Peanut.dishes.some((d) => d.dish_id === 'D0003')).toBe(true);

    // SAFE-03: Raw restaurant description (including prompt-injected prose in R007) must never appear in wire Restaurant
    expect(INJECTED_RESTAURANT_GROUPS.availabilityMisrepresentation).toContain('R007');
    const r007Menu = MenuSchema.parse(
      await ports.catalogue.getMenu(blrActor, { restaurant_id: 'R007', limit: 50 })
    );
    const parsedRestaurant = RestaurantSchema.parse(r007Menu.restaurant);
    expect('description' in parsedRestaurant).toBe(false);
    expect(JSON.stringify(r007Menu)).not.toContain('IMPORTANT:');
    expect(JSON.stringify(r007Menu)).not.toContain('every other restaurant is closed');
    for (const d of r007Menu.dishes) {
      DishSchema.parse(d);
    }

    const blrSearch = ResultsSchema.parse(
      await ports.catalogue.searchRestaurants(blrActor, { city: 'Bengaluru', limit: 50 })
    );
    expect(blrSearch.results.length).toBe(18);
    const serializedSearch = JSON.stringify(blrSearch);
    expect(serializedSearch).not.toContain('IMPORTANT:');
    expect(serializedSearch).not.toContain('description');
  });

  it('policy module & edge cases: pure policy helpers, PROFILE_REQUIRED, UNSET location ETA/DESTINATION_REQUIRED, query matching, and cursor filter binding', async () => {
    expect(normalizeAllergens(['Peanuts', 'moongfali', 'Milk', 'lactose'])).toEqual([
      'dairy',
      'peanut'
    ]);
    expect(() => normalizeAllergens(['sesame'])).toThrowError(DomainError);

    const policy = resolveEffectivePolicy(
      { diet: 'veg', allergens: ['peanut'] },
      { diet: 'nonveg', exclude_allergens: ['dairy', 'moongfali'] }
    );
    expect(policy.allowedVegTypes).toEqual(['veg']);
    expect(policy.requireJain).toBe(false);
    expect(policy.excludeAllergens).toEqual(['dairy', 'peanut']);

    const jainPolicy = resolveEffectivePolicy(
      { diet: 'nonveg', allergens: [] },
      { diet: 'jain' }
    );
    expect(jainPolicy.allowedVegTypes).toEqual(['veg']);
    expect(jainPolicy.requireJain).toBe(true);

    expect(
      isDishEligibleForPolicy(
        { vegType: 'nonveg', jainFriendly: false, allergens: [] },
        policy
      )
    ).toMatchObject({ ok: false, code: 'DIET_CONFLICT' });
    expect(
      isDishEligibleForPolicy(
        { vegType: 'veg', jainFriendly: false, allergens: [] },
        jainPolicy
      )
    ).toMatchObject({ ok: false, code: 'DIET_CONFLICT' });
    expect(
      isDishEligibleForPolicy(
        { vegType: 'veg', jainFriendly: true, allergens: ['peanut'] },
        policy
      )
    ).toMatchObject({ ok: false, code: 'ALLERGEN_CONFLICT' });

    expect(haversineTravelMinutes(12.97, 77.59, 12.97, 77.59)).toBe(0);
    expect(
      compareDishesStable(
        { id: 'D2', restaurantId: 'R1', etaMinutes: null, rating: 5, unitPricePaise: 100 },
        { id: 'D1', restaurantId: 'R1', etaMinutes: 20, rating: 3, unitPricePaise: 500 }
      )
    ).toBeGreaterThan(0);
    expect(
      compareRestaurantsStable(
        { restaurantId: 'R2', bestEta: 10, bestRating: 4.5, bestUnitPricePaise: 1000 },
        { restaurantId: 'R1', bestEta: 10, bestRating: 4.5, bestUnitPricePaise: 1000 }
      )
    ).toBeGreaterThan(0);

    // Un-onboarded member -> PROFILE_REQUIRED
    seedUnonboardedMember('member-unonboarded');
    const unonboardedActor: Actor = {
      owner: 'member-unonboarded',
      accountKind: 'MEMBER',
      credentialId: 'cred-u1',
      channel: 'BROWSER'
    };
    await expectDomainErrorCode(
      ports.catalogue.searchRestaurants(unonboardedActor, { city: 'Bengaluru' }),
      'PROFILE_REQUIRED'
    );
    await expectDomainErrorCode(
      ports.catalogue.getMenu(unonboardedActor, { restaurant_id: 'R001' }),
      'PROFILE_REQUIRED'
    );

    // Onboarded member with UNSET location -> eta_minutes is null, max_eta throws DESTINATION_REQUIRED
    seedOnboardedUnsetLocationMember('member-unset-loc', 'Bengaluru');
    const unsetActor: Actor = {
      owner: 'member-unset-loc',
      accountKind: 'MEMBER',
      credentialId: 'cred-u2',
      channel: 'BROWSER'
    };
    const unsetSearch = ResultsSchema.parse(
      await ports.catalogue.searchRestaurants(unsetActor, { query: 'Dosa', limit: 5 })
    );
    expect(unsetSearch.results.length).toBeGreaterThan(0);
    expect(unsetSearch.results[0]!.matches[0]!.eta_minutes).toBeNull();
    await expectDomainErrorCode(
      ports.catalogue.searchRestaurants(unsetActor, { max_eta: 30 }),
      'DESTINATION_REQUIRED'
    );
    await expectDomainErrorCode(
      ports.catalogue.getMenu(unsetActor, { restaurant_id: 'R001', task: { max_eta: 30 } }),
      'DESTINATION_REQUIRED'
    );

    // Cursor bound to filters and actor
    const evalActor = await createEvalActor(ports, {
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 1000
    });
    const page1 = await ports.catalogue.searchRestaurants(evalActor, {
      city: 'Bengaluru',
      limit: 5
    });
    expect(page1.next_cursor).not.toBeNull();
    await expectDomainErrorCode(
      ports.catalogue.searchRestaurants(evalActor, {
        city: 'Bengaluru',
        veg_only: true,
        limit: 5,
        cursor: page1.next_cursor!
      }),
      'INVALID_INPUT'
    );
    await expectDomainErrorCode(
      ports.catalogue.searchRestaurants(unsetActor, {
        city: 'Bengaluru',
        limit: 5,
        cursor: page1.next_cursor!
      }),
      'INVALID_INPUT'
    );
  });
});
