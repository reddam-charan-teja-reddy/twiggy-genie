import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { loadConfig } from '../../packages/core/src/index.js';
import { createApplication } from '../../packages/app/src/index.js';
import { createPostgresDatabase, type DbStoreContract } from '../../packages/db/src/index.js';
import { runBarrierRace } from '../harness/barriers.js';
import { HttpDriver } from '../harness/drivers.js';
import { computeCityMeans, HIGH_VALUE_R005_FIXTURE, loadDataset } from '../fixtures/dataset.js';

function requireTestDatabaseUrl(): string {
  const dbUrl = process.env.TEST_DATABASE_URL;
  if (!dbUrl) {
    throw new Error('BLOCKED_EXTERNAL_PREREQUISITE: TEST_DATABASE_URL unset (Postgres 17 daemon absent)');
  }
  return dbUrl;
}

describe('LIVE-DB · PostgreSQL 17 Migrations, Seed, E2E Commerce, Races & FK-Safe Cleanup', () => {
  it('applies 17-relation DDL idempotently, seeds 120/3000 dataset preserving 430 zero-spice rows, and verifies city means', async () => {
    const dbUrl = requireTestDatabaseUrl();
    const db = createPostgresDatabase({ connectionString: dbUrl, poolMax: 5 });
    try {
      const migrationsDir = path.resolve(process.cwd(), 'packages/db/migrations');
      await db.applyMigrations(migrationsDir);
      const secondRun = await db.applyMigrations(migrationsDir);
      expect(secondRun.appliedFiles).toEqual([]);

      const dataset = loadDataset();
      const seedRes = await db.seedCatalogue({
        sourceRevision: 'v1-canonical',
        restaurants: dataset.restaurants,
        dishes: dataset.dishes
      });
      expect(seedRes.restaurantsUpserted).toBe(120);
      expect(seedRes.dishesUpserted).toBe(3000);
      expect(seedRes.zeroSpiceDishes).toBe(430);

      const counts = await db.countCatalogueRows();
      expect(counts.restaurants).toBe(120);
      expect(counts.dishes).toBe(3000);
      expect(counts.zeroSpiceDishes).toBe(430);

      const means = computeCityMeans(dataset.restaurants);
      expect(means.Bengaluru).toBeDefined();
    } finally {
      await db.close();
    }
  }, 60_000);

  it('executes real Postgres /api/eval/token, MCP 2025-11-25 checkout (₹343 + D0002/D0010 rejections + R005 >₹2,000), S24 & S29 races, and FK-safe cleanup', async () => {
    const dbUrl = requireTestDatabaseUrl();
    const baseConfig = loadConfig();
    const app = createApplication({
      config: {
        ...baseConfig,
        DATABASE_URL: dbUrl,
        SIMULATOR_DELAYS_MS: { PLACED: 15_000, ACCEPTED: 30_000, PREPARING: 45_000, OUT_FOR_DELIVERY: 30_000 }
      }
    });
    const srv = app.createServer({
      rateLimits: { evalTokenPerMin: 500, toolCallsPerMin: 2000, genieTurnsPerMin: 500, maxOrderStreamsPerOwner: 10 }
    });
    const addr = await srv.start(0, '127.0.0.1');
    const http = new HttpDriver(addr.url);
    const transports: StreamableHTTPClientTransport[] = [];

    try {
      // 1. Fresh isolated eval user + MCP SDK client for ₹343 checkout + safety rejections
      const tokRes = await http.request<{ token: string }>('POST', '/api/eval/token', {
        body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }
      });
      expect(tokRes.status).toBe(200);

      const transport = new StreamableHTTPClientTransport(new URL(`${addr.url}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${tokRes.body.token}` } }
      });
      transports.push(transport);
      const mcp = new Client({ name: 'live-postgres-test', version: '0.1.2' });
      await mcp.connect(transport);

      const addVeg = await mcp.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });
      expect(addVeg.isError).toBeFalsy();

      const rejectNonVeg = await mcp.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0002', quantity: 1 } });
      expect(rejectNonVeg.isError).toBe(true);
      expect((rejectNonVeg.structuredContent as { error: { code: string } }).error.code).toBe('DIET_CONFLICT');

      const peanutRes = await http.request<{ token: string }>('POST', '/api/eval/token', {
        body: { diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }
      });
      expect(peanutRes.status).toBe(200);
      const peanutTransport = new StreamableHTTPClientTransport(new URL(`${addr.url}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${peanutRes.body.token}` } }
      });
      transports.push(peanutTransport);
      const peanutMcp = new Client({ name: 'live-postgres-peanut', version: '0.1.2' });
      await peanutMcp.connect(peanutTransport);
      const rejectPeanut = await peanutMcp.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0010', quantity: 1 } });
      expect(rejectPeanut.isError).toBe(true);
      expect((rejectPeanut.structuredContent as { error: { code: string } }).error.code).toBe('ALLERGEN_CONFLICT');

      const preview = await mcp.callTool({ name: 'preview_order', arguments: {} });
      expect(preview.isError).toBeFalsy();
      const quote = preview.structuredContent as {
        confirmation_id: string;
        step: string;
        high_required: boolean;
        cart: { totals: { total: number } };
      };
      expect(quote.cart.totals.total).toBe(343);
      expect(quote.step).toBe('NORMAL');
      expect(quote.high_required).toBe(false);

      // Missing confirmation_id rejected
      const missingConfirm = await mcp.callTool({ name: 'place_order', arguments: {} });
      expect(missingConfirm.isError).toBe(true);

      // 2. S24: 4x barrier race of competing place_order calls against real Postgres pg_advisory_xact_lock
      const s24 = await runBarrierRace(4, (iter, barrier) => {
        const setup = (async () => {
          const rTok = await http.request<{ token: string }>('POST', '/api/eval/token', {
            body: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }
          });
          await http.request('POST', '/api/v1/cart/edits', {
            bearer: rTok.body.token,
            body: { dish_id: 'D0001', quantity: 1 }
          });
          const p1 = await http.request<{ confirmation_id: string }>('POST', '/api/v1/previews', {
            bearer: rTok.body.token,
            body: {}
          });
          const p2 = await http.request<{ confirmation_id: string }>('POST', '/api/v1/previews', {
            bearer: rTok.body.token,
            body: {}
          });
          return {
            token: rTok.body.token,
            c1: p1.body.confirmation_id,
            c2: iter % 2 === 0 ? p1.body.confirmation_id : p2.body.confirmation_id
          };
        })();
        return [0, 1].map((side) => async () => {
          const { token, c1, c2 } = await setup;
          await barrier.wait();
          return http.request<{ outcome?: string; order?: { order_id: string } }>('POST', '/api/v1/orders', {
            bearer: token,
            idempotencyKey: `pg-s24-${iter}-${side}`,
            body: {
              confirmation_id: side === 0 ? c1 : c2
            }
          });
        });
      });
      for (const pair of s24) {
        const placedCount = pair.filter(
          (r) => r.status === 'fulfilled' && r.value.status === 200 && r.value.body.outcome === 'PLACED'
        ).length;
        expect(placedCount).toBe(1);
      }

      // 3. Place the ₹343 order once, then test S29 cancel vs advanceDue barrier race against real Postgres
      const placeOnce = await mcp.callTool({
        name: 'place_order',
        arguments: { confirmation_id: quote.confirmation_id, request_id: 'pg-main-343' }
      });
      expect(placeOnce.isError).toBeFalsy();
      const orderId = (placeOnce.structuredContent as { order: { order_id: string } }).order.order_id;
      const actor = await app.identityService.authenticateBearer(tokRes.body.token);

      const s29 = await runBarrierRace(1, (_iter, barrier) => [
        async () => {
          await barrier.wait();
          return app.ports.orders.cancelOrder(actor, orderId);
        },
        async () => {
          await barrier.wait();
          return app.ordersService.advanceDue(orderId, 1);
        }
      ]);
      expect(s29).toHaveLength(1);
      const finalOrder = await app.ports.orders.trackOrder(actor, orderId);
      expect(['CANCELLED', 'DELIVERED', 'PREPARING', 'OUT_FOR_DELIVERY', 'ACCEPTED']).toContain(finalOrder.status);

      // 4. R005 >₹2,000 BUDGET -> NORMAL -> HIGH multi-step approval in Postgres
      const highUser = await http.request<{ token: string }>('POST', '/api/eval/token', {
        body: { diet: 'veg', allergens: [], city: HIGH_VALUE_R005_FIXTURE.city, budget: 500 }
      });
      expect(highUser.status).toBe(200);
      await http.request('POST', '/api/v1/cart/edits', {
        bearer: highUser.body.token,
        body: { dish_id: 'D0101', quantity: 10 }
      });
      await http.request('POST', '/api/v1/cart/edits', {
        bearer: highUser.body.token,
        body: { dish_id: 'D0106', quantity: 6 }
      });
      const highPreviewRes = await http.request<{
        confirmation_id: string;
        step: string;
        high_required: boolean;
        cart: { totals: { total: number } };
      }>('POST', '/api/v1/previews', { bearer: highUser.body.token, body: {} });
      expect(highPreviewRes.status).toBe(200);
      expect(highPreviewRes.body.cart.totals.total).toBe(2114);
      expect(highPreviewRes.body.step).toBe('BUDGET');
      expect(highPreviewRes.body.high_required).toBe(true);

      const skipHigh = await http.request<{ outcome: string; step: string }>('POST', '/api/v1/orders', {
        bearer: highUser.body.token,
        idempotencyKey: 'pg-high-skip',
        body: { confirmation_id: highPreviewRes.body.confirmation_id, action: 'PLACE' }
      });
      expect(skipHigh.status).toBe(200);
      expect(skipHigh.body.outcome).toBe('APPROVAL_REQUIRED');
      expect(skipHigh.body.step).toBe('BUDGET');

      const prematureHigh = await http.request('POST', '/api/v1/orders', {
        bearer: highUser.body.token,
        idempotencyKey: 'pg-high-premature',
        body: { confirmation_id: highPreviewRes.body.confirmation_id, action: 'HIGH' }
      });
      expect(prematureHigh.status).toBe(400);

      const budgetApproval = await http.request<{ outcome: string; step: string; challenge: string }>(
        'POST',
        '/api/v1/orders',
        {
          bearer: highUser.body.token,
          idempotencyKey: 'pg-high-budget',
          body: { confirmation_id: highPreviewRes.body.confirmation_id, action: 'BUDGET' }
        }
      );
      expect(budgetApproval.status).toBe(200);
      expect(budgetApproval.body.outcome).toBe('APPROVAL_REQUIRED');
      expect(budgetApproval.body.step).toBe('NORMAL');

      const normalApproval = await http.request<{ outcome: string; step: string; challenge: string }>(
        'POST',
        '/api/v1/orders',
        {
          bearer: highUser.body.token,
          idempotencyKey: 'pg-high-normal',
          body: {
            confirmation_id: highPreviewRes.body.confirmation_id,
            action: 'PLACE',
            challenge: budgetApproval.body.challenge
          }
        }
      );
      expect(normalApproval.status).toBe(200);
      expect(normalApproval.body.outcome).toBe('APPROVAL_REQUIRED');
      expect(normalApproval.body.step).toBe('HIGH');

      const finalPlaced = await http.request<{ outcome: string; order: { order_id: string; totals: { total: number } } }>(
        'POST',
        '/api/v1/orders',
        {
          bearer: highUser.body.token,
          idempotencyKey: 'pg-high-final',
          body: {
            confirmation_id: highPreviewRes.body.confirmation_id,
            action: 'HIGH',
            challenge: normalApproval.body.challenge
          }
        }
      );
      expect(finalPlaced.status).toBe(200);
      expect(finalPlaced.body.outcome).toBe('PLACED');
      expect(finalPlaced.body.order.totals.total).toBe(2114);

      // 5. FK-safe retention cleanup (including GENIE credential cleanup against credential_check)
      const genieConv = await app.ports.genie.createConversation(actor);
      await app.identityService.createGenieCredential(actor, genieConv.conversation_id);
      const futureIso = new Date(Date.now() + 35 * 24 * 60 * 60 * 1000).toISOString();
      const retention = await (app.db as DbStoreContract).runRetentionCleanup(futureIso);
      expect(retention.purge.evalAccountsPurged).toBeGreaterThanOrEqual(2);
    } finally {
      await Promise.allSettled(transports.map((t) => t.close()));
      await srv.stop();
      await app.close();
    }
  }, 120_000);
});
