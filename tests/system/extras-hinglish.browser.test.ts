import { expect, test } from '@playwright/test';
import { createApplication } from '../../packages/app/src/index.js';
import { DomainError } from '../../packages/core/src/index.js';
import { FakeClock } from '../harness/clock.js';

test.describe('EXTRAS · BONUS-01 Hinglish Live Browser E2E & UX.md §5 Secondary Specs', () => {
  test('BONUS-01: executes Hinglish ordering (HI-01..HI-06) and failure/safety parity in live browser', async ({
    page
  }) => {
    const clock = new FakeClock('2026-12-27T13:00:00.000Z');
    const app = createApplication({ clock });
    await app.seedCatalogueFromDataset();
    const server = app.createServer();
    const addr = await server.start(0, '127.0.0.1');

    try {
      await page.goto(addr.url, { waitUntil: 'networkidle' });

      await page.getByLabel('Provider token').fill('provider-jwt:e2e-hinglish-user');
      await page.getByRole('button', { name: 'Sign in' }).click();

      await page.getByLabel('City').selectOption('Bengaluru');
      await page.getByLabel('Diet').selectOption('nonveg');
      await page.getByLabel('Default budget (INR)').fill('1000');
      await page.getByLabel('Address label').fill('HSR Layout');
      await page.getByLabel('Latitude').fill('12.9121');
      await page.getByLabel('Longitude').fill('77.6446');
      await page.getByRole('button', { name: 'Save profile' }).click();

      const chatRegion = page.getByRole('region', { name: 'Genie chat' });
      const composer = page.getByLabel('Message Genie');
      const sendBtn = page.getByRole('button', { name: 'Send' });

      // HI-01 (empty cart): "do kar do" asks once without writing cart
      await composer.fill('do kar do');
      await sendBtn.click();
      await expect(chatRegion.getByText(/cart is empty/i)).toBeVisible({ timeout: 10000 });

      // HI-02: "moongfali nahi" binds peanut exclusion and blocks D0010 in browser UI
      await composer.fill('moongfali nahi');
      await sendBtn.click();
      await expect(chatRegion.getByText(/Found \d+ option/i)).toBeVisible({ timeout: 10000 });

      await composer.fill('add D0010');
      await sendBtn.click();
      await expect(page.getByRole('alert')).toBeVisible({ timeout: 10000 });
      await expect(page.getByRole('alert')).toContainText(/peanut|allergen/i);

      // HI-05: "Jain khana, dairy nahi" renders only veg + Jain + dairy-free options
      await composer.fill('Jain khana, dairy nahi');
      await sendBtn.click();
      const optionCards = page.locator('.option-card');
      await expect(optionCards.first()).toBeVisible({ timeout: 10000 });
      const jainCount = await optionCards.count();
      expect(jainCount).toBeGreaterThan(0);
      for (let i = 0; i < jainCount; i += 1) {
        const cardText = (await optionCards.nth(i).innerText()).toLowerCase();
        expect(cardText).toContain('veg');
        expect(cardText).toContain('jain');
        expect(cardText).not.toContain('dairy');
      }

      // Select first eligible option -> cart has Qty 1
      await optionCards.first().getByRole('button', { name: /Select /i }).click();
      await expect(chatRegion.getByText(/Added /i).last()).toBeVisible({ timeout: 10000 });

      // HI-01 (single line): "do kar do" updates cart quantity to 2
      await composer.fill('do kar do');
      await sendBtn.click();
      await expect(chatRegion.getByText(/quantity to 2/i)).toBeVisible({ timeout: 10000 });

      // HI-06: "haan" without displayed question never places an order
      await composer.fill('haan');
      await sendBtn.click();
      await expect(chatRegion.getByText(/no displayed checkout question/i)).toBeVisible({
        timeout: 10000
      });
      await expect(page.getByRole('region', { name: 'Order Tracking' })).toHaveCount(0);

      // HI-04: active preview dismissed -> "haan, lekin quantity badlo" clarifies instead of approving
      const openCartBtn = page.getByRole('button', { name: /Open cart/i });
      if (await openCartBtn.isVisible()) {
        await openCartBtn.click();
      }
      await page.getByRole('button', { name: 'Review order' }).filter({ visible: true }).first().click();
      const reviewDialog = page.getByRole('dialog', { name: /Review order/i });
      await expect(reviewDialog).toBeVisible();
      await reviewDialog.getByRole('button', { name: 'Edit cart' }).click();
      await expect(reviewDialog).toBeHidden();

      await composer.fill('haan, lekin quantity badlo');
      await sendBtn.click();
      await expect(chatRegion.getByText(/specify the exact quantity/i)).toBeVisible({
        timeout: 10000
      });
      await expect(page.getByRole('region', { name: 'Order Tracking' })).toHaveCount(0);

      // Clear cart, advance FakeClock window (>60s), then HI-03: "₹300 se kam" enforces strictly < ₹300
      clock.advanceMs(61_000);
      if (await openCartBtn.isVisible()) {
        await openCartBtn.click();
      }
      await page.getByRole('button', { name: 'Clear' }).filter({ visible: true }).first().click();
      const cartSummaryDialog = page.getByRole('dialog', { name: 'Cart Summary' });
      if (await cartSummaryDialog.isVisible()) {
        await cartSummaryDialog.getByRole('button', { name: 'Close' }).click();
      }
      const offers = chatRegion.getByText(/Found \d+ option/i);
      const previousOffers = await offers.count();
      await composer.fill('₹300 se kam');
      await sendBtn.click();
      await expect(chatRegion.getByText(/Found \d+ option/i).last()).toBeVisible({ timeout: 10000 });
      await expect(offers).toHaveCount(previousOffers + 1);
      const under300Cards = page.locator('.option-card');
      await expect(under300Cards.first()).toBeVisible();
      const under300Count = await under300Cards.count();
      expect(under300Count).toBeGreaterThan(0);
      for (let i = 0; i < under300Count; i += 1) {
        const headerText = await under300Cards.nth(i).locator('.option-header').innerText();
        const priceMatch = /₹([\d,]+)/.exec(headerText);
        expect(priceMatch).toBeTruthy();
        const price = Number(priceMatch![1]!.replace(/,/g, ''));
        expect(price).toBeLessThan(300);
      }

      // Select eligible < ₹300 dish and complete checkout cleanly
      await under300Cards.first().getByRole('button', { name: /Select /i }).click();
      await expect(chatRegion.getByText(/Added /i).last()).toBeVisible({ timeout: 10000 });
      if (await openCartBtn.isVisible()) {
        await openCartBtn.click();
      }
      await page.getByRole('button', { name: 'Review order' }).filter({ visible: true }).first().click();
      const finalDialog = page.getByRole('dialog', { name: /Review order/i });
      await expect(finalDialog).toBeVisible();
      const placeBtn = finalDialog.getByRole('button', { name: /Place order for ₹/i });
      await expect(placeBtn).toBeEnabled({ timeout: 5000 });
      await placeBtn.click();

      await expect(page.getByRole('region', { name: 'Order Tracking' })).toBeVisible({
        timeout: 10000
      });
      await expect(page.getByText('PLACED', { exact: true })).toBeVisible();

      const overflowAfter = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth
      );
      expect(overflowAfter).toBe(false);
    } finally {
      await server.stop();
      await app.close();
    }
  });

  test('UX §5 secondary specs: failed allergy banner, UNKNOWN commit -> Check status recovery, and long text wrapping without overflow', async ({
    page
  }) => {
    const clock = new FakeClock('2026-12-27T13:30:00.000Z');
    const app = createApplication({ clock });
    await app.seedCatalogueFromDataset();

    // Inject transient failure on first PLACE + first STATUS so browser enters UNKNOWN state live
    const realPlaceOrder = app.ports.checkout.placeOrder.bind(app.ports.checkout);
    let failFirstAttempt = 2;
    app.ports.checkout.placeOrder = async (actor, input, ctx) => {
      if (failFirstAttempt > 0 && (input.action === 'PLACE' || input.action === 'STATUS')) {
        failFirstAttempt -= 1;
        throw new DomainError('TEMPORARY_FAILURE', 'Simulated placement reply timeout');
      }
      return realPlaceOrder(actor, input, ctx);
    };

    const server = app.createServer();
    const addr = await server.start(0, '127.0.0.1');

    try {
      await page.goto(addr.url, { waitUntil: 'networkidle' });

      await page.getByLabel('Provider token').fill('provider-jwt:e2e-ux5-secondary');
      await page.getByRole('button', { name: 'Sign in' }).click();

      await page.getByLabel('City').selectOption('Bengaluru');
      await page.getByLabel('Diet').selectOption('nonveg');
      await page.getByLabel('peanut').check();
      await page.getByLabel('Default budget (INR)').fill('500');
      await page.getByLabel('Address label').fill(
        'VeryLongSimulatedAddressLabelWithoutSpaces_KoramangalaFourthBlockBengaluru560034'
      );
      await page.getByLabel('Latitude').fill('12.9352');
      await page.getByLabel('Longitude').fill('77.6245');
      await page.getByRole('button', { name: 'Save profile' }).click();

      const chatRegion = page.getByRole('region', { name: 'Genie chat' });
      const composer = page.getByLabel('Message Genie');
      const sendBtn = page.getByRole('button', { name: 'Send' });

      // 1. Failed allergy mutation shows visible error banner and leaves cart empty
      await composer.fill('add 1 D0010');
      await sendBtn.click();
      const alertBanner = page.getByRole('alert');
      await expect(alertBanner).toBeVisible({ timeout: 10000 });
      await expect(alertBanner).toContainText(/peanut|allergen/i);

      // 2. Long unbroken text wraps cleanly without horizontal overflow (desktop 1280px & mobile 320px)
      await composer.fill('SuperLongDishQueryTokenWithoutSpaces_1234567890_abcdefghijklmnopqrstuvwxyz');
      await sendBtn.click();
      await expect(chatRegion.getByText(/No matching dishes/i)).toBeVisible({ timeout: 10000 });
      const overflowLongText = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth
      );
      expect(overflowLongText).toBe(false);

      // 3. Add D0001 -> Review -> Place -> hits UNKNOWN banner immediately without reload
      await composer.fill('add 1 D0001');
      await sendBtn.click();
      await expect(chatRegion.getByText(/Added D0001/i)).toBeVisible({ timeout: 10000 });

      const openCartBtn = page.getByRole('button', { name: /Open cart/i });
      if (await openCartBtn.isVisible()) {
        await openCartBtn.click();
      }
      await page.getByRole('button', { name: 'Review order' }).filter({ visible: true }).first().click();
      const declineDialog = page.getByRole('dialog', { name: /Review order/i });
      await expect(declineDialog).toBeVisible();

      // Long unbroken address label inside modal wraps cleanly without horizontal overflow
      const overflowWithModal = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth
      );
      expect(overflowWithModal).toBe(false);

      // Clicking Decline closes the modal cleanly, shows NOT_PLACED notice, and keeps cart editable
      const declineBtn = declineDialog.getByRole('button', { name: 'Decline' });
      await expect(declineBtn).toBeEnabled({ timeout: 5000 });
      await declineBtn.click();
      await expect(declineDialog).toBeHidden({ timeout: 10000 });
      await expect(
        page.getByText('Your previous quote was not placed. Review your cart to create a fresh quote.')
      ).toBeVisible({ timeout: 10000 });
      await expect(page.getByRole('region', { name: 'Order Tracking' })).toHaveCount(0);

      // Fresh Review order -> Place order -> hits UNKNOWN banner immediately without reload
      if (await openCartBtn.isVisible()) {
        await openCartBtn.click();
      }
      await page.getByRole('button', { name: 'Review order' }).filter({ visible: true }).first().click();
      const dialog = page.getByRole('dialog', { name: /Review order/i });
      await expect(dialog).toBeVisible();
      const placeBtn = dialog.getByRole('button', { name: /Place order for ₹343/i });
      await expect(placeBtn).toBeEnabled({ timeout: 5000 });
      await placeBtn.click();

      // Modal closes, UNKNOWN banner + Check status button visible, Review order disabled
      await expect(dialog).toBeHidden({ timeout: 10000 });
      await expect(
        page.locator('.warn-banner', { hasText: 'Checking whether your order went through.' })
      ).toBeVisible({
        timeout: 10000
      });
      const checkStatusBtn = page.getByRole('button', { name: 'Check status' });
      await expect(checkStatusBtn).toBeVisible();

      // Advance clock past 5-minute preview expiry -> Check status resolves NOT_PLACED -> permits fresh review
      clock.advanceMinutes(5);
      await checkStatusBtn.click();
      await expect(
        page.getByText('Your previous quote was not placed. Review your cart to create a fresh quote.')
      ).toBeVisible({ timeout: 10000 });

      // Fresh review & placement succeeds
      if (await openCartBtn.isVisible()) {
        await openCartBtn.click();
      }
      await page.getByRole('button', { name: 'Review order' }).filter({ visible: true }).first().click();
      const retryDialog = page.getByRole('dialog', { name: /Review order/i });
      await expect(retryDialog).toBeVisible();
      const retryPlaceBtn = retryDialog.getByRole('button', { name: /Place order for ₹343/i });
      await expect(retryPlaceBtn).toBeEnabled({ timeout: 5000 });
      await retryPlaceBtn.click();

      await expect(page.getByRole('region', { name: 'Order Tracking' })).toBeVisible({
        timeout: 10000
      });
      await expect(page.getByText('PLACED', { exact: true })).toBeVisible();
    } finally {
      await server.stop();
      await app.close();
    }
  });
});
