import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CITIES, rupeesToPaise, type CanonicalAllergen } from '../../../packages/contracts/src/index.js';
import { createMemoryDatabase, type MemoryDatabaseStore } from '../../../packages/db/src/index.js';
import { computeCityMeans, loadDataset } from '../../fixtures/dataset.js';
import { FakeClock } from '../../harness/clock.js';

const ROOT_DIR = process.cwd();
const MIGRATIONS_DIR = path.resolve(ROOT_DIR, 'packages/db/migrations');

const REQUIRED_RELATIONS = [
  'account',
  'credential',
  'profile',
  'restaurant',
  'dish',
  'catalogue_import',
  'cart',
  'cart_line',
  'preview',
  'question',
  'approval',
  'receipt',
  'purchase',
  'purchase_line',
  'order_event',
  'conversation',
  'turn'
] as const;

export interface SeedSummary {
  sourceRevision: string;
  restaurantsUpserted: number;
  dishesUpserted: number;
  zeroSpiceDishes: number;
  revisionsIncremented: number;
  importApplied: boolean;
}

export interface SimulatedProfileDestination {
  owner: string;
  city: (typeof CITIES)[number];
  lat: number;
  lng: number;
  locationKind: 'UNSET' | 'USER' | 'SIMULATED';
  profileRev: number;
}

export interface ScrubReport {
  conversationsScrubbed: number;
  reconciliationRefsRetained: number;
  turnsDeleted: number;
}

export interface PurgeReport {
  evalAccountsPurged: number;
  memberOrdersPurged: number;
  memberAccountsPurged: number;
  liveOrderGroupsDeferred: number;
}

export interface ConversationRetentionSnapshot {
  conversationId: string;
  owner: string;
  expired: boolean;
  inputText: string | null;
  displayResult: unknown | null;
  toolSummary: unknown | null;
  taskContext: unknown | null;
  references: unknown | null;
  turns: Array<{
    turnId: string;
    checkoutState: 'PENDING' | 'AWAITING_NEXT' | 'UNKNOWN' | 'PLACED' | 'RESOLVED' | null;
    attemptedPreviewId: string | null;
    submittedQuestionId: string | null;
    inputFingerprint: string;
    resultingOrderId: string | null;
    inputText: string | null;
    displayResult: unknown | null;
    toolSummary: unknown | null;
  }>;
}

export interface DbStoreContract {
  applyMigrations(migrationsDir: string): Promise<{ appliedFiles: string[] }>;
  seedCatalogue(input: {
    sourceRevision: string;
    restaurants: ReturnType<typeof loadDataset>['restaurants'];
    dishes: ReturnType<typeof loadDataset>['dishes'];
  }): Promise<SeedSummary>;
  countCatalogueRows(): Promise<{
    restaurants: number;
    dishes: number;
    zeroSpiceDishes: number;
    minDishesPerRestaurant: number;
    maxDishesPerRestaurant: number;
    restaurantIds: string[];
    dishIds: string[];
    dishPaiseById: Record<string, number>;
    emptyAllergenDishes: number;
    preservedZeroSpiceIds: string[];
  }>;
  createSimulatedEvalProfile(input: {
    owner: string;
    city: (typeof CITIES)[number];
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens: CanonicalAllergen[];
    budgetPaise: number;
  }): Promise<SimulatedProfileDestination>;
  getProfileDestination(owner: string): Promise<SimulatedProfileDestination>;
  runRetentionCleanup(nowIso: string): Promise<{
    scrub: ScrubReport;
    purge: PurgeReport;
  }>;
  inspectConversationForTest(conversationId: string): Promise<ConversationRetentionSnapshot | null>;
  accountExistsForTest(owner: string): Promise<boolean>;
  purchaseExistsForTest(purchaseId: string): Promise<boolean>;
}

