import {
  CancelSchema,
  OrderEventSchema,
  OrderSchema,
  TrackSchema,
  VEG_TYPES,
  paiseToRupees,
  type Destination,
  type Line,
  type Order,
  type OrderEvent
} from '../../contracts/src/index.js';
import {
  DomainError,
  sha256Hex,
  type Actor,
  type Clock,
  type DatabaseStore,
  type Logger,
  type OrderEventRecord,
  type OrderState,
  type OrdersPort,
  type PurchaseLineRecord,
  type PurchaseRecord,
  type VegType
} from '../../core/src/index.js';

const DEFAULT_DELAYS_MS = {
  PLACED: 15_000,
  ACCEPTED: 30_000,
  PREPARING: 45_000,
  OUT_FOR_DELIVERY: 30_000
} as const;

const DEFAULT_RECEIPT_TTL_MS = 48 * 60 * 60 * 1000;
const DEFAULT_POLL_LIMIT = 50;
const DEFAULT_MAX_PASSES_PER_POLL = 20;

const NEXT_SIMULATED_STATE: Partial<Record<OrderState, OrderState>> = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'PREPARING',
  PREPARING: 'OUT_FOR_DELIVERY',
  OUT_FOR_DELIVERY: 'DELIVERED'
};

export interface SimulatorDelaysMs {
  PLACED: number;
  ACCEPTED: number;
  PREPARING: number;
  OUT_FOR_DELIVERY: number;
}

export interface OrdersConfig {
  delaysMs: SimulatorDelaysMs;
  receiptTtlMs: number;
  defaultPollLimit: number;
  defaultMaxPassesPerPoll: number;
}

export interface OrdersServiceDeps {
  db: DatabaseStore;
  clock: Clock;
  logger?: Logger;
  config?: Partial<OrdersConfig>;
}

export interface OrdersService extends OrdersPort {
  pollDueOnce(limit?: number): Promise<number>;
  startSimulatorPoller(intervalMs?: number): () => void;
}

function extractVegType(foodFacts: Record<string, unknown>): VegType {
  const raw = foodFacts['veg_type'] ?? foodFacts['vegType'];
  if (typeof raw === 'string' && (VEG_TYPES as readonly string[]).includes(raw)) {
    return raw as VegType;
  }
  return 'veg';
}

function extractAddress(snapshot: Record<string, unknown>): Destination {
  const label =
    typeof snapshot['label'] === 'string' && snapshot['label'].trim().length > 0
      ? snapshot['label']
      : 'Delivery address';
  const lat =
    typeof snapshot['lat'] === 'number' && Number.isFinite(snapshot['lat']) ? snapshot['lat'] : 0;
  const lng =
    typeof snapshot['lng'] === 'number' && Number.isFinite(snapshot['lng']) ? snapshot['lng'] : 0;
  const simulated =
    typeof snapshot['simulated'] === 'boolean'
      ? snapshot['simulated']
      : snapshot['locationKind'] === 'SIMULATED';

  return { label, lat, lng, simulated };
}

function toWireLine(line: PurchaseLineRecord): Line {
  const ff = line.foodFacts;
  const jainFriendly =
    typeof ff['jain_friendly'] === 'boolean'
      ? ff['jain_friendly']
      : typeof ff['jainFriendly'] === 'boolean'
        ? ff['jainFriendly']
        : false;
  const allergens = Array.isArray(ff['allergens'])
    ? ff['allergens'].filter((a): a is string => typeof a === 'string' && a.length > 0)
    : [];

  return {
    dish_id: line.sourceDishId,
    name: line.name,
    veg_type: extractVegType(ff),
    jain_friendly: jainFriendly,
    allergens,
    quantity: line.quantity,
    unit_price: paiseToRupees(line.unitPrice),
    line_total: paiseToRupees(line.lineTotal)
  };
}

function toWireOrder(purchase: PurchaseRecord, lines: PurchaseLineRecord[]): Order {
  return OrderSchema.parse({
    order_id: purchase.id,
    restaurant_id: purchase.restaurantId,
    restaurant_name: purchase.restaurantName,
    lines: lines.map(toWireLine),
    totals: {
      subtotal: paiseToRupees(purchase.subtotal),
      fees: paiseToRupees(purchase.fees),
      total: paiseToRupees(purchase.total),
      currency: 'INR'
    },
    address: extractAddress(purchase.addressSnapshot),
    eta_minutes: purchase.etaMinutes,
    placed_at: purchase.placedAt,
    status: purchase.state,
    seq: purchase.seq
  });
}

function toWireStatusEvent(ev: OrderEventRecord): OrderEvent {
  return OrderEventSchema.parse({
    event: 'status',
    data: {
      order_id: ev.purchaseId,
      status: ev.state,
      seq: ev.seq,
      occurred_at: ev.occurredAt
    }
  });
}

