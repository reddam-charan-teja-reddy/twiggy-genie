import type {
  Cart,
  Dish,
  Order,
  OrderEvent,
  PublicQuote,
  Question,
  Restaurant,
  TurnEvent
} from '../../contracts/src/index.js';

export interface ChatOptionItem {
  readonly option_id: string;
  readonly restaurant: Restaurant;
  readonly dish: Dish;
}

export interface ChatMessage {
  readonly id: string;
  readonly sender: 'diner' | 'genie' | 'system';
  readonly text: string;
}

export interface ToolTraceRow {
  readonly name: string;
  readonly status: 'running' | 'ok' | 'error';
  readonly summary: string;
}

export interface TrackedOrderState {
  readonly order: Order;
  readonly history: ReadonlyArray<{
    readonly status: Order['status'];
    readonly seq: number;
    readonly occurred_at: string;
  }>;
}

export interface WebConversationState {
  readonly messages: readonly ChatMessage[];
  readonly toolTrace: readonly ToolTraceRow[];
  readonly options: readonly ChatOptionItem[];
  readonly cart: Cart | null;
  readonly pendingQuestion: Question | null;
  readonly displayedQuestionId: string | null;
  readonly checkoutState: 'PENDING' | 'UNKNOWN' | 'NOT_PLACED' | 'PLACED' | null;
  readonly trackedOrder: TrackedOrderState | null;
  readonly lastError: string | null;
}

export function createInitialWebState(): WebConversationState {
  return {
    messages: [],
    toolTrace: [],
    options: [],
    cart: null,
    pendingQuestion: null,
    displayedQuestionId: null,
    checkoutState: null,
    trackedOrder: null,
    lastError: null
  };
}

export function formatInr(amount: number): string {
  return `₹${amount.toLocaleString('en-IN')}`;
}

export function getApprovalButtonLabel(step: Question['step'], quote: PublicQuote): string {
  const formattedTotal = formatInr(quote.cart.totals.total);
  if (step === 'BUDGET') {
    return `Allow ${formattedTotal} for this order`;
  }
  if (step === 'NORMAL') {
    return quote.high_required
      ? `Continue to final check for ${formattedTotal}`
      : `Place order for ${formattedTotal}`;
  }
  return `Confirm and place order for ${formattedTotal}`;
}

export function isApprovalActionEnabled(
  question: Question | null,
  displayedQuestionId: string | null,
  submitting: boolean
): boolean {
  if (!question || submitting) return false;
  return displayedQuestionId === question.question_id;
}

export function parseSseDataLines<T>(rawSse: string): T[] {
  const out: T[] = [];
  for (const chunk of rawSse.split(/\r?\n\r?\n/)) {
    const dataText = chunk
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('\n');
    if (!dataText) continue;
    out.push(JSON.parse(dataText) as T);
  }
  return out;
}

export function applyOrderSseEvent(
  current: TrackedOrderState | null,
  evt: OrderEvent
): TrackedOrderState {
  if (evt.event === 'snapshot') {
    const sameOrder = current && current.order.order_id === evt.data.order_id;
    if (sameOrder && current.order.seq > evt.data.seq) return current;
    const existingHistory = sameOrder ? current.history : [];
    const hasSeq = existingHistory.some((h) => h.seq === evt.data.seq);
    const nextHistory = hasSeq
      ? existingHistory
      : [
          ...existingHistory,
          { status: evt.data.status, seq: evt.data.seq, occurred_at: evt.data.placed_at }
        ].sort((a, b) => a.seq - b.seq);
    return {
      order: evt.data,
      history: nextHistory
    };
  }

  if (current && evt.data.order_id !== current.order.order_id) return current;
  if (!current || evt.data.seq <= current.order.seq) {
    return (
      current ?? {
        order: {
          order_id: evt.data.order_id,
          restaurant_id: '',
          restaurant_name: '',
          lines: [],
          totals: { subtotal: 0, fees: 0, total: 0, currency: 'INR' },
          address: { label: 'Simulated', lat: 0, lng: 0, simulated: true },
          eta_minutes: 0,
          placed_at: evt.data.occurred_at,
          status: evt.data.status,
          seq: evt.data.seq
        },
        history: [{ status: evt.data.status, seq: evt.data.seq, occurred_at: evt.data.occurred_at }]
      }
    );
  }

  return {
    order: {
      ...current.order,
      status: evt.data.status,
      seq: evt.data.seq
    },
    history: [
      ...current.history,
      { status: evt.data.status, seq: evt.data.seq, occurred_at: evt.data.occurred_at }
    ]
  };
}

