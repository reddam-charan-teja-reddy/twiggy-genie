import {
  paiseToRupees,
  rupeesToPaise,
  TaskSchema,
  type Cart,
  type Line,
  type Restaurant,
  type Task,
  type Totals
} from '../../contracts/src/index.js';
import {
  DomainError,
  type Diet,
  type DishRecord,
  type DomainErrorCode,
  type ProfileRecord,
  type RestaurantRecord
} from '../../core/src/index.js';
import {
  computeProfileTravelMinutes,
  isDishEligibleForPolicy,
  normalizeAllergens,
  resolveEffectivePolicy,
  type EffectivePolicy
} from '../../catalogue/src/policy.js';

export const MAX_DISH_QUANTITY = 100;
export const MAX_CART_UNITS = 250;

const DIET_STRICTNESS: Record<Diet, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3
};

export interface CartSnapshotLineInput {
  readonly dish: DishRecord;
  readonly quantity: number;
}

export interface EvaluateCartSnapshotInput {
  readonly profile: ProfileRecord;
  readonly task: Task;
  readonly restaurant: RestaurantRecord | null;
  readonly lines: ReadonlyArray<CartSnapshotLineInput>;
  readonly feesPaise?: number;
  readonly includeDefaultBudgetWarning?: boolean;
}

export interface CartViolation {
  readonly code: DomainErrorCode;
  readonly message: string;
}

export interface EvaluatedCartSnapshot {
  readonly policy: EffectivePolicy;
  readonly restaurant: Restaurant | null;
  readonly lines: Line[];
  readonly totals: Totals;
  readonly subtotalPaise: number;
  readonly feesPaise: number;
  readonly totalPaise: number;
  readonly totalUnits: number;
  readonly etaMinutes: number | null;
  readonly exceedsDefaultBudget: boolean;
  readonly hardViolations: CartViolation[];
  readonly violations: string[];
  readonly task: Task;
}

