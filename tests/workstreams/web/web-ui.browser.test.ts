import { expect, test } from '@playwright/test';
import { createApplication } from '../../../packages/app/src/index.js';
import { FakeClock } from '../../harness/clock.js';

test.describe('TWEB · Live Browser E2E (desktop 1280px & mobile 320px)', () => {
  test('clears stale cards and explicitly resets a cleared task within separate action limits', async ({ page }) => {
    const app = createApplication({ rateLimits: { genieTurnsPerMin: 3 } });
    await app.seedCatalogueFromDataset();
    const server = app.createServer();
    const addr = await server.start(0, '127.0.0.1');
    try {
      await page.goto(addr.url);
      const button = (name: string | RegExp) => page.getByRole('button', { name });
      await button(/Quick Demo Diner/i).click();
      await page.getByLabel('Address label').fill('Test desk');
      await button('Save profile').click();
      await page.getByLabel('Message Genie').fill('veg food under 300');
      await button('Send').click();
      await button(/Select /i).first().click();
      const open = button(/Open cart/i);
      if (await open.isVisible()) await open.click();
      await button('Clear').click();
      await expect(page.getByText(/cart is empty/i).filter({ visible: true }).first()).toBeVisible();
      page.once('dialog', d => void d.accept());
      await button('Start new order').click({ timeout: 3500 });
      await expect(button('Start new order')).toHaveCount(0);
      await expect(page.locator('.option-card')).toHaveCount(0);
      await expect(page.getByRole('region', { name: 'Genie chat' }).getByText(/Updated cart \(0 item/)).toHaveCount(2);
    } finally {
      await page.close();
      await server.stop();
      await app.close();
    }
  });

  test('onboards member, searches & selects dish, dismisses modal on Escape, completes ₹343 checkout, and tracks order without horizontal overflow', async ({
    page
  }) => {
    const clock = new FakeClock('2026-12-27T12:00:00.000Z');
    const app = createApplication({ clock });
    await app.seedCatalogueFromDataset();
    const server = app.createServer();
    const addr = await server.start(0, '127.0.0.1');

    try {
      await page.goto(addr.url, { waitUntil: 'networkidle' });

      // 1. Verify no horizontal overflow at active viewport (1280px or 320px)
      const overflowBefore = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      expect(overflowBefore).toBe(false);

      // 2. Sign in with local provider bearer token
      await page.getByLabel('Provider token').fill('provider-jwt:e2e-web-user');
      await page.getByRole('button', { name: 'Sign in' }).click();

      // 3. Complete onboarding (PROFILE_REQUIRED -> PUT /api/v1/profile)
      await page.getByLabel('City').selectOption('Bengaluru');
      await page.getByLabel('Diet').selectOption('veg');
      await page.getByLabel('Default budget (INR)').fill('500');
      await page.getByLabel('Address label').fill('Indiranagar Office');
      await page.getByLabel('Latitude').fill('12.9716');
      await page.getByLabel('Longitude').fill('77.5946');
      await page.getByRole('button', { name: 'Save profile' }).click();

      // 4. Empty chat -> submit search query
      await expect(page.getByText('What would you like to eat?')).toBeVisible();
      const composer = page.getByLabel('Message Genie');
      await composer.fill('veg food under ₹300');
      await page.getByRole('button', { name: 'Send' }).click();

      // 5. Select first option card
      const selectBtns = page.getByRole('button', { name: /Select /i });
      await expect(selectBtns.first()).toBeVisible({ timeout: 10000 });
      await selectBtns.first().click();

      // 6. Open Cart (mobile dialog or desktop sidebar) and click Review order
      const openCartBtn = page.getByRole('button', { name: /Open cart/i });
      if (await openCartBtn.isVisible()) {
        await openCartBtn.click();
      }
      await page.getByRole('button', { name: 'Review order' }).click();

      // 7. Approval modal opens, displays Simulated delivery & quote, Escape dismisses WITHOUT approving
      const dialog = page.getByRole('dialog', { name: /Review order/i });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(/Simulated delivery/i)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();

      // Re-open Review order (or resume pending question) and approve once
      if (await openCartBtn.isVisible()) {
        await openCartBtn.click();
      }
      await page.getByRole('button', { name: 'Review order' }).click();
      const dialog2 = page.getByRole('dialog', { name: /Review order/i });
      await expect(dialog2).toBeVisible();

      const approveBtn = dialog2.getByRole('button', { name: /Place order for ₹/i });
      await expect(approveBtn).toBeEnabled({ timeout: 5000 });
      await approveBtn.click();

      // 8. Order placed & tracking timeline visible + live SSE push updates PLACED -> ACCEPTED
      await expect(page.getByText(/Order Tracking/i)).toBeVisible({ timeout: 10000 });
      await expect(page.getByText('PLACED', { exact: true })).toBeVisible();
      clock.advanceMs(15_000);
      await app.ordersService.pollDueOnce();
      await expect(page.getByText('ACCEPTED', { exact: true })).toBeVisible({ timeout: 5000 });

      // 9. Verify zero horizontal overflow after full UI workflow
      const overflowAfter = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      expect(overflowAfter).toBe(false);
    } finally {
      await server.stop();
      await app.close();
    }
  });

  test('executes ₹2,114 BUDGET -> NORMAL -> HIGH multi-step modal flow in browser across desktop and mobile', async ({
    page
  }) => {
    const clock = new FakeClock('2026-12-27T12:30:00.000Z');
    const app = createApplication({ clock });
    await app.seedCatalogueFromDataset();
    const server = app.createServer();
    const addr = await server.start(0, '127.0.0.1');

    try {
      await page.goto(addr.url, { waitUntil: 'networkidle' });
      await page.getByLabel('Provider token').fill('provider-jwt:e2e-hv-user');
      await page.getByRole('button', { name: 'Sign in' }).click();

      await page.getByLabel('City').selectOption('Pune');
      await page.getByLabel('Diet').selectOption('veg');
      await page.getByLabel('Default budget (INR)').fill('500');
      await page.getByLabel('Address label').fill('Pune Office');
      await page.getByLabel('Latitude').fill('18.5204');
      await page.getByLabel('Longitude').fill('73.8567');
      await page.getByRole('button', { name: 'Save profile' }).click();

      const chatRegion = page.getByRole('region', { name: 'Genie chat' });
      const composer = page.getByLabel('Message Genie');
      await composer.fill('add 10 D0101');
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(chatRegion.getByText(/Added D0101/i)).toBeVisible({ timeout: 10000 });

      await composer.fill('add 6 D0106');
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(chatRegion.getByText(/Added D0106/i)).toBeVisible({ timeout: 10000 });

      const openCartBtn = page.getByRole('button', { name: /Open cart/i });
      if (await openCartBtn.isVisible()) {
        await openCartBtn.click();
      }
      await page.getByRole('button', { name: 'Review order' }).click();

      // Step 1: BUDGET
      const budgetDialog = page.getByRole('dialog', { name: /Step BUDGET/i });
      await expect(budgetDialog).toBeVisible();
      const budgetBtn = budgetDialog.getByRole('button', { name: /Allow ₹2,114 for this order/i });
      await expect(budgetBtn).toBeEnabled({ timeout: 5000 });
      await budgetBtn.click();

      // Step 2: NORMAL
      const normalDialog = page.getByRole('dialog', { name: /Step NORMAL/i });
      await expect(normalDialog).toBeVisible();
      const normalBtn = normalDialog.getByRole('button', {
        name: /Continue to final check for ₹2,114/i
      });
      await expect(normalBtn).toBeEnabled({ timeout: 5000 });
      await normalBtn.click();

      // Step 3: HIGH
      const highDialog = page.getByRole('dialog', { name: /Step HIGH/i });
      await expect(highDialog).toBeVisible();
      const highBtn = highDialog.getByRole('button', {
        name: /Confirm and place order for ₹2,114/i
      });
      await expect(highBtn).toBeEnabled({ timeout: 5000 });
      await highBtn.click();

      await expect(page.getByText(/Order Tracking/i)).toBeVisible({ timeout: 10000 });
      await expect(page.getByText('PLACED', { exact: true })).toBeVisible();
    } finally {
      await server.stop();
      await app.close();
    }
  });

  test('exposes allergens & coordinates in Profile modal and recovers session on page reload', async ({
    page
  }) => {
    const clock = new FakeClock('2026-12-27T12:45:00.000Z');
    const app = createApplication({ clock });
    await app.seedCatalogueFromDataset();
    const server = app.createServer();
    const addr = await server.start(0, '127.0.0.1');

    try {
      await page.goto(addr.url, { waitUntil: 'networkidle' });
      await page.getByLabel('Provider token').fill('provider-jwt:e2e-profile-reload');
      await page.getByRole('button', { name: 'Sign in' }).click();

      await page.getByLabel('City').selectOption('Bengaluru');
      await page.getByLabel('Diet').selectOption('veg');
      await page.getByLabel('Default budget (INR)').fill('500');
      await page.getByLabel('Address label').fill('Koramangala');
      await page.getByLabel('Latitude').fill('12.9352');
      await page.getByLabel('Longitude').fill('77.6245');
      await page.getByRole('button', { name: 'Save profile' }).click();

      await expect(page.getByText('What would you like to eat?')).toBeVisible();

      // Open Profile edit modal -> update allergens & coordinates
      await page.getByRole('button', { name: 'Profile' }).click();
      const profileDialog = page.getByRole('dialog', { name: /Update profile/i });
      await expect(profileDialog).toBeVisible();
      await profileDialog.getByLabel('peanut').check();
      await profileDialog.getByLabel('Latitude').fill('12.9716');
      await profileDialog.getByLabel('Longitude').fill('77.5946');
      await profileDialog.getByRole('button', { name: 'Save profile' }).click();

      await expect(profileDialog).toBeHidden();
      await expect(page.getByText('No: peanut')).toBeVisible();

      // Add a dish to cart so reload recovery verifies persisted conversation_id + cart
      const chatRegion = page.getByRole('region', { name: 'Genie chat' });
      const composer = page.getByLabel('Message Genie');
      await composer.fill('add 1 D0001');
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(chatRegion.getByText(/Added D0001/i)).toBeVisible({ timeout: 10000 });

      const convIdBeforeReload = await page.evaluate(() =>
        window.sessionStorage.getItem('twiggy_conversation_id')
      );
      expect(convIdBeforeReload).toBeTruthy();

      // Reload page -> checkSession() recovers authenticated ready state, same conversation_id, cart & profile
      await page.reload({ waitUntil: 'networkidle' });
      await expect(page.getByText('What would you like to eat?')).toBeVisible({ timeout: 10000 });
      await expect(page.getByText('No: peanut')).toBeVisible();
      const convIdAfterReload = await page.evaluate(() =>
        window.sessionStorage.getItem('twiggy_conversation_id')
      );
      expect(convIdAfterReload).toBe(convIdBeforeReload);
      const openCartBtn = page.getByRole('button', { name: /Open cart/i });
      if (await openCartBtn.isVisible()) {
        await openCartBtn.click();
        await expect(page.getByRole('dialog', { name: 'Cart' }).getByText(/Masala Dosa/i)).toBeVisible();
      } else {
        await expect(page.getByLabel('Order Cart').getByText(/Masala Dosa/i)).toBeVisible();
      }
    } finally {
      await server.stop();
      await app.close();
    }
  });

  test('UX §5: supports keyboard-only quantity edits, reduced-motion, 200% zoom without overflow, and duplicate-tap prevention', async ({
    page
  }) => {
    const clock = new FakeClock('2026-12-27T12:55:00.000Z');
    const app = createApplication({ clock });
    await app.seedCatalogueFromDataset();
    const server = app.createServer();
    const addr = await server.start(0, '127.0.0.1');

    try {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(addr.url, { waitUntil: 'networkidle' });

      await page.getByLabel('Provider token').fill('provider-jwt:e2e-ux5-user');
      await page.getByRole('button', { name: 'Sign in' }).click();

      await page.getByLabel('City').selectOption('Bengaluru');
      await page.getByLabel('Diet').selectOption('veg');
      await page.getByLabel('Default budget (INR)').fill('1000');
      await page.getByLabel('Address label').fill('UX5 Desk');
      await page.getByLabel('Latitude').fill('12.9716');
      await page.getByLabel('Longitude').fill('77.5946');
      await page.getByRole('button', { name: 'Save profile' }).click();

      const chatRegion = page.getByRole('region', { name: 'Genie chat' });
      await page.getByLabel('Message Genie').fill('add 1 D0001');
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(chatRegion.getByText(/Added D0001/i)).toBeVisible({ timeout: 10000 });

      // Keyboard-only quantity increase (+ button focused & activated via Enter)
      const openCartBtn = page.getByRole('button', { name: /Open cart/i });
      if (await openCartBtn.isVisible()) {
        await openCartBtn.focus();
        await page.keyboard.press('Enter');
        await expect(page.locator('#mobile-cart-heading')).toBeFocused();
      }
      const incBtn = page.getByRole('button', { name: /Increase Mysore Masala Dosa/i }).filter({ visible: true }).first();
      await expect(incBtn).toBeEnabled();
      await incBtn.focus();
      await expect(incBtn).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByText('Qty 2').filter({ visible: true }).first()).toBeVisible({ timeout: 5000 });

      // 200% zoom simulation (CSS zoom: 2 on body) keeps layout free of horizontal overflow
      await page.evaluate(() => {
        document.documentElement.style.zoom = '2';
      });
      const overflowAt200 = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth
      );
      expect(overflowAt200).toBe(false);
      await page.evaluate(() => {
        document.documentElement.style.zoom = '1';
      });

      // Duplicate-tap prevention on Review -> Place order
      await page.getByRole('button', { name: 'Review order' }).filter({ visible: true }).first().click();
      const dialog = page.getByRole('dialog', { name: /Review order/i });
      await expect(dialog).toBeVisible();
      const approveBtn = dialog.getByRole('button', { name: /Place order for ₹686/i });
      await expect(approveBtn).toBeEnabled({ timeout: 5000 });

      // Fire two rapid clicks (duplicate tap) -> disabled immediately while busy, only 1 order created
      await Promise.allSettled([
        approveBtn.click({ timeout: 2000 }),
        approveBtn.click({ force: true, timeout: 500 })
      ]);
      await expect(page.getByRole('region', { name: 'Order Tracking' })).toBeVisible({
        timeout: 10000
      });
      const sess = await app.identityService.exchangeSession('provider-jwt:e2e-ux5-user');
      const { actor } = await app.identityService.authenticateSession(sess.sessionCookie);
      const convId = await page.evaluate(() =>
        window.sessionStorage.getItem('twiggy_conversation_id')
      );
      expect(convId).toBeTruthy();
      const turns = await app.db.read((tx) => tx.listTurnsByConversation(actor.owner, convId!));
      const placedTurns = turns.filter((t) => t.resultingOrderId !== null);
      expect(placedTurns).toHaveLength(1);
      const tracked = await app.ports.orders.trackOrder(actor, placedTurns[0]!.resultingOrderId!);
      expect(tracked.status).toBe('PLACED');
      expect((await app.ports.cart.viewCart(actor)).lines).toHaveLength(0);
    } finally {
      await server.stop();
      await app.close();
    }
  });

  test('supports 1-click Quick Demo Diner login and Email/Password Supabase UI mode without overflowing', async ({
    page
  }) => {
    const clock = new FakeClock('2026-12-27T12:00:00.000Z');
    const app = createApplication({ clock });
    await app.seedCatalogueFromDataset();
    const server = app.createServer();
    const addr = await server.start(0, '127.0.0.1');

    try {
      // 1. Verify Quick Demo Diner 1-click login -> onboarding -> Genie chat
      await page.goto(addr.url, { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: /Quick Demo Diner/i }).click();
      await expect(page.getByText('Complete your profile')).toBeVisible({ timeout: 10000 });
      await page.getByLabel('Address label').fill('Koramangala Judge');
      await page.getByRole('button', { name: 'Save profile' }).click();
      await expect(page.getByText('What would you like to eat?')).toBeVisible();
      const overflowDemo = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      expect(overflowDemo).toBe(false);

      // Sign out back to login screen and reset storage cleanly
      await page.getByRole('button', { name: 'Sign out' }).click();

      // 2. Simulate production supabase auth config + token exchange -> signs in via Email & Password
      await page.route('**/api/v1/auth/config', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            mode: 'supabase',
            supabaseUrl: 'https://example-judge.supabase.co',
            supabaseAnonKey: 'sb_publishable_demo_key',
            demoLoginEnabled: true
          })
        });
      });
      await page.route('https://example-judge.supabase.co/auth/v1/token*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ access_token: 'provider-jwt:supabase-ui-judge' })
        });
      });
      await page.goto(addr.url, { waitUntil: 'networkidle' });
      await page.getByLabel('Email').fill('judge@example.com');
      await page.getByLabel('Password').fill('SecretPass123!');
      await page.getByRole('button', { name: 'Sign in with email' }).click();
      await expect(page.getByText('Complete your profile')).toBeVisible({ timeout: 10000 });
    } finally {
      await server.stop();
      await app.close();
    }
  });
});
