import { describe, expect, it } from 'vitest';
import {
  CartSchema,
  ConversationSchema,
  DecisionSchema,
  EditSchema,
  ErrorSchema,
  MCP_TOOL_NAMES,
  OrderEventSchema,
  OrderSchema,
  PlaceSchema,
  ProfileInputSchema,
  ProfileWriteSchema,
  ProposalSchema,
  PublicQuoteSchema,
  QuestionSchema,
  QuoteSchema,
  TurnEventSchema,
  TurnSchema,
  assertNoLeakedSecrets,
  loadFrozenOpenApi
} from '../harness/contracts.js';

describe('TCONTRACT · OpenAPI v0.1.2 & MCP 2025-11-25 schema validation', () => {
  it('enforces all 8 MCP tool schemas and Streamable HTTP endpoint metadata', () => {
    const spec = loadFrozenOpenApi();
    expect(spec['x-mcp'].endpoint).toBe('/mcp');
    expect(spec['x-mcp'].protocol).toBe('2025-11-25');
    expect(spec['x-mcp'].tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
    for (const tool of spec['x-mcp'].tools) {
      expect(tool.inputSchema).toBeDefined();
      expect(tool.outputSchema).toBeDefined();
    }
  });

  it('validates all 8 Edit union variants and rejects malformed combinations', () => {
    const ref = { cart_id: 'C1', cart_rev: 2 };
    expect(EditSchema.safeParse({ dish_id: 'D0001' }).success).toBe(true);
    expect(EditSchema.safeParse({ dish_id: 'D0001', action: 'ADD', quantity: 2 }).success).toBe(
      true
    );
    expect(
      EditSchema.safeParse({ action: 'SET', expected: ref, dish_id: 'D0001', quantity: 2 }).success
    ).toBe(true);
    expect(
      EditSchema.safeParse({ action: 'REMOVE', expected: ref, dish_id: 'D0001' }).success
    ).toBe(true);
    expect(
      EditSchema.safeParse({
        action: 'SWAP',
        expected: ref,
        dish_id: 'D0001',
        replacement_dish_id: 'D0003'
      }).success
    ).toBe(true);
    expect(
      EditSchema.safeParse({
        action: 'SWITCH',
        expected: ref,
        dish_id: 'D0027',
        switch_confirmed: true
      }).success
    ).toBe(true);
    expect(EditSchema.safeParse({ action: 'CLEAR', expected: ref }).success).toBe(true);
    expect(
      EditSchema.safeParse({ action: 'ABANDON', expected: ref, end_task_confirmed: true }).success
    ).toBe(true);
    expect(
      EditSchema.safeParse({
        action: 'CONSTRAINTS',
        expected: ref,
        task: { exclude_allergens: ['dairy'], max_total: 350, exclusive: true }
      }).success
    ).toBe(true);

    // Negative cases: unconfirmed switch/abandon, fraction quantity, extra price field
    expect(
      EditSchema.safeParse({
        action: 'SWITCH',
        expected: ref,
        dish_id: 'D0027',
        switch_confirmed: false
      }).success
    ).toBe(false);
    expect(
      EditSchema.safeParse({ action: 'ABANDON', expected: ref, end_task_confirmed: false }).success
    ).toBe(false);
    expect(EditSchema.safeParse({ dish_id: 'D0001', quantity: 1.5 }).success).toBe(false);
    expect(EditSchema.safeParse({ dish_id: 'D0001', quantity: 0 }).success).toBe(false);
    expect(EditSchema.safeParse({ dish_id: 'D0001', quantity: 101 }).success).toBe(false);
    expect(EditSchema.safeParse({ dish_id: 'D0001', price: 1 }).success).toBe(false);
  });

  it('validates Place, Decision, ProfileInput, ProfileWrite, and Task schemas', () => {
    expect(PlaceSchema.safeParse({ confirmation_id: 'P1' }).success).toBe(true);
    expect(PlaceSchema.safeParse({ confirmation_id: 'P1', action: 'BUDGET' }).success).toBe(true);
    expect(
      PlaceSchema.safeParse({ confirmation_id: 'P1', action: 'HIGH', challenge: 'H1' }).success
    ).toBe(true);
    expect(PlaceSchema.safeParse({ confirmation_id: 'P1', action: 'HIGH' }).success).toBe(false);
    expect(
      PlaceSchema.safeParse({ confirmation_id: 'P1', action: 'STATUS', request_id: 'r1' }).success
    ).toBe(false);

    expect(
      DecisionSchema.safeParse({
        outcome: 'APPROVAL_REQUIRED',
        confirmation_id: 'P1',
        total: 2114,
        expires_at: '2026-12-26T12:05:00Z',
        step: 'BUDGET'
      }).success
    ).toBe(true);
    expect(
      DecisionSchema.safeParse({
        outcome: 'APPROVAL_REQUIRED',
        confirmation_id: 'P1',
        total: 2114,
        expires_at: '2026-12-26T12:05:00Z',
        step: 'HIGH'
      }).success
    ).toBe(false); // missing required challenge for HIGH/NORMAL

    expect(
      ProfileInputSchema.safeParse({
        diet: 'eggetarian',
        city: 'Bengaluru',
        allergens: ['peanut'],
        budget: 500
      }).success
    ).toBe(true);
    expect(
      ProfileInputSchema.safeParse({
        diet: 'vegan',
        city: 'Bengaluru',
        allergens: [],
        budget: 500
      }).success
    ).toBe(false);
    expect(
      ProfileInputSchema.safeParse({
        diet: 'veg',
        city: 'Bengaluru',
        allergens: [],
        budget: 12.345
      }).success
    ).toBe(false);
    expect(
      ProfileWriteSchema.safeParse({
        diet: 'veg',
        city: 'Pune',
        allergens: [],
        budget: 500,
        address: { label: 'Home', lat: 18.51, lng: 73.87 },
        expected_profile_rev: 1
      }).success
    ).toBe(true);
  });

  it('validates Turn, TurnEvent, OrderEvent, Conversation, and zero secret leaks in PublicQuote', () => {
    expect(
      TurnSchema.safeParse({
        client_turn_key: 'k1',
        input: { action: 'ANSWER', payload: { yes: true } }
      }).success
    ).toBe(false); // missing question_id

    expect(
      TurnSchema.safeParse({
        client_turn_key: 'k1',
        question_id: 'Q1',
        input: { action: 'ANSWER', payload: { yes: true } }
      }).success
    ).toBe(true);

    const sampleCart = CartSchema.parse({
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
          unit_price: 343,
          line_total: 343
        }
      ],
      totals: { subtotal: 343, fees: 0, total: 343, currency: 'INR' },
      task: {},
      eta_minutes: 25,
      review_required: false,
      violations: []
    });

    const pubQuote = PublicQuoteSchema.parse({
      expires_at: '2026-12-26T12:05:00Z',
      cart: sampleCart,
      address: { label: 'Sim', lat: 12.968014, lng: 77.587095, simulated: true },
      high_required: false,
      effective_diet_types: ['veg'],
      require_jain: false,
      exclude_allergens: []
    });
    const question = QuestionSchema.parse({
      question_id: 'Q1',
      step: 'NORMAL',
      quote: pubQuote
    });
    const conv = ConversationSchema.parse({
      conversation_id: 'CONV1',
      cart: sampleCart,
      latest_turn_id: 'T1',
      pending_question: question
    });
    assertNoLeakedSecrets(conv);

    const quote = QuoteSchema.parse({
      ...pubQuote,
      confirmation_id: 'CONF1',
      step: 'NORMAL'
    });
    expect(quote.confirmation_id).toBe('CONF1');

    const evt = TurnEventSchema.parse({
      turn_id: 'T1',
      seq: 1,
      type: 'question',
      payload: question
    });
    assertNoLeakedSecrets(evt);

    const orderEvt = OrderEventSchema.parse({
      event: 'status',
      data: {
        order_id: 'ORD1',
        status: 'PREPARING',
        seq: 3,
        occurred_at: '2026-12-26T12:01:00Z'
      }
    });
    expect(orderEvt.event).toBe('status');

    const validOrder = OrderSchema.parse({
      order_id: 'ORD1',
      restaurant_id: 'R001',
      restaurant_name: 'Dosa Corner',
      lines: sampleCart.lines,
      totals: sampleCart.totals,
      address: pubQuote.address,
      eta_minutes: 25,
      placed_at: '2026-12-26T12:00:30Z',
      status: 'PLACED',
      seq: 1
    });
    expect(validOrder.seq).toBe(1);

    ErrorSchema.parse({
      error: {
        code: 'ALLERGEN_CONFLICT',
        message: 'Dish contains peanut',
        retryable: false,
        trace_id: 'tr_1'
      }
    });

    // Proposal schema check
    expect(ProposalSchema.safeParse({ intent: 'CLARIFY' }).success).toBe(true);
    expect(ProposalSchema.safeParse({ intent: 'SET', target: 'dosa', quantity: 2 }).success).toBe(
      false
    ); // missing source_spans
  });
});