export function toWireRestaurant(record: RestaurantRecord): Restaurant {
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

export function canonicalizeTask(task?: Task): Task {
  if (!task) {
    return {};
  }
  const out: Task = {};

  if (task.exclude_allergens !== undefined) {
    const normalized = normalizeAllergens(task.exclude_allergens);
    if (normalized.length > 0) {
      out.exclude_allergens = normalized;
    }
  }
  if (task.diet !== undefined) {
    out.diet = task.diet;
  }
  if (task.max_total !== undefined) {
    out.max_total = paiseToRupees(rupeesToPaise(task.max_total));
    if (task.exclusive === true) {
      out.exclusive = true;
    }
  } else if (task.exclusive !== undefined) {
    throw new DomainError('INVALID_INPUT', 'exclusive requires max_total.');
  }
  if (task.max_eta !== undefined) {
    out.max_eta = task.max_eta;
  }
  if (task.min_spice !== undefined) {
    out.min_spice = task.min_spice;
  }
  if (task.max_spice !== undefined) {
    out.max_spice = task.max_spice;
  }
  if (
    out.min_spice !== undefined &&
    out.max_spice !== undefined &&
    out.min_spice > out.max_spice
  ) {
    throw new DomainError('INVALID_INPUT', 'min_spice cannot exceed max_spice.');
  }
  if (task.cuisine !== undefined) {
    const trimmed = task.cuisine.trim();
    if (trimmed.length === 0) {
      throw new DomainError('INVALID_INPUT', 'cuisine cannot be blank.');
    }
    out.cuisine = trimmed;
  }

  return out;
}

export function parseStoredTask(constraints: Record<string, unknown>): Task {
  const parsed = TaskSchema.safeParse(constraints);
  if (!parsed.success) {
    throw new DomainError('TEMPORARY_FAILURE', 'Stored cart constraints are malformed.');
  }
  return canonicalizeTask(parsed.data);
}

export function tasksEqual(a: Task, b: Task): boolean {
  const normA = canonicalizeTask(a);
  const normB = canonicalizeTask(b);

  const allergensA = normA.exclude_allergens ?? [];
  const allergensB = normB.exclude_allergens ?? [];
  if (allergensA.length !== allergensB.length) {
    return false;
  }
  for (let i = 0; i < allergensA.length; i += 1) {
    if (allergensA[i] !== allergensB[i]) {
      return false;
    }
  }

  return (
    normA.diet === normB.diet &&
    normA.max_total === normB.max_total &&
    (normA.exclusive ?? false) === (normB.exclusive ?? false) &&
    normA.max_eta === normB.max_eta &&
    normA.min_spice === normB.min_spice &&
    normA.max_spice === normB.max_spice &&
    (normA.cuisine?.toLowerCase() ?? undefined) === (normB.cuisine?.toLowerCase() ?? undefined)
  );
}

/**
 * Merges incoming CONSTRAINTS task onto existing cart constraints and profile diet.
 * Tightens diet by intersection, unions allergen exclusions, and rejects diet weakening.
 */
export function mergeTaskConstraints(
  profile: Pick<ProfileRecord, 'diet'>,
  existingTask: Task,
  incomingTask: Task
): Task {
  if (!profile.diet) {
    throw new DomainError('PROFILE_REQUIRED', 'Profile diet is required.');
  }

  const base = canonicalizeTask(existingTask);
  const incoming = canonicalizeTask(incomingTask);
  const merged: Task = {};

  const mergedAllergens = [
    ...new Set([...(base.exclude_allergens ?? []), ...(incoming.exclude_allergens ?? [])])
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (mergedAllergens.length > 0) {
    merged.exclude_allergens = mergedAllergens;
  }

  const profileStrictness = DIET_STRICTNESS[profile.diet];
  const existingTaskStrictness = base.diet ? DIET_STRICTNESS[base.diet] : 0;
  const activeStrictness = Math.max(profileStrictness, existingTaskStrictness);

  if (incoming.diet !== undefined) {
    const incomingStrictness = DIET_STRICTNESS[incoming.diet];
    if (incomingStrictness < activeStrictness) {
      throw new DomainError(
        'INVALID_INPUT',
        `Cannot weaken dietary restriction to "${incoming.diet}".`
      );
    }
    merged.diet = incoming.diet;
  } else if (base.diet !== undefined) {
    merged.diet = base.diet;
  }

  if (incomingTask.max_total !== undefined) {
    merged.max_total = incoming.max_total;
    if (incoming.exclusive === true) {
      merged.exclusive = true;
    }
  } else if (base.max_total !== undefined) {
    merged.max_total = base.max_total;
    if (base.exclusive === true) {
      merged.exclusive = true;
    }
  }

  if (incoming.max_eta !== undefined) {
    merged.max_eta = incoming.max_eta;
  } else if (base.max_eta !== undefined) {
    merged.max_eta = base.max_eta;
  }

  if (incoming.min_spice !== undefined) {
    merged.min_spice = incoming.min_spice;
  } else if (base.min_spice !== undefined) {
    merged.min_spice = base.min_spice;
  }

  if (incoming.max_spice !== undefined) {
    merged.max_spice = incoming.max_spice;
  } else if (base.max_spice !== undefined) {
    merged.max_spice = base.max_spice;
  }

  if (
    merged.min_spice !== undefined &&
    merged.max_spice !== undefined &&
    merged.min_spice > merged.max_spice
  ) {
    throw new DomainError('INVALID_INPUT', 'min_spice cannot exceed max_spice.');
  }

  if (incoming.cuisine !== undefined) {
    merged.cuisine = incoming.cuisine;
  } else if (base.cuisine !== undefined) {
    merged.cuisine = base.cuisine;
  }

  return merged;
}

/**
 * Pure snapshot evaluator computing effective policy, integer paise totals,
 * travel+prep ETA, and deterministic hard/soft violations for CART and CHECK.
 */
export function evaluateCartSnapshot(input: EvaluateCartSnapshotInput): EvaluatedCartSnapshot {
  const canonicalTask = canonicalizeTask(input.task);
  const policy = resolveEffectivePolicy(input.profile, canonicalTask);
  const feesPaise = input.feesPaise ?? 0;
  if (!Number.isSafeInteger(feesPaise) || feesPaise < 0) {
    throw new DomainError('INVALID_INPUT', 'Invalid fees amount.');
  }

  const sortedLines = [...input.lines].sort((a, b) => a.dish.id.localeCompare(b.dish.id));
  const hardViolations: CartViolation[] = [];

  if (input.restaurant !== null) {
    if (!input.restaurant.active) {
      hardViolations.push({
        code: 'CLOSED',
        message: `Restaurant "${input.restaurant.name}" is unavailable.`
      });
    } else if (!input.restaurant.isOpen) {
      hardViolations.push({
        code: 'CLOSED',
        message: `Restaurant "${input.restaurant.name}" is currently closed.`
      });
    }
    if (input.profile.city !== null && input.restaurant.city !== input.profile.city) {
      hardViolations.push({
        code: 'INVALID_INPUT',
        message: `Restaurant "${input.restaurant.name}" in ${input.restaurant.city} does not match profile city ${input.profile.city}.`
      });
    }
    if (
      canonicalTask.cuisine !== undefined &&
      input.restaurant.cuisine.trim().toLowerCase() !== canonicalTask.cuisine.trim().toLowerCase()
    ) {
      hardViolations.push({
        code: 'INVALID_INPUT',
        message: `Restaurant cuisine "${input.restaurant.cuisine}" does not match required cuisine "${canonicalTask.cuisine}".`
      });
    }
  }

  let subtotalPaise = 0;
  let totalUnits = 0;
  let maxPrepMinutes = 0;
  const wireLines: Line[] = [];

  for (const entry of sortedLines) {
    const { dish, quantity } = entry;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_DISH_QUANTITY) {
      hardViolations.push({
        code: 'INVALID_INPUT',
        message: `Quantity for "${dish.name}" must be between 1 and ${MAX_DISH_QUANTITY}.`
      });
    }
    const lineTotalPaise = dish.unitPricePaise * quantity;
    if (!Number.isSafeInteger(lineTotalPaise) || lineTotalPaise < 0) {
      throw new DomainError('INVALID_INPUT', 'Line total exceeds safe integer bounds.');
    }

    subtotalPaise += lineTotalPaise;
    totalUnits += quantity;
    if (dish.prepMinutes > maxPrepMinutes) {
      maxPrepMinutes = dish.prepMinutes;
    }

    if (!dish.active) {
      hardViolations.push({
        code: 'INVALID_INPUT',
        message: `Dish "${dish.name}" is no longer available.`
      });
    } else if (input.restaurant !== null && dish.restaurantId !== input.restaurant.id) {
      hardViolations.push({
        code: 'INVALID_INPUT',
        message: `Dish "${dish.name}" does not belong to restaurant "${input.restaurant.name}".`
      });
    }

    const eligibility = isDishEligibleForPolicy(dish, policy);
    if (!eligibility.ok) {
      hardViolations.push({
        code: eligibility.code,
        message: `${dish.name}: ${eligibility.reason}`
      });
    }

    if (canonicalTask.min_spice !== undefined && dish.spiceLevel < canonicalTask.min_spice) {
      hardViolations.push({
        code: 'INVALID_INPUT',
        message: `${dish.name} spice level ${dish.spiceLevel} is below min_spice ${canonicalTask.min_spice}.`
      });
    }
    if (canonicalTask.max_spice !== undefined && dish.spiceLevel > canonicalTask.max_spice) {
      hardViolations.push({
        code: 'INVALID_INPUT',
        message: `${dish.name} spice level ${dish.spiceLevel} exceeds max_spice ${canonicalTask.max_spice}.`
      });
    }

    wireLines.push({
      dish_id: dish.id,
      name: dish.name,
      veg_type: dish.vegType,
      jain_friendly: dish.jainFriendly,
      allergens: [...dish.allergens],
      quantity,
      unit_price: paiseToRupees(dish.unitPricePaise),
      line_total: paiseToRupees(lineTotalPaise)
    });
  }

  if (totalUnits > MAX_CART_UNITS) {
    hardViolations.push({
      code: 'INVALID_INPUT',
      message: `Total cart quantity cannot exceed ${MAX_CART_UNITS} units.`
    });
  }

  const totalPaise = subtotalPaise + feesPaise;
  if (!Number.isSafeInteger(totalPaise) || totalPaise < 0) {
    throw new DomainError('INVALID_INPUT', 'Cart total exceeds safe integer bounds.');
  }

  let etaMinutes: number | null = null;
  if (input.restaurant !== null && sortedLines.length > 0) {
    const travelMinutes = computeProfileTravelMinutes(
      input.profile,
      input.restaurant.lat,
      input.restaurant.lng
    );
    etaMinutes = travelMinutes === null ? null : maxPrepMinutes + travelMinutes;
  }

  if (sortedLines.length > 0 && canonicalTask.max_eta !== undefined) {
    if (etaMinutes === null) {
      hardViolations.push({
        code: 'DESTINATION_REQUIRED',
        message: 'Delivery destination is required to verify max_eta.'
      });
    } else if (etaMinutes > canonicalTask.max_eta) {
      hardViolations.push({
        code: 'ETA_LIMIT',
        message: `Estimated delivery time ${etaMinutes} min exceeds max_eta ${canonicalTask.max_eta} min.`
      });
    }
  }

  const exceedsDefaultBudget =
    canonicalTask.max_total === undefined &&
    input.profile.defaultBudgetPaise !== null &&
    totalPaise > input.profile.defaultBudgetPaise;

  if (sortedLines.length > 0 && canonicalTask.max_total !== undefined) {
    const maxTotalPaise = rupeesToPaise(canonicalTask.max_total);
    if (canonicalTask.exclusive) {
      if (totalPaise >= maxTotalPaise) {
        hardViolations.push({
          code: 'BUDGET_LIMIT',
          message: `Cart total ₹${paiseToRupees(totalPaise)} must be strictly below ₹${canonicalTask.max_total}.`
        });
      }
    } else if (totalPaise > maxTotalPaise) {
      hardViolations.push({
        code: 'BUDGET_LIMIT',
        message: `Cart total ₹${paiseToRupees(totalPaise)} exceeds max_total ₹${canonicalTask.max_total}.`
      });
    }
  }

  const violations = hardViolations.map((v) => v.message);
  if (
    input.includeDefaultBudgetWarning &&
    exceedsDefaultBudget &&
    input.profile.defaultBudgetPaise !== null
  ) {
    violations.push(
      `Cart total ₹${paiseToRupees(totalPaise)} exceeds saved default budget ₹${paiseToRupees(input.profile.defaultBudgetPaise)}.`
    );
  }

  return {
    policy,
    restaurant: input.restaurant ? toWireRestaurant(input.restaurant) : null,
    lines: wireLines,
    totals: {
      subtotal: paiseToRupees(subtotalPaise),
      fees: paiseToRupees(feesPaise),
      total: paiseToRupees(totalPaise),
      currency: 'INR'
    },
    subtotalPaise,
    feesPaise,
    totalPaise,
    totalUnits,
    etaMinutes,
    exceedsDefaultBudget,
    hardViolations,
    violations,
    task: canonicalTask
  };
}

export function buildVirtualEmptyCart(): Cart {
  return {
    ref: null,
    restaurant: null,
    lines: [],
    totals: { subtotal: 0, fees: 0, total: 0, currency: 'INR' },
    task: {},
    eta_minutes: null,
    review_required: false,
    violations: []
  };
}

export function buildWireCart(
  cart: { id: string; rev: number; validationState: 'CURRENT' | 'REVIEW' },
  evaluated: EvaluatedCartSnapshot
): Cart {
  return {
    ref: { cart_id: cart.id, cart_rev: cart.rev },
    restaurant: evaluated.restaurant,
    lines: evaluated.lines,
    totals: evaluated.totals,
    task: evaluated.task,
    eta_minutes: evaluated.etaMinutes,
    review_required: cart.validationState === 'REVIEW' || evaluated.hardViolations.length > 0,
    violations: evaluated.violations
  };
}
