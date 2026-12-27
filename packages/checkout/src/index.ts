import {
  paiseToRupees,
  PlaceSchema,
  PreviewSchema,
  QuoteSchema,
  rupeesToPaise,
  TaskSchema,
  type CanonicalAllergen,
  type Cart,
  type Decision,
  type Destination,
  type Line,
  type Order,
  type Place,
  type PreviewInput,
  type Quote,
  type Restaurant,
  type Task
} from '../../contracts/src/index.js';
import {
  DomainError,
  sha256Hex,
  type Actor,
  type AppConfig,
  type ApprovalRecord,
  type CartLineRecord,
  type CartRecord,
  type CheckoutPort,
  type Clock,
  type ConversationRecord,
  type DatabaseStore,
  type DishRecord,
  type IdGenerator,
  type PreviewRecord,
  type PreviewStage,
  type ProfileRecord,
  type PurchaseLineRecord,
  type PurchaseRecord,
  type QuestionRecord,
  type RestaurantRecord,
  type TransactionContext,
  type TurnRecord,
  type VegType
} from '../../core/src/index.js';
import {
  computeProfileTravelMinutes,
  isDishEligibleForPolicy,
  normalizeAllergens,
  resolveEffectivePolicy,
  type EffectivePolicy
} from '../../catalogue/src/policy.js';

const DEFAULT_PREVIEW_TTL_MINUTES = 5;
const DEFAULT_HIGH_VALUE_THRESHOLD_PAISE = 200_000;
const DEFAULT_RECEIPT_TTL_HOURS = 48;
const DEFAULT_POLICY_REV = 'v1';
const DEFAULT_SIMULATOR_DELAYS_MS = {
  PLACED: 15_000,
  ACCEPTED: 30_000,
  PREPARING: 45_000,
  OUT_FOR_DELIVERY: 30_000
} as const;

export interface CheckoutServiceConfig {
  PREVIEW_TTL_MINUTES: number;
  HIGH_VALUE_THRESHOLD_PAISE: number;
  RECEIPT_TTL_HOURS: number;
  POLICY_REV: string;
  SIMULATOR_DELAYS_MS: {
    PLACED: number;
    ACCEPTED: number;
    PREPARING: number;
    OUT_FOR_DELIVERY: number;
  };
}

export interface CheckoutServiceDeps {
  db: DatabaseStore;
  clock: Clock;
  ids: IdGenerator;
  config?: Partial<AppConfig> & { POLICY_REV?: string };
}

export interface PlaceOrderContext {
  conversationId?: string;
  turnId?: string;
  questionId?: string;
  headerIdempotencyKey?: string;
}

interface CanonicalTask {
  excludeAllergens: CanonicalAllergen[];
  diet: Task['diet'] | null;
  maxTotalPaise: number | null;
  exclusive: boolean;
  maxEta: number | null;
  minSpice: number | null;
  maxSpice: number | null;
  cuisine: string | null;
}

interface SnapshotLine {
  dishId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: CanonicalAllergen[];
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
  spiceLevel: number;
  prepMinutes: number;
  dishRev: number;
}

interface PreviewSnapshot {
  version: 1;
  address: Destination;
  restaurantName: string;
  restaurantCity: Restaurant['city'];
  restaurantCuisine: string;
  highRequired: boolean;
  effectivePolicy: {
    allowedVegTypes: VegType[];
    requireJain: boolean;
    excludeAllergens: CanonicalAllergen[];
  };
  task: Task;
  lines: SnapshotLine[];
}

function formatZodIssues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): string {
  return issues
    .map((issue) => {
      const pathStr = issue.path.map(String).join('.');
      return pathStr ? `${pathStr}: ${issue.message}` : issue.message;
    })
    .join('; ');
}

function assertCheckoutOrigin(actor: Actor): 'GENIE' | 'EXTERNAL' {
  if (actor.channel === 'GENIE' || actor.channel === 'EXTERNAL') {
    return actor.channel;
  }
  throw new DomainError(
    'FORBIDDEN_ORIGIN',
    `Channel "${actor.channel}" is not permitted to perform checkout operations.`
  );
}

function extractStoredTask(constraints: Record<string, unknown>): Task {
  const unresolved = constraints['unresolvedTerms'] ?? constraints['unresolved_terms'];
  if (Array.isArray(unresolved) && unresolved.length > 0) {
    throw new DomainError(
      'UNSUPPORTED_ALLERGY',
      `Unresolved dietary or allergy terms on cart: ${unresolved.map(String).join(', ')}`
    );
  }

  const candidateRaw =
    'task' in constraints &&
    constraints['task'] !== null &&
    typeof constraints['task'] === 'object' &&
    !Array.isArray(constraints['task'])
      ? (constraints['task'] as Record<string, unknown>)
      : constraints;

  const picked: Record<string, unknown> = {};
  for (const key of [
    'exclude_allergens',
    'diet',
    'max_total',
    'exclusive',
    'max_eta',
    'min_spice',
    'max_spice',
    'cuisine'
  ]) {
    if (candidateRaw[key] !== undefined) {
      picked[key] = candidateRaw[key];
    }
  }

  const parsed = TaskSchema.safeParse(picked);
  if (!parsed.success) {
    throw new DomainError(
      'INVALID_INPUT',
      `Invalid stored cart task constraints: ${formatZodIssues(parsed.error.issues)}`
    );
  }
  return parsed.data;
}

function canonicalizeTask(task: Task): CanonicalTask {
  const excludeAllergens =
    task.exclude_allergens !== undefined && task.exclude_allergens.length > 0
      ? normalizeAllergens(task.exclude_allergens)
      : [];
  const maxTotalPaise = task.max_total !== undefined ? rupeesToPaise(task.max_total) : null;
  const exclusive = maxTotalPaise !== null ? (task.exclusive ?? false) : false;
  const cuisine =
    task.cuisine !== undefined && task.cuisine.trim().length > 0
      ? task.cuisine.trim().toLowerCase()
      : null;

  if (
    task.min_spice !== undefined &&
    task.max_spice !== undefined &&
    task.min_spice > task.max_spice
  ) {
    throw new DomainError('INVALID_INPUT', 'Task min_spice cannot exceed max_spice.', {
      httpStatus: 422
    });
  }

  return {
    excludeAllergens,
    diet: task.diet ?? null,
    maxTotalPaise,
    exclusive,
    maxEta: task.max_eta ?? null,
    minSpice: task.min_spice ?? null,
    maxSpice: task.max_spice ?? null,
    cuisine
  };
}

