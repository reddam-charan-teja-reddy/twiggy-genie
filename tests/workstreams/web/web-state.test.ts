import { describe, expect, it } from 'vitest';
import {
  applyOrderSseEvent,
  applyTurnEvents,
  createInitialWebState,
  getApprovalButtonLabel,
  isApprovalActionEnabled,
  parseSseDataLines
} from '../../../packages/web/src/state.js';
import type { Order, PublicQuote, Question, TurnEvent } from '../../harness/contracts.js';

function makePublicQuote(total: number, highRequired: boolean): PublicQuote {
  return {
    expires_at: '2026-12-27T12:05:00.000Z',
    cart: {
      ref: { cart_id: 'C1', cart_rev: 2 },
      restaurant: {
        restaurant_id: 'R001',
        name: 'Dosa Corner',
        city: 'Bengaluru',
        cuisine: 'South Indian',
        rating: 4.3,
        is_open: true,
        open_hours: '10:00-23:00'
      },
      lines: [
        {
          dish_id: 'D0001',
          name: 'Masala Dosa',
          veg_type: 'veg',
          jain_friendly: false,
          allergens: [],
          quantity: 1,
          unit_price: total,
          line_total: total
        }
      ],
      totals: { subtotal: total, fees: 0, total, currency: 'INR' },
      task: {},
      eta_minutes: 25,
      review_required: false,
      violations: []
    },
    address: { label: 'Home', lat: 12.97, lng: 77.59, simulated: true },
    high_required: highRequired,
    effective_diet_types: ['veg'],
    require_jain: false,
    exclude_allergens: []
  };
}

