import { beforeAll, describe, expect, it } from 'vitest';
import { createApplication } from '../../packages/app/src/index.js';
import {
  CartSchema,
  DecisionSchema,
  OrderSchema,
  PublicQuoteSchema,
  QuoteSchema
} from '../harness/contracts.js';
import { type Actor } from '../harness/ports.js';
import { expectDomainErrorCode } from '../harness/assertions.js';

describe('TCONTRACT · Producer-consumer compatibility across MCP, Commerce HTTP, and Genie', () => {
  const app = createApplication();
  const ports = app.ports;
  let evalActor: Actor;
  let placedOrderId: string;

  beforeAll(async () => {
    await app.seedCatalogueFromDataset();
    const tok = await ports.identity.issueEvaluation({
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
      budget: 500
    });
    evalActor = await ports.identity.authenticateBearer(tok.token);
  });

  it('producer (CAT) search & menu output conforms to Results/Menu wire contract for consumer (EDGE/GENIE)', async () => {
    const res = await ports.catalogue.searchRestaurants(evalActor, {
      city: 'Bengaluru',
      veg_only: true,
      max_price: 300,
      max_eta: 30
    });
    expect(res.results.length).toBeGreaterThan(0);
    expect(res.results[0]?.restaurant.restaurant_id).toMatch(/^R\d{3}$/);

    const menu = await ports.catalogue.getMenu(evalActor, { restaurant_id: 'R001' });
    expect(menu.restaurant.restaurant_id).toBe('R001');
    expect(menu.dishes.length).toBe(20);
    expect(menu.next_cursor).not.toBeNull();
    const menuPage2 = await ports.catalogue.getMenu(evalActor, {
      restaurant_id: 'R001',
      cursor: menu.next_cursor!
    });
    expect(menuPage2.dishes.length).toBe(5);
    expect(menuPage2.next_cursor).toBeNull();
  });

  it('producer (CART) edit response conforms to CartSchema for consumer (WEB/GENIE)', async () => {
    const cart = await ports.cart.editCart(evalActor, { dish_id: 'D0001', quantity: 1 });
    CartSchema.parse(cart);
    expect(cart.ref?.cart_rev).toBeGreaterThanOrEqual(2);
    expect(cart.totals.currency).toBe('INR');
  });

  it('producer (CHECK) preview & place conform to QuoteSchema/DecisionSchema and prevent cross-channel reuse', async () => {
    const convId = 'conv-pc-1';
    const turnId = 'turn-pc-1';
    const questionId = 'q-pc-1';
    const nowIso = app.clock.toISOString();
    const expiresIso = new Date(app.clock.nowMs() + 5 * 60 * 1000).toISOString();

    await app.db.withTransaction([`owner:${evalActor.owner}`], async (tx) => {
      await tx.insertConversation({
        id: convId,
        owner: evalActor.owner,
        rev: 1,
        currentTurnId: null,
        currentQuestionId: null,
        pendingKind: null,
        pendingPreviewId: null,
        pendingCartId: null,
        expectedCartRev: null,
        references: null,
        taskContext: null,
        expiresAt: new Date(app.clock.nowMs() + 24 * 60 * 60 * 1000).toISOString(),
        createdAt: nowIso,
        updatedAt: nowIso
      });
    });

    const genieActor: Actor = {
      owner: evalActor.owner,
      accountKind: evalActor.accountKind,
      credentialId: 'cred-genie-pc-1',
      channel: 'GENIE',
      conversationId: convId
    };

    const quote = await ports.checkout.previewOrder(genieActor, {});
    QuoteSchema.parse(quote);
    // Consumer (WEB) projection strips confirmation_id and step
    const { confirmation_id: _cid, step: _step, ...rest } = quote;
    PublicQuoteSchema.parse(rest);

    // Same owner on EXTERNAL channel cannot consume a GENIE-origin preview
    await expectDomainErrorCode(
      ports.checkout.placeOrder(evalActor, { confirmation_id: quote.confirmation_id }),
      ['NOT_FOUND', 'FORBIDDEN_ORIGIN', 'INVALID_STEP']
    );

    // Bind displayed question + running turn for GENIE placement (simulating Genie controller)
    await app.db.withTransaction([`owner:${evalActor.owner}`, `conv:${convId}`], async (tx) => {
      await tx.insertQuestion({
        id: questionId,
        owner: evalActor.owner,
        conversationId: convId,
        previewId: quote.confirmation_id,
        step: quote.step,
        displayedAt: nowIso,
        expiresAt: expiresIso,
        status: 'DISPLAYED',
        answerTurnId: null,
        createdAt: nowIso
      });
      await tx.insertTurn({
        id: turnId,
        owner: evalActor.owner,
        conversationId: convId,
        ordinal: 1,
        clientTurnKey: 'pc-turn-1',
        submittedQuestionId: questionId,
        inputFingerprint: 'fp-pc-1',
        attemptedPreviewId: quote.confirmation_id,
        checkoutState: 'PENDING',
        resultingOrderId: null,
        state: 'RUNNING',
        inputText: 'yes',
        displayResult: null,
        toolSummary: null,
        leaseUntil: expiresIso,
        createdAt: nowIso,
        updatedAt: nowIso
      });
      const conv = (await tx.getConversationById(evalActor.owner, convId))!;
      await tx.updateConversation({
        ...conv,
        currentTurnId: turnId,
        currentQuestionId: questionId,
        pendingKind: 'CHECKOUT',
        pendingPreviewId: quote.confirmation_id,
        updatedAt: nowIso
      });
    });

    const decision = await ports.checkout.placeOrder(
      genieActor,
      { confirmation_id: quote.confirmation_id },
      { conversationId: convId, turnId, questionId }
    );
    DecisionSchema.parse(decision);
    if (decision.outcome !== 'PLACED') {
      throw new Error(`Expected PLACED decision, got ${decision.outcome}`);
    }
    placedOrderId = decision.order.order_id;
  });

  it('producer (LIFE) track & cancel conform to OrderSchema', async () => {
    const order = await ports.orders.trackOrder(evalActor, placedOrderId);
    OrderSchema.parse(order);
    const cancelled = await ports.orders.cancelOrder(evalActor, placedOrderId, 'pc-cancel-1');
    OrderSchema.parse(cancelled);
    expect(cancelled.status).toBe('CANCELLED');
  });
});