function canonicalTasksEqual(a: CanonicalTask, b: CanonicalTask): boolean {
  if (a.diet !== b.diet) return false;
  if (a.maxTotalPaise !== b.maxTotalPaise) return false;
  if (a.exclusive !== b.exclusive) return false;
  if (a.maxEta !== b.maxEta) return false;
  if (a.minSpice !== b.minSpice) return false;
  if (a.maxSpice !== b.maxSpice) return false;
  if (a.cuisine !== b.cuisine) return false;
  if (a.excludeAllergens.length !== b.excludeAllergens.length) return false;
  for (let i = 0; i < a.excludeAllergens.length; i += 1) {
    if (a.excludeAllergens[i] !== b.excludeAllergens[i]) return false;
  }
  return true;
}

function toCleanWireTask(task: Task, canonical: CanonicalTask): Task {
  const out: Task = {};
  if (canonical.excludeAllergens.length > 0) {
    out.exclude_allergens = [...canonical.excludeAllergens];
  }
  if (canonical.diet !== null) {
    out.diet = canonical.diet;
  }
  if (task.max_total !== undefined) {
    out.max_total = task.max_total;
    if (task.exclusive !== undefined) {
      out.exclusive = task.exclusive;
    }
  }
  if (canonical.maxEta !== null) {
    out.max_eta = canonical.maxEta;
  }
  if (canonical.minSpice !== null) {
    out.min_spice = canonical.minSpice;
  }
  if (canonical.maxSpice !== null) {
    out.max_spice = canonical.maxSpice;
  }
  if (task.cuisine !== undefined && task.cuisine.trim().length > 0) {
    out.cuisine = task.cuisine.trim();
  }
  return out;
}

function toDestination(profile: ProfileRecord): Destination {
  if (
    profile.locationKind === 'UNSET' ||
    profile.lat === null ||
    profile.lng === null ||
    !profile.addressLabel
  ) {
    throw new DomainError(
      'DESTINATION_REQUIRED',
      'Delivery destination must be configured before checkout.'
    );
  }
  return {
    label: profile.addressLabel,
    lat: profile.lat,
    lng: profile.lng,
    simulated: profile.locationKind === 'SIMULATED'
  };
}