export function appendDeltaText(existing: string, chunk: string): string {
  if (existing.length === 0) return chunk;
  if (chunk.length === 0) return existing;
  if (/\s$/.test(existing) || /^\s/.test(chunk)) {
    return `${existing}${chunk}`;
  }
  if (/[.!?;:]$/.test(existing) && !/^[.,!?;:)\]}]/.test(chunk)) {
    return `${existing} ${chunk}`;
  }
  return `${existing}${chunk}`;
}

export function applyTurnEvents(
  state: WebConversationState,
  events: readonly TurnEvent[]
): WebConversationState {
  let messages = [...state.messages];
  let toolTrace = [...state.toolTrace];
  let options = [...state.options];
  let cart = state.cart;
  let pendingQuestion = state.pendingQuestion;
  let displayedQuestionId = state.displayedQuestionId;
  let checkoutState = state.checkoutState;
  let trackedOrder = state.trackedOrder;
  let lastError = state.lastError;
  let assistantTextAcc = '';
  let lastTurnId = '';

  for (const evt of events) {
    lastTurnId = evt.turn_id;
    switch (evt.type) {
      case 'tool_start': {
        toolTrace.push({
          name: evt.payload.name,
          status: 'running',
          summary: `Running ${evt.payload.name}…`
        });
        break;
      }
      case 'tool_end': {
        const idx = [...toolTrace]
          .reverse()
          .findIndex((t) => t.name === evt.payload.name && t.status === 'running');
        const nextRow: ToolTraceRow = {
          name: evt.payload.name,
          status: evt.payload.ok ? 'ok' : 'error',
          summary: evt.payload.summary
        };
        if (idx >= 0) {
          const realIdx = toolTrace.length - 1 - idx;
          toolTrace[realIdx] = nextRow;
        } else {
          toolTrace.push(nextRow);
        }
        break;
      }
      case 'options': {
        options = [...evt.payload.items];
        break;
      }
      case 'cart': {
        cart = evt.payload.cart;
        if (
          pendingQuestion &&
          (cart.ref?.cart_id !== pendingQuestion.quote.cart.ref?.cart_id ||
            cart.ref?.cart_rev !== pendingQuestion.quote.cart.ref?.cart_rev ||
            cart.lines.length === 0 ||
            cart.review_required)
        ) {
          pendingQuestion = null;
          displayedQuestionId = null;
        }
        break;
      }
      case 'question': {
        pendingQuestion = evt.payload;
        displayedQuestionId = null;
        checkoutState = null;
        break;
      }
      case 'order': {
        // Tracking and cancellation also emit order events. Only retire the quoted cart.
        if (evt.payload.order.status === 'PLACED' && pendingQuestion &&
            cart?.ref && cart.ref.cart_id === pendingQuestion.quote.cart.ref?.cart_id &&
            cart.ref.cart_rev === pendingQuestion.quote.cart.ref.cart_rev) {
          cart = null;
        }
        pendingQuestion = null;
        displayedQuestionId = null;
        checkoutState = 'PLACED';
        trackedOrder = applyOrderSseEvent(trackedOrder, {
          event: 'snapshot',
          data: evt.payload.order
        });
        break;
      }
      case 'text_delta': {
        assistantTextAcc = appendDeltaText(assistantTextAcc, evt.payload.text);
        break;
      }
      case 'error': {
        lastError = evt.payload.error.message;
        break;
      }
      case 'done': {
        if (evt.payload.status === 'complete' && !pendingQuestion) {
          // Clear obsolete question only if turn completed without waiting question
        }
        break;
      }
    }
  }

  if (assistantTextAcc.length > 0) {
    const turnMsgId = `genie-turn-${lastTurnId || messages.length + 1}`;
    const lastMsg = messages.at(-1);
    if (lastTurnId && lastMsg && lastMsg.id === turnMsgId && lastMsg.sender === 'genie') {
      messages[messages.length - 1] = {
        ...lastMsg,
        text: appendDeltaText(lastMsg.text, assistantTextAcc)
      };
    } else if (assistantTextAcc.trim().length > 0) {
      messages.push({
        id: turnMsgId,
        sender: 'genie',
        text: assistantTextAcc.trimStart()
      });
    }
  }

  return {
    messages,
    toolTrace,
    options,
    cart,
    pendingQuestion,
    displayedQuestionId,
    checkoutState,
    trackedOrder,
    lastError
  };
}
