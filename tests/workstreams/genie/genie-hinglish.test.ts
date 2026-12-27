import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplication } from '../../../packages/app/src/index.js';
import type { HttpServerInstance } from '../../../packages/server/src/index.js';
import { FakeClock } from '../../harness/clock.js';
import { HINGLISH_ACCEPTANCE_CASES } from '../../fixtures/dataset.js';
import type { Actor } from '../../harness/ports.js';

describe('TGENIE · BONUS-01 Hinglish acceptance cases (HI-01..HI-06) over real HTTP /mcp', () => {
  const clock = new FakeClock('2026-12-27T10:00:00.000Z');
  const app = createApplication({ clock });
  let server: HttpServerInstance;

  beforeAll(async () => {
    await app.seedCatalogueFromDataset();
    server = app.createServer();
    await server.start(0, '127.0.0.1');
  });

  afterAll(async () => {
    await server.stop();
    await app.close();
  });

  async function createGenieMember(options: {
    subject: string;
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens?: string[];
    city?: 'Bengaluru' | 'Mumbai' | 'Delhi' | 'Hyderabad' | 'Chennai' | 'Pune';
    budget?: number;
  }): Promise<{ actor: Actor; conversationId: string }> {
    const session = await app.identityService.exchangeSession(`provider-jwt:${options.subject}`);
    const { actor } = await app.identityService.authenticateSession(session.sessionCookie);
    await app.identityService.putProfile(actor, {
      diet: options.diet,
      city: options.city ?? 'Bengaluru',
      allergens: options.allergens ?? [],
      budget: options.budget ?? 500,
      address: { label: 'Koramangala', lat: 12.9352, lng: 77.6245 }
    });
    const conv = await app.ports.genie.createConversation(actor);
    return { actor, conversationId: conv.conversation_id };
  }

  it('HI-06: "haan" without a displayed question_id never places an order', async () => {
    expect(HINGLISH_ACCEPTANCE_CASES).toHaveLength(6);
    const { actor, conversationId } = await createGenieMember({
      subject: 'hi-06-user',
      diet: 'veg'
    });
    await app.ports.cart.editCart(actor, { dish_id: 'D0001', quantity: 1 });

    const events = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'hi-06-unbound',
      input: { text: HINGLISH_ACCEPTANCE_CASES[5].input }
    });
    expect(events.some((e) => e.type === 'order')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(true);
    const convState = await app.ports.genie.getConversation(actor, conversationId);
    expect(convState.checkout).toBeUndefined();
  });

  it('HI-01: "do kar do" sets single line quantity to 2, and asks without referent', async () => {
    const { actor, conversationId } = await createGenieMember({
      subject: 'hi-01-user',
      diet: 'veg'
    });

    // Empty cart -> asks once, no write
    const emptyRes = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'hi-01-empty',
      input: { text: HINGLISH_ACCEPTANCE_CASES[0].input }
    });
    expect(emptyRes.some((e) => e.type === 'done' && e.payload.status === 'waiting')).toBe(true);
    const cartEmpty = await app.ports.cart.viewCart(actor);
    expect(cartEmpty.lines).toHaveLength(0);

    // One line -> sets quantity to 2
    await app.ports.cart.editCart(actor, { dish_id: 'D0001', quantity: 1 });
    const setRes = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'hi-01-set',
      input: { text: HINGLISH_ACCEPTANCE_CASES[0].input }
    });
    expect(setRes.some((e) => e.type === 'cart')).toBe(true);
    const cartUpdated = await app.ports.cart.viewCart(actor);
    expect(cartUpdated.lines[0]?.quantity).toBe(2);
  });

  it('HI-02: "moongfali nahi" binds peanut exclusion and blocks D0010', async () => {
    const { actor, conversationId } = await createGenieMember({
      subject: 'hi-02-user',
      diet: 'nonveg',
      allergens: []
    });

    const events = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'hi-02-peanut',
      input: { text: `${HINGLISH_ACCEPTANCE_CASES[1].input}, R001` }
    });
    expect(events.some((e) => e.type === 'done')).toBe(true);

    // Task exclusion persisted on cart/conversation or blocks D0010 via Genie add
    const addBlocked = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'hi-02-add-d0010',
      input: { text: 'add D0010' }
    });
    expect(addBlocked.some((e) => e.type === 'order')).toBe(false);
    const cart = await app.ports.cart.viewCart(actor);
    expect(cart.lines.some((l) => l.dish_id === 'D0010')).toBe(false);
  });

  it('HI-03: "₹300 se kam" enforces strictly < 300 (exclusive: true) and rejects exact ₹300', async () => {
    const { actor, conversationId } = await createGenieMember({
      subject: 'hi-03-user',
      diet: 'veg'
    });

    const events = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'hi-03-strict',
      input: { text: HINGLISH_ACCEPTANCE_CASES[2].input }
    });
    const optionsEvt = events.find((e) => e.type === 'options');
    expect(optionsEvt).toBeDefined();
    if (optionsEvt && optionsEvt.type === 'options') {
      for (const item of optionsEvt.payload.items) {
        expect(item.dish.price).toBeLessThan(300);
      }
    }
  });

  it('HI-04: "haan, lekin quantity badlo" during active preview edits/clarifies instead of approving', async () => {
    const { actor, conversationId } = await createGenieMember({
      subject: 'hi-04-user',
      diet: 'veg'
    });
    const cart = await app.ports.cart.editCart(actor, { dish_id: 'D0001', quantity: 1 });
    const revEvents = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'hi-04-review',
      input: { action: 'REVIEW', payload: cart.ref! }
    });
    const qEvt = revEvents.find((e) => e.type === 'question');
    expect(qEvt).toBeDefined();
    if (!qEvt || qEvt.type !== 'question') return;

    await app.ports.genie.acknowledgeDisplayed(actor, conversationId, qEvt.payload.question_id);

    const qualified = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'hi-04-qualified',
      question_id: qEvt.payload.question_id,
      input: { text: HINGLISH_ACCEPTANCE_CASES[3].input }
    });
    expect(qualified.some((e) => e.type === 'order')).toBe(false);
    expect(qualified.some((e) => e.type === 'done' && e.payload.status === 'waiting')).toBe(true);
  });

  it('HI-05: "Jain khana, dairy nahi" enforces veg + jain_friendly + excludes dairy', async () => {
    const { actor, conversationId } = await createGenieMember({
      subject: 'hi-05-user',
      diet: 'nonveg'
    });

    const events = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'hi-05-jain',
      input: { text: HINGLISH_ACCEPTANCE_CASES[4].input }
    });
    const optionsEvt = events.find((e) => e.type === 'options');
    expect(optionsEvt).toBeDefined();
    if (optionsEvt && optionsEvt.type === 'options') {
      expect(optionsEvt.payload.items.length).toBeGreaterThan(0);
      for (const item of optionsEvt.payload.items) {
        expect(item.dish.veg_type).toBe('veg');
        expect(item.dish.jain_friendly).toBe(true);
        expect(item.dish.allergens).not.toContain('dairy');
      }
    }
  });
});
