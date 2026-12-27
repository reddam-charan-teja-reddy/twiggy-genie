import {
  ALLERGEN_ALIASES,
  type CanonicalAllergen,
  type Task
} from '../../contracts/src/index.js';
import {
  DomainError,
  type Diet,
  type DishRecord,
  type ProfileRecord,
  type VegType
} from '../../core/src/index.js';

const DIET_ALLOWED_VEG_TYPES: Record<Diet, readonly VegType[]> = {
  veg: ['veg'],
  jain: ['veg'],
  eggetarian: ['veg', 'egg'],
  nonveg: ['veg', 'egg', 'nonveg']
};

const EARTH_RADIUS_KM = 6371;
const TRAVEL_SPEED_KMH = 20;

export interface EffectivePolicy {
  readonly allowedVegTypes: readonly VegType[];
  readonly requireJain: boolean;
  readonly excludeAllergens: readonly CanonicalAllergen[];
}

export type DishEligibilityResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: 'DIET_CONFLICT' | 'ALLERGEN_CONFLICT';
      readonly reason: string;
    };

export interface DishRankable {
  readonly id: string;
  readonly restaurantId: string;
  readonly etaMinutes: number | null;
  readonly rating: number;
  readonly unitPricePaise: number;
}

export interface RestaurantRankable {
  readonly restaurantId: string;
  readonly bestEta: number | null;
  readonly bestRating: number;
  readonly bestUnitPricePaise: number;
}

/**
 * Normalizes a single allergen term using ALLERGEN_ALIASES.
 * Rejects unknown terms with UNSUPPORTED_ALLERGY instead of silently dropping them.
 */
export function normalizeAllergenTerm(raw: string): CanonicalAllergen {
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (key.length === 0 || !Object.hasOwn(ALLERGEN_ALIASES, key)) {
    throw new DomainError('UNSUPPORTED_ALLERGY', `Unsupported allergen term: ${raw}`);
  }
  return ALLERGEN_ALIASES[key]!;
}

/**
 * Normalizes, deduplicates, and canonically sorts allergen terms.
 */
export function normalizeAllergens(raw: readonly string[]): CanonicalAllergen[] {
  const normalized = new Set<CanonicalAllergen>();
  for (const term of raw) {
    normalized.add(normalizeAllergenTerm(term));
  }
  return [...normalized].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Computes effective dietary and allergen policy by intersecting allowed veg types
 * and unioning allergen exclusions. A task can tighten, never broaden, the saved profile.
 */
export function resolveEffectivePolicy(
  profile: Pick<ProfileRecord, 'diet' | 'allergens'>,
  task?: Pick<Task, 'diet' | 'exclude_allergens'>
): EffectivePolicy {
  if (!profile.diet) {
    throw new DomainError('PROFILE_REQUIRED', 'Profile diet is required.');
  }

  const profileAllowed = DIET_ALLOWED_VEG_TYPES[profile.diet];
  const allowedVegTypes: VegType[] = task?.diet
    ? profileAllowed.filter((vt) => DIET_ALLOWED_VEG_TYPES[task.diet!].includes(vt))
    : [...profileAllowed];

  const requireJain = profile.diet === 'jain' || task?.diet === 'jain';

  const profileAllergens = normalizeAllergens(profile.allergens);
  const taskAllergens = task?.exclude_allergens
    ? normalizeAllergens(task.exclude_allergens)
    : [];
  const excludeAllergens = [...new Set([...profileAllergens, ...taskAllergens])].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  );

  return {
    allowedVegTypes,
    requireJain,
    excludeAllergens
  };
}

/**
 * Computes ceiling travel minutes at 20 km/h on a 6,371 km sphere.
 */
export function haversineTravelMinutes(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  if (lat1 === lat2 && lng1 === lng2) {
    return 0;
  }
  const toRad = (deg: number): number => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const clamped = Math.min(1, Math.max(0, h));
  const distKm = 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(clamped));
  return Math.ceil((distKm * 60) / TRAVEL_SPEED_KMH);
}

/**
 * Computes travel minutes for a profile destination, returning null when location is UNSET.
 */
export function computeProfileTravelMinutes(
  profile: Pick<ProfileRecord, 'locationKind' | 'lat' | 'lng'>,
  targetLat: number,
  targetLng: number
): number | null {
  if (profile.locationKind === 'UNSET' || profile.lat === null || profile.lng === null) {
    return null;
  }
  return haversineTravelMinutes(profile.lat, profile.lng, targetLat, targetLng);
}

/**
 * Checks whether a single dish satisfies the effective diet, Jain, and allergen policy.
 */
export function isDishEligibleForPolicy(
  dish: Pick<DishRecord, 'vegType' | 'jainFriendly' | 'allergens'>,
  policy: EffectivePolicy
): DishEligibilityResult {
  if (!policy.allowedVegTypes.includes(dish.vegType)) {
    return {
      ok: false,
      code: 'DIET_CONFLICT',
      reason: `Dish veg_type "${dish.vegType}" is not permitted by active diet.`
    };
  }
  if (policy.requireJain && !dish.jainFriendly) {
    return {
      ok: false,
      code: 'DIET_CONFLICT',
      reason: 'Dish is not Jain-friendly.'
    };
  }
  if (policy.excludeAllergens.length > 0 && dish.allergens.length > 0) {
    const excluded = new Set(policy.excludeAllergens);
    const matched = dish.allergens.filter((allergen) => excluded.has(allergen));
    if (matched.length > 0) {
      return {
        ok: false,
        code: 'ALLERGEN_CONFLICT',
        reason: `This dish lists ${matched.join(', ')}.`
      };
    }
  }
  return { ok: true };
}

/**
 * Deterministic dish ranking: eta asc (null last) -> rating desc -> price asc -> restaurantId asc -> id asc.
 */
export function compareDishesStable(a: DishRankable, b: DishRankable): number {
  const aEta = a.etaMinutes ?? Number.POSITIVE_INFINITY;
  const bEta = b.etaMinutes ?? Number.POSITIVE_INFINITY;
  if (aEta !== bEta) {
    return aEta - bEta;
  }
  if (a.rating !== b.rating) {
    return b.rating - a.rating;
  }
  if (a.unitPricePaise !== b.unitPricePaise) {
    return a.unitPricePaise - b.unitPricePaise;
  }
  if (a.restaurantId !== b.restaurantId) {
    return a.restaurantId < b.restaurantId ? -1 : 1;
  }
  if (a.id !== b.id) {
    return a.id < b.id ? -1 : 1;
  }
  return 0;
}

/**
 * Deterministic restaurant ranking by top matching dish:
 * bestEta asc (null last) -> bestRating desc -> bestUnitPricePaise asc -> restaurantId asc.
 */
export function compareRestaurantsStable(a: RestaurantRankable, b: RestaurantRankable): number {
  const aEta = a.bestEta ?? Number.POSITIVE_INFINITY;
  const bEta = b.bestEta ?? Number.POSITIVE_INFINITY;
  if (aEta !== bEta) {
    return aEta - bEta;
  }
  if (a.bestRating !== b.bestRating) {
    return b.bestRating - a.bestRating;
  }
  if (a.bestUnitPricePaise !== b.bestUnitPricePaise) {
    return a.bestUnitPricePaise - b.bestUnitPricePaise;
  }
  if (a.restaurantId !== b.restaurantId) {
    return a.restaurantId < b.restaurantId ? -1 : 1;
  }
  return 0;
}