describe('TWEB · Pure UI state reduction, approval copy, DISPLAYED gating & SSE merge', () => {
  it('generates exact UX.md step copy for ₹343 and ₹2,114 quotes', () => {
    expect(getApprovalButtonLabel('BUDGET', makePublicQuote(2114, true))).toBe(
      'Allow ₹2,114 for this order'
    );
    expect(getApprovalButtonLabel('NORMAL', makePublicQuote(2114, true))).toBe(
      'Continue to final check for ₹2,114'
    );
    expect(getApprovalButtonLabel('NORMAL', makePublicQuote(343, false))).toBe(
      'Place order for ₹343'
    );
    expect(getApprovalButtonLabel('HIGH', makePublicQuote(2114, true))).toBe(
      'Confirm and place order for ₹2,114'
    );
  });

  it('requires DISPLAYED ack before enabling approval buttons and disables while submitting', () => {
    const q: Question = {
      question_id: 'q-1',
      step: 'NORMAL',
      quote: makePublicQuote(343, false)
    };
    expect(isApprovalActionEnabled(q, null, false)).toBe(false);
    expect(isApprovalActionEnabled(q, 'q-other', false)).toBe(false);
    expect(isApprovalActionEnabled(q, 'q-1', true)).toBe(false);
    expect(isApprovalActionEnabled(q, 'q-1', false)).toBe(true);
  });

  it('reduces streaming TurnEvents into messages, tool trace, options, cart, pending question, and order', () => {
    let state = createInitialWebState();
    const q: Question = {
      question_id: 'q-stream-1',
      step: 'NORMAL',
      quote: makePublicQuote(343, false)
    };
    const events: TurnEvent[] = [
      { turn_id: 't1', seq: 1, type: 'tool_start', payload: { name: 'preview_order' } },
      {
        turn_id: 't1',
        seq: 2,
        type: 'tool_end',
        payload: { name: 'preview_order', ok: true, summary: 'Prepared NORMAL preview for ₹343' }
      },
      { turn_id: 't1', seq: 3, type: 'cart', payload: { cart: q.quote.cart } },
      { turn_id: 't1', seq: 4, type: 'question', payload: q },
      { turn_id: 't1', seq: 5, type: 'text_delta', payload: { text: 'Confirm to place?' } },
      { turn_id: 't1', seq: 6, type: 'done', payload: { status: 'waiting' } }
    ];

    state = applyTurnEvents(state, events);
    expect(state.pendingQuestion?.question_id).toBe('q-stream-1');
    expect(state.cart?.totals.total).toBe(343);
    expect(state.toolTrace).toHaveLength(1);
    expect(state.messages.at(-1)?.text).toContain('Confirm to place?');
    expect(state.displayedQuestionId).toBeNull();

    // Subsequent cart edit advancing cart_rev clears stale pendingQuestion & displayedQuestionId
    state = { ...state, displayedQuestionId: 'q-stream-1' };
    const editedCart = {
      ...q.quote.cart,
      ref: { cart_id: 'C1', cart_rev: 3 }
    };
    state = applyTurnEvents(state, [
      { turn_id: 't2', seq: 1, type: 'cart', payload: { cart: editedCart } },
      { turn_id: 't2', seq: 2, type: 'done', payload: { status: 'complete' } }
    ]);
    expect(state.cart?.ref?.cart_rev).toBe(3);
    expect(state.pendingQuestion).toBeNull();
    expect(state.displayedQuestionId).toBeNull();

    // Incremental single-event reduction merges text_delta within the same turn_id cleanly
    let incState = createInitialWebState();
    incState = applyTurnEvents(incState, [
      { turn_id: 't3', seq: 1, type: 'text_delta', payload: { text: 'Part 1.' } }
    ]);
    incState = applyTurnEvents(incState, [
      { turn_id: 't3', seq: 2, type: 'text_delta', payload: { text: 'Part 2.' } }
    ]);
    expect(incState.messages).toHaveLength(1);
    expect(incState.messages[0]?.text).toBe('Part 1. Part 2.');

    // Batch vs incremental text_delta parity for sentence chunks and sub-word tokens
    const batchSentence = applyTurnEvents(createInitialWebState(), [
      { turn_id: 't4', seq: 1, type: 'text_delta', payload: { text: 'Part 1.' } },
      { turn_id: 't4', seq: 2, type: 'text_delta', payload: { text: 'Part 2.' } }
    ]);
    expect(batchSentence.messages[0]?.text).toBe(incState.messages[0]?.text);

    const tokenEvents: TurnEvent[] = [
      { turn_id: 't5', seq: 1, type: 'text_delta', payload: { text: 'Hel' } },
      { turn_id: 't5', seq: 2, type: 'text_delta', payload: { text: 'lo ' } },
      { turn_id: 't5', seq: 3, type: 'text_delta', payload: { text: 'world!' } }
    ];
    const batchTokens = applyTurnEvents(createInitialWebState(), tokenEvents);
    let incTokens = createInitialWebState();
    for (const ev of tokenEvents) {
      incTokens = applyTurnEvents(incTokens, [ev]);
    }
    expect(batchTokens.messages[0]?.text).toBe('Hello world!');
    expect(incTokens.messages[0]?.text).toBe('Hello world!');
  });

  it('parses SSE chunks and deduplicates out-of-order OrderEvents by seq', () => {
    const raw =
      'data: {"turn_id":"t1","seq":1,"type":"text_delta","payload":{"text":"Hello"}}\n\n' +
      'data: {"turn_id":"t1","seq":2,"type":"done","payload":{"status":"complete"}}\n\n';
    const parsed = parseSseDataLines<TurnEvent>(raw);
    expect(parsed).toHaveLength(2);

    const baseOrder: Order = {
      order_id: 'ord_1',
      restaurant_id: 'R001',
      restaurant_name: 'Dosa Corner',
      lines: makePublicQuote(343, false).cart.lines,
      totals: { subtotal: 343, fees: 0, total: 343, currency: 'INR' },
      address: { label: 'Home', lat: 12.97, lng: 77.59, simulated: true },
      eta_minutes: 25,
      placed_at: '2026-12-27T12:00:00.000Z',
      status: 'PLACED',
      seq: 1
    };

    let tracked = applyOrderSseEvent(null, { event: 'snapshot', data: baseOrder });
    expect(tracked?.order.status).toBe('PLACED');

    // Older seq ignored
    tracked = applyOrderSseEvent(tracked, {
      event: 'status',
      data: { order_id: 'ord_1', status: 'ACCEPTED', seq: 1, occurred_at: '2026-12-27T12:00:05.000Z' }
    });
    expect(tracked?.order.status).toBe('PLACED');

    // Newer seq applied
    tracked = applyOrderSseEvent(tracked, {
      event: 'status',
      data: { order_id: 'ord_1', status: 'ACCEPTED', seq: 2, occurred_at: '2026-12-27T12:00:15.000Z' }
    });
    expect(tracked?.order.status).toBe('ACCEPTED');
    expect(tracked?.history).toHaveLength(2);
    const next = applyOrderSseEvent(tracked, { event: 'snapshot', data: { ...baseOrder, order_id: 'ord_2' } });
    expect(next.history.map(h => h.status)).toEqual(['PLACED']);
    expect(applyOrderSseEvent(next, { event: 'status', data: {
      order_id: 'ord_1', seq: 3, status: 'CANCELLED', occurred_at: baseOrder.placed_at
    } })).toEqual(next);
    const quote = makePublicQuote(343, false);
    const initial = { ...createInitialWebState(), cart: quote.cart };
    const event: TurnEvent = { type: 'order', turn_id: 'p', seq: 1, payload: { order: baseOrder } };
    expect(applyTurnEvents(initial, [event]).cart).toEqual(quote.cart);
    const pendingQuestion: Question = { question_id: 'q', step: 'NORMAL', quote };
    expect(applyTurnEvents({ ...initial, pendingQuestion }, [event]).cart).toBeNull();
  });
});