function toWireRestaurant(record: RestaurantRecord): Restaurant {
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

function computeChallengeDigest(
  preview: Pick<PreviewRecord, 'owner' | 'origin' | 'id' | 'total' | 'expiresAt'>,
  step: 'NORMAL' | 'HIGH',
  rawChallenge: string
): string {
  return sha256Hex(
    JSON.stringify({
      v: 1,
      owner: preview.owner,
      origin: preview.origin,
      previewId: preview.id,
      total: preview.total,
      step,
      expiresAt: preview.expiresAt,
      challenge: rawChallenge
    })
  );
}

function buildOrderFromPurchase(
  purchase: PurchaseRecord,
  purchaseLines: PurchaseLineRecord[]
): Order {
  const rawAddress = purchase.addressSnapshot;
  const address: Destination = {
    label: String(rawAddress['label'] ?? ''),
    lat: Number(rawAddress['lat'] ?? 0),
    lng: Number(rawAddress['lng'] ?? 0),
    simulated: Boolean(rawAddress['simulated'])
  };

  const lines: Line[] = purchaseLines.map((pl) => {
    const facts = pl.foodFacts;
    const vegType = (facts['veg_type'] as VegType | undefined) ?? 'veg';
    const jainFriendly = Boolean(facts['jain_friendly']);
    const allergens = Array.isArray(facts['allergens'])
      ? (facts['allergens'] as string[])
      : [];
    return {
      dish_id: pl.sourceDishId,
      name: pl.name,
      veg_type: vegType,
      jain_friendly: jainFriendly,
      allergens: [...allergens],
      quantity: pl.quantity,
      unit_price: paiseToRupees(pl.unitPrice),
      line_total: paiseToRupees(pl.lineTotal)
    };
  });

  return {
    order_id: purchase.id,
    restaurant_id: purchase.restaurantId,
    restaurant_name: purchase.restaurantName,
    lines,
    totals: {
      subtotal: paiseToRupees(purchase.subtotal),
      fees: paiseToRupees(purchase.fees),
      total: paiseToRupees(purchase.total),
      currency: 'INR'
    },
    address,
    eta_minutes: purchase.etaMinutes,
    placed_at: purchase.placedAt,
    status: purchase.state,
    seq: purchase.seq
  };
}

interface AssessedCart {
  profile: ProfileRecord;
  destination: Destination;
  restaurant: RestaurantRecord;
  storedTask: Task;
  canonicalTask: CanonicalTask;
  cleanTask: Task;
  policy: EffectivePolicy;
  dishesById: Map<string, DishRecord>;
  snapshotLines: SnapshotLine[];
  wireLines: Line[];
  subtotalPaise: number;
  feesPaise: number;
  totalPaise: number;
  etaMinutes: number;
}

async function assessCartForCheckout(
  tx: TransactionContext,
  profile: ProfileRecord,
  cart: CartRecord,
  cartLines: CartLineRecord[]
): Promise<AssessedCart> {
  if (!profile.onboarded || !profile.diet || !profile.city) {
    throw new DomainError('PROFILE_REQUIRED', 'Complete profile onboarding before checkout.');
  }

  const destination = toDestination(profile);
  if (!cart.restaurantId || cartLines.length === 0) {
    throw new DomainError('EMPTY_CART', 'Cart is empty.');
  }

  const storedTask = extractStoredTask(cart.constraints);
  const canonicalTask = canonicalizeTask(storedTask);
  const cleanTask = toCleanWireTask(storedTask, canonicalTask);
  const policy = resolveEffectivePolicy(profile, storedTask);

  const restaurant = await tx.getRestaurantById(cart.restaurantId);
  if (!restaurant) {
    throw new DomainError('NOT_FOUND', `Restaurant "${cart.restaurantId}" was not found.`);
  }
  if (!restaurant.active || !restaurant.isOpen) {
    throw new DomainError('CLOSED', `Restaurant "${restaurant.name}" is currently closed.`);
  }
  if (restaurant.city !== profile.city) {
    throw new DomainError(
      'INVALID_INPUT',
      `Restaurant city "${restaurant.city}" does not match profile city "${profile.city}".`,
      { httpStatus: 422 }
    );
  }
  if (
    canonicalTask.cuisine !== null &&
    restaurant.cuisine.trim().toLowerCase() !== canonicalTask.cuisine
  ) {
    throw new DomainError(
      'INVALID_INPUT',
      `Restaurant cuisine "${restaurant.cuisine}" does not match active task constraint.`,
      { httpStatus: 422 }
    );
  }

  const travelMinutes = computeProfileTravelMinutes(profile, restaurant.lat, restaurant.lng);
  if (travelMinutes === null) {
    throw new DomainError(
      'DESTINATION_REQUIRED',
      'Delivery destination must be configured before checkout.'
    );
  }

  const dishesById = new Map<string, DishRecord>();
  const snapshotLines: SnapshotLine[] = [];
  const wireLines: Line[] = [];
  let subtotalPaise = 0;
  let maxPrepMinutes = 0;
  let totalQuantity = 0;

  for (const line of cartLines) {
    const dish = await tx.getDishById(line.dishId);
    if (!dish || !dish.active || dish.restaurantId !== cart.restaurantId) {
      throw new DomainError('STALE_CART', `Dish "${line.dishId}" is no longer available.`);
    }

    const eligibility = isDishEligibleForPolicy(dish, policy);
    if (!eligibility.ok) {
      throw new DomainError(eligibility.code, eligibility.reason);
    }

    if (canonicalTask.minSpice !== null && dish.spiceLevel < canonicalTask.minSpice) {
      throw new DomainError(
        'INVALID_INPUT',
        `Dish "${dish.name}" spice level (${dish.spiceLevel}) is below minimum (${canonicalTask.minSpice}).`,
        { httpStatus: 422 }
      );
    }
    if (canonicalTask.maxSpice !== null && dish.spiceLevel > canonicalTask.maxSpice) {
      throw new DomainError(
        'INVALID_INPUT',
        `Dish "${dish.name}" spice level (${dish.spiceLevel}) exceeds maximum (${canonicalTask.maxSpice}).`,
        { httpStatus: 422 }
      );
    }

    totalQuantity += line.quantity;
    if (totalQuantity > 250) {
      throw new DomainError('INVALID_INPUT', 'Total cart quantity exceeds 250 units.', {
        httpStatus: 422
      });
    }

    const lineTotalPaise = dish.unitPricePaise * line.quantity;
    subtotalPaise += lineTotalPaise;
    if (dish.prepMinutes > maxPrepMinutes) {
      maxPrepMinutes = dish.prepMinutes;
    }

    dishesById.set(dish.id, dish);
    snapshotLines.push({
      dishId: dish.id,
      name: dish.name,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      allergens: [...dish.allergens],
      quantity: line.quantity,
      unitPricePaise: dish.unitPricePaise,
      lineTotalPaise,
      spiceLevel: dish.spiceLevel,
      prepMinutes: dish.prepMinutes,
      dishRev: dish.rev
    });
    wireLines.push({
      dish_id: dish.id,
      name: dish.name,
      veg_type: dish.vegType,
      jain_friendly: dish.jainFriendly,
      allergens: [...dish.allergens],
      quantity: line.quantity,
      unit_price: paiseToRupees(dish.unitPricePaise),
      line_total: paiseToRupees(lineTotalPaise)
    });
  }

  const feesPaise = 0;
  const totalPaise = subtotalPaise + feesPaise;
  const etaMinutes = maxPrepMinutes + travelMinutes;

  if (canonicalTask.maxTotalPaise !== null) {
    if (canonicalTask.exclusive) {
      if (totalPaise >= canonicalTask.maxTotalPaise) {
        throw new DomainError(
          'BUDGET_LIMIT',
          `Order total exceeds strict task budget limit.`
        );
      }
    } else if (totalPaise > canonicalTask.maxTotalPaise) {
      throw new DomainError('BUDGET_LIMIT', `Order total exceeds task budget limit.`);
    }
  }

  if (canonicalTask.maxEta !== null && etaMinutes > canonicalTask.maxEta) {
    throw new DomainError(
      'ETA_LIMIT',
      `Estimated delivery time (${etaMinutes}m) exceeds task limit (${canonicalTask.maxEta}m).`
    );
  }

  return {
    profile,
    destination,
    restaurant,
    storedTask,
    canonicalTask,
    cleanTask,
    policy,
    dishesById,
    snapshotLines,
    wireLines,
    subtotalPaise,
    feesPaise,
    totalPaise,
    etaMinutes
  };
}

/**
 * Creates the CheckoutPort service governing preview_order and place_order.
 */
export function createCheckoutService(deps: CheckoutServiceDeps): CheckoutPort {
  const { db, clock, ids } = deps;
  const cfg: CheckoutServiceConfig = {
    PREVIEW_TTL_MINUTES: deps.config?.PREVIEW_TTL_MINUTES ?? DEFAULT_PREVIEW_TTL_MINUTES,
    HIGH_VALUE_THRESHOLD_PAISE:
      deps.config?.HIGH_VALUE_THRESHOLD_PAISE ?? DEFAULT_HIGH_VALUE_THRESHOLD_PAISE,
    RECEIPT_TTL_HOURS: deps.config?.RECEIPT_TTL_HOURS ?? DEFAULT_RECEIPT_TTL_HOURS,
    POLICY_REV: deps.config?.POLICY_REV ?? DEFAULT_POLICY_REV,
    SIMULATOR_DELAYS_MS: deps.config?.SIMULATOR_DELAYS_MS ?? DEFAULT_SIMULATOR_DELAYS_MS
  };

  const previewTtlMs = cfg.PREVIEW_TTL_MINUTES * 60_000;
  const receiptTtlMs = cfg.RECEIPT_TTL_HOURS * 3_600_000;

  return {
    async previewOrder(actor: Actor, rawInput: PreviewInput): Promise<Quote> {
      const origin = assertCheckoutOrigin(actor);
      if (origin === 'GENIE' && !actor.conversationId) {
        throw new DomainError(
          'FORBIDDEN_ORIGIN',
          'GENIE preview requires a bound conversationId.'
        );
      }

      const parsed = PreviewSchema.safeParse(rawInput);
      if (!parsed.success) {
        throw new DomainError('INVALID_INPUT', formatZodIssues(parsed.error.issues));
      }
      const input = parsed.data;

      const requestedTaskCanonical =
        input.task !== undefined ? canonicalizeTask(input.task) : null;

      return db.withTransaction([`owner:${actor.owner}`], async (tx) => {
        const account = await tx.getAccountById(actor.owner);
        if (!account || account.state !== 'ACTIVE') {
          throw new DomainError('UNAUTHENTICATED', 'Account inactive or missing.');
        }

        const profile = await tx.getProfileByOwner(actor.owner);
        if (!profile || !profile.onboarded || !profile.diet || !profile.city) {
          throw new DomainError('PROFILE_REQUIRED', 'Profile onboarding required.');
        }

        toDestination(profile);

        let cart = await tx.getActiveCartByOwner(actor.owner);
        if (!cart) {
          if (input.expected !== undefined) {
            const staleCandidate = await tx.getCartById(actor.owner, input.expected.cart_id);
            if (staleCandidate) {
              throw new DomainError('STALE_CART', 'Cart is no longer active.');
            }
          }
          throw new DomainError('EMPTY_CART', 'Cart is empty.');
        }

        if (
          input.expected !== undefined &&
          (cart.id !== input.expected.cart_id || cart.rev !== input.expected.cart_rev)
        ) {
          throw new DomainError('STALE_CART', 'Cart revision or ID does not match expected ref.');
        }

        const cartLines = await tx.listCartLines(cart.id);
        if (!cart.restaurantId || cartLines.length === 0) {
          throw new DomainError('EMPTY_CART', 'Cart is empty.');
        }

        const storedTask = extractStoredTask(cart.constraints);
        const storedTaskCanonical = canonicalizeTask(storedTask);
        if (
          requestedTaskCanonical !== null &&
          !canonicalTasksEqual(requestedTaskCanonical, storedTaskCanonical)
        ) {
          throw new DomainError(
            'TASK_UPDATE_REQUIRED',
            'Preview task differs from cart task; update via CONSTRAINTS edit first.'
          );
        }

        const assessed = await assessCartForCheckout(tx, profile, cart, cartLines);
        const nowMs = clock.nowMs();
        const nowIso = new Date(nowMs).toISOString();

        // Atomic REVIEW -> CURRENT revalidation once every retained line passes
        if (cart.validationState === 'REVIEW' || cart.checkedProfileRev !== profile.rev) {
          cart = {
            ...cart,
            rev: cart.rev + 1,
            validationState: 'CURRENT',
            checkedProfileRev: profile.rev,
            updatedAt: nowIso
          };
          await tx.updateCart(cart);
        }

        // Replace live-challenged previews for the same (owner, cartId, origin); keep unchallenged previews active for S24
        const existingPreviews = await tx.listPreviewsByCart(actor.owner, cart.id);
        for (const prev of existingPreviews) {
          if (
            prev.origin === origin &&
            (prev.stage === 'NEED_BUDGET' ||
              prev.stage === 'NEED_NORMAL' ||
              prev.stage === 'NEED_HIGH') &&
            prev.challengeDigest !== null &&
            prev.challengeExpiresAt !== null &&
            Date.parse(prev.challengeExpiresAt) > nowMs
          ) {
            await tx.updatePreview({
              ...prev,
              stage: 'INVALID',
              challengeDigest: null,
              challengeExpiresAt: null
            });
            if (prev.origin === 'GENIE' && prev.conversationId !== null) {
              const activeQ = await tx.getActiveQuestionByConversation(
                actor.owner,
                prev.conversationId
              );
              if (activeQ && activeQ.previewId === prev.id) {
                await tx.updateQuestion({
                  ...activeQ,
                  status: 'VOID'
                });
                const conv = await tx.getConversationById(actor.owner, prev.conversationId);
                if (
                  conv &&
                  (conv.currentQuestionId === activeQ.id || conv.pendingPreviewId === prev.id)
                ) {
                  await tx.updateConversation({
                    ...conv,
                    currentQuestionId:
                      conv.currentQuestionId === activeQ.id ? null : conv.currentQuestionId,
                    pendingPreviewId:
                      conv.pendingPreviewId === prev.id ? null : conv.pendingPreviewId,
                    pendingKind: conv.pendingPreviewId === prev.id ? null : conv.pendingKind,
                    pendingCartId:
                      conv.pendingPreviewId === prev.id ? null : conv.pendingCartId,
                    expectedCartRev:
                      conv.pendingPreviewId === prev.id ? null : conv.expectedCartRev,
                    updatedAt: nowIso
                  });
                }
              }
            }
          }
        }

        const needBudget =
          assessed.canonicalTask.maxTotalPaise === null &&
          profile.defaultBudgetPaise !== null &&
          assessed.totalPaise > profile.defaultBudgetPaise;
        const step: 'BUDGET' | 'NORMAL' = needBudget ? 'BUDGET' : 'NORMAL';
        const stage: PreviewStage = needBudget ? 'NEED_BUDGET' : 'NEED_NORMAL';
        const highRequired = assessed.totalPaise > cfg.HIGH_VALUE_THRESHOLD_PAISE;

        const previewId = ids.nextId('prev');
        const expiresAt = new Date(nowMs + previewTtlMs).toISOString();

        const snapshot: PreviewSnapshot = {
          version: 1,
          address: assessed.destination,
          restaurantName: assessed.restaurant.name,
          restaurantCity: assessed.restaurant.city,
          restaurantCuisine: assessed.restaurant.cuisine,
          highRequired,
          effectivePolicy: {
            allowedVegTypes: [...assessed.policy.allowedVegTypes],
            requireJain: assessed.policy.requireJain,
            excludeAllergens: [...assessed.policy.excludeAllergens]
          },
          task: assessed.cleanTask,
          lines: assessed.snapshotLines
        };

        const previewRecord: PreviewRecord = {
          id: previewId,
          owner: actor.owner,
          cartId: cart.id,
          cartRev: cart.rev,
          profileRev: profile.rev,
          restaurantId: assessed.restaurant.id,
          restaurantRev: assessed.restaurant.rev,
          policyRev: cfg.POLICY_REV,
          origin,
          conversationId: origin === 'GENIE' ? (actor.conversationId ?? null) : null,
          stage,
          issuedAt: nowIso,
          expiresAt,
          subtotal: assessed.subtotalPaise,
          fees: assessed.feesPaise,
          total: assessed.totalPaise,
          etaMinutes: assessed.etaMinutes,
          snapshot: snapshot as unknown as Record<string, unknown>,
          challengeDigest: null,
          challengeExpiresAt: null
        };
        await tx.insertPreview(previewRecord);

        const cartView: Cart = {
          ref: { cart_id: cart.id, cart_rev: cart.rev },
          restaurant: toWireRestaurant(assessed.restaurant),
          lines: assessed.wireLines,
          totals: {
            subtotal: paiseToRupees(assessed.subtotalPaise),
            fees: paiseToRupees(assessed.feesPaise),
            total: paiseToRupees(assessed.totalPaise),
            currency: 'INR'
          },
          task: assessed.cleanTask,
          eta_minutes: assessed.etaMinutes,
          review_required: false,
          violations: []
        };

        const quote: Quote = {
          expires_at: expiresAt,
          cart: cartView,
          address: assessed.destination,
          high_required: highRequired,
          confirmation_id: previewId,
          step,
          effective_diet_types: [...assessed.policy.allowedVegTypes],
          require_jain: assessed.policy.requireJain,
          exclude_allergens: [...assessed.policy.excludeAllergens]
        };

        return QuoteSchema.parse(quote);
      });
    },

    async placeOrder(
      actor: Actor,
      rawInput: Place,
      context?: PlaceOrderContext
    ): Promise<Decision> {
      const origin = assertCheckoutOrigin(actor);
      const parsed = PlaceSchema.safeParse(rawInput);
      if (!parsed.success) {
        throw new DomainError('INVALID_INPUT', formatZodIssues(parsed.error.issues));
      }
      const input = parsed.data;
      const action = input.action ?? 'PLACE';

      // Idempotency key validation (only applicable to non-STATUS mutations)
      const bodyKey = 'request_id' in input ? input.request_id : undefined;
      const headerKey = context?.headerIdempotencyKey;
      if (headerKey !== undefined && (headerKey.length === 0 || headerKey.length > 128)) {
        throw new DomainError('INVALID_INPUT', 'Invalid Idempotency-Key header.');
      }
      if (
        action !== 'STATUS' &&
        headerKey !== undefined &&
        bodyKey !== undefined &&
        headerKey !== bodyKey
      ) {
        throw new DomainError(
          'REQUEST_CONFLICT',
          'Idempotency-Key header does not match request_id.'
        );
      }
      const requestKey = action === 'STATUS' ? undefined : (bodyKey ?? headerKey);

      if (
        origin === 'GENIE' &&
        actor.conversationId !== undefined &&
        context?.conversationId !== undefined &&
        actor.conversationId !== context.conversationId
      ) {
        throw new DomainError('FORBIDDEN_ORIGIN', 'GENIE conversation mismatch.');
      }

      const boundConvId = origin === 'GENIE' ? (context?.conversationId ?? actor.conversationId) : undefined;
      if (origin === 'GENIE' && action !== 'STATUS') {
        if (!boundConvId || !context?.turnId || !context?.questionId) {
          throw new DomainError(
            'INVALID_STEP',
            'GENIE checkout actions require conversationId, turnId, and questionId.'
          );
        }
      }

      // First read preview owner-scoped without lock to determine cartId
      const initialPreview = await db.read((tx) =>
        tx.getPreviewById(actor.owner, input.confirmation_id)
      );
      if (!initialPreview) {
        throw new DomainError('NOT_FOUND', 'Preview confirmation was not found.');
      }
      if (initialPreview.origin !== origin) {
        throw new DomainError(
          'FORBIDDEN_ORIGIN',
          'Preview origin does not match authenticated channel.'
        );
      }
      if (origin === 'GENIE') {
        if (!initialPreview.conversationId) {
          throw new DomainError('FORBIDDEN_ORIGIN', 'GENIE preview missing conversation binding.');
        }
        if (boundConvId !== undefined && initialPreview.conversationId !== boundConvId) {
          throw new DomainError(
            'FORBIDDEN_ORIGIN',
            'Preview does not belong to the active GENIE conversation.'
          );
        }
      }

      const lockKeys = [
        `owner:${actor.owner}`,
        `cart:${initialPreview.cartId}`,
        `preview:${initialPreview.id}`
      ];
      if (origin === 'GENIE' && initialPreview.conversationId) {
        lockKeys.push(`conv:${initialPreview.conversationId}`);
      }
      lockKeys.sort();

      return db.withTransaction(lockKeys, async (tx) => {
        const account = await tx.getAccountById(actor.owner);
        if (!account || account.state !== 'ACTIVE') {
          throw new DomainError('UNAUTHENTICATED', 'Account inactive or missing.');
        }

        const preview = await tx.getPreviewById(actor.owner, input.confirmation_id);
        if (!preview) {
          throw new DomainError('NOT_FOUND', 'Preview confirmation was not found.');
        }
        if (preview.origin !== origin) {
          throw new DomainError(
            'FORBIDDEN_ORIGIN',
            'Preview origin does not match authenticated channel.'
          );
        }
        if (preview.cartId !== initialPreview.cartId) {
          throw new DomainError('STALE_PREVIEW', 'Preview binding changed.');
        }

        const nowMs = clock.nowMs();
        const nowIso = new Date(nowMs).toISOString();

        // Read-only primary serialization for STATUS (exempt from question/turn checks)
        if (action === 'STATUS') {
          const purchase = await tx.getPurchaseByPreviewId(actor.owner, preview.id);
          if (purchase) {
            const pLines = await tx.listPurchaseLines(purchase.id);
            return {
              outcome: 'PLACED',
              order: buildOrderFromPurchase(purchase, pLines)
            };
          }
          if (
            preview.stage === 'DECLINED' ||
            preview.stage === 'INVALID' ||
            preview.stage === 'CONSUMED' ||
            nowMs >= Date.parse(preview.expiresAt)
          ) {
            return { outcome: 'NOT_PLACED' };
          }
          return { outcome: 'UNKNOWN' };
        }

        const challengeInput =
          'challenge' in input && input.challenge !== undefined ? input.challenge : null;
        const payloadDigest = sha256Hex(
          JSON.stringify({
            v: 1,
            origin,
            confirmationId: preview.id,
            action,
            challengeHash: challengeInput !== null ? sha256Hex(challengeInput) : null,
            conversationId: origin === 'GENIE' ? (boundConvId ?? null) : null,
            turnId: origin === 'GENIE' ? (context?.turnId ?? null) : null,
            questionId: origin === 'GENIE' ? (context?.questionId ?? null) : null
          })
        );

        // Check committed idempotency receipt BEFORE live cart, stage, or expiry checks
        if (requestKey !== undefined) {
          const existingReceipt = await tx.getReceipt(actor.owner, 'place_order', requestKey);
          if (existingReceipt && Date.parse(existingReceipt.expiresAt) > nowMs) {
            if (existingReceipt.origin !== origin) {
              throw new DomainError(
                'FORBIDDEN_ORIGIN',
                'Idempotency receipt origin mismatch.'
              );
            }
            if (existingReceipt.payloadDigest !== payloadDigest) {
              throw new DomainError(
                'REQUEST_CONFLICT',
                'Idempotency key reused with a different payload.'
              );
            }
            if (existingReceipt.outcomeCode === 'APPROVAL_REQUIRED_CHALLENGE') {
              if (preview.stage === 'NEED_NORMAL' || preview.stage === 'NEED_HIGH') {
                await tx.updatePreview({
                  ...preview,
                  stage: 'INVALID',
                  challengeDigest: null,
                  challengeExpiresAt: null
                });
              }
              throw new DomainError(
                'STALE_PREVIEW',
                'Challenge response cannot be replayed; please re-preview.'
              );
            }
            return existingReceipt.safeResult as Decision;
          }
        }

        // Expiry check (exact boundary >= expiresAt)
        if (nowMs >= Date.parse(preview.expiresAt)) {
          throw new DomainError('EXPIRED_PREVIEW', 'Preview quote has expired.');
        }

        // Terminal/non-waiting stage checks
        if (preview.stage === 'CONSUMED') {
          throw new DomainError('ALREADY_PROCESSED', 'Preview confirmation has already been placed.');
        }
        if (preview.stage === 'DECLINED') {
          throw new DomainError('STALE_PREVIEW', 'Preview confirmation has already been declined.');
        }
        if (preview.stage === 'INVALID') {
          throw new DomainError('STALE_PREVIEW', 'Preview confirmation is no longer valid.');
        }

        // Load and validate GENIE binding when origin === 'GENIE'
        let genieConv: ConversationRecord | null = null;
        let genieTurn: TurnRecord | null = null;
        let genieQuestion: QuestionRecord | null = null;

        if (origin === 'GENIE') {
          const convId = preview.conversationId!;
          const turnId = context!.turnId!;
          const questionId = context!.questionId!;

          genieConv = await tx.getConversationById(actor.owner, convId);
          if (!genieConv) {
            throw new DomainError('INVALID_STEP', 'Bound GENIE conversation was not found.');
          }
          genieTurn = await tx.getTurnById(actor.owner, turnId);
          if (
            !genieTurn ||
            genieTurn.conversationId !== convId ||
            genieTurn.state !== 'RUNNING' ||
            genieTurn.submittedQuestionId !== questionId
          ) {
            throw new DomainError(
              'INVALID_STEP',
              'GENIE approval requires a RUNNING turn bound to the submitted question.'
            );
          }
          if (genieConv.currentTurnId !== null && genieConv.currentTurnId !== turnId) {
            throw new DomainError('INVALID_STEP', 'Turn is not the active conversation turn.');
          }
          if (genieConv.currentQuestionId !== null && genieConv.currentQuestionId !== questionId) {
            throw new DomainError(
              'INVALID_STEP',
              'Question is not the active conversation question.'
            );
          }

          genieQuestion = await tx.getQuestionById(actor.owner, questionId);
          if (
            !genieQuestion ||
            genieQuestion.conversationId !== convId ||
            genieQuestion.previewId !== preview.id
          ) {
            throw new DomainError(
              'INVALID_STEP',
              'Question is not bound to this conversation and preview.'
            );
          }
          if (genieQuestion.status !== 'DISPLAYED') {
            throw new DomainError('INVALID_STEP', 'Question must be DISPLAYED before answering.');
          }
          if (nowMs >= Date.parse(genieQuestion.expiresAt)) {
            throw new DomainError('EXPIRED_PREVIEW', 'Approval question has expired.');
          }
        }

        // DECLINE ends a waiting quote without placing and leaves cart editable
        if (action === 'DECLINE') {
          await tx.updatePreview({
            ...preview,
            stage: 'DECLINED',
            challengeDigest: null,
            challengeExpiresAt: null
          });

          if (origin === 'GENIE' && genieQuestion && genieConv) {
            await tx.updateQuestion({
              ...genieQuestion,
              status: 'VOID'
            });
            await tx.updateConversation({
              ...genieConv,
              currentQuestionId:
                genieConv.currentQuestionId === genieQuestion.id
                  ? null
                  : genieConv.currentQuestionId,
              pendingPreviewId:
                genieConv.pendingPreviewId === preview.id ? null : genieConv.pendingPreviewId,
              pendingKind: genieConv.pendingPreviewId === preview.id ? null : genieConv.pendingKind,
              pendingCartId:
                genieConv.pendingPreviewId === preview.id ? null : genieConv.pendingCartId,
              expectedCartRev:
                genieConv.pendingPreviewId === preview.id ? null : genieConv.expectedCartRev,
              updatedAt: nowIso
            });
          }

          const decision: Decision = { outcome: 'DECLINED' };
          if (requestKey !== undefined) {
            await tx.upsertReceipt({
              owner: actor.owner,
              origin,
              operation: 'place_order',
              requestKey,
              payloadDigest,
              resourceId: preview.id,
              outcomeCode: 'DECLINED',
              safeResult: decision,
              expiresAt: new Date(nowMs + receiptTtlMs).toISOString(),
              createdAt: nowIso
            });
          }
          return decision;
        }

        // Revalidate current cart, profile, restaurant, dishes, and policy inside transaction
        const cart = await tx.getCartById(actor.owner, preview.cartId);
        if (!cart || cart.state !== 'ACTIVE') {
          throw new DomainError('STALE_PREVIEW', 'Cart is no longer active.');
        }
        if (cart.rev !== preview.cartRev || cart.validationState !== 'CURRENT') {
          throw new DomainError('STALE_PREVIEW', 'Cart changed after preview was issued.');
        }

        const profile = await tx.getProfileByOwner(actor.owner);
        if (!profile || !profile.onboarded || !profile.diet || !profile.city) {
          throw new DomainError('PROFILE_REQUIRED', 'Profile onboarding required.');
        }
        if (profile.rev !== preview.profileRev) {
          throw new DomainError('STALE_PREVIEW', 'Profile changed after preview was issued.');
        }
        if (preview.policyRev !== cfg.POLICY_REV) {
          throw new DomainError('STALE_PREVIEW', 'Policy revision changed after preview.');
        }

        const cartLines = await tx.listCartLines(cart.id);
        const assessed = await assessCartForCheckout(tx, profile, cart, cartLines);
        if (assessed.restaurant.rev !== preview.restaurantRev) {
          throw new DomainError('STALE_PREVIEW', 'Restaurant changed after preview was issued.');
        }

        const snapshot = preview.snapshot as unknown as PreviewSnapshot;
        if (
          assessed.subtotalPaise !== preview.subtotal ||
          assessed.feesPaise !== preview.fees ||
          assessed.totalPaise !== preview.total ||
          assessed.etaMinutes !== preview.etaMinutes ||
          assessed.destination.label !== snapshot.address.label ||
          assessed.destination.lat !== snapshot.address.lat ||
          assessed.destination.lng !== snapshot.address.lng ||
          assessed.destination.simulated !== snapshot.address.simulated ||
          assessed.snapshotLines.length !== snapshot.lines.length
        ) {
          throw new DomainError('STALE_PREVIEW', 'Quote facts changed after preview was issued.');
        }
        for (let i = 0; i < assessed.snapshotLines.length; i += 1) {
          const cur = assessed.snapshotLines[i]!;
          const snap = snapshot.lines[i]!;
          if (
            cur.dishId !== snap.dishId ||
            cur.quantity !== snap.quantity ||
            cur.unitPricePaise !== snap.unitPricePaise ||
            cur.dishRev !== snap.dishRev
          ) {
            throw new DomainError('STALE_PREVIEW', 'Dish facts changed after preview was issued.');
          }
        }

        const recordStepApproval = async (step: 'BUDGET' | 'NORMAL' | 'HIGH'): Promise<void> => {
          const recordedAt = nowIso;
          if (origin === 'GENIE') {
            if (!genieQuestion || !genieTurn || genieQuestion.step !== step) {
              throw new DomainError(
                'INVALID_STEP',
                `Question step does not match required approval step "${step}".`
              );
            }
            const answeredQuestion: QuestionRecord = {
              ...genieQuestion,
              status: 'ANSWERED',
              answerTurnId: genieTurn.id
            };
            await tx.updateQuestion(answeredQuestion);
            genieQuestion = answeredQuestion;

            const approval: ApprovalRecord = {
              previewId: preview.id,
              questionId: answeredQuestion.id,
              step,
              evidenceKind: 'USER_TURN',
              evidenceRef: genieTurn.id,
              recordedAt
            };
            await tx.insertApproval(approval);
          } else {
            const approval: ApprovalRecord = {
              previewId: preview.id,
              questionId: null,
              step,
              evidenceKind: 'CLIENT_ATTESTATION',
              evidenceRef: requestKey ?? ids.nextId('att'),
              recordedAt
            };
            await tx.insertApproval(approval);
          }
        };

        const commitAtomicPlacement = async (): Promise<Decision> => {
          const existingPurchase = await tx.getPurchaseByCartId(actor.owner, cart.id);
          if (existingPurchase) {
            throw new DomainError('STALE_PREVIEW', 'Cart has already been purchased.');
          }

          const purchaseId = ids.nextId('ord');
          const nextDueAt = new Date(nowMs + cfg.SIMULATOR_DELAYS_MS.PLACED).toISOString();

          await tx.updatePreview({
            ...preview,
            stage: 'CONSUMED',
            challengeDigest: null,
            challengeExpiresAt: null
          });

          const purchase: PurchaseRecord = {
            id: purchaseId,
            owner: actor.owner,
            cartId: cart.id,
            cartRev: cart.rev,
            previewId: preview.id,
            restaurantId: assessed.restaurant.id,
            restaurantName: assessed.restaurant.name,
            addressSnapshot: assessed.destination as unknown as Record<string, unknown>,
            subtotal: assessed.subtotalPaise,
            fees: assessed.feesPaise,
            total: assessed.totalPaise,
            etaMinutes: assessed.etaMinutes,
            placedAt: nowIso,
            state: 'PLACED',
            seq: 1,
            nextDueAt
          };
          await tx.insertPurchase(purchase);

          const purchaseLines: PurchaseLineRecord[] = assessed.snapshotLines.map((sl, index) => ({
            purchaseId,
            lineNo: index + 1,
            sourceDishId: sl.dishId,
            name: sl.name,
            quantity: sl.quantity,
            unitPrice: sl.unitPricePaise,
            lineTotal: sl.lineTotalPaise,
            foodFacts: {
              veg_type: sl.vegType,
              jain_friendly: sl.jainFriendly,
              allergens: [...sl.allergens],
              spice_level: sl.spiceLevel
            }
          }));
          await tx.insertPurchaseLines(purchaseLines);

          await tx.insertOrderEvent({
            purchaseId,
            seq: 1,
            state: 'PLACED',
            occurredAt: nowIso,
            cause: 'PLACE'
          });

          await tx.updateCart({
            ...cart,
            state: 'PURCHASED',
            updatedAt: nowIso
          });

          if (origin === 'GENIE' && genieConv) {
            await tx.updateConversation({
              ...genieConv,
              currentQuestionId: null,
              pendingKind: null,
              pendingPreviewId: null,
              pendingCartId: null,
              expectedCartRev: null,
              updatedAt: nowIso
            });
          }

          const order = buildOrderFromPurchase(purchase, purchaseLines);
          const decision: Decision = { outcome: 'PLACED', order };

          if (requestKey !== undefined) {
            await tx.upsertReceipt({
              owner: actor.owner,
              origin,
              operation: 'place_order',
              requestKey,
              payloadDigest,
              resourceId: purchaseId,
              outcomeCode: 'PLACED',
              safeResult: decision,
              expiresAt: new Date(nowMs + receiptTtlMs).toISOString(),
              createdAt: nowIso
            });
          }

          return decision;
        };

        // Stage machine transitions
        if (preview.stage === 'NEED_BUDGET') {
          if (action === 'PLACE') {
            const decision: Decision = {
              outcome: 'APPROVAL_REQUIRED',
              confirmation_id: preview.id,
              total: paiseToRupees(preview.total),
              expires_at: preview.expiresAt,
              step: 'BUDGET'
            };
            if (requestKey !== undefined) {
              await tx.upsertReceipt({
                owner: actor.owner,
                origin,
                operation: 'place_order',
                requestKey,
                payloadDigest,
                resourceId: preview.id,
                outcomeCode: 'APPROVAL_REQUIRED',
                safeResult: decision,
                expiresAt: new Date(nowMs + receiptTtlMs).toISOString(),
                createdAt: nowIso
              });
            }
            return decision;
          }

          if (action === 'BUDGET') {
            await recordStepApproval('BUDGET');
            const rawNormalChallenge = ids.randomToken(24);
            const normalDigest = computeChallengeDigest(preview, 'NORMAL', rawNormalChallenge);

            await tx.updatePreview({
              ...preview,
              stage: 'NEED_NORMAL',
              challengeDigest: normalDigest,
              challengeExpiresAt: preview.expiresAt
            });

            if (origin === 'GENIE' && genieConv) {
              await tx.updateConversation({
                ...genieConv,
                currentQuestionId: null,
                updatedAt: nowIso
              });
            }

            if (requestKey !== undefined) {
              await tx.upsertReceipt({
                owner: actor.owner,
                origin,
                operation: 'place_order',
                requestKey,
                payloadDigest,
                resourceId: preview.id,
                outcomeCode: 'APPROVAL_REQUIRED_CHALLENGE',
                safeResult: {
                  outcome: 'APPROVAL_REQUIRED',
                  confirmation_id: preview.id,
                  total: paiseToRupees(preview.total),
                  expires_at: preview.expiresAt,
                  step: 'NORMAL'
                },
                expiresAt: new Date(nowMs + receiptTtlMs).toISOString(),
                createdAt: nowIso
              });
            }

            return {
              outcome: 'APPROVAL_REQUIRED',
              confirmation_id: preview.id,
              total: paiseToRupees(preview.total),
              expires_at: preview.expiresAt,
              step: 'NORMAL',
              challenge: rawNormalChallenge
            };
          }

          throw new DomainError(
            'INVALID_STEP',
            `Action "${action}" is invalid in NEED_BUDGET stage.`
          );
        }

        if (preview.stage === 'NEED_NORMAL') {
          if (action !== 'PLACE') {
            throw new DomainError(
              'INVALID_STEP',
              `Action "${action}" is invalid in NEED_NORMAL stage.`
            );
          }

          if (preview.challengeDigest !== null) {
            if (
              preview.challengeExpiresAt !== null &&
              nowMs >= Date.parse(preview.challengeExpiresAt)
            ) {
              throw new DomainError('EXPIRED_PREVIEW', 'Normal approval challenge expired.');
            }
            if (
              challengeInput === null ||
              computeChallengeDigest(preview, 'NORMAL', challengeInput) !== preview.challengeDigest
            ) {
              throw new DomainError(
                'INVALID_STEP',
                'Valid single-use NORMAL challenge is required.'
              );
            }
          }

          await recordStepApproval('NORMAL');

          const highRequired = preview.total > cfg.HIGH_VALUE_THRESHOLD_PAISE;
          if (highRequired) {
            const rawHighChallenge = ids.randomToken(24);
            const highDigest = computeChallengeDigest(preview, 'HIGH', rawHighChallenge);

            await tx.updatePreview({
              ...preview,
              stage: 'NEED_HIGH',
              challengeDigest: highDigest,
              challengeExpiresAt: preview.expiresAt
            });

            if (origin === 'GENIE' && genieConv) {
              await tx.updateConversation({
                ...genieConv,
                currentQuestionId: null,
                updatedAt: nowIso
              });
            }

            if (requestKey !== undefined) {
              await tx.upsertReceipt({
                owner: actor.owner,
                origin,
                operation: 'place_order',
                requestKey,
                payloadDigest,
                resourceId: preview.id,
                outcomeCode: 'APPROVAL_REQUIRED_CHALLENGE',
                safeResult: {
                  outcome: 'APPROVAL_REQUIRED',
                  confirmation_id: preview.id,
                  total: paiseToRupees(preview.total),
                  expires_at: preview.expiresAt,
                  step: 'HIGH'
                },
                expiresAt: new Date(nowMs + receiptTtlMs).toISOString(),
                createdAt: nowIso
              });
            }

            return {
              outcome: 'APPROVAL_REQUIRED',
              confirmation_id: preview.id,
              total: paiseToRupees(preview.total),
              expires_at: preview.expiresAt,
              step: 'HIGH',
              challenge: rawHighChallenge
            };
          }

          return commitAtomicPlacement();
        }

        if (preview.stage === 'NEED_HIGH') {
          if (action !== 'HIGH' || challengeInput === null || preview.challengeDigest === null) {
            throw new DomainError(
              'INVALID_STEP',
              'Action HIGH with valid single-use challenge is required in NEED_HIGH stage.'
            );
          }
          if (
            preview.challengeExpiresAt !== null &&
            nowMs >= Date.parse(preview.challengeExpiresAt)
          ) {
            throw new DomainError('EXPIRED_PREVIEW', 'High-value approval challenge expired.');
          }
          if (computeChallengeDigest(preview, 'HIGH', challengeInput) !== preview.challengeDigest) {
            throw new DomainError('INVALID_STEP', 'Invalid or replayed HIGH challenge.');
          }

          await recordStepApproval('HIGH');
          return commitAtomicPlacement();
        }

        throw new DomainError('INVALID_STEP', `Unsupported preview stage "${preview.stage}".`);
      });
    }
  };
}
