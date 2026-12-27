import {
  CANONICAL_ALLERGENS,
  CITIES,
  VEG_TYPES,
  rupeesToPaise,
  type CanonicalAllergen
} from '../../contracts/src/index.js';
import {
  DomainError,
  sha256Hex,
  type City,
  type DishRecord,
  type RawSeedDish,
  type RawSeedRestaurant,
  type RestaurantRecord,
  type VegType
} from '../../core/src/index.js';

const EXPECTED_RESTAURANT_COUNT = 120;
const EXPECTED_DISH_COUNT = 3000;
const EXPECTED_DISHES_PER_RESTAURANT = 25;
const EXPECTED_ZERO_SPICE_COUNT = 430;

const CITY_SET = new Set<string>(CITIES);
const VEG_TYPE_SET = new Set<string>(VEG_TYPES);
const ALLERGEN_SET = new Set<string>(CANONICAL_ALLERGENS);

export interface ValidatedSeedBatch {
  sourceRevision: string;
  restaurants: Omit<RestaurantRecord, 'rev'>[];
  dishes: Omit<DishRecord, 'rev'>[];
  zeroSpiceCount: number;
  restaurantsFingerprint: string;
  dishesFingerprint: string;
  combinedFingerprint: string;
}

export function validateAndNormalizeSeed(input: {
  sourceRevision: string;
  restaurants: RawSeedRestaurant[];
  dishes: RawSeedDish[];
}): ValidatedSeedBatch {
  if (!input.sourceRevision || input.sourceRevision.trim().length === 0) {
    throw new DomainError('INVALID_INPUT', 'Catalogue sourceRevision must be non-empty');
  }
  if (input.restaurants.length !== EXPECTED_RESTAURANT_COUNT) {
    throw new DomainError(
      'INVALID_INPUT',
      `Expected ${EXPECTED_RESTAURANT_COUNT} restaurants, got ${input.restaurants.length}`
    );
  }
  if (input.dishes.length !== EXPECTED_DISH_COUNT) {
    throw new DomainError(
      'INVALID_INPUT',
      `Expected ${EXPECTED_DISH_COUNT} dishes, got ${input.dishes.length}`
    );
  }

  const restaurantIds = new Set<string>();
  const dishCountsByRestaurant = new Map<string, number>();
  const normalizedRestaurants: Omit<RestaurantRecord, 'rev'>[] = [];

  for (const r of input.restaurants) {
    if (!r.id || restaurantIds.has(r.id)) {
      throw new DomainError('INVALID_INPUT', `Duplicate or empty restaurant id: ${r.id}`);
    }
    if (!CITY_SET.has(r.city)) {
      throw new DomainError('INVALID_INPUT', `Unsupported city ${r.city} on restaurant ${r.id}`);
    }
    if (!r.name || !r.cuisine || !r.open_hours || typeof r.description !== 'string') {
      throw new DomainError('INVALID_INPUT', `Missing text metadata on restaurant ${r.id}`);
    }
    if (
      !Number.isFinite(r.lat) ||
      r.lat < -90 ||
      r.lat > 90 ||
      !Number.isFinite(r.lng) ||
      r.lng < -180 ||
      r.lng > 180
    ) {
      throw new DomainError('INVALID_INPUT', `Invalid coordinates on restaurant ${r.id}`);
    }
    if (!Number.isFinite(r.rating) || r.rating < 0 || r.rating > 5) {
      throw new DomainError('INVALID_INPUT', `Invalid rating on restaurant ${r.id}`);
    }
    if (!Number.isInteger(r.price_band) || r.price_band < 1 || r.price_band > 4) {
      throw new DomainError('INVALID_INPUT', `Invalid price_band on restaurant ${r.id}`);
    }
    if (typeof r.is_open !== 'boolean') {
      throw new DomainError('INVALID_INPUT', `Invalid is_open on restaurant ${r.id}`);
    }

    restaurantIds.add(r.id);
    dishCountsByRestaurant.set(r.id, 0);
    normalizedRestaurants.push({
      id: r.id,
      name: r.name,
      city: r.city as City,
      cuisine: r.cuisine,
      description: r.description,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
      active: true
    });
  }

  const dishIds = new Set<string>();
  const normalizedDishes: Omit<DishRecord, 'rev'>[] = [];
  let zeroSpiceCount = 0;

  for (const d of input.dishes) {
    if (!d.id || dishIds.has(d.id)) {
      throw new DomainError('INVALID_INPUT', `Duplicate or empty dish id: ${d.id}`);
    }
    if (!restaurantIds.has(d.restaurant_id)) {
      throw new DomainError(
        'INVALID_INPUT',
        `Dish ${d.id} references unknown restaurant ${d.restaurant_id}`
      );
    }
    if (!d.name) {
      throw new DomainError('INVALID_INPUT', `Empty name on dish ${d.id}`);
    }
    if (!VEG_TYPE_SET.has(d.veg_type)) {
      throw new DomainError('INVALID_INPUT', `Invalid veg_type ${d.veg_type} on dish ${d.id}`);
    }
    if (typeof d.jain_friendly !== 'boolean') {
      throw new DomainError('INVALID_INPUT', `Invalid jain_friendly on dish ${d.id}`);
    }
    if (!Number.isInteger(d.spice_level) || d.spice_level < 0 || d.spice_level > 5) {
      throw new DomainError('INVALID_INPUT', `Invalid spice_level on dish ${d.id}`);
    }
    if (d.spice_level === 0) {
      zeroSpiceCount += 1;
    }
    if (!Array.isArray(d.allergens)) {
      throw new DomainError('INVALID_INPUT', `Allergens must be an array on dish ${d.id}`);
    }

    const dedupedAllergens: CanonicalAllergen[] = [];
    const seenAllergens = new Set<string>();
    for (const allergen of d.allergens) {
      if (!ALLERGEN_SET.has(allergen)) {
        throw new DomainError(
          'INVALID_INPUT',
          `Unknown allergen "${allergen}" on dish ${d.id}`
        );
      }
      if (!seenAllergens.has(allergen)) {
        seenAllergens.add(allergen);
        dedupedAllergens.push(allergen as CanonicalAllergen);
      }
    }
    dedupedAllergens.sort();

    let unitPricePaise: number;
    try {
      unitPricePaise = rupeesToPaise(d.price);
    } catch (err) {
      throw new DomainError('INVALID_INPUT', `Invalid price on dish ${d.id}`, { cause: err });
    }

    if (!Number.isInteger(d.prep_minutes) || d.prep_minutes < 1) {
      throw new DomainError('INVALID_INPUT', `Invalid prep_minutes on dish ${d.id}`);
    }
    if (!Number.isFinite(d.rating) || d.rating < 0 || d.rating > 5) {
      throw new DomainError('INVALID_INPUT', `Invalid rating on dish ${d.id}`);
    }

    dishIds.add(d.id);
    dishCountsByRestaurant.set(d.restaurant_id, (dishCountsByRestaurant.get(d.restaurant_id) ?? 0) + 1);
    normalizedDishes.push({
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      vegType: d.veg_type as VegType,
      jainFriendly: d.jain_friendly,
      spiceLevel: d.spice_level,
      allergens: dedupedAllergens,
      unitPricePaise,
      prepMinutes: d.prep_minutes,
      rating: d.rating,
      active: true
    });
  }

  for (const [restId, count] of dishCountsByRestaurant.entries()) {
    if (count !== EXPECTED_DISHES_PER_RESTAURANT) {
      throw new DomainError(
        'INVALID_INPUT',
        `Restaurant ${restId} expected ${EXPECTED_DISHES_PER_RESTAURANT} dishes, got ${count}`
      );
    }
  }

  if (zeroSpiceCount !== EXPECTED_ZERO_SPICE_COUNT) {
    throw new DomainError(
      'INVALID_INPUT',
      `Expected ${EXPECTED_ZERO_SPICE_COUNT} zero-spice dishes, got ${zeroSpiceCount}`
    );
  }

  normalizedRestaurants.sort((a, b) => a.id.localeCompare(b.id));
  normalizedDishes.sort((a, b) => a.id.localeCompare(b.id));

  const restaurantsFingerprint = sha256Hex(JSON.stringify(normalizedRestaurants));
  const dishesFingerprint = sha256Hex(JSON.stringify(normalizedDishes));
  const combinedFingerprint = sha256Hex(`${restaurantsFingerprint}:${dishesFingerprint}`);

  return {
    sourceRevision: input.sourceRevision,
    restaurants: normalizedRestaurants,
    dishes: normalizedDishes,
    zeroSpiceCount,
    restaurantsFingerprint,
    dishesFingerprint,
    combinedFingerprint
  };
}

