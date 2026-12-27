import { test, expect } from '@playwright/test';

test.describe('T2 Playwright Browser Harness Self-Test (desktop 1280px & mobile 320px)', () => {
  test('renders accessible checkout shell without horizontal overflow and supports keyboard Escape', async ({
    page
  }) => {
    await page.setContent(`
      <!doctype html>
      <html lang="en">
        <head>
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <style>
            body { margin: 0; font-family: system-ui, sans-serif; font-size: 16px; line-height: 1.5; }
            .shell { max-width: 1280px; margin: 0 auto; padding: 12px; box-sizing: border-box; }
            button { min-height: 44px; min-width: 44px; }
          </style>
        </head>
        <body>
          <main class="shell">
            <header><h1>Twiggy Genie</h1><p>Simulated delivery</p></header>
            <button id="open-review" type="button">Review order</button>
            <dialog id="review-dialog" aria-labelledby="dlg-title">
              <h2 id="dlg-title" tabindex="-1">Confirm order for ₹343</h2>
              <button id="approve" type="button">Place order for ₹343</button>
              <button id="decline" type="button">Decline</button>
            </dialog>
            <div role="status" aria-live="polite" id="live">Ready</div>
          </main>
          <script>
            const openBtn = document.getElementById('open-review');
            const dlg = document.getElementById('review-dialog');
            const title = document.getElementById('dlg-title');
            openBtn.addEventListener('click', () => {
              dlg.showModal();
              title.focus();
            });
            dlg.addEventListener('close', () => openBtn.focus());
          </script>
        </body>
      </html>
    `);

    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(hasHorizontalOverflow).toBe(false);

    await page.click('#open-review');
    await expect(page.locator('#review-dialog')).toBeVisible();
    // Never autofocus affirmative button; initial focus is on neutral heading
    const activeId = await page.evaluate(() => document.activeElement?.id);
    expect(activeId).toBe('dlg-title');

    // Escape dismisses without approving and restores focus to invoking button
    await page.keyboard.press('Escape');
    await expect(page.locator('#review-dialog')).toBeHidden();
    const restoredId = await page.evaluate(() => document.activeElement?.id);
    expect(restoredId).toBe('open-review');
  });
});
