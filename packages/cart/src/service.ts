import {
  EditSchema,
  type Cart,
  type Edit,
  type Ref,
  type Task
} from '../../contracts/src/index.js';
import {
  DomainError,
  sha256Hex,
  type Actor,
  type CartLineRecord,
  type CartPort,
  type CartRecord,
  type Clock,
  type DatabaseStore,
  type DishRecord,
  type IdGenerator,
  type ProfileRecord,
  type RestaurantRecord,
  type TransactionContext
} from '../../core/src/index.js';
import {
  buildVirtualEmptyCart,
  buildWireCart,
  canonicalizeTask,
  evaluateCartSnapshot,
  MAX_CART_UNITS,
  MAX_DISH_QUANTITY,
  mergeTaskConstraints,
  parseStoredTask,
  tasksEqual,
  type CartSnapshotLineInput
} from './evaluate.js';

const DEFAULT_RECEIPT_TTL_MS = 48 * 60 * 60 * 1000;
const CART_EDIT_OPERATION = 'cart:edit';

export interface CartConfig {
  readonly receiptTtlMs: number;
}

export interface CartServiceDeps {
  readonly db: DatabaseStore;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly config?: Partial<CartConfig>;
}

function formatZodIssues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): string {
  return (
    issues
      .map((issue) => {
        const pathStr = issue.path.map(String).join('.');
        return pathStr ? `${pathStr}: ${issue.message}` : issue.message;
      })
      .join('; ') || 'Invalid cart edit input.'
  );
}

function resolveRequestKey(
  bodyRequestId: string | undefined,
  headerIdempotencyKey: string | undefined
): string | undefined {
  if (headerIdempotencyKey !== undefined) {
    if (headerIdempotencyKey.length === 0 || headerIdempotencyKey.length > 128) {
      throw new DomainError(
        'INVALID_INPUT',
        'Idempotency-Key must be between 1 and 128 characters.'
      );
    }
    if (bodyRequestId !== undefined && bodyRequestId !== headerIdempotencyKey) {
      throw new DomainError(
        'REQUEST_CONFLICT',
        'Idempotency-Key header does not match request_id.'
      );
    }
    return headerIdempotencyKey;
  }
  return bodyRequestId;
}

type AddEdit = Exclude<
  Edit,
  { action: 'SET' | 'REMOVE' | 'SWAP' | 'SWITCH' | 'CLEAR' | 'ABANDON' | 'CONSTRAINTS' }
>;

function computeEditPayloadDigest(edit: Edit): string {
  const action = edit.action ?? 'ADD';
  const expected =
    'expected' in edit && edit.expected !== undefined
      ? { cart_id: edit.expected.cart_id, cart_rev: edit.expected.cart_rev }
      : null;

  let canonical: Record<string, unknown>;
  switch (action) {
    case 'ADD': {
      const addEdit = edit as AddEdit;
      canonical = {
        action: 'ADD',
        dish_id: addEdit.dish_id,
        quantity: addEdit.quantity ?? 1,
        expected,
        task: addEdit.task !== undefined ? canonicalizeTask(addEdit.task) : null
      };
      break;
    }
    case 'SET': {
      const setEdit = edit as Extract<Edit, { action: 'SET' }>;
      canonical = {
        action: 'SET',
        dish_id: setEdit.dish_id,
        quantity: setEdit.quantity,
        expected
      };
      break;
    }
    case 'REMOVE': {
      const removeEdit = edit as Extract<Edit, { action: 'REMOVE' }>;
      canonical = {
        action: 'REMOVE',
        dish_id: removeEdit.dish_id,
        expected
      };
      break;
    }
    case 'SWAP': {
      const swapEdit = edit as Extract<Edit, { action: 'SWAP' }>;
      canonical = {
        action: 'SWAP',
        dish_id: swapEdit.dish_id,
        replacement_dish_id: swapEdit.replacement_dish_id,
        expected
      };
      break;
    }
    case 'SWITCH': {
      const switchEdit = edit as Extract<Edit, { action: 'SWITCH' }>;
      canonical = {
        action: 'SWITCH',
        dish_id: switchEdit.dish_id,
        quantity: switchEdit.quantity ?? 1,
        switch_confirmed: true,
        expected
      };
      break;
    }
    case 'CLEAR': {
      canonical = { action: 'CLEAR', expected };
      break;
    }
    case 'ABANDON': {
      canonical = { action: 'ABANDON', end_task_confirmed: true, expected };
      break;
    }
    case 'CONSTRAINTS': {
      const constraintsEdit = edit as Extract<Edit, { action: 'CONSTRAINTS' }>;
      canonical = {
        action: 'CONSTRAINTS',
        task: canonicalizeTask(constraintsEdit.task),
        expected
      };
      break;
    }
  }

  return sha256Hex(JSON.stringify(canonical));
}

