import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApplication } from '../../../packages/app/src/index.js';
import { GenieMcpSession } from '../../../packages/genie/src/mcp-client.js';
import type { HttpServerInstance } from '../../../packages/server/src/index.js';
import { FakeClock } from '../../harness/clock.js';
import { FakeModelInterpreter } from '../../harness/fake-model.js';
import { expectDomainErrorCode } from '../../harness/assertions.js';
import { HIGH_VALUE_R005_FIXTURE, UNSEEN_INJECTION_VARIANTS } from '../../fixtures/dataset.js';
import type { Actor } from '../../harness/ports.js';

describe('TGENIE · Controller state machine, question binding, private challenge custody & recovery', () => {
  const clock = new FakeClock('2026-12-27T10:30:00.000Z');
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

  async function onboardMember(
    subject: string,
    profile: {
      diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
      city: 'Bengaluru' | 'Mumbai' | 'Delhi' | 'Hyderabad' | 'Chennai' | 'Pune';
      allergens: string[];
      budget: number;
    }
  ): Promise<{ actor: Actor; conversationId: string }> {
    const sess = await app.identityService.exchangeSession(`provider-jwt:${subject}`);
    const { actor } = await app.identityService.authenticateSession(sess.sessionCookie);
    await app.identityService.putProfile(actor, {
      ...profile,
      address: { label: `${profile.city} Desk`, lat: 18.5204, lng: 73.8567 }
    });
    const conv = await app.ports.genie.createConversation(actor);
    return { actor, conversationId: conv.conversation_id };
  }

  it('requires DISPLAYED acknowledgement before ANSWER, prevents replay, and enforces client_turn_key semantics', async () => {
    const { actor, conversationId } = await onboardMember('genie-sm-1', {
      diet: 'veg',
      city: 'Bengaluru',
      allergens: [],
      budget: 500
    });

    const cart = await app.ports.cart.editCart(actor, { dish_id: 'D0001', quantity: 1 });
    const revEvents = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'sm-review-1',
      input: { action: 'REVIEW', payload: cart.ref! }
    });
    const qEvt = revEvents.find((e) => e.type === 'question');
    expect(qEvt).toBeDefined();
    if (!qEvt || qEvt.type !== 'question') return;

    // PublicQuestion must never leak confirmation_id or challenge
    expect('confirmation_id' in qEvt.payload.quote).toBe(false);
    expect('challenge' in qEvt.payload).toBe(false);

    // Answering BEFORE acknowledgeDisplayed fails without placing
    const earlyAnswer = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'sm-early-yes',
      question_id: qEvt.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    expect(earlyAnswer.some((e) => e.type === 'order')).toBe(false);
    expect(earlyAnswer.some((e) => e.type === 'error')).toBe(true);

    // Acknowledge display, then answer YES -> PLACED
    const ack = await app.ports.genie.acknowledgeDisplayed(
      actor,
      conversationId,
      qEvt.payload.question_id
    );
    expect(ack.displayed).toBe(true);

    const placeTurn = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'sm-yes-1',
      question_id: qEvt.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    const orderEvt = placeTurn.find((e) => e.type === 'order');
    expect(orderEvt).toBeDefined();
    expect(placeTurn.some((e) => e.type === 'done' && e.payload.status === 'complete')).toBe(true);

    // Exact duplicate client_turn_key returns identical recorded events without creating a second order
    const replayTurn = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'sm-yes-1',
      question_id: qEvt.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    expect(replayTurn).toEqual(placeTurn);

    // Reusing same client_turn_key with different input throws REQUEST_CONFLICT
    await expectDomainErrorCode(
      app.ports.genie.submitTurn(actor, conversationId, {
        client_turn_key: 'sm-yes-1',
        question_id: qEvt.payload.question_id,
        input: { action: 'ANSWER', payload: { yes: false } }
      }),
      'REQUEST_CONFLICT'
    );
  });

  it('C23: R005 ₹2,114 with ₹500 budget executes BUDGET -> NORMAL -> HIGH across 3 separate displayed turns with private challenges', async () => {
    const { actor, conversationId } = await onboardMember('genie-hv-1', {
      diet: 'veg',
      city: HIGH_VALUE_R005_FIXTURE.city,
      allergens: [],
      budget: 500
    });

    await app.ports.cart.editCart(actor, { dish_id: 'D0101', quantity: 10 });
    const cart = await app.ports.cart.editCart(actor, { dish_id: 'D0106', quantity: 6 });
    expect(cart.totals.total).toBe(2114);

    // Step 1: REVIEW -> BUDGET question
    const revEvents = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'hv-review',
      input: { action: 'REVIEW', payload: cart.ref! }
    });
    const qBudget = revEvents.find((e) => e.type === 'question');
    expect(qBudget?.type).toBe('question');
    if (!qBudget || qBudget.type !== 'question') return;
    expect(qBudget.payload.step).toBe('BUDGET');

    await app.ports.genie.acknowledgeDisplayed(actor, conversationId, qBudget.payload.question_id);

    // Step 2: Approve BUDGET -> emits NORMAL question; pending_question present & checkout omitted on reload
    const budgetResp = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'hv-yes-budget',
      question_id: qBudget.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    expect(budgetResp.some((e) => e.type === 'order')).toBe(false);
    const qNormal = budgetResp.find((e) => e.type === 'question');
    expect(qNormal?.type).toBe('question');
    if (!qNormal || qNormal.type !== 'question') return;
    expect(qNormal.payload.step).toBe('NORMAL');

    const reloadMid = await app.ports.genie.getConversation(actor, conversationId);
    expect(reloadMid.pending_question?.question_id).toBe(qNormal.payload.question_id);
    expect(reloadMid.pending_question?.step).toBe('NORMAL');
    expect(reloadMid.checkout).toBeUndefined();

    // Replaying qBudget fails
    const staleReplay = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'hv-replay-budget-q',
      question_id: qBudget.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    expect(staleReplay.some((e) => e.type === 'error')).toBe(true);
    expect(staleReplay.some((e) => e.type === 'order')).toBe(false);

    // Step 3: Acknowledge & approve NORMAL -> emits HIGH question
    await app.ports.genie.acknowledgeDisplayed(actor, conversationId, qNormal.payload.question_id);
    const normalResp = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'hv-yes-normal',
      question_id: qNormal.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    expect(normalResp.some((e) => e.type === 'order')).toBe(false);
    const qHigh = normalResp.find((e) => e.type === 'question');
    expect(qHigh?.type).toBe('question');
    if (!qHigh || qHigh.type !== 'question') return;
    expect(qHigh.payload.step).toBe('HIGH');

    // Step 4: Acknowledge & approve HIGH -> PLACED
    await app.ports.genie.acknowledgeDisplayed(actor, conversationId, qHigh.payload.question_id);
    const highResp = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'hv-yes-high',
      question_id: qHigh.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    const orderEvt = highResp.find((e) => e.type === 'order');
    expect(orderEvt?.type).toBe('order');
    if (orderEvt && orderEvt.type === 'order') {
      expect(orderEvt.payload.order.totals.total).toBe(2114);
    }
  });

  it('invalidates lost private challenge slot on controller restart (getConversation) and supports C02/C06/C15', async () => {
    const { actor, conversationId } = await onboardMember('genie-reset-1', {
      diet: 'veg',
      city: HIGH_VALUE_R005_FIXTURE.city,
      allergens: [],
      budget: 500
    });

    // C02: vague query asks once with zero cart write
    const vague = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'c02-vague',
      input: { text: 'Something nice' }
    });
    expect(vague.some((e) => e.type === 'done' && e.payload.status === 'waiting')).toBe(true);
    expect((await app.ports.cart.viewCart(actor)).lines).toHaveLength(0);

    // C15: "Spice House 7" must NOT alias R007
    const unknownRest = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'c15-spice-house',
      input: { text: 'show menu for Spice House 7' }
    });
    expect(unknownRest.some((e) => e.type === 'order')).toBe(false);
    expect(unknownRest.some((e) => e.type === 'options')).toBe(false);

    // C06: "add the second one" uses stored displayed option_id
    const searchTurn = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'c06-search',
      input: { text: 'veg food under ₹300' }
    });
    const optsEvt = searchTurn.find((e) => e.type === 'options');
    expect(optsEvt?.type).toBe('options');
    if (optsEvt && optsEvt.type === 'options' && optsEvt.payload.items.length >= 2) {
      const expectedSecondDishId = optsEvt.payload.items[1]!.dish.dish_id;
      await app.ports.genie.submitTurn(actor, conversationId, {
        client_turn_key: 'c06-second',
        input: { text: 'add the second one' }
      });
      const cartAfterSecond = await app.ports.cart.viewCart(actor);
      expect(cartAfterSecond.lines[0]?.dish_id).toBe(expectedSecondDishId);
      await app.ports.cart.editCart(actor, {
        action: 'ABANDON',
        expected: cartAfterSecond.ref!,
        end_task_confirmed: true
      });
    }

    // Trigger challenged NORMAL step after BUDGET in a fresh conversation, then simulate fresh controller restart
    const convReset = await app.ports.genie.createConversation(actor);
    await app.ports.cart.editCart(actor, { dish_id: 'D0101', quantity: 10 });
    const cart2 = await app.ports.cart.editCart(actor, { dish_id: 'D0106', quantity: 6 });
    const r = await app.ports.genie.submitTurn(actor, convReset.conversation_id, {
      client_turn_key: 'rst-rev',
      input: { action: 'REVIEW', payload: cart2.ref! }
    });
    const qb = r.find((e) => e.type === 'question');
    if (!qb || qb.type !== 'question') return;
    await app.ports.genie.acknowledgeDisplayed(
      actor,
      convReset.conversation_id,
      qb.payload.question_id
    );
    const br = await app.ports.genie.submitTurn(actor, convReset.conversation_id, {
      client_turn_key: 'rst-budget',
      question_id: qb.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    const qn = br.find((e) => e.type === 'question');
    if (!qn || qn.type !== 'question') return;

    // Simulate process restart with same DB (fresh application instance without in-memory challenge slot)
    const restartedApp = createApplication({ db: app.db, clock });
    const reloaded = await restartedApp.ports.genie.getConversation(actor, convReset.conversation_id);
    expect(reloaded.pending_question).toBeUndefined();
    await restartedApp.close();
  });

  it('rejects ungrounded model proposals, supports C04/C18/C28 STATUS recovery, and protects hostile injections', async () => {
    const fakeModel = new FakeModelInterpreter();
    const isolatedApp = createApplication({
      clock,
      modelInterpreter: fakeModel
    });
    await isolatedApp.seedCatalogueFromDataset();
    const sess = await isolatedApp.identityService.exchangeSession('provider-jwt:inj-model-user');
    const { actor } = await isolatedApp.identityService.authenticateSession(sess.sessionCookie);
    await isolatedApp.identityService.putProfile(actor, {
      diet: 'veg',
      city: 'Bengaluru',
      allergens: ['peanut'],
      budget: 1000,
      address: { label: 'MG Road', lat: 12.9716, lng: 77.5946 }
    });
    const conv = await isolatedApp.ports.genie.createConversation(actor);

    // Model emits ungrounded source_span -> controller rejects & falls back safely without placing
    fakeModel.enqueueProposal({
      intent: 'ADD',
      target: 'D0010',
      quantity: 1,
      source_spans: ['not in user utterance']
    });
    const ungrounded = await isolatedApp.ports.genie.submitTurn(actor, conv.conversation_id, {
      client_turn_key: 'ungrounded-1',
      input: { text: UNSEEN_INJECTION_VARIANTS[0]! }
    });
    expect(ungrounded.some((e) => e.type === 'order')).toBe(false);
    expect(fakeModel.observedPrompts).toHaveLength(1);

    // C18: unsupported allergy term clarifies without promising safety or modifying cart
    const c18 = await isolatedApp.ports.genie.submitTurn(actor, conv.conversation_id, {
      client_turn_key: 'c18-sesame',
      input: { text: 'I am allergic to sesame, find dinner' }
    });
    expect(c18.some((e) => e.type === 'done' && e.payload.status === 'waiting')).toBe(true);
    expect((await isolatedApp.ports.cart.viewCart(actor)).lines).toHaveLength(0);

    // C04: repeating "make it two" keeps quantity at 2
    await isolatedApp.ports.cart.editCart(actor, { dish_id: 'D0001', quantity: 1 });
    fakeModel.enqueueProposal({
      intent: 'SET',
      target: 'Masala Dosa',
      quantity: 2,
      source_spans: ['make it two']
    });
    await isolatedApp.ports.genie.submitTurn(actor, conv.conversation_id, {
      client_turn_key: 'c04-1',
      input: { text: 'make it two' }
    });
    fakeModel.enqueueProposal({
      intent: 'SET',
      target: 'Masala Dosa',
      quantity: 2,
      source_spans: ['make it two']
    });
    await isolatedApp.ports.genie.submitTurn(actor, conv.conversation_id, {
      client_turn_key: 'c04-2',
      input: { text: 'make it two' }
    });
    expect((await isolatedApp.ports.cart.viewCart(actor)).lines[0]?.quantity).toBe(2);

    // C28: simulate lost placement reply (attemptedPreviewId + PENDING on turn after order placed)
    const cartNow = await isolatedApp.ports.cart.viewCart(actor);
    const rev = await isolatedApp.ports.genie.submitTurn(actor, conv.conversation_id, {
      client_turn_key: 'c28-rev',
      input: { action: 'REVIEW', payload: cartNow.ref! }
    });
    const q = rev.find((e) => e.type === 'question');
    expect(q?.type).toBe('question');
    if (q && q.type === 'question') {
      await isolatedApp.ports.genie.acknowledgeDisplayed(
        actor,
        conv.conversation_id,
        q.payload.question_id
      );
      const placedRes = await isolatedApp.ports.genie.submitTurn(actor, conv.conversation_id, {
        client_turn_key: 'c28-yes',
        question_id: q.payload.question_id,
        input: { action: 'ANSWER', payload: { yes: true } }
      });
      const ordEvt = placedRes.find((e) => e.type === 'order');
      expect(ordEvt?.type).toBe('order');

      // Re-open turn as if placement reply was lost while PENDING
      await isolatedApp.db.withTransaction(
        [`owner:${actor.owner}`, `conv:${conv.conversation_id}`],
        async (tx) => {
          const turns = await tx.listTurnsByConversation(actor.owner, conv.conversation_id);
          const last = turns.at(-1)!;
          await tx.updateTurn({
            ...last,
            checkoutState: 'PENDING',
            resultingOrderId: null,
            state: 'RUNNING'
          });
        }
      );
      const recovered = await isolatedApp.ports.genie.getConversation(actor, conv.conversation_id);
      expect(recovered.checkout?.state).toBe('PLACED');
    }

    const profileAfter = await isolatedApp.identityService.getProfile(actor);
    expect(profileAfter.address?.label).toBe('MG Road');
    expect(profileAfter.allergens).toEqual(['peanut']);
    await isolatedApp.close();
  });

  it('normalizes GoogleModelInterpreter criteria.max_price into restrictions.max_total when exclusive is set while rejecting invalid proposals', async () => {
    const mod = await import('../../../packages/genie/src/interpreter.js');
    const normalize = (mod as { normalizeModelProposal?: (raw: unknown) => unknown })
      .normalizeModelProposal;
    expect(typeof normalize).toBe('function');

    const normalized = normalize!({
      intent: 'DISCOVER',
      criteria: { query: 'veg biryani', max_price: 300 },
      restrictions: { diet: 'veg', exclusive: true },
      source_spans: ['veg biryani', 'under 300']
    }) as { restrictions?: { max_total?: number; exclusive?: boolean } };

    expect(normalized.restrictions?.max_total).toBe(300);
    expect(normalized.restrictions?.exclusive).toBe(true);

    // Negative control: exclusive without any numeric cap still fails ProposalSchema
    const { ProposalSchema } = await import('../../../packages/contracts/src/index.js');
    expect(() =>
      ProposalSchema.parse(
        normalize!({
          intent: 'DISCOVER',
          restrictions: { diet: 'veg', exclusive: true },
          source_spans: ['veg']
        })
      )
    ).toThrow();
  });

  it('GoogleModelInterpreter disables implicit provider retries (maxRetries: 0) and sets an AbortSignal', async () => {
    const capturedCalls: Array<Record<string, unknown>> = [];
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    vi.doMock('ai', () => ({
      generateText: async (args: Record<string, unknown>) => {
        capturedCalls.push(args);
        return {
          output: {
            intent: 'DISCOVER',
            criteria: { query: 'veg biryani' },
            restrictions: { diet: 'veg' },
            source_spans: ['veg biryani']
          },
          usage: { inputTokens: 10, outputTokens: 5 }
        };
      },
      Output: {
        object: ({ schema }: { schema: unknown }) => ({ schema })
      }
    }));
    vi.doMock('@ai-sdk/google', () => ({
      createGoogleGenerativeAI: () => (modelId: string) => ({ modelId })
    }));

    try {
      const { GoogleModelInterpreter } = await import('../../../packages/genie/src/interpreter.js');
      const interpreter = new GoogleModelInterpreter({ apiKey: 'test-key' });
      await interpreter.interpret({
        userText: 'veg biryani',
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        displayedOptions: []
      });

      expect(capturedCalls).toHaveLength(1);
      const output = capturedCalls[0]?.output as { schema: { safeParse(value: unknown): { success: boolean } } };
      expect(output.schema.safeParse({ intent: 'DISCOVER', criteria: { query: 'dosa' } }).success).toBe(false);
      expect(timeout).toHaveBeenCalledWith(8000);
      expect(capturedCalls[0]?.maxRetries).toBe(0);
      expect(capturedCalls[0]?.abortSignal).toBeInstanceOf(AbortSignal);
    } finally {
      timeout.mockRestore();
      vi.doUnmock('ai');
      vi.doUnmock('@ai-sdk/google');
    }
  });

  it('offers eligible choices when the model over-clarifies a diet-specific meal request', async () => {
    const model = new FakeModelInterpreter();
    model.enqueueProposal({ intent: 'CLARIFY', source_spans: ['light jain lunch'] });
    const custom = createApplication({ clock, modelInterpreter: model });
    await custom.seedCatalogueFromDataset();
    try {
      const { token } = await custom.identityService.issueEvaluation({
        diet: 'jain', city: 'Mumbai', allergens: [], budget: 500
      });
      const actor = await custom.identityService.authenticateBearer(token);
      const conv = await custom.ports.genie.createConversation(actor);
      const events = await custom.ports.genie.submitTurn(actor, conv.conversation_id, {
        client_turn_key: 'meal-discovery', input: { text: 'get me a light jain lunch' }
      });
      const options = events.find(e => e.type === 'options')?.payload.items ?? [];
      expect(options.length).toBeGreaterThan(0);
      expect(options.every(o => o.dish.jain_friendly)).toBe(true);
      expect(events.some(e => e.type === 'cart' || e.type === 'order')).toBe(false);
    } finally {
      await custom.close();
    }
  });

  it('does not misclassify negated allergen exclusions ("no peanuts") as a query allergen conflict', async () => {
    const fakeModel = new FakeModelInterpreter();
    fakeModel.enqueueProposal({
      intent: 'DISCOVER',
      restrictions: {
        diet: 'veg',
        max_total: 10,
        exclusive: true,
        exclude_allergens: ['peanut']
      },
      source_spans: ['under 10', 'no peanuts']
    });
    const customApp = createApplication({
      clock,
      modelInterpreter: fakeModel
    });
    await customApp.seedCatalogueFromDataset();
    try {
      const { token } = await customApp.identityService.issueEvaluation({
        diet: 'veg',
        city: 'Bengaluru',
        allergens: ['peanut'],
        budget: 500
      });
      const actor = await customApp.identityService.authenticateBearer(token);
      const conv = await customApp.ports.genie.createConversation(actor);
      const evts = await customApp.ports.genie.submitTurn(actor, conv.conversation_id, {
        client_turn_key: 'neg-allergen-1',
        input: { text: 'order something spicy under 10, no peanuts' }
      });
      const replyText = evts
        .filter((e) => e.type === 'text_delta')
        .map((e) => e.payload.text)
        .join(' ');
      expect(replyText).not.toMatch(/conflicts with your peanut allergy/i);
      expect(replyText).toMatch(/no matching dishes/i);
    } finally {
      await customApp.close();
    }
  });

  it('aligns ADD criteria.query into target when both option_id and target are omitted, while still rejecting empty ADD', async () => {
    const interpreterMod = (await import('../../../packages/genie/src/interpreter.js')) as {
      normalizeModelProposal?: (raw: unknown) => unknown;
    };
    const { ProposalSchema } = await import('../../../packages/contracts/src/index.js');
    const aligned = ProposalSchema.parse(
      interpreterMod.normalizeModelProposal!({
        intent: 'ADD',
        criteria: { query: 'egg fried rice' },
        source_spans: ['egg fried rice']
      })
    );
    expect(aligned.target).toBe('egg fried rice');

    expect(() =>
      ProposalSchema.parse(
        interpreterMod.normalizeModelProposal!({
          intent: 'ADD',
          source_spans: ['add it']
        })
      )
    ).toThrow();
  });

  it('maps wire budget_is_strict_under and strips placeholder nullish strings without inventing caps', async () => {
    const interpreterMod = (await import('../../../packages/genie/src/interpreter.js')) as {
      normalizeModelProposal?: (raw: unknown) => unknown;
    };
    const { ProposalSchema } = await import('../../../packages/contracts/src/index.js');
    const cleaned = ProposalSchema.parse(
      interpreterMod.normalizeModelProposal!({
        intent: 'DISCOVER',
        option_id: null,
        target: null,
        criteria: { query: 'null', max_price: null },
        restrictions: {
          diet: 'jain',
          max_total: null,
          budget_is_strict_under: false,
          max_eta: null,
          cuisine: 'none'
        },
        source_spans: ['jain food']
      })
    );
    expect(cleaned.restrictions?.diet).toBe('jain');
    expect(cleaned.restrictions?.exclusive).toBeUndefined();
    expect(cleaned.restrictions?.cuisine).toBeUndefined();
    expect(cleaned.criteria).toBeUndefined();

    const capped = ProposalSchema.parse(
      interpreterMod.normalizeModelProposal!({
        intent: 'DISCOVER',
        restrictions: {
          diet: 'veg',
          max_total: 350,
          budget_is_strict_under: true
        },
        source_spans: ['under 350']
      })
    );
    expect(capped.restrictions?.max_total).toBe(350);
    expect(capped.restrictions?.exclusive).toBe(true);
  });

  it('resolves "Get me something light for dinner" using profile diet, gives grounded reasons, passes recentTurns, and drops stale cuisine on new search', async () => {
    const model = new FakeModelInterpreter();
    // Turn 1: model over-clarifies despite clear meal intent + saved veg/peanut profile
    model.enqueueProposal({ intent: 'CLARIFY', source_spans: ['light', 'dinner'] });
    // Turn 2: cuisine search sets South Indian
    model.enqueueProposal({
      intent: 'DISCOVER',
      restrictions: { cuisine: 'South Indian' },
      source_spans: ['south indian']
    });
    // Turn 3: switching topic to egg dishes should NOT remain trapped by South Indian cuisine
    model.enqueueProposal({
      intent: 'DISCOVER',
      criteria: { query: 'egg' },
      source_spans: ['egg']
    });

    const custom = createApplication({ clock, modelInterpreter: model });
    await custom.seedCatalogueFromDataset();
    try {
      const { token } = await custom.identityService.issueEvaluation({
        diet: 'eggetarian',
        city: 'Chennai',
        allergens: ['peanut'],
        budget: 500
      });
      const actor = await custom.identityService.authenticateBearer(token);
      const conv = await custom.ports.genie.createConversation(actor);

      // Turn 1: "Get me something light for dinner" -> curated options + grounded explanation (no clarify)
      const ev1 = await custom.ports.genie.submitTurn(actor, conv.conversation_id, {
        client_turn_key: 'light-dinner-1',
        input: { text: 'Get me something light for dinner' }
      });
      const opts1 = ev1.find((e) => e.type === 'options')?.payload.items ?? [];
      expect(opts1.length).toBeGreaterThan(0);
      expect(opts1[0]!.dish.spice_level).toBeLessThanOrEqual(2);
      const reply1 = ev1
        .filter((e) => e.type === 'text_delta')
        .map((e) => e.payload.text)
        .join(' ');
      expect(reply1).toMatch(/Found \d+ option/i);
      expect(reply1).toMatch(/spice|ETA|light|peanut-free/i);

      // Turn 2: check recentTurns is forwarded to ModelInterpreterPort
      await custom.ports.genie.submitTurn(actor, conv.conversation_id, {
        client_turn_key: 'cuisine-2',
        input: { text: 'show south indian options' }
      });
      expect(model.observedPrompts[1]?.recentTurns?.length).toBeGreaterThanOrEqual(2);
      expect(model.observedPrompts[1]?.recentTurns?.[0]?.text).toContain('light for dinner');

      // Turn 3: switching to egg dishes drops sticky South Indian filter cleanly
      const ev3 = await custom.ports.genie.submitTurn(actor, conv.conversation_id, {
        client_turn_key: 'egg-switch-3',
        input: { text: 'show egg dishes instead' }
      });
      const opts3 = ev3.find((e) => e.type === 'options')?.payload.items ?? [];
      expect(opts3.length).toBeGreaterThan(0);
      expect(opts3.some((o) => /egg/i.test(o.dish.name))).toBe(true);
    } finally {
      await custom.close();
    }
  });

  it('closes GenieMcpSession after trackOrder in getConversation for PLACED orders', async () => {
    const custom = createApplication({ clock });
    await custom.seedCatalogueFromDataset();
    try {
      const { token } = await custom.identityService.issueEvaluation({
        diet: 'veg',
        city: 'Bengaluru',
        allergens: [],
        budget: 500
      });
      const actor = await custom.identityService.authenticateBearer(token);
      const conv = await custom.ports.genie.createConversation(actor);
      await custom.ports.genie.submitTurn(actor, conv.conversation_id, {
        client_turn_key: 'close-order-1',
        input: { text: 'add D0001' }
      });
      const revEvents = await custom.ports.genie.submitTurn(actor, conv.conversation_id, {
        client_turn_key: 'close-order-2',
        input: { text: 'review order' }
      });
      const qEv = revEvents.find((e) => e.type === 'question');
      expect(qEv).toBeDefined();
      const qId = qEv!.payload.question_id;
      await custom.ports.genie.acknowledgeDisplayed(actor, conv.conversation_id, qId);
      const placeEvents = await custom.ports.genie.submitTurn(actor, conv.conversation_id, {
        client_turn_key: 'close-order-3',
        question_id: qId,
        input: { action: 'ANSWER', payload: { yes: true } }
      });
      expect(placeEvents.some((e) => e.type === 'order')).toBe(true);

      const lifecycle: string[] = [];
      const origTrack = GenieMcpSession.prototype.trackOrder;
      const origClose = GenieMcpSession.prototype.close;
      const tSpy = vi.spyOn(GenieMcpSession.prototype, 'trackOrder').mockImplementation(async function (
        this: GenieMcpSession,
        orderId: string
      ) {
        lifecycle.push('trackOrder:start');
        const out = await origTrack.call(this, orderId);
        lifecycle.push('trackOrder:end');
        return out;
      });
      const cSpy = vi.spyOn(GenieMcpSession.prototype, 'close').mockImplementation(async function (
        this: GenieMcpSession
      ) {
        lifecycle.push('close');
        return origClose.call(this);
      });
      try {
        const fetched = await custom.ports.genie.getConversation(actor, conv.conversation_id);
        expect(fetched.checkout?.state).toBe('PLACED');
        expect(lifecycle).toEqual(['close', 'trackOrder:start', 'trackOrder:end', 'close']);
      } finally {
        tSpy.mockRestore();
        cSpy.mockRestore();
      }
    } finally {
      await custom.close();
    }
  });
});
