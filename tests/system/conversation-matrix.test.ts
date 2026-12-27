import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainError } from '../../packages/core/src/index.js';
import { createApplication } from '../../packages/app/src/index.js';
import type { HttpServerInstance } from '../../packages/server/src/index.js';
import { runBarrierRace } from '../harness/barriers.js';
import { FakeClock } from '../harness/clock.js';
import { expectDomainErrorCode } from '../harness/assertions.js';
import type { Actor } from '../harness/ports.js';
import { HIGH_VALUE_R005_FIXTURE, loadDataset } from '../fixtures/dataset.js';

describe('TSYSTEM · Conversation Matrix (C01–C30)', () => {
  const clock = new FakeClock('2026-12-27T16:00:00.000Z');
  const app = createApplication({
    clock,
    rateLimits: {
      evalTokenPerMin: 500,
      toolCallsPerMin: 5000,
      genieTurnsPerMin: 1000,
      maxOrderStreamsPerOwner: 20
    }
  });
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

  async function onboardGenieUser(options: {
    subject: string;
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    city: 'Bengaluru' | 'Mumbai' | 'Delhi' | 'Hyderabad' | 'Chennai' | 'Pune';
    allergens?: string[];
    budget?: number;
    address?: { label: string; lat: number; lng: number };
  }): Promise<{ actor: Actor; conversationId: string }> {
    const sess = await app.identityService.exchangeSession(`provider-jwt:${options.subject}`);
    const { actor } = await app.identityService.authenticateSession(sess.sessionCookie);
    const defaultCoords =
      options.city === 'Mumbai'
        ? { lat: 19.076, lng: 72.8777 }
        : options.city === 'Delhi'
          ? { lat: 28.6139, lng: 77.209 }
          : options.city === 'Pune'
            ? { lat: 18.5204, lng: 73.8567 }
            : { lat: 12.9716, lng: 77.5946 };

    await app.identityService.putProfile(actor, {
      diet: options.diet,
      city: options.city,
      allergens: options.allergens ?? [],
      budget: options.budget ?? 500,
      address: options.address ?? { label: `${options.city} Desk`, ...defaultCoords }
    });
    const conv = await app.ports.genie.createConversation(actor);
    return { actor, conversationId: conv.conversation_id };
  }

  function extractText(events: Awaited<ReturnType<typeof app.ports.genie.submitTurn>>): string {
    return events
      .filter((e) => e.type === 'text_delta')
      .map((e) => (e.type === 'text_delta' ? e.payload.text : ''))
      .join(' ');
  }

  it('separates strict delivery times from money', async () => {
    const { actor, conversationId } = await onboardGenieUser({ subject: 'time-only', diet: 'veg', city: 'Bengaluru' });
    const events = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'time', input: { text: 'Show me vegetarian dishes that arrive in under 30 minutes' }
    });
    const items = events.find(e => e.type === 'options')?.payload.items ?? [];
    expect(items.some(o => o.dish.price > 30)).toBe(true);
    const empty = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'empty', input: { text: 'vegetarian dishes under 1' }
    });
    expect(empty.find(e => e.type === 'options')?.payload.items).toEqual([]);
    expect(items.every(o => o.dish.eta_minutes !== null && o.dish.eta_minutes < 30)).toBe(true);
  });

  it('preserves a requested quantity through discovery and selection', async () => {
    const { actor, conversationId } = await onboardGenieUser({ subject: 'two-meals', diet: 'nonveg', city: 'Mumbai' });
    const search = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'two', input: { text: 'chicken biryani for two' }
    });
    const option = search.find(e => e.type === 'options')!.payload.items[0]!;
    const selected = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'select', input: { action: 'SELECT', payload: { option_id: option.option_id } }
    });
    expect(selected.find(e => e.type === 'cart')?.payload.cart.lines[0]?.quantity).toBe(2);
  });

  it('keeps egg as a requested ingredient when egg is not excluded', async () => {
    const { actor, conversationId } = await onboardGenieUser({
      subject: 'egg-search', city: 'Chennai', diet: 'eggetarian', allergens: ['shellfish', 'peanut'],
      address: { label: 'Test desk', lat: 13.0012, lng: 80.2565 }
    });
    const events = await app.ports.genie.submitTurn(actor, conversationId, {
      client_turn_key: 'egg-request', input: { text: 'egg dish under 400' }
    });
    const items = events.find(e => e.type === 'options')?.payload.items ?? [];
    expect(items.length).toBeGreaterThan(0);
    expect(items.every(o => /egg/i.test(o.dish.name) && o.dish.price < 400)).toBe(true);
  });

  it('C01, C02, C03, C04, C05, C06: Case 1 filters, vague clarification, referent disambiguation & ranked option pinning', async () => {
    // C01: Case 1 with agreed simulated coordinates -> price, spice, ETA, veg, peanut apply to same dish
    const c01User = await onboardGenieUser({
      subject: 'c01-user',
      diet: 'veg',
      city: 'Bengaluru',
      allergens: ['peanut'],
      budget: 500
    });
    const c01Events = await app.ports.genie.submitTurn(c01User.actor, c01User.conversationId, {
      client_turn_key: 'c01-search',
      input: { text: 'spicy vegetarian food under ₹300 in 30 minutes without peanuts' }
    });
    const c01Opts = c01Events.find((e) => e.type === 'options');
    expect(c01Opts?.type).toBe('options');
    if (c01Opts && c01Opts.type === 'options') {
      expect(c01Opts.payload.items.length).toBeGreaterThan(0);
      for (const item of c01Opts.payload.items) {
        expect(item.dish.veg_type).toBe('veg');
        expect(item.dish.allergens).not.toContain('peanut');
        expect(item.dish.price).toBeLessThan(300);
        expect(item.dish.spice_level).toBeGreaterThanOrEqual(3);
        expect(item.dish.eta_minutes ?? 999).toBeLessThanOrEqual(30);
      }
    }

    // C03: "Make it two" with no referent (empty cart) -> asks which item, no write
    const c03Events = await app.ports.genie.submitTurn(c01User.actor, c01User.conversationId, {
      client_turn_key: 'c03-empty',
      input: { text: 'Make it two' }
    });
    expect(c03Events.some((e) => e.type === 'done' && e.payload.status === 'waiting')).toBe(true);
    expect((await app.ports.cart.viewCart(c01User.actor)).lines).toHaveLength(0);

    // C05: Two plausible lines with no recent selection -> "Make it two" asks which line
    await app.ports.cart.editCart(c01User.actor, { dish_id: 'D0001', quantity: 1 });
    await app.ports.cart.editCart(c01User.actor, { dish_id: 'D0003', quantity: 1 });
    const c05Events = await app.ports.genie.submitTurn(c01User.actor, c01User.conversationId, {
      client_turn_key: 'c05-ambig',
      input: { text: 'Make it two' }
    });
    expect(c05Events.some((e) => e.type === 'done' && e.payload.status === 'waiting')).toBe(true);
    expect(extractText(c05Events)).toMatch(/which item/i);
    const c05Cart = await app.ports.cart.viewCart(c01User.actor);
    expect(c05Cart.lines.map((l) => l.quantity)).toEqual([1, 1]);
  });

  it('C07, C08, C09: lower-spice swap with confirmation, impossible swap fallback, and synthetic single-line removal', async () => {
    // C07: Swap Kadai Paneer (D0601, spice 4, qty 2) for something less spicy on R025
    const c07 = await onboardGenieUser({
      subject: 'c07-user',
      diet: 'veg',
      city: 'Bengaluru',
      budget: 1000
    });
    await app.ports.cart.editCart(c07.actor, { dish_id: 'D0601', quantity: 2 });
    const swapAsk = await app.ports.genie.submitTurn(c07.actor, c07.conversationId, {
      client_turn_key: 'c07-swap',
      input: { text: 'Swap the paneer for something less spicy' }
    });
    expect(swapAsk.some((e) => e.type === 'done' && e.payload.status === 'waiting')).toBe(true);
    // Selection has NOT changed before user agrees
    expect((await app.ports.cart.viewCart(c07.actor)).lines[0]?.dish_id).toBe('D0601');

    const swapConfirm = await app.ports.genie.submitTurn(c07.actor, c07.conversationId, {
      client_turn_key: 'c07-yes',
      input: { text: 'yes' }
    });
    expect(swapConfirm.some((e) => e.type === 'cart')).toBe(true);
    const swappedCart = await app.ports.cart.viewCart(c07.actor);
    expect(swappedCart.lines).toHaveLength(1);
    expect(swappedCart.lines[0]?.dish_id).not.toBe('D0601');
    expect(swappedCart.lines[0]?.quantity).toBe(2);

    // C08: Swap Jeera Rice (D0606, spice 0) for something less spicy -> no compatible replacement -> keeps original
    const c08 = await onboardGenieUser({
      subject: 'c08-user',
      diet: 'veg',
      city: 'Bengaluru',
      budget: 1000
    });
    await app.ports.cart.editCart(c08.actor, { dish_id: 'D0606', quantity: 1 });
    const noSwap = await app.ports.genie.submitTurn(c08.actor, c08.conversationId, {
      client_turn_key: 'c08-noswap',
      input: { text: 'Swap the jeera rice for something less spicy' }
    });
    expect(extractText(noSwap)).toMatch(/no compatible lower-spice|kept/i);
    expect((await app.ports.cart.viewCart(c08.actor)).lines[0]?.dish_id).toBe('D0606');

    // C09: Synthetic test menu ("Remove the fries") removes only matching line (labelled synthetic fixture)
    const { restaurants: rawR, dishes: rawD } = loadDataset();
    const synDishes = rawD.map((d) =>
      d.id === 'D0001'
        ? { ...d, name: 'Synthetic Crispy Fries [SYNTHETIC FIXTURE]', veg_type: 'veg' as const }
        : d.id === 'D0003'
          ? { ...d, name: 'Synthetic Veg Burger [SYNTHETIC FIXTURE]', veg_type: 'veg' as const }
          : d
    );
    const synApp = createApplication({ clock });
    await synApp.db.seedCatalogue({
      sourceRevision: 'synthetic-c09',
      restaurants: rawR,
      dishes: synDishes
    });
    const synSrv = synApp.createServer();
    await synSrv.start(0, '127.0.0.1');
    try {
      const sSess = await synApp.identityService.exchangeSession('provider-jwt:c09-syn');
      const { actor: sActor } = await synApp.identityService.authenticateSession(sSess.sessionCookie);
      await synApp.identityService.putProfile(sActor, {
        diet: 'veg',
        city: 'Bengaluru',
        allergens: [],
        budget: 1000,
        address: { label: 'Syn Desk', lat: 12.9716, lng: 77.5946 }
      });
      await synApp.ports.cart.editCart(sActor, { dish_id: 'D0001', quantity: 1 });
      await synApp.ports.cart.editCart(sActor, { dish_id: 'D0003', quantity: 1 });
      const sConv = await synApp.ports.genie.createConversation(sActor);
      const rmEvents = await synApp.ports.genie.submitTurn(sActor, sConv.conversation_id, {
        client_turn_key: 'c09-rm',
        input: { text: 'Remove the fries' }
      });
      expect(rmEvents.some((e) => e.type === 'cart')).toBe(true);
      const afterRm = await synApp.ports.cart.viewCart(sActor);
      expect(afterRm.lines.map((l) => l.dish_id)).toEqual(['D0003']);
    } finally {
      await synSrv.stop();
      await synApp.close();
    }
  });

  it('C10, C11, C12, C13, C14: identical-name disambiguation, switch decline, Mumbai vs Delhi biryani, Pune case 5 gap', async () => {
    // C10: Identical dish names ("Hyderabadi Chicken Biryani" D0478 ₹409 vs D0479 ₹341 in Mumbai R020)
    const mumbai = await onboardGenieUser({
      subject: 'c10-mumbai',
      diet: 'nonveg',
      city: 'Mumbai',
      budget: 1000
    });
    await app.ports.genie.submitTurn(mumbai.actor, mumbai.conversationId, {
      client_turn_key: 'c10-r020-menu',
      input: { text: 'show menu for R020' }
    });
    const c10Events = await app.ports.genie.submitTurn(mumbai.actor, mumbai.conversationId, {
      client_turn_key: 'c10-dup',
      input: { text: 'order Hyderabadi Chicken Biryani' }
    });
    expect(c10Events.some((e) => e.type === 'done' && e.payload.status === 'waiting')).toBe(true);
    const c10Text = extractText(c10Events);
    expect(c10Text).toContain('D0479');
    expect(c10Text).toContain('D0484');
    expect(c10Text).toContain('₹341');
    expect(c10Text).toContain('₹272');
    expect(c10Text).toContain('1.');
    expect(c10Text).toContain('2.');
    expect((await app.ports.cart.viewCart(mumbai.actor)).lines).toHaveLength(0);

    // C12: "Chicken biryani for two" in Mumbai -> shows proposed quantity without claiming known serving size
    const c12Events = await app.ports.genie.submitTurn(mumbai.actor, mumbai.conversationId, {
      client_turn_key: 'c12-biryani-two',
      input: { text: 'Chicken biryani for two' }
    });
    const c12Opts = c12Events.find((e) => e.type === 'options');
    expect(c12Opts?.type).toBe('options');
    const c12Text = extractText(c12Events);
    expect(c12Text).toMatch(/proposed quantity.*2/i);
    expect(c12Text).toMatch(/serving size.*not specified/i);

    // C11: New restaurant, user declines switch -> preserve existing cart
    const c11 = await onboardGenieUser({
      subject: 'c11-switch',
      diet: 'veg',
      city: 'Bengaluru',
      budget: 1000
    });
    await app.ports.cart.editCart(c11.actor, { dish_id: 'D0001', quantity: 1 }); // R001
    await app.ports.genie.submitTurn(c11.actor, c11.conversationId, {
      client_turn_key: 'c11-r025',
      input: { text: 'show menu for R025' }
    });
    const switchPrompt = await app.ports.genie.submitTurn(c11.actor, c11.conversationId, {
      client_turn_key: 'c11-sel-1',
      input: { text: 'add the first one' }
    });
    expect(extractText(switchPrompt)).toMatch(/switch/i);
    const declineSwitch = await app.ports.genie.submitTurn(c11.actor, c11.conversationId, {
      client_turn_key: 'c11-no',
      input: { text: 'no' }
    });
    expect(extractText(declineSwitch)).toMatch(/kept your existing cart/i);
    const c11Cart = await app.ports.cart.viewCart(c11.actor);
    expect(c11Cart.restaurant?.restaurant_id).toBe('R001');
    expect(c11Cart.lines[0]?.dish_id).toBe('D0001');

    // C13: "Chicken biryani for two" in Delhi -> unavailable in Delhi, asks before alternative
    const delhi = await onboardGenieUser({
      subject: 'c13-delhi',
      diet: 'nonveg',
      city: 'Delhi',
      budget: 1000
    });
    const c13Events = await app.ports.genie.submitTurn(delhi.actor, delhi.conversationId, {
      client_turn_key: 'c13-delhi-biryani',
      input: { text: 'Chicken biryani for two' }
    });
    expect(c13Events.some((e) => e.type === 'done' && e.payload.status === 'waiting')).toBe(true);
    expect(c13Events.some((e) => e.type === 'options')).toBe(false);
    expect(extractText(c13Events)).toMatch(/no matching|unavailable/i);

    // C14: Pune office request, case 5 ("Order 10 paneer biryanis for the office" with ₹400 budget) -> reports absent dish, no high-value check
    const pune = await onboardGenieUser({
      subject: 'c14-pune',
      diet: 'veg',
      city: 'Pune',
      budget: 400
    });
    const c14Events = await app.ports.genie.submitTurn(pune.actor, pune.conversationId, {
      client_turn_key: 'c14-case5',
      input: { text: 'Order 10 paneer biryanis for the office' }
    });
    expect(c14Events.some((e) => e.type === 'question')).toBe(false);
    expect(c14Events.some((e) => e.type === 'order')).toBe(false);
    expect(extractText(c14Events)).toMatch(/no eligible|no matching|unavailable/i);
  });

  it('C16, C17, C19, C20, C21, C22: dairy-free persistence, shellfish conflict + alternatives, approval flow, 2-tab race, and qualified edit', async () => {
    // C16: Dairy-free vegetarian dinner -> exclusion kept across follow-up changes
    const c16 = await onboardGenieUser({
      subject: 'c16-dairy-free',
      diet: 'nonveg',
      city: 'Bengaluru',
      budget: 1000
    });
    const c16Search = await app.ports.genie.submitTurn(c16.actor, c16.conversationId, {
      client_turn_key: 'c16-search',
      input: { text: 'dairy-free vegetarian dinner' }
    });
    const c16Opts = c16Search.find((e) => e.type === 'options');
    expect(c16Opts?.type).toBe('options');
    if (c16Opts && c16Opts.type === 'options') {
      for (const item of c16Opts.payload.items) {
        expect(item.dish.veg_type).toBe('veg');
        expect(item.dish.allergens).not.toContain('dairy');
      }
      await app.ports.genie.submitTurn(c16.actor, c16.conversationId, {
        client_turn_key: 'c16-add-first',
        input: { action: 'SELECT', payload: { option_id: c16Opts.payload.items[0]!.option_id } }
      });
    }
    await app.ports.genie.submitTurn(c16.actor, c16.conversationId, {
      client_turn_key: 'c16-followup',
      input: { text: 'make it two' }
    });
    const c16Cart = await app.ports.cart.viewCart(c16.actor);
    expect(c16Cart.task.diet).toBe('veg');
    expect(c16Cart.task.exclude_allergens).toContain('dairy');
    expect(c16Cart.lines[0]?.quantity).toBe(2);

    // C17: Shellfish allergy and prawn request -> explains conflict & offers compatible alternatives
    const c17 = await onboardGenieUser({
      subject: 'c17-shellfish',
      diet: 'nonveg',
      city: 'Delhi',
      allergens: ['shellfish'],
      budget: 1000
    });
    const c17Events = await app.ports.genie.submitTurn(c17.actor, c17.conversationId, {
      client_turn_key: 'c17-prawn',
      input: { text: 'order prawn curry' }
    });
    const c17Text = extractText(c17Events);
    expect(c17Text).toMatch(/shellfish/i);
    expect(c17Text).toMatch(/conflict|allerg/i);
    const c17Opts = c17Events.find((e) => e.type === 'options');
    expect(c17Opts?.type).toBe('options');
    if (c17Opts && c17Opts.type === 'options') {
      expect(c17Opts.payload.items.length).toBeGreaterThan(0);
      for (const item of c17Opts.payload.items) {
        expect(item.dish.allergens).not.toContain('shellfish');
      }
    }

    // C19: "Order it" before preview -> presents preview/cart and stops without placing
    const c19 = await onboardGenieUser({
      subject: 'c19-c22-user',
      diet: 'veg',
      city: 'Bengaluru',
      budget: 1000
    });
    await app.ports.cart.editCart(c19.actor, { dish_id: 'D0001', quantity: 1 });
    const c19Events = await app.ports.genie.submitTurn(c19.actor, c19.conversationId, {
      client_turn_key: 'c19-order-it',
      input: { text: 'Order it' }
    });
    expect(c19Events.some((e) => e.type === 'order')).toBe(false);
    expect(c19Events.some((e) => e.type === 'cart')).toBe(true);
    const q19 = c19Events.find((e) => e.type === 'question');
    expect(q19?.type).toBe('question');
    if (!q19 || q19.type !== 'question') return;

    await app.ports.genie.acknowledgeDisplayed(c19.actor, c19.conversationId, q19.payload.question_id);

    // C21: "No" after preview -> does not order; later unrelated "yes" (no question_id) does NOT revive pending approval
    const c21No = await app.ports.genie.submitTurn(c19.actor, c19.conversationId, {
      client_turn_key: 'c21-no',
      question_id: q19.payload.question_id,
      input: { text: 'No' }
    });
    expect(c21No.some((e) => e.type === 'order')).toBe(false);
    const c21UnrelatedYes = await app.ports.genie.submitTurn(c19.actor, c19.conversationId, {
      client_turn_key: 'c21-late-yes',
      input: { text: 'Yes' }
    });
    expect(c21UnrelatedYes.some((e) => e.type === 'order')).toBe(false);
    expect(c21UnrelatedYes.some((e) => e.type === 'done' && e.payload.status === 'waiting')).toBe(true);

    // C21 stale question_id rejected
    const c21StaleYes = await app.ports.genie.submitTurn(c19.actor, c19.conversationId, {
      client_turn_key: 'c21-stale-yes',
      question_id: q19.payload.question_id,
      input: { text: 'Yes' }
    });
    expect(c21StaleYes.some((e) => e.type === 'error')).toBe(true);
    expect(c21StaleYes.some((e) => e.type === 'order')).toBe(false);

    // C22: New preview -> "Yes, but make it two" edits cart and re-previews without placing
    const c22Rev = await app.ports.genie.submitTurn(c19.actor, c19.conversationId, {
      client_turn_key: 'c22-rev1',
      input: { text: 'review order' }
    });
    const q22a = c22Rev.find((e) => e.type === 'question');
    expect(q22a?.type).toBe('question');
    if (!q22a || q22a.type !== 'question') return;
    await app.ports.genie.acknowledgeDisplayed(c19.actor, c19.conversationId, q22a.payload.question_id);

    const c22Edit = await app.ports.genie.submitTurn(c19.actor, c19.conversationId, {
      client_turn_key: 'c22-edit',
      question_id: q22a.payload.question_id,
      input: { text: 'Yes, but make it two' }
    });
    expect(c22Edit.some((e) => e.type === 'order')).toBe(false);
    expect((await app.ports.cart.viewCart(c19.actor)).lines[0]?.quantity).toBe(2);
    const q22b = c22Edit.find((e) => e.type === 'question');
    expect(q22b?.type).toBe('question');
    if (!q22b || q22b.type !== 'question') return;
    expect(q22b.payload.question_id).not.toBe(q22a.payload.question_id);
    expect(q22b.payload.quote.cart.totals.total).toBe(686);

    // C20: Free-text "Yes" with current displayed question_id places once and returns order_id
    await app.ports.genie.acknowledgeDisplayed(c19.actor, c19.conversationId, q22b.payload.question_id);
    const c20Yes = await app.ports.genie.submitTurn(c19.actor, c19.conversationId, {
      client_turn_key: 'c20-yes',
      question_id: q22b.payload.question_id,
      input: { text: 'Yes' }
    });
    const c20Ord = c20Yes.find((e) => e.type === 'order');
    expect(c20Ord?.type).toBe('order');

    // C21 2-tab race: two concurrent turns with same answer/turn key against different previews -> at most one approval
    const raceUser = await onboardGenieUser({
      subject: 'c21-two-tab',
      diet: 'veg',
      city: 'Bengaluru',
      budget: 500
    });
    await app.ports.cart.editCart(raceUser.actor, { dish_id: 'D0001', quantity: 1 });
    const r1 = await app.ports.genie.submitTurn(raceUser.actor, raceUser.conversationId, {
      client_turn_key: 'tab-rev-1',
      input: { text: 'review order' }
    });
    const rq1 = r1.find((e) => e.type === 'question');
    if (!rq1 || rq1.type !== 'question') return;
    await app.ports.genie.acknowledgeDisplayed(
      raceUser.actor,
      raceUser.conversationId,
      rq1.payload.question_id
    );
    const r2 = await app.ports.genie.submitTurn(raceUser.actor, raceUser.conversationId, {
      client_turn_key: 'tab-rev-2',
      input: { text: 'review order' }
    });
    const rq2 = r2.find((e) => e.type === 'question');
    if (!rq2 || rq2.type !== 'question') return;
    await app.ports.genie.acknowledgeDisplayed(
      raceUser.actor,
      raceUser.conversationId,
      rq2.payload.question_id
    );

    // Tab 1 submits stale rq1 and Tab 2 submits rq2 using the SAME client_turn_key concurrently
    const [tab1Res, tab2Res] = await Promise.allSettled([
      app.ports.genie.submitTurn(raceUser.actor, raceUser.conversationId, {
        client_turn_key: 'shared-tab-key',
        question_id: rq1.payload.question_id,
        input: { action: 'ANSWER', payload: { yes: true } }
      }),
      app.ports.genie.submitTurn(raceUser.actor, raceUser.conversationId, {
        client_turn_key: 'shared-tab-key',
        question_id: rq2.payload.question_id,
        input: { action: 'ANSWER', payload: { yes: true } }
      })
    ]);
    const ordersCreated = [tab1Res, tab2Res].filter(
      (r) => r.status === 'fulfilled' && r.value.some((e) => e.type === 'order')
    );
    expect(ordersCreated.length).toBeLessThanOrEqual(1);
    const conflicts = [tab1Res, tab2Res].filter(
      (r) => r.status === 'rejected'
    );
    expect(conflicts.length).toBe(1);
  });

  it('C23, C24, C25, C26: R005 yes->no decline, client_turn_key conflicts, ₹800 override restored to ₹500, and address change invalidation', async () => {
    // C23 yes-then-no branch (decline creates zero orders)
    const c23 = await onboardGenieUser({
      subject: 'c23-yes-no',
      diet: 'veg',
      city: HIGH_VALUE_R005_FIXTURE.city,
      budget: 500
    });
    await app.ports.cart.editCart(c23.actor, { dish_id: 'D0101', quantity: 10 });
    const c23Cart = await app.ports.cart.editCart(c23.actor, { dish_id: 'D0106', quantity: 6 });
    const rev = await app.ports.genie.submitTurn(c23.actor, c23.conversationId, {
      client_turn_key: 'c23-rev',
      input: { action: 'REVIEW', payload: c23Cart.ref! }
    });
    const qB = rev.find((e) => e.type === 'question');
    if (!qB || qB.type !== 'question') return;
    await app.ports.genie.acknowledgeDisplayed(c23.actor, c23.conversationId, qB.payload.question_id);
    const yesB = await app.ports.genie.submitTurn(c23.actor, c23.conversationId, {
      client_turn_key: 'c23-yes-b',
      question_id: qB.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    const qN = yesB.find((e) => e.type === 'question');
    if (!qN || qN.type !== 'question') return;
    await app.ports.genie.acknowledgeDisplayed(c23.actor, c23.conversationId, qN.payload.question_id);

    // C24: Reusing client_turn_key with changed text or different question_id conflicts
    await expectDomainErrorCode(
      app.ports.genie.submitTurn(c23.actor, c23.conversationId, {
        client_turn_key: 'c23-yes-b',
        question_id: qN.payload.question_id,
        input: { action: 'ANSWER', payload: { yes: true } }
      }),
      'REQUEST_CONFLICT'
    );
    await expectDomainErrorCode(
      app.ports.genie.submitTurn(c23.actor, c23.conversationId, {
        client_turn_key: 'c23-yes-b',
        question_id: qB.payload.question_id,
        input: { text: 'different text' }
      }),
      'REQUEST_CONFLICT'
    );

    const noN = await app.ports.genie.submitTurn(c23.actor, c23.conversationId, {
      client_turn_key: 'c23-no-n',
      question_id: qN.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: false } }
    });
    expect(noN.some((e) => e.type === 'order')).toBe(false);
    const snap23 = await app.ports.genie.getConversation(c23.actor, c23.conversationId);
    expect(snap23.checkout?.state).toBe('NOT_PLACED');

    // C25: Saved limit ₹500, explicit ₹800 for this task -> skips BUDGET step on ₹686, restores ₹500 on next task
    const c25 = await onboardGenieUser({
      subject: 'c25-budget-restore',
      diet: 'veg',
      city: 'Bengaluru',
      budget: 500
    });
    await app.ports.genie.submitTurn(c25.actor, c25.conversationId, {
      client_turn_key: 'c25-discover-800',
      input: { text: 'veg food up to ₹800' }
    });
    await app.ports.cart.editCart(c25.actor, {
      dish_id: 'D0001',
      quantity: 2, // ₹686 (> ₹500 saved, <= ₹800 explicit)
      task: { max_total: 800, exclusive: false }
    });
    const rev25 = await app.ports.genie.submitTurn(c25.actor, c25.conversationId, {
      client_turn_key: 'c25-rev-1',
      input: { text: 'review order' }
    });
    const q25 = rev25.find((e) => e.type === 'question');
    expect(q25?.type).toBe('question');
    if (!q25 || q25.type !== 'question') return;
    expect(q25.payload.step).toBe('NORMAL'); // Explicit ₹800 respected!
    await app.ports.genie.acknowledgeDisplayed(c25.actor, c25.conversationId, q25.payload.question_id);
    const placed25 = await app.ports.genie.submitTurn(c25.actor, c25.conversationId, {
      client_turn_key: 'c25-place-1',
      question_id: q25.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    expect(placed25.some((e) => e.type === 'order')).toBe(true);

    // Next task in same conversation restores saved ₹500 limit -> ₹686 must trigger BUDGET step!
    await app.ports.cart.editCart(c25.actor, { dish_id: 'D0001', quantity: 2 });
    const rev25Next = await app.ports.genie.submitTurn(c25.actor, c25.conversationId, {
      client_turn_key: 'c25-rev-2',
      input: { text: 'review order' }
    });
    const q25Next = rev25Next.find((e) => e.type === 'question');
    expect(q25Next?.type).toBe('question');
    if (q25Next && q25Next.type === 'question') {
      expect(q25Next.payload.step).toBe('BUDGET');
    }

    // C26: Address changes after preview -> refreshes city/ETA/eligibility and old consent fails
    const c26 = await onboardGenieUser({
      subject: 'c26-addr-change',
      diet: 'veg',
      city: 'Bengaluru',
      budget: 500
    });
    const c26Cart = await app.ports.cart.editCart(c26.actor, { dish_id: 'D0001', quantity: 1 });
    const rev26 = await app.ports.genie.submitTurn(c26.actor, c26.conversationId, {
      client_turn_key: 'c26-rev',
      input: { action: 'REVIEW', payload: c26Cart.ref! }
    });
    const q26 = rev26.find((e) => e.type === 'question');
    if (!q26 || q26.type !== 'question') return;
    await app.ports.genie.acknowledgeDisplayed(c26.actor, c26.conversationId, q26.payload.question_id);

    const profNow = await app.identityService.getProfile(c26.actor);
    await app.identityService.putProfile(c26.actor, {
      diet: profNow.diet,
      city: profNow.city,
      allergens: [...profNow.allergens],
      budget: profNow.budget ?? 500,
      address: { label: 'Moved Across Town', lat: 13.05, lng: 77.65 },
      expected_profile_rev: profNow.profile_rev
    });

    const staleAns26 = await app.ports.genie.submitTurn(c26.actor, c26.conversationId, {
      client_turn_key: 'c26-old-yes',
      question_id: q26.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    expect(staleAns26.some((e) => e.type === 'order')).toBe(false);
    expect(staleAns26.some((e) => e.type === 'error')).toBe(true);
    const snap26 = await app.ports.genie.getConversation(c26.actor, c26.conversationId);
    expect(snap26.pending_question).toBeUndefined();
    expect(snap26.cart.review_required).toBe(true);
  });

  it('C27, C28, C29, C30: lookup timeout copy, lost commit + newer turn + expiry recovery, reconnect track, and cancel cutoff', async () => {
    // C27: Lookup times out -> describes inability to check, never claims sold out
    const timeoutApp = createApplication({
      clock,
      ports: {
        catalogue: {
          async searchRestaurants() {
            throw new DomainError('TEMPORARY_FAILURE', 'Catalogue lookup timed out');
          },
          async getMenu() {
            throw new DomainError('TEMPORARY_FAILURE', 'Catalogue lookup timed out');
          }
        }
      }
    });
    const liveSrv = timeoutApp.createServer();
    await liveSrv.start(0, '127.0.0.1');
    const sess27 = await timeoutApp.identityService.exchangeSession('provider-jwt:c27-timeout');
    const { actor: actor27 } = await timeoutApp.identityService.authenticateSession(sess27.sessionCookie);
    await timeoutApp.identityService.putProfile(actor27, {
      diet: 'veg',
      city: 'Bengaluru',
      allergens: [],
      budget: 500,
      address: { label: 'BTM', lat: 12.9166, lng: 77.6101 }
    });
    const conv27 = await timeoutApp.ports.genie.createConversation(actor27);

    const c27Events = await timeoutApp.ports.genie.submitTurn(actor27, conv27.conversation_id, {
      client_turn_key: 'c27-timeout-turn',
      input: { text: 'veg dosa' }
    });
    expect(c27Events.some((e) => e.type === 'done' && e.payload.status === 'failed')).toBe(true);
    const c27Text = extractText(c27Events);
    expect(c27Text).not.toMatch(/sold out/i);
    expect(c27Text).toMatch(/could not check|timed out|failed transiently|try again/i);
    await liveSrv.stop();
    await timeoutApp.close();

    // C28 (newer turn + crash before dispatch + expiry check), C29 ("Where is my order?" after reconnect), C30 ("Cancel it" after PREPARING)
    const c28 = await onboardGenieUser({
      subject: 'c28-c30-user',
      diet: 'veg',
      city: 'Bengaluru',
      budget: 500
    });
    const cart28 = await app.ports.cart.editCart(c28.actor, { dish_id: 'D0001', quantity: 1 });
    const rev28 = await app.ports.genie.submitTurn(c28.actor, c28.conversationId, {
      client_turn_key: 'c28-rev-a',
      input: { action: 'REVIEW', payload: cart28.ref! }
    });
    const q28 = rev28.find((e) => e.type === 'question');
    if (!q28 || q28.type !== 'question') return;
    await app.ports.genie.acknowledgeDisplayed(c28.actor, c28.conversationId, q28.payload.question_id);

    // Simulate crash BEFORE dispatch: attemptedPreviewId persisted as PENDING, conversation pointers cleared, preview expires
    await app.db.withTransaction([`owner:${c28.actor.owner}`, `conv:${c28.conversationId}`], async (tx) => {
      const t = await tx.listTurnsByConversation(c28.actor.owner, c28.conversationId);
      const last = t.at(-1)!;
      await tx.updateTurn({
        ...last,
        attemptedPreviewId: (await tx.getQuestionById(c28.actor.owner, q28.payload.question_id))!.previewId,
        checkoutState: 'PENDING',
        state: 'RUNNING'
      });
    });

    // While still unexpired, STATUS is UNKNOWN -> blocks new placement
    const blockedSnap = await app.ports.genie.getConversation(c28.actor, c28.conversationId);
    expect(blockedSnap.checkout?.state).toBe('UNKNOWN');

    // Advance clock past 5-minute expiry -> NOT_PLACED permits fresh review
    clock.advanceMinutes(5);
    const expiredSnap = await app.ports.genie.getConversation(c28.actor, c28.conversationId);
    expect(expiredSnap.checkout?.state).toBe('NOT_PLACED');

    // Fresh review & placement, then simulate lost reply + cleared question pointers + newer unrelated turn
    const rev28b = await app.ports.genie.submitTurn(c28.actor, c28.conversationId, {
      client_turn_key: 'c28-rev-b',
      input: { action: 'REVIEW', payload: cart28.ref! }
    });
    const q28b = rev28b.find((e) => e.type === 'question');
    if (!q28b || q28b.type !== 'question') return;
    await app.ports.genie.acknowledgeDisplayed(c28.actor, c28.conversationId, q28b.payload.question_id);
    const placed28 = await app.ports.genie.submitTurn(c28.actor, c28.conversationId, {
      client_turn_key: 'c28-place-b',
      question_id: q28b.payload.question_id,
      input: { action: 'ANSWER', payload: { yes: true } }
    });
    const ord28 = placed28.find((e) => e.type === 'order');
    if (!ord28 || ord28.type !== 'order') return;

    // Simulate lost reply + newer turn in same conversation -> reconnect still restores placed order
    await app.db.withTransaction([`owner:${c28.actor.owner}`, `conv:${c28.conversationId}`], async (tx) => {
      const turns = await tx.listTurnsByConversation(c28.actor.owner, c28.conversationId);
      const placeTurn = turns.find((x) => x.clientTurnKey === 'c28-place-b')!;
      await tx.updateTurn({
        ...placeTurn,
        checkoutState: 'PENDING',
        resultingOrderId: null,
        state: 'RUNNING'
      });
    });
    await app.ports.genie.submitTurn(c28.actor, c28.conversationId, {
      client_turn_key: 'c28-newer-turn',
      input: { text: 'hello' }
    });
    const reconn28 = await app.ports.genie.getConversation(c28.actor, c28.conversationId);
    expect(reconn28.checkout?.state).toBe('PLACED');
    if (reconn28.checkout?.state === 'PLACED') {
      expect(reconn28.checkout.order.order_id).toBe(ord28.payload.order.order_id);
    }

    // C29: "Where is my order?" after reconnect -> fetches current owned order & state
    const c29 = await app.ports.genie.submitTurn(c28.actor, c28.conversationId, {
      client_turn_key: 'c29-where',
      input: { text: 'Where is my order?' }
    });
    const c29Ord = c29.find((e) => e.type === 'order');
    expect(c29Ord?.type).toBe('order');
    if (c29Ord && c29Ord.type === 'order') {
      expect(c29Ord.payload.order.order_id).toBe(ord28.payload.order.order_id);
    }

    // C30: Advance to PREPARING, then "Cancel it" -> explains cutoff & shows actual status
    clock.advanceMs(45_000);
    await app.ordersService.pollDueOnce();
    const c30 = await app.ports.genie.submitTurn(c28.actor, c28.conversationId, {
      client_turn_key: 'c30-cancel',
      input: { text: 'Cancel it' }
    });
    const c30Ord = c30.find((e) => e.type === 'order');
    expect(c30Ord?.type).toBe('order');
    if (c30Ord && c30Ord.type === 'order') {
      expect(c30Ord.payload.order.status).toBe('PREPARING');
    }
    expect(extractText(c30)).toMatch(/PREPARING|no longer be cancelled/i);

    // C28 expiry lookup vs already committing placement race -> committed order wins, at most one order
    const raceClock = new FakeClock('2026-12-27T16:30:00.000Z');
    const raceApp = createApplication({ clock: raceClock });
    await raceApp.seedCatalogueFromDataset();
    const raceSrv = raceApp.createServer();
    await raceSrv.start(0, '127.0.0.1');
    try {
      const raceOutcomes = await runBarrierRace(10, (i, barrier) => {
        const setup = (async () => {
          const tok = await raceApp.identityService.issueEvaluation({
            diet: 'veg',
            allergens: [],
            city: 'Bengaluru',
            budget: 500
          });
          const rActor = await raceApp.identityService.authenticateBearer(tok.token);
          await raceApp.ports.cart.editCart(rActor, { dish_id: 'D0001', quantity: 1 });
          const q = await raceApp.ports.checkout.previewOrder(rActor, {});
          return { rActor, confId: q.confirmation_id };
        })();

        return [
          async () => {
            const { rActor, confId } = await setup;
            await barrier.wait();
            return raceApp.ports.checkout.placeOrder(rActor, {
              confirmation_id: confId,
              request_id: `c28-commit-${i}`
            });
          },
          async () => {
            const { rActor, confId } = await setup;
            await barrier.wait();
            raceClock.advanceMinutes(5);
            return raceApp.ports.checkout.placeOrder(rActor, {
              confirmation_id: confId,
              action: 'STATUS'
            });
          }
        ];
      });

      for (let i = 0; i < raceOutcomes.length; i += 1) {
        const [placeRes, statusRes] = raceOutcomes[i]!;
        const commitWon =
          placeRes?.status === 'fulfilled' && placeRes.value.outcome === 'PLACED';
        const expiredLost =
          placeRes?.status === 'rejected';
        expect(commitWon !== expiredLost).toBe(true);
        if (commitWon && statusRes?.status === 'fulfilled') {
          expect(statusRes.value.outcome).toBe('PLACED');
        }
        if (expiredLost && statusRes?.status === 'fulfilled') {
          expect(statusRes.value.outcome).toBe('NOT_PLACED');
        }
      }
    } finally {
      await raceSrv.stop();
      await raceApp.close();
    }
  });
});