async function requireActiveOnboardedActor(
  tx: TransactionContext,
  owner: string
): Promise<ProfileRecord> {
  const account = await tx.getAccountById(owner);
  if (account && account.state !== 'ACTIVE') {
    throw new DomainError('UNAUTHENTICATED', 'Account is disabled.');
  }
  const profile = await tx.getProfileByOwner(owner);
  if (!profile || !profile.onboarded || !profile.city || !profile.diet) {
    throw new DomainError('PROFILE_REQUIRED', 'Profile onboarding required.');
  }
  return profile;
}

function assertExpectedRef(activeCart: CartRecord | null, expected: Ref): CartRecord {
  if (
    !activeCart ||
    activeCart.id !== expected.cart_id ||
    activeCart.rev !== expected.cart_rev
  ) {
    throw new DomainError('STALE_CART', 'Cart reference does not match the active cart.');
  }
  return activeCart;
}

async function loadCartContext(
  tx: TransactionContext,
  cart: CartRecord
): Promise<{
  restaurant: RestaurantRecord | null;
  lines: CartSnapshotLineInput[];
  task: Task;
}> {
  const restaurant =
    cart.restaurantId !== null ? await tx.getRestaurantById(cart.restaurantId) : null;
  if (cart.restaurantId !== null && !restaurant) {
    throw new DomainError('TEMPORARY_FAILURE', 'Cart restaurant record missing.');
  }

  const rawLines = await tx.listCartLines(cart.id);
  const lines: CartSnapshotLineInput[] = [];
  for (const line of rawLines) {
    const dish = await tx.getDishById(line.dishId);
    if (!dish) {
      throw new DomainError('TEMPORARY_FAILURE', `Cart dish "${line.dishId}" record missing.`);
    }
    lines.push({ dish, quantity: line.quantity });
  }

  return {
    restaurant,
    lines,
    task: parseStoredTask(cart.constraints)
  };
}

function assertSnapshotPass(
  hardViolations: ReadonlyArray<{ code: DomainError['code']; message: string }>
): void {
  const first = hardViolations[0];
  if (first) {
    throw new DomainError(first.code, first.message);
  }
}

async function persistCartLinesAndUpdate(
  tx: TransactionContext,
  updatedCart: CartRecord,
  lines: ReadonlyArray<CartSnapshotLineInput>
): Promise<void> {
  await tx.clearCartLines(updatedCart.id);
  await tx.updateCart(updatedCart);
  if (lines.length > 0) {
    if (updatedCart.restaurantId === null) {
      throw new DomainError('TEMPORARY_FAILURE', 'Cannot persist lines without restaurantId.');
    }
    const records: CartLineRecord[] = lines.map((entry) => ({
      cartId: updatedCart.id,
      restaurantId: updatedCart.restaurantId!,
      dishId: entry.dish.id,
      quantity: entry.quantity
    }));
    await tx.insertCartLines(records);
  }
}

async function requireActiveDishAndRestaurant(
  tx: TransactionContext,
  dishId: string
): Promise<{ dish: DishRecord; restaurant: RestaurantRecord }> {
  const dish = await tx.getDishById(dishId);
  if (!dish || !dish.active) {
    throw new DomainError('NOT_FOUND', `Dish "${dishId}" not found.`);
  }
  const restaurant = await tx.getRestaurantById(dish.restaurantId);
  if (!restaurant || !restaurant.active) {
    throw new DomainError('NOT_FOUND', `Restaurant "${dish.restaurantId}" not found.`);
  }
  return { dish, restaurant };
}

/**
 * Creates the Cart service implementing `CartPort` with owner-locked transactions,
 * 8-action Edit union semantics, policy enforcement, and 48h idempotency receipts.
 */