export function restaurantFactsEqual(
  existing: RestaurantRecord,
  incoming: Omit<RestaurantRecord, 'rev'>
): boolean {
  return (
    existing.name === incoming.name &&
    existing.city === incoming.city &&
    existing.cuisine === incoming.cuisine &&
    existing.description === incoming.description &&
    existing.lat === incoming.lat &&
    existing.lng === incoming.lng &&
    existing.rating === incoming.rating &&
    existing.openHours === incoming.openHours &&
    existing.isOpen === incoming.isOpen &&
    existing.priceBand === incoming.priceBand &&
    existing.active === incoming.active
  );
}

export function dishFactsEqual(
  existing: DishRecord,
  incoming: Omit<DishRecord, 'rev'>
): boolean {
  if (existing.allergens.length !== incoming.allergens.length) {
    return false;
  }
  for (let i = 0; i < existing.allergens.length; i += 1) {
    if (existing.allergens[i] !== incoming.allergens[i]) {
      return false;
    }
  }
  return (
    existing.restaurantId === incoming.restaurantId &&
    existing.name === incoming.name &&
    existing.vegType === incoming.vegType &&
    existing.jainFriendly === incoming.jainFriendly &&
    existing.spiceLevel === incoming.spiceLevel &&
    existing.unitPricePaise === incoming.unitPricePaise &&
    existing.prepMinutes === incoming.prepMinutes &&
    existing.rating === incoming.rating &&
    existing.active === incoming.active
  );
}