function computeNextDueAt(
  nextState: OrderState,
  prevDueAtIso: string | null,
  fallbackNowMs: number,
  delays: SimulatorDelaysMs
): string | null {
  const baseMs = prevDueAtIso !== null ? Date.parse(prevDueAtIso) : fallbackNowMs;
  switch (nextState) {
    case 'PLACED':
      return new Date(baseMs + delays.PLACED).toISOString();
    case 'ACCEPTED':
      return new Date(baseMs + delays.ACCEPTED).toISOString();
    case 'PREPARING':
      return new Date(baseMs + delays.PREPARING).toISOString();
    case 'OUT_FOR_DELIVERY':
      return new Date(baseMs + delays.OUT_FOR_DELIVERY).toISOString();
    case 'DELIVERED':
    case 'CANCELLED':
      return null;
  }
}

/**
 * Creates the Order Lifecycle & Simulator service implementing `OrdersPort`
 * plus bounded polling (`pollDueOnce` and `startSimulatorPoller`).
 */
export function createOrdersService(deps: OrdersServiceDeps): OrdersService {
  const { db, clock } = deps;
  const config: OrdersConfig = {
    delaysMs: {
      ...DEFAULT_DELAYS_MS,
      ...deps.config?.delaysMs
    },
    receiptTtlMs: deps.config?.receiptTtlMs ?? DEFAULT_RECEIPT_TTL_MS,
    defaultPollLimit: deps.config?.defaultPollLimit ?? DEFAULT_POLL_LIMIT,
    defaultMaxPassesPerPoll: deps.config?.defaultMaxPassesPerPoll ?? DEFAULT_MAX_PASSES_PER_POLL
  };

  async function advanceDue(orderId: string, expectedSeq: number): Promise<Order | null> {
    if (
      typeof orderId !== 'string' ||
      orderId.trim().length === 0 ||
      !Number.isSafeInteger(expectedSeq) ||
      expectedSeq < 1
    ) {
      return null;
    }

    // Worker transitions lock ONLY purchase:<orderId> (never owner:) per LLD §5.
    return db.withTransaction([`purchase:${orderId}`], async (tx) => {
      const purchase = await tx.getPurchaseByIdInternal(orderId);
      if (!purchase) {
        return null;
      }
      if (purchase.state === 'DELIVERED' || purchase.state === 'CANCELLED') {
        return null;
      }
      if (purchase.seq !== expectedSeq) {
        return null;
      }

      const nextState = NEXT_SIMULATED_STATE[purchase.state];
      if (!nextState) {
        return null;
      }

      const nextSeq = purchase.seq + 1;
      const nextDueAt = computeNextDueAt(
        nextState,
        purchase.nextDueAt,
        clock.nowMs(),
        config.delaysMs
      );
      const occurredAt = clock.toISOString();

      const updated: PurchaseRecord = {
        ...purchase,
        state: nextState,
        seq: nextSeq,
        nextDueAt
      };
      await tx.updatePurchase(updated);
      await tx.insertOrderEvent({
        purchaseId: purchase.id,
        seq: nextSeq,
        state: nextState,
        occurredAt,
        cause: 'SIMULATE'
      });

      const lines = await tx.listPurchaseLines(purchase.id);
      return toWireOrder(updated, lines);
    });
  }

  async function pollDueOnce(limit = config.defaultPollLimit): Promise<number> {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new DomainError('INVALID_INPUT', 'Poll limit must be a positive integer');
    }

    let advancedTotal = 0;
    for (let pass = 0; pass < config.defaultMaxPassesPerPoll; pass += 1) {
      const nowIso = clock.toISOString();
      const dueItems = await db.read((tx) => tx.listDuePurchaseIds(nowIso, limit));
      if (dueItems.length === 0) {
        break;
      }

      let advancedInPass = 0;
      for (const item of dueItems) {
        try {
          const transitioned = await advanceDue(item.id, item.seq);
          if (transitioned !== null) {
            advancedTotal += 1;
            advancedInPass += 1;
          }
        } catch (err) {
          // Skip busy rows on lock timeout per LLD §6; propagate unexpected errors.
          if (err instanceof DomainError && err.code === 'TEMPORARY_FAILURE') {
            continue;
          }
          throw err;
        }
      }

      if (advancedInPass === 0) {
        break;
      }
    }

    return advancedTotal;
  }

  return {
    async trackOrder(actor: Actor, orderId: string): Promise<Order> {
      const parsed = TrackSchema.safeParse({ order_id: orderId });
      if (!parsed.success) {
        throw new DomainError('INVALID_INPUT', 'Invalid order_id');
      }

      return db.read(async (tx) => {
        const purchase = await tx.getPurchaseById(actor.owner, orderId);
        if (!purchase) {
          throw new DomainError('NOT_FOUND', 'Order not found');
        }
        const lines = await tx.listPurchaseLines(purchase.id);
        return toWireOrder(purchase, lines);
      });
    },

    async cancelOrder(actor: Actor, orderId: string, requestId?: string): Promise<Order> {
      const candidateInput =
        requestId !== undefined
          ? { order_id: orderId, request_id: requestId }
          : { order_id: orderId };
      const parsed = CancelSchema.safeParse(candidateInput);
      if (!parsed.success) {
        throw new DomainError('INVALID_INPUT', 'Invalid cancel_order input');
      }

      const payloadDigest = sha256Hex(JSON.stringify({ order_id: orderId }));

      return db.withTransaction([`owner:${actor.owner}`, `purchase:${orderId}`], async (tx) => {
        if (requestId !== undefined) {
          const existingReceipt = await tx.getReceipt(actor.owner, 'cancel_order', requestId);
          if (existingReceipt && Date.parse(existingReceipt.expiresAt) > clock.nowMs()) {
            if (existingReceipt.origin !== actor.channel) {
              throw new DomainError(
                'FORBIDDEN_ORIGIN',
                'Request key cannot be replayed from a different channel'
              );
            }
            if (existingReceipt.payloadDigest !== payloadDigest) {
              throw new DomainError(
                'REQUEST_CONFLICT',
                'Request key reused with a different order_id'
              );
            }
            return OrderSchema.parse(existingReceipt.safeResult);
          }
        }

        const purchase = await tx.getPurchaseById(actor.owner, orderId);
        if (!purchase) {
          throw new DomainError('NOT_FOUND', 'Order not found');
        }

        const saveReceiptIfRequested = async (resultOrder: Order): Promise<void> => {
          if (requestId === undefined) return;
          const nowMs = clock.nowMs();
          await tx.upsertReceipt({
            owner: actor.owner,
            origin: actor.channel,
            operation: 'cancel_order',
            requestKey: requestId,
            payloadDigest,
            resourceId: purchase.id,
            outcomeCode: 'CANCELLED',
            safeResult: resultOrder,
            expiresAt: new Date(nowMs + config.receiptTtlMs).toISOString(),
            createdAt: new Date(nowMs).toISOString()
          });
        };

        if (purchase.state === 'CANCELLED') {
          const lines = await tx.listPurchaseLines(purchase.id);
          const existingCancelled = toWireOrder(purchase, lines);
          await saveReceiptIfRequested(existingCancelled);
          return existingCancelled;
        }

        if (purchase.state !== 'PLACED' && purchase.state !== 'ACCEPTED') {
          throw new DomainError(
            'CANCEL_WINDOW_CLOSED',
            `Cannot cancel order in ${purchase.state} state`
          );
        }

        const nextSeq = purchase.seq + 1;
        const occurredAt = clock.toISOString();
        const updated: PurchaseRecord = {
          ...purchase,
          state: 'CANCELLED',
          seq: nextSeq,
          nextDueAt: null
        };
        await tx.updatePurchase(updated);
        await tx.insertOrderEvent({
          purchaseId: purchase.id,
          seq: nextSeq,
          state: 'CANCELLED',
          occurredAt,
          cause: 'CANCEL'
        });

        const lines = await tx.listPurchaseLines(purchase.id);
        const cancelledOrder = toWireOrder(updated, lines);
        await saveReceiptIfRequested(cancelledOrder);
        return cancelledOrder;
      });
    },

    advanceDue,

    async readEvents(actor: Actor, orderId: string, afterSeq?: number): Promise<OrderEvent[]> {
      const parsed = TrackSchema.safeParse({ order_id: orderId });
      if (!parsed.success) {
        throw new DomainError('INVALID_INPUT', 'Invalid order_id');
      }

      return db.read(async (tx) => {
        const purchase = await tx.getPurchaseById(actor.owner, orderId);
        if (!purchase) {
          throw new DomainError('NOT_FOUND', 'Order not found');
        }

        if (afterSeq === undefined) {
          const lines = await tx.listPurchaseLines(purchase.id);
          const events = await tx.listOrderEvents(purchase.id);
          const snapshotEvent: OrderEvent = {
            event: 'snapshot',
            data: toWireOrder(purchase, lines)
          };
          return [snapshotEvent, ...events.map(toWireStatusEvent)];
        }

        if (!Number.isSafeInteger(afterSeq) || afterSeq < 1 || afterSeq > purchase.seq) {
          const lines = await tx.listPurchaseLines(purchase.id);
          return [
            {
              event: 'snapshot',
              data: toWireOrder(purchase, lines)
            }
          ];
        }

        const incremental = await tx.listOrderEvents(purchase.id, afterSeq);
        return incremental.map(toWireStatusEvent);
      });
    },

    pollDueOnce,

    startSimulatorPoller(intervalMs = 1000): () => void {
      if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
        throw new DomainError('INVALID_INPUT', 'Poller intervalMs must be positive');
      }

      let stopped = false;
      let inFlight = false;

      const tick = async (): Promise<void> => {
        if (stopped || inFlight) {
          return;
        }
        inFlight = true;
        try {
          await pollDueOnce();
        } catch (err) {
          deps.logger?.warn('orders.simulator_poll_failed', {
            data: { error: err instanceof Error ? err.message : String(err) }
          });
        } finally {
          inFlight = false;
        }
      };

      const timer = setInterval(() => {
        void tick();
      }, intervalMs);
      timer.unref();

      return () => {
        if (stopped) {
          return;
        }
        stopped = true;
        clearInterval(timer);
      };
    }
  };
}