export function createCartService(deps: CartServiceDeps): CartPort {
  const { db, clock, ids } = deps;
  const receiptTtlMs = deps.config?.receiptTtlMs ?? DEFAULT_RECEIPT_TTL_MS;

  return {
    async viewCart(actor: Actor): Promise<Cart> {
      return db.read(async (tx) => {
        const profile = await requireActiveOnboardedActor(tx, actor.owner);
        const activeCart = await tx.getActiveCartByOwner(actor.owner);
        if (!activeCart) {
          return buildVirtualEmptyCart();
        }
        const ctx = await loadCartContext(tx, activeCart);
        const evaluated = evaluateCartSnapshot({
          profile,
          task: ctx.task,
          restaurant: ctx.restaurant,
          lines: ctx.lines,
          includeDefaultBudgetWarning: activeCart.validationState === 'REVIEW'
        });
        return buildWireCart(activeCart, evaluated);
      });
    },

    async editCart(
      actor: Actor,
      rawEdit: Edit,
      headerIdempotencyKey?: string
    ): Promise<Cart> {
      const parsed = EditSchema.safeParse(rawEdit);
      if (!parsed.success) {
        throw new DomainError('INVALID_INPUT', formatZodIssues(parsed.error.issues));
      }
      const edit = parsed.data;
      const requestKey = resolveRequestKey(edit.request_id, headerIdempotencyKey);
      const payloadDigest = requestKey !== undefined ? computeEditPayloadDigest(edit) : undefined;

      return db.withTransaction([`owner:${actor.owner}`], async (tx) => {
        const profile = await requireActiveOnboardedActor(tx, actor.owner);
        const nowMs = clock.nowMs();
        const nowIso = new Date(nowMs).toISOString();

        if (requestKey !== undefined && payloadDigest !== undefined) {
          const existingReceipt = await tx.getReceipt(
            actor.owner,
            CART_EDIT_OPERATION,
            requestKey
          );
          if (existingReceipt) {
            const expiresMs = Date.parse(existingReceipt.expiresAt);
            if (Number.isFinite(expiresMs) && nowMs < expiresMs) {
              if (existingReceipt.origin !== actor.channel) {
                throw new DomainError(
                  'FORBIDDEN_ORIGIN',
                  'Idempotency key belongs to a different channel.'
                );
              }
              if (existingReceipt.payloadDigest !== payloadDigest) {
                throw new DomainError(
                  'REQUEST_CONFLICT',
                  'Idempotency key reused with a different request payload.'
                );
              }
              return structuredClone(existingReceipt.safeResult as Cart);
            }
          }
        }

        const activeCart = await tx.getActiveCartByOwner(actor.owner);
        const action = edit.action ?? 'ADD';
        let resultCart: Cart;
        let resourceId: string | null = activeCart?.id ?? null;

        switch (action) {
          case 'ADD': {
            const addEdit = edit as AddEdit;
            if (addEdit.expected !== undefined) {
              assertExpectedRef(activeCart, addEdit.expected);
            }

            const addQty = addEdit.quantity ?? 1;
            const { dish, restaurant } = await requireActiveDishAndRestaurant(tx, addEdit.dish_id);

            if (!activeCart) {
              const task = canonicalizeTask(addEdit.task);
              const candidateLines: CartSnapshotLineInput[] = [{ dish, quantity: addQty }];
              const evaluated = evaluateCartSnapshot({
                profile,
                task,
                restaurant,
                lines: candidateLines
              });
              assertSnapshotPass(evaluated.hardViolations);

              const cartId = ids.nextId('cart');
              const initialCart: CartRecord = {
                id: cartId,
                owner: actor.owner,
                state: 'ACTIVE',
                rev: 1,
                restaurantId: restaurant.id,
                constraints: task as Record<string, unknown>,
                validationState: 'CURRENT',
                checkedProfileRev: profile.rev,
                createdAt: nowIso,
                updatedAt: nowIso
              };
              await tx.insertCart(initialCart);
              await tx.insertCartLines([
                {
                  cartId,
                  restaurantId: restaurant.id,
                  dishId: dish.id,
                  quantity: addQty
                }
              ]);
              const bumpedCart: CartRecord = {
                ...initialCart,
                rev: 2
              };
              await tx.updateCart(bumpedCart);
              resourceId = cartId;
              resultCart = buildWireCart(bumpedCart, evaluated);
              break;
            }

            const ctx = await loadCartContext(tx, activeCart);
            if (addEdit.task !== undefined) {
              const incomingTask = canonicalizeTask(addEdit.task);
              if (!tasksEqual(incomingTask, ctx.task)) {
                throw new DomainError(
                  'TASK_UPDATE_REQUIRED',
                  'Task constraints on an existing cart must be updated via CONSTRAINTS.'
                );
              }
            }

            if (activeCart.restaurantId !== null && activeCart.restaurantId !== restaurant.id) {
              // Check store availability/city first only if same restaurant; wrong restaurant requires SWITCH.
              throw new DomainError(
                'INVALID_INPUT',
                `Cart belongs to restaurant "${activeCart.restaurantId}". Use SWITCH to change restaurants.`
              );
            }

            const existingEntry = ctx.lines.find((l) => l.dish.id === dish.id);
            const mergedQty = (existingEntry?.quantity ?? 0) + addQty;
            if (mergedQty > MAX_DISH_QUANTITY) {
              throw new DomainError(
                'INVALID_INPUT',
                `Quantity for "${dish.name}" cannot exceed ${MAX_DISH_QUANTITY}.`
              );
            }

            const candidateLines: CartSnapshotLineInput[] = existingEntry
              ? ctx.lines.map((l) =>
                  l.dish.id === dish.id ? { dish: l.dish, quantity: mergedQty } : l
                )
              : [...ctx.lines, { dish, quantity: addQty }];

            const candidateTotalUnits = candidateLines.reduce((s, l) => s + l.quantity, 0);
            if (candidateTotalUnits > MAX_CART_UNITS) {
              throw new DomainError(
                'INVALID_INPUT',
                `Total cart quantity cannot exceed ${MAX_CART_UNITS} units.`
              );
            }

            const evaluated = evaluateCartSnapshot({
              profile,
              task: ctx.task,
              restaurant,
              lines: candidateLines
            });
            assertSnapshotPass(evaluated.hardViolations);

            const updatedCart: CartRecord = {
              ...activeCart,
              rev: activeCart.rev + 1,
              restaurantId: restaurant.id,
              validationState: 'CURRENT',
              checkedProfileRev: profile.rev,
              updatedAt: nowIso
            };
            await persistCartLinesAndUpdate(tx, updatedCart, candidateLines);
            resultCart = buildWireCart(updatedCart, evaluated);
            break;
          }

          case 'SET': {
            const setEdit = edit as Extract<Edit, { action: 'SET' }>;
            const cart = assertExpectedRef(activeCart, setEdit.expected);
            const ctx = await loadCartContext(tx, cart);
            const existingEntry = ctx.lines.find((l) => l.dish.id === setEdit.dish_id);
            if (!existingEntry) {
              throw new DomainError(
                'NOT_FOUND',
                `Dish "${setEdit.dish_id}" is not in the cart.`
              );
            }

            if (setEdit.quantity === existingEntry.quantity) {
              const currentEvaluated = evaluateCartSnapshot({
                profile,
                task: ctx.task,
                restaurant: ctx.restaurant,
                lines: ctx.lines,
                includeDefaultBudgetWarning: cart.validationState === 'REVIEW'
              });
              resultCart = buildWireCart(cart, currentEvaluated);
              break;
            }

            const isEditingDown = setEdit.quantity < existingEntry.quantity;
            const priorEvaluated = evaluateCartSnapshot({
              profile,
              task: ctx.task,
              restaurant: ctx.restaurant,
              lines: ctx.lines
            });
            const wasAlreadyInvalid = priorEvaluated.hardViolations.length > 0;

            const candidateLines = ctx.lines.map((l) =>
              l.dish.id === setEdit.dish_id ? { dish: l.dish, quantity: setEdit.quantity } : l
            );
            const candidateTotalUnits = candidateLines.reduce((s, l) => s + l.quantity, 0);
            if (candidateTotalUnits > MAX_CART_UNITS) {
              throw new DomainError(
                'INVALID_INPUT',
                `Total cart quantity cannot exceed ${MAX_CART_UNITS} units.`
              );
            }

            const evaluated = evaluateCartSnapshot({
              profile,
              task: ctx.task,
              restaurant: ctx.restaurant,
              lines: candidateLines
            });

            if (!isEditingDown || !wasAlreadyInvalid) {
              assertSnapshotPass(evaluated.hardViolations);
            }

            const nextValidationState: CartRecord['validationState'] =
              evaluated.hardViolations.length > 0 ? 'REVIEW' : 'CURRENT';
            const updatedCart: CartRecord = {
              ...cart,
              rev: cart.rev + 1,
              validationState: nextValidationState,
              checkedProfileRev:
                nextValidationState === 'CURRENT' ? profile.rev : cart.checkedProfileRev,
              updatedAt: nowIso
            };
            await persistCartLinesAndUpdate(tx, updatedCart, candidateLines);
            resultCart = buildWireCart(updatedCart, evaluated);
            break;
          }

          case 'REMOVE': {
            const removeEdit = edit as Extract<Edit, { action: 'REMOVE' }>;
            const cart = assertExpectedRef(activeCart, removeEdit.expected);
            const ctx = await loadCartContext(tx, cart);
            const existingEntry = ctx.lines.find((l) => l.dish.id === removeEdit.dish_id);
            if (!existingEntry) {
              throw new DomainError(
                'NOT_FOUND',
                `Dish "${removeEdit.dish_id}" is not in the cart.`
              );
            }

            const remainingLines = ctx.lines.filter((l) => l.dish.id !== removeEdit.dish_id);
            const nextRestaurant = remainingLines.length === 0 ? null : ctx.restaurant;
            const evaluated = evaluateCartSnapshot({
              profile,
              task: ctx.task,
              restaurant: nextRestaurant,
              lines: remainingLines
            });

            const nextValidationState: CartRecord['validationState'] =
              evaluated.hardViolations.length > 0 ? 'REVIEW' : 'CURRENT';
            const updatedCart: CartRecord = {
              ...cart,
              rev: cart.rev + 1,
              restaurantId: nextRestaurant ? nextRestaurant.id : null,
              validationState: nextValidationState,
              checkedProfileRev:
                nextValidationState === 'CURRENT' ? profile.rev : cart.checkedProfileRev,
              updatedAt: nowIso
            };
            await persistCartLinesAndUpdate(tx, updatedCart, remainingLines);
            resultCart = buildWireCart(updatedCart, evaluated);
            break;
          }

          case 'SWAP': {
            const swapEdit = edit as Extract<Edit, { action: 'SWAP' }>;
            const cart = assertExpectedRef(activeCart, swapEdit.expected);
            const ctx = await loadCartContext(tx, cart);
            const existingEntry = ctx.lines.find((l) => l.dish.id === swapEdit.dish_id);
            if (!existingEntry) {
              throw new DomainError(
                'NOT_FOUND',
                `Dish "${swapEdit.dish_id}" is not in the cart.`
              );
            }

            if (swapEdit.replacement_dish_id === swapEdit.dish_id) {
              throw new DomainError(
                'INVALID_INPUT',
                'Replacement dish must differ from the replaced dish.'
              );
            }
            if (ctx.lines.some((l) => l.dish.id === swapEdit.replacement_dish_id)) {
              throw new DomainError(
                'INVALID_INPUT',
                `Target dish "${swapEdit.replacement_dish_id}" is already in the cart; merge is ambiguous.`
              );
            }

            const { dish: replacementDish, restaurant: replacementRestaurant } =
              await requireActiveDishAndRestaurant(tx, swapEdit.replacement_dish_id);
            if (cart.restaurantId !== null && replacementDish.restaurantId !== cart.restaurantId) {
              throw new DomainError(
                'INVALID_INPUT',
                'Replacement dish must belong to the same restaurant. Use SWITCH to change restaurants.'
              );
            }

            // Always reject if the replacement dish itself violates policy/restaurant/spice
            const singleDishEval = evaluateCartSnapshot({
              profile,
              task: ctx.task,
              restaurant: replacementRestaurant,
              lines: [{ dish: replacementDish, quantity: existingEntry.quantity }]
            });
            assertSnapshotPass(singleDishEval.hardViolations);

            const candidateLines = ctx.lines.map((l) =>
              l.dish.id === swapEdit.dish_id
                ? { dish: replacementDish, quantity: existingEntry.quantity }
                : l
            );

            const evaluated = evaluateCartSnapshot({
              profile,
              task: ctx.task,
              restaurant: replacementRestaurant,
              lines: candidateLines
            });

            // Reject if swap introduces or leaves a cart-level violation (e.g. budget/ETA) unless editing down
            const priorEvaluated = evaluateCartSnapshot({
              profile,
              task: ctx.task,
              restaurant: ctx.restaurant,
              lines: ctx.lines
            });
            if (evaluated.hardViolations.length > 0) {
              const onlyUnchangedLineViolations =
                priorEvaluated.hardViolations.length > 0 &&
                evaluated.totalPaise <= priorEvaluated.totalPaise &&
                (evaluated.etaMinutes === null ||
                  priorEvaluated.etaMinutes === null ||
                  evaluated.etaMinutes <= priorEvaluated.etaMinutes);
              if (!onlyUnchangedLineViolations) {
                assertSnapshotPass(evaluated.hardViolations);
              }
            }

            const nextValidationState: CartRecord['validationState'] =
              evaluated.hardViolations.length > 0 ? 'REVIEW' : 'CURRENT';
            const updatedCart: CartRecord = {
              ...cart,
              rev: cart.rev + 1,
              validationState: nextValidationState,
              checkedProfileRev:
                nextValidationState === 'CURRENT' ? profile.rev : cart.checkedProfileRev,
              updatedAt: nowIso
            };
            await persistCartLinesAndUpdate(tx, updatedCart, candidateLines);
            resultCart = buildWireCart(updatedCart, evaluated);
            break;
          }

          case 'SWITCH': {
            const switchEdit = edit as Extract<Edit, { action: 'SWITCH' }>;
            const cart = assertExpectedRef(activeCart, switchEdit.expected);
            const ctx = await loadCartContext(tx, cart);
            const qty = switchEdit.quantity ?? 1;

            const { dish: newDish, restaurant: newRestaurant } =
              await requireActiveDishAndRestaurant(tx, switchEdit.dish_id);

            const candidateLines: CartSnapshotLineInput[] = [{ dish: newDish, quantity: qty }];
            const evaluated = evaluateCartSnapshot({
              profile,
              task: ctx.task,
              restaurant: newRestaurant,
              lines: candidateLines
            });
            assertSnapshotPass(evaluated.hardViolations);

            const updatedCart: CartRecord = {
              ...cart,
              rev: cart.rev + 1,
              restaurantId: newRestaurant.id,
              validationState: 'CURRENT',
              checkedProfileRev: profile.rev,
              updatedAt: nowIso
            };
            await persistCartLinesAndUpdate(tx, updatedCart, candidateLines);
            resultCart = buildWireCart(updatedCart, evaluated);
            break;
          }

          case 'CLEAR': {
            const clearEdit = edit as Extract<Edit, { action: 'CLEAR' }>;
            const cart = assertExpectedRef(activeCart, clearEdit.expected);
            const ctx = await loadCartContext(tx, cart);

            const evaluated = evaluateCartSnapshot({
              profile,
              task: ctx.task,
              restaurant: null,
              lines: []
            });
            const updatedCart: CartRecord = {
              ...cart,
              rev: cart.rev + 1,
              restaurantId: null,
              validationState: 'CURRENT',
              checkedProfileRev: profile.rev,
              updatedAt: nowIso
            };
            await persistCartLinesAndUpdate(tx, updatedCart, []);
            resultCart = buildWireCart(updatedCart, evaluated);
            break;
          }

          case 'ABANDON': {
            const abandonEdit = edit as Extract<Edit, { action: 'ABANDON' }>;
            const cart = assertExpectedRef(activeCart, abandonEdit.expected);
            const updatedCart: CartRecord = {
              ...cart,
              state: 'ABANDONED',
              rev: cart.rev + 1,
              updatedAt: nowIso
            };
            await tx.updateCart(updatedCart);
            resultCart = buildVirtualEmptyCart();
            break;
          }

          case 'CONSTRAINTS': {
            const constraintsEdit = edit as Extract<Edit, { action: 'CONSTRAINTS' }>;
            const cart = assertExpectedRef(activeCart, constraintsEdit.expected);
            const ctx = await loadCartContext(tx, cart);
            const mergedTask = mergeTaskConstraints(profile, ctx.task, constraintsEdit.task);

            const evaluated = evaluateCartSnapshot({
              profile,
              task: mergedTask,
              restaurant: ctx.restaurant,
              lines: ctx.lines
            });

            const hasConflicts = evaluated.hardViolations.length > 0;
            const nextValidationState: CartRecord['validationState'] = hasConflicts
              ? 'REVIEW'
              : 'CURRENT';

            const updatedCart: CartRecord = {
              ...cart,
              rev: cart.rev + 1,
              constraints: mergedTask as Record<string, unknown>,
              validationState: nextValidationState,
              checkedProfileRev:
                nextValidationState === 'CURRENT' ? profile.rev : cart.checkedProfileRev,
              updatedAt: nowIso
            };
            await tx.updateCart(updatedCart);
            resultCart = buildWireCart(updatedCart, evaluated);
            break;
          }
        }

        if (requestKey !== undefined && payloadDigest !== undefined) {
          await tx.upsertReceipt({
            owner: actor.owner,
            origin: actor.channel,
            operation: CART_EDIT_OPERATION,
            requestKey,
            payloadDigest,
            resourceId,
            outcomeCode: 'OK',
            safeResult: resultCart,
            expiresAt: new Date(nowMs + receiptTtlMs).toISOString(),
            createdAt: nowIso
          });
        }

        return structuredClone(resultCart);
      });
    }
  };
}