function loadAllMigrationSql(): { files: string[]; sql: string } {
  expect(
    fs.existsSync(MIGRATIONS_DIR),
    `Expected PostgreSQL 17 migrations directory at ${MIGRATIONS_DIR}`
  ).toBe(true);

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  expect(files.length, 'Expected at least one .sql migration in packages/db/migrations/').toBeGreaterThan(0);

  const sql = files
    .map((file) => fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'))
    .join('\n;\n');

  return { files, sql };
}

function normalizeSql(sql: string): string {
  return sql
    .replace(/--[^\r\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('TDB · Workstream TDD (PostgreSQL 17 DDL, 17 relations, repeatable 120/3000 seed & FK-safe retention)', () => {
  const db: MemoryDatabaseStore = createMemoryDatabase();

  describe('1. PostgreSQL 17 SQL migrations under packages/db/migrations/', () => {
    it('declares all 17 domain and persistence relations', () => {
      const { sql } = loadAllMigrationSql();
      const normalized = normalizeSql(sql);

      for (const relation of REQUIRED_RELATIONS) {
        const tablePattern = new RegExp(
          `CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:public\\.)?"?${relation}"?\\s*\\(`,
          'i'
        );
        expect(normalized, `Missing CREATE TABLE for relation "${relation}"`).toMatch(tablePattern);
      }
    });

    it('enforces composite foreign keys and unique composite targets across cart, checkout, and dialogue tables', () => {
      const { sql } = loadAllMigrationSql();
      const normalized = normalizeSql(sql);

      // cart(id, restaurant_id) & dish(restaurant_id, id) referenced by cart_line
      expect(normalized, 'cart must declare UNIQUE (id, restaurant_id)').toMatch(
        /UNIQUE\s*\(\s*id\s*,\s*restaurant_id\s*\)/i
      );
      expect(normalized, 'dish must declare UNIQUE (restaurant_id, id)').toMatch(
        /UNIQUE\s*\(\s*restaurant_id\s*,\s*id\s*\)/i
      );
      expect(normalized, 'cart_line must enforce composite FK (cart_id, restaurant_id)').toMatch(
        /FOREIGN\s+KEY\s*\(\s*cart_id\s*,\s*restaurant_id\s*\)\s*REFERENCES\s+(?:public\.)?"?cart"?\s*\(\s*id\s*,\s*restaurant_id\s*\)/i
      );
      expect(normalized, 'cart_line must enforce composite FK (restaurant_id, dish_id)').toMatch(
        /FOREIGN\s+KEY\s*\(\s*restaurant_id\s*,\s*dish_id\s*\)\s*REFERENCES\s+(?:public\.)?"?dish"?\s*\(\s*restaurant_id\s*,\s*id\s*\)/i
      );

      // owner-scoped composite uniqueness & FKs across preview, question, turn, conversation, purchase
      expect(normalized, 'Unique (owner, conversation_id, id) must be declared for owner-scoped dialogue FKs').toMatch(
        /UNIQUE\s*\(\s*owner\s*,\s*conversation_id\s*,\s*id\s*\)/i
      );
      expect(normalized, 'preview must declare UNIQUE (owner, cart_id, cart_rev, id)').toMatch(
        /UNIQUE\s*\(\s*owner\s*,\s*cart_id\s*,\s*cart_rev\s*,\s*id\s*\)/i
      );
      expect(normalized, 'purchase must enforce composite FK (owner, cart_id, cart_rev, preview_id) to preview').toMatch(
        /FOREIGN\s+KEY\s*\(\s*owner\s*,\s*cart_id\s*,\s*cart_rev\s*,\s*preview_id\s*\)\s*REFERENCES\s+(?:public\.)?"?preview"?\s*\(\s*owner\s*,\s*cart_id\s*,\s*cart_rev\s*,\s*id\s*\)/i
      );
      expect(normalized, 'conversation must enforce owner-scoped composite pointer FKs').toMatch(
        /FOREIGN\s+KEY\s*\(\s*owner\s*,\s*id\s*,\s*(?:current_turn_id|current_question_id|pending_preview_id)\s*\)/i
      );
    });

    it('declares partial unique active cart, unique purchase(cart_id)/(preview_id), and approval USER_TURN partial unique index', () => {
      const { sql } = loadAllMigrationSql();
      const normalized = normalizeSql(sql);

      expect(normalized, 'cart must enforce at most one ACTIVE cart per owner via partial unique index').toMatch(
        /CREATE\s+UNIQUE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+(?:public\.)?"?cart"?\s*\(\s*owner\s*\)\s*WHERE\s*\(?\s*state\s*=\s*'ACTIVE'\s*\)?/i
      );

      expect(normalized, 'purchase must enforce unique cart_id').toMatch(
        /(?:cart_id[^,)]*UNIQUE|UNIQUE\s*\(\s*cart_id\s*\)|CREATE\s+UNIQUE\s+INDEX[^;]*ON\s+(?:public\.)?"?purchase"?\s*\(\s*cart_id\s*\))/i
      );
      expect(normalized, 'purchase must enforce unique preview_id').toMatch(
        /(?:preview_id[^,)]*UNIQUE|UNIQUE\s*\(\s*preview_id\s*\)|CREATE\s+UNIQUE\s+INDEX[^;]*ON\s+(?:public\.)?"?purchase"?\s*\(\s*preview_id\s*\))/i
      );

      expect(
        normalized,
        'approval must enforce unique evidence_ref across USER_TURN approvals via partial unique index'
      ).toMatch(
        /CREATE\s+UNIQUE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+(?:public\.)?"?approval"?\s*\(\s*evidence_ref\s*\)\s*WHERE\s*\(?\s*evidence_kind\s*=\s*'USER_TURN'\s*\)?/i
      );
      expect(normalized, 'approval must enforce composite FK (preview_id, step, question_id) to question').toMatch(
        /FOREIGN\s+KEY\s*\(\s*preview_id\s*,\s*step\s*,\s*question_id\s*\)\s*REFERENCES\s+(?:public\.)?"?question"?\s*\(\s*preview_id\s*,\s*step\s*,\s*id\s*\)/i
      );
    });

    it('declares spice_level CHECK (0..5 allowing 0) and nonnegative bigint paise CHECK (>= 0) constraints', () => {
      const { sql } = loadAllMigrationSql();
      const normalized = normalizeSql(sql);

      expect(normalized, 'dish.spice_level must allow 0..5 inclusive').toMatch(
        /spice_level\s+SMALLINT[\s\S]{0,120}?CHECK\s*\(\s*spice_level\s+(?:BETWEEN\s+0\s+AND\s+5|>=\s*0\s+AND\s+spice_level\s*<=\s*5)\s*\)/i
      );

      for (const paiseCol of ['unit_price', 'subtotal', 'fees', 'total', 'line_total']) {
        const colPattern = new RegExp(
          `${paiseCol}\\s+BIGINT[\\s\\S]{0,120}?CHECK\\s*\\(\\s*${paiseCol}\\s*>=\\s*0\\s*\\)`,
          'i'
        );
        expect(normalized, `${paiseCol} must be BIGINT with CHECK (${paiseCol} >= 0)`).toMatch(colPattern);
      }
    });
  });

  describe('2. Repeatable idempotent seeding of canonical v1 dataset', () => {
    it('seeds 120 restaurants (R001..R120), 3,000 dishes (D0001..D3000), 25 dishes/restaurant, and preserves all 430 zero-spice rows', async () => {
      const dataset = loadDataset();
      expect(dataset.restaurants).toHaveLength(120);
      expect(dataset.dishes).toHaveLength(3000);

      const expectedZeroSpiceIds = dataset.dishes
        .filter((d) => d.spice_level === 0)
        .map((d) => d.id)
        .sort();
      expect(expectedZeroSpiceIds).toHaveLength(430);

      await db.applyMigrations(MIGRATIONS_DIR);

      const firstSeed = await db.seedCatalogue({
        sourceRevision: 'v1-canonical',
        restaurants: dataset.restaurants,
        dishes: dataset.dishes
      });
      expect(firstSeed.restaurantsUpserted).toBe(120);
      expect(firstSeed.dishesUpserted).toBe(3000);
      expect(firstSeed.zeroSpiceDishes).toBe(430);
      expect(firstSeed.importApplied).toBe(true);

      // Repeating identical seed is idempotent and does not bump revisions
      const secondSeed = await db.seedCatalogue({
        sourceRevision: 'v1-canonical',
        restaurants: dataset.restaurants,
        dishes: dataset.dishes
      });
      expect(secondSeed.revisionsIncremented).toBe(0);
      expect(secondSeed.importApplied).toBe(false);

      const counts = await db.countCatalogueRows();
      expect(counts.restaurants).toBe(120);
      expect(counts.dishes).toBe(3000);
      expect(counts.minDishesPerRestaurant).toBe(25);
      expect(counts.maxDishesPerRestaurant).toBe(25);
      expect(counts.zeroSpiceDishes).toBe(430);
      expect(counts.restaurantIds[0]).toBe('R001');
      expect(counts.restaurantIds[119]).toBe('R120');
      expect(counts.dishIds[0]).toBe('D0001');
      expect(counts.dishIds[2999]).toBe('D3000');
      expect(counts.preservedZeroSpiceIds).toEqual(expectedZeroSpiceIds);

      // Rupee-to-paise integer conversion preserved (e.g., D0001 ₹343 -> 34300 paise)
      const d0001 = dataset.dishes.find((d) => d.id === 'D0001');
      expect(d0001).toBeDefined();
      expect(counts.dishPaiseById['D0001']).toBe(rupeesToPaise(d0001!.price));
      expect(counts.emptyAllergenDishes).toBe(875);
    });
  });

  describe('3. City-mean simulated destination coordinates', () => {
    it('snapshots computeCityMeans coordinates for each of the 6 cities and keeps existing profiles stable across reseeds', async () => {
      const dataset = loadDataset();
      const expectedMeans = computeCityMeans(dataset.restaurants);

      await db.applyMigrations(MIGRATIONS_DIR);
      await db.seedCatalogue({
        sourceRevision: 'v1-canonical',
        restaurants: dataset.restaurants,
        dishes: dataset.dishes
      });

      for (const city of CITIES) {
        const owner = `eval-city-mean-${city.toLowerCase()}`;
        const created = await db.createSimulatedEvalProfile({
          owner,
          city,
          diet: 'veg',
          allergens: [],
          budgetPaise: 50_000
        });

        expect(created.locationKind).toBe('SIMULATED');
        expect(created.lat).toBeCloseTo(expectedMeans[city].lat, 8);
        expect(created.lng).toBeCloseTo(expectedMeans[city].lng, 8);

        // Reseeding with updated coordinates must not silently mutate snapshotted profile destination
        await db.seedCatalogue({
          sourceRevision: 'v1-resnap-check',
          restaurants: dataset.restaurants.map((r) =>
            r.city === city ? { ...r, lat: r.lat + 0.05, lng: r.lng + 0.05 } : r
          ),
          dishes: dataset.dishes
        });

        const reread = await db.getProfileDestination(owner);
        expect(reread.lat).toBeCloseTo(expectedMeans[city].lat, 8);
        expect(reread.lng).toBeCloseTo(expectedMeans[city].lng, 8);
        expect(reread.profileRev).toBe(created.profileRev);
      }
    });
  });

  describe('4. FK-safe retention cleanup (24h text scrub, 7d EVAL purge, 30d MEMBER purge)', () => {
    it('scrubs 24h idle conversation text while preserving PENDING/UNKNOWN STATUS reconciliation refs', async () => {
      const clock = new FakeClock('2026-12-26T00:00:00.000Z');
      await db.applyMigrations(MIGRATIONS_DIR);

      const baseIso = clock.toISOString();
      const convExpiryIso = new Date(clock.nowMs() + 24 * 60 * 60 * 1000).toISOString();
      await db.seedFixtureBundleForTest({
        accounts: [
          {
            id: 'eval-pending-conv-owner',
            kind: 'EVAL',
            issuer: null,
            subject: null,
            state: 'ACTIVE',
            purgeAfter: null,
            createdAt: baseIso,
            updatedAt: baseIso
          }
        ],
        profiles: [
          {
            owner: 'eval-pending-conv-owner',
            rev: 1,
            onboarded: true,
            diet: 'veg',
            allergens: [],
            city: 'Bengaluru',
            addressLabel: 'Bengaluru (simulated)',
            lat: 12.9716,
            lng: 77.5946,
            locationKind: 'SIMULATED',
            defaultBudgetPaise: 50_000,
            createdAt: baseIso,
            updatedAt: baseIso
          }
        ],
        carts: [
          {
            id: 'cart-pending-status',
            owner: 'eval-pending-conv-owner',
            state: 'ACTIVE',
            rev: 2,
            restaurantId: 'R001',
            constraints: {},
            validationState: 'CURRENT',
            checkedProfileRev: 1,
            createdAt: baseIso,
            updatedAt: baseIso
          }
        ],
        conversations: [
          {
            id: 'conv-pending-status',
            owner: 'eval-pending-conv-owner',
            rev: 2,
            currentTurnId: 'turn-pending-status',
            currentQuestionId: 'q-pending-status',
            pendingKind: 'CHECKOUT',
            pendingPreviewId: 'prev-pending-status',
            pendingCartId: 'cart-pending-status',
            expectedCartRev: 2,
            references: { options: ['D0001'] },
            taskContext: { query: 'dosa' },
            expiresAt: convExpiryIso,
            createdAt: baseIso,
            updatedAt: baseIso
          }
        ],
        previews: [
          {
            id: 'prev-pending-status',
            owner: 'eval-pending-conv-owner',
            cartId: 'cart-pending-status',
            cartRev: 2,
            profileRev: 1,
            restaurantId: 'R001',
            restaurantRev: 1,
            policyRev: 'v1',
            origin: 'GENIE',
            conversationId: 'conv-pending-status',
            stage: 'NEED_NORMAL',
            issuedAt: baseIso,
            expiresAt: new Date(clock.nowMs() + 5 * 60_000).toISOString(),
            subtotal: 34_300,
            fees: 0,
            total: 34_300,
            etaMinutes: 25,
            snapshot: { totalPaise: 34_300 },
            challengeDigest: null,
            challengeExpiresAt: null
          }
        ],
        questions: [
          {
            id: 'q-pending-status',
            owner: 'eval-pending-conv-owner',
            conversationId: 'conv-pending-status',
            previewId: 'prev-pending-status',
            step: 'NORMAL',
            displayedAt: baseIso,
            expiresAt: new Date(clock.nowMs() + 5 * 60_000).toISOString(),
            status: 'DISPLAYED',
            answerTurnId: null,
            createdAt: baseIso
          }
        ],
        turns: [
          {
            id: 'turn-chat-only',
            owner: 'eval-pending-conv-owner',
            conversationId: 'conv-pending-status',
            ordinal: 1,
            clientTurnKey: 'ctk-1',
            submittedQuestionId: null,
            inputFingerprint: 'fp-chat-1',
            attemptedPreviewId: null,
            checkoutState: null,
            resultingOrderId: null,
            state: 'COMPLETE',
            inputText: 'Find dosa in Bengaluru',
            displayResult: { text: 'Here are options' },
            toolSummary: { tool: 'search_restaurants' },
            leaseUntil: null,
            createdAt: baseIso,
            updatedAt: baseIso
          },
          {
            id: 'turn-pending-status',
            owner: 'eval-pending-conv-owner',
            conversationId: 'conv-pending-status',
            ordinal: 2,
            clientTurnKey: 'ctk-2',
            submittedQuestionId: 'q-pending-status',
            inputFingerprint: 'fp-checkout-2',
            attemptedPreviewId: 'prev-pending-status',
            checkoutState: 'PENDING',
            resultingOrderId: null,
            state: 'RUNNING',
            inputText: 'Yes, place the order',
            displayResult: { status: 'pending' },
            toolSummary: { tool: 'place_order' },
            leaseUntil: null,
            createdAt: baseIso,
            updatedAt: baseIso
          }
        ]
      });

      // Advance past 24 hours idle window
      clock.advanceMinutes(24 * 60 + 5);
      const { scrub } = await db.runRetentionCleanup(clock.toISOString());
      expect(scrub.conversationsScrubbed).toBeGreaterThanOrEqual(1);
      expect(scrub.reconciliationRefsRetained).toBeGreaterThanOrEqual(1);

      const snapshot = await db.inspectConversationForTest('conv-pending-status');
      expect(snapshot).not.toBeNull();
      expect(snapshot?.expired).toBe(true);
      expect(snapshot?.inputText).toBeNull();
      expect(snapshot?.displayResult).toBeNull();
      expect(snapshot?.toolSummary).toBeNull();
      expect(snapshot?.taskContext).toBeNull();
      expect(snapshot?.references).toBeNull();

      const pendingTurn = snapshot?.turns.find(
        (t) => t.checkoutState === 'PENDING' || t.checkoutState === 'UNKNOWN'
      );
      expect(pendingTurn).toBeDefined();
      expect(pendingTurn?.attemptedPreviewId).toBeTruthy();
      expect(pendingTurn?.inputFingerprint).toBeTruthy();
      expect(pendingTurn?.inputText).toBeNull();
      expect(pendingTurn?.displayResult).toBeNull();
    });

    it('purges 7-day inactive EVAL and 30-day terminal MEMBER histories in FK-safe order without dropping live orders or catalogue rows', async () => {
      const clock = new FakeClock('2026-12-26T00:00:00.000Z');
      await db.applyMigrations(MIGRATIONS_DIR);

      if ((await db.countCatalogueRows()).restaurants === 0) {
        const dataset = loadDataset();
        await db.seedCatalogue({
          sourceRevision: 'v1-canonical',
          restaurants: dataset.restaurants,
          dishes: dataset.dishes
        });
      }

      const baseIso = clock.toISOString();
      const day1Iso = new Date(clock.nowMs() + 24 * 60 * 60 * 1000).toISOString();
      const day25Iso = new Date(clock.nowMs() + 25 * 24 * 60 * 60 * 1000).toISOString();
      const day35Iso = new Date(clock.nowMs() + 35 * 24 * 60 * 60 * 1000).toISOString();

      await db.seedFixtureBundleForTest({
        accounts: [
          {
            id: 'eval-expired-terminal',
            kind: 'EVAL',
            issuer: null,
            subject: null,
            state: 'ACTIVE',
            purgeAfter: null,
            createdAt: baseIso,
            updatedAt: baseIso
          },
          {
            id: 'eval-live-order',
            kind: 'EVAL',
            issuer: null,
            subject: null,
            state: 'ACTIVE',
            purgeAfter: null,
            createdAt: baseIso,
            updatedAt: baseIso
          },
          {
            id: 'member-terminal-29d',
            kind: 'MEMBER',
            issuer: 'https://auth.example',
            subject: 'member-sub-29d',
            state: 'ACTIVE',
            purgeAfter: null,
            createdAt: baseIso,
            updatedAt: baseIso
          }
        ],
        profiles: [
          {
            owner: 'eval-expired-terminal',
            rev: 1,
            onboarded: true,
            diet: 'veg',
            allergens: [],
            city: 'Bengaluru',
            addressLabel: 'Bengaluru (simulated)',
            lat: 12.9716,
            lng: 77.5946,
            locationKind: 'SIMULATED',
            defaultBudgetPaise: 50_000,
            createdAt: baseIso,
            updatedAt: baseIso
          },
          {
            owner: 'eval-live-order',
            rev: 1,
            onboarded: true,
            diet: 'veg',
            allergens: [],
            city: 'Bengaluru',
            addressLabel: 'Bengaluru (simulated)',
            lat: 12.9716,
            lng: 77.5946,
            locationKind: 'SIMULATED',
            defaultBudgetPaise: 50_000,
            createdAt: baseIso,
            updatedAt: baseIso
          },
          {
            owner: 'member-terminal-29d',
            rev: 1,
            onboarded: true,
            diet: 'veg',
            allergens: [],
            city: 'Bengaluru',
            addressLabel: '12 MG Road',
            lat: 12.975,
            lng: 77.6,
            locationKind: 'USER',
            defaultBudgetPaise: 50_000,
            createdAt: baseIso,
            updatedAt: baseIso
          }
        ],
        credentials: [
          {
            id: 'cred-eval-term',
            owner: 'eval-expired-terminal',
            digest: 'digest-eval-term',
            audience: 'mcp',
            clientKind: 'EXTERNAL',
            parentSessionId: null,
            evalConversationId: null,
            csrfToken: null,
            expiresAt: day1Iso,
            revokedAt: null,
            createdAt: baseIso
          },
          {
            id: 'cred-eval-live',
            owner: 'eval-live-order',
            digest: 'digest-eval-live',
            audience: 'mcp',
            clientKind: 'EXTERNAL',
            parentSessionId: null,
            evalConversationId: null,
            csrfToken: null,
            expiresAt: day1Iso,
            revokedAt: null,
            createdAt: baseIso
          },
          {
            id: 'cred-member-29d',
            owner: 'member-terminal-29d',
            digest: 'digest-member-29d',
            audience: 'browser',
            clientKind: 'BROWSER',
            parentSessionId: null,
            evalConversationId: null,
            csrfToken: 'csrf-1',
            expiresAt: day25Iso,
            revokedAt: null,
            createdAt: baseIso
          }
        ],
        carts: [
          {
            id: 'cart-eval-term',
            owner: 'eval-expired-terminal',
            state: 'PURCHASED',
            rev: 2,
            restaurantId: 'R001',
            constraints: {},
            validationState: 'CURRENT',
            checkedProfileRev: 1,
            createdAt: baseIso,
            updatedAt: baseIso
          },
          {
            id: 'cart-eval-live',
            owner: 'eval-live-order',
            state: 'PURCHASED',
            rev: 2,
            restaurantId: 'R001',
            constraints: {},
            validationState: 'CURRENT',
            checkedProfileRev: 1,
            createdAt: baseIso,
            updatedAt: baseIso
          },
          {
            id: 'cart-member-term',
            owner: 'member-terminal-29d',
            state: 'PURCHASED',
            rev: 2,
            restaurantId: 'R001',
            constraints: {},
            validationState: 'CURRENT',
            checkedProfileRev: 1,
            createdAt: baseIso,
            updatedAt: baseIso
          }
        ],
        cartLines: [
          { cartId: 'cart-eval-term', restaurantId: 'R001', dishId: 'D0001', quantity: 1 },
          { cartId: 'cart-eval-live', restaurantId: 'R001', dishId: 'D0001', quantity: 1 },
          { cartId: 'cart-member-term', restaurantId: 'R001', dishId: 'D0001', quantity: 1 }
        ],
        previews: [
          {
            id: 'prev-eval-term',
            owner: 'eval-expired-terminal',
            cartId: 'cart-eval-term',
            cartRev: 2,
            profileRev: 1,
            restaurantId: 'R001',
            restaurantRev: 1,
            policyRev: 'v1',
            origin: 'EXTERNAL',
            conversationId: null,
            stage: 'CONSUMED',
            issuedAt: baseIso,
            expiresAt: new Date(clock.nowMs() + 5 * 60_000).toISOString(),
            subtotal: 34_300,
            fees: 0,
            total: 34_300,
            etaMinutes: 25,
            snapshot: {},
            challengeDigest: null,
            challengeExpiresAt: null
          },
          {
            id: 'prev-eval-live',
            owner: 'eval-live-order',
            cartId: 'cart-eval-live',
            cartRev: 2,
            profileRev: 1,
            restaurantId: 'R001',
            restaurantRev: 1,
            policyRev: 'v1',
            origin: 'EXTERNAL',
            conversationId: null,
            stage: 'CONSUMED',
            issuedAt: baseIso,
            expiresAt: new Date(clock.nowMs() + 5 * 60_000).toISOString(),
            subtotal: 34_300,
            fees: 0,
            total: 34_300,
            etaMinutes: 25,
            snapshot: {},
            challengeDigest: null,
            challengeExpiresAt: null
          },
          {
            id: 'prev-member-term',
            owner: 'member-terminal-29d',
            cartId: 'cart-member-term',
            cartRev: 2,
            profileRev: 1,
            restaurantId: 'R001',
            restaurantRev: 1,
            policyRev: 'v1',
            origin: 'GENIE',
            conversationId: 'conv-member-term',
            stage: 'CONSUMED',
            issuedAt: baseIso,
            expiresAt: new Date(clock.nowMs() + 5 * 60_000).toISOString(),
            subtotal: 34_300,
            fees: 0,
            total: 34_300,
            etaMinutes: 25,
            snapshot: {},
            challengeDigest: null,
            challengeExpiresAt: null
          }
        ],
        conversations: [
          {
            id: 'conv-member-term',
            owner: 'member-terminal-29d',
            rev: 1,
            currentTurnId: null,
            currentQuestionId: null,
            pendingKind: null,
            pendingPreviewId: null,
            pendingCartId: null,
            expectedCartRev: null,
            references: null,
            taskContext: null,
            expiresAt: day35Iso,
            createdAt: baseIso,
            updatedAt: day25Iso
          }
        ],
        questions: [
          {
            id: 'q-member-term-ref',
            owner: 'member-terminal-29d',
            conversationId: 'conv-member-term',
            previewId: 'prev-member-term',
            step: 'NORMAL',
            displayedAt: baseIso,
            expiresAt: new Date(clock.nowMs() + 5 * 60_000).toISOString(),
            status: 'ANSWERED',
            answerTurnId: null,
            createdAt: baseIso
          }
        ],
        turns: [
          {
            id: 'turn-member-term-qref',
            owner: 'member-terminal-29d',
            conversationId: 'conv-member-term',
            ordinal: 1,
            clientTurnKey: 'ctk-member-qref',
            submittedQuestionId: 'q-member-term-ref',
            inputFingerprint: 'fp-member-qref',
            attemptedPreviewId: null,
            checkoutState: 'UNKNOWN',
            resultingOrderId: null,
            state: 'COMPLETE',
            inputText: null,
            displayResult: null,
            toolSummary: null,
            leaseUntil: null,
            createdAt: baseIso,
            updatedAt: baseIso
          }
        ],
        approvals: [
          {
            previewId: 'prev-eval-term',
            questionId: null,
            step: 'NORMAL',
            evidenceKind: 'CLIENT_ATTESTATION',
            evidenceRef: 'att-eval-term',
            recordedAt: baseIso
          },
          {
            previewId: 'prev-eval-live',
            questionId: null,
            step: 'NORMAL',
            evidenceKind: 'CLIENT_ATTESTATION',
            evidenceRef: 'att-eval-live',
            recordedAt: baseIso
          },
          {
            previewId: 'prev-member-term',
            questionId: null,
            step: 'NORMAL',
            evidenceKind: 'CLIENT_ATTESTATION',
            evidenceRef: 'att-member-term',
            recordedAt: baseIso
          }
        ],
        purchases: [
          {
            id: 'pur-eval-terminal',
            owner: 'eval-expired-terminal',
            cartId: 'cart-eval-term',
            cartRev: 2,
            previewId: 'prev-eval-term',
            restaurantId: 'R001',
            restaurantName: 'R001',
            addressSnapshot: { label: 'Bengaluru (simulated)' },
            subtotal: 34_300,
            fees: 0,
            total: 34_300,
            etaMinutes: 25,
            placedAt: baseIso,
            state: 'DELIVERED',
            seq: 2,
            nextDueAt: null
          },
          {
            id: 'pur-live-nonterminal',
            owner: 'eval-live-order',
            cartId: 'cart-eval-live',
            cartRev: 2,
            previewId: 'prev-eval-live',
            restaurantId: 'R001',
            restaurantName: 'R001',
            addressSnapshot: { label: 'Bengaluru (simulated)' },
            subtotal: 34_300,
            fees: 0,
            total: 34_300,
            etaMinutes: 25,
            placedAt: baseIso,
            state: 'PREPARING',
            seq: 2,
            nextDueAt: day1Iso
          },
          {
            id: 'pur-member-terminal',
            owner: 'member-terminal-29d',
            cartId: 'cart-member-term',
            cartRev: 2,
            previewId: 'prev-member-term',
            restaurantId: 'R001',
            restaurantName: 'R001',
            addressSnapshot: { label: '12 MG Road' },
            subtotal: 34_300,
            fees: 0,
            total: 34_300,
            etaMinutes: 25,
            placedAt: baseIso,
            state: 'DELIVERED',
            seq: 2,
            nextDueAt: null
          }
        ],
        purchaseLines: [
          {
            purchaseId: 'pur-eval-terminal',
            lineNo: 1,
            sourceDishId: 'D0001',
            name: 'Dish 1',
            quantity: 1,
            unitPrice: 34_300,
            lineTotal: 34_300,
            foodFacts: { veg_type: 'veg', allergens: [] }
          },
          {
            purchaseId: 'pur-live-nonterminal',
            lineNo: 1,
            sourceDishId: 'D0001',
            name: 'Dish 1',
            quantity: 1,
            unitPrice: 34_300,
            lineTotal: 34_300,
            foodFacts: { veg_type: 'veg', allergens: [] }
          },
          {
            purchaseId: 'pur-member-terminal',
            lineNo: 1,
            sourceDishId: 'D0001',
            name: 'Dish 1',
            quantity: 1,
            unitPrice: 34_300,
            lineTotal: 34_300,
            foodFacts: { veg_type: 'veg', allergens: [] }
          }
        ],
        orderEvents: [
          {
            purchaseId: 'pur-eval-terminal',
            seq: 1,
            state: 'PLACED',
            occurredAt: baseIso,
            cause: 'PLACE'
          },
          {
            purchaseId: 'pur-eval-terminal',
            seq: 2,
            state: 'DELIVERED',
            occurredAt: baseIso,
            cause: 'SIMULATE'
          },
          {
            purchaseId: 'pur-live-nonterminal',
            seq: 1,
            state: 'PLACED',
            occurredAt: baseIso,
            cause: 'PLACE'
          },
          {
            purchaseId: 'pur-live-nonterminal',
            seq: 2,
            state: 'PREPARING',
            occurredAt: baseIso,
            cause: 'SIMULATE'
          },
          {
            purchaseId: 'pur-member-terminal',
            seq: 1,
            state: 'PLACED',
            occurredAt: baseIso,
            cause: 'PLACE'
          },
          {
            purchaseId: 'pur-member-terminal',
            seq: 2,
            state: 'DELIVERED',
            occurredAt: baseIso,
            cause: 'SIMULATE'
          }
        ]
      });

      // At +7 days + 1 minute: inactive EVAL with terminal orders is purged; EVAL/MEMBER with live orders is preserved
      clock.advanceMinutes(7 * 24 * 60 + 1);
      const day7 = await db.runRetentionCleanup(clock.toISOString());
      expect(day7.purge.evalAccountsPurged).toBeGreaterThanOrEqual(1);
      expect(day7.purge.liveOrderGroupsDeferred).toBeGreaterThanOrEqual(1);
      expect(await db.accountExistsForTest('eval-expired-terminal')).toBe(false);
      expect(await db.purchaseExistsForTest('pur-live-nonterminal')).toBe(true);
      expect(await db.accountExistsForTest('member-terminal-29d')).toBe(true);

      // At +30 days + 2 minutes: terminal MEMBER order groups older than 30d purge cleanly, live orders still preserved
      clock.advanceMinutes(23 * 24 * 60 + 1);
      const day30 = await db.runRetentionCleanup(clock.toISOString());
      expect(day30.purge.memberOrdersPurged).toBeGreaterThanOrEqual(1);
      expect(await db.purchaseExistsForTest('pur-member-terminal')).toBe(false);
      expect(await db.purchaseExistsForTest('pur-live-nonterminal')).toBe(true);

      // M-02 regression: turn referencing purged preview's question must have submittedQuestionId cleared cleanly
      const memberConvAfter = await db.inspectConversationForTest('conv-member-term');
      expect(memberConvAfter?.turns[0]?.submittedQuestionId).toBeNull();

      // Catalogue data is never dropped by retention cleanup
      const counts = await db.countCatalogueRows();
      expect(counts.restaurants).toBe(120);
      expect(counts.dishes).toBe(3000);
    });
  });
});
