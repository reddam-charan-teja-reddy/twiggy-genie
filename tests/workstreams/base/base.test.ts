import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALLERGEN_ALIASES,
  CancelBodySchema,
  CancelSchema,
  CancelledSchema,
  CredentialSchema,
  DisplayedSchema,
  EmptySchema,
  MenuBodySchema,
  MenuQuerySchema,
  MenuSchema,
  NewConversationSchema,
  PreviewSchema,
  ResultsSchema,
  SearchSchema,
  SessionSchema,
  TokenSchema,
  TrackSchema,
  paiseToRupees,
  rupeesToPaise,
  toPublicQuote,
  QuoteSchema
} from '../../../packages/contracts/src/index.js';
import { FakeClock } from '../../harness/clock.js';
import {
  DomainError,
  loadConfig,
  redactValue,
  StructuredLogger,
  toErrorEnvelope,
  type LogEntry
} from '../../../packages/core/src/index.js';
import { createApplication } from '../../../packages/app/src/index.js';

describe('BASE · Shared foundation, contracts, config, redaction & boundary isolation', () => {
  it('converts INR <-> paise with exact integer arithmetic and rejects >2 decimals or negative inputs', () => {
    expect(rupeesToPaise(343)).toBe(34300);
    expect(rupeesToPaise(19.99)).toBe(1999);
    expect(rupeesToPaise(0)).toBe(0);
    expect(paiseToRupees(200_000)).toBe(2000);
    expect(paiseToRupees(211_400)).toBe(2114);
    expect(() => rupeesToPaise(10.123)).toThrow(RangeError);
    expect(() => rupeesToPaise(-1)).toThrow(RangeError);
    expect(() => rupeesToPaise(Number.NaN)).toThrow(RangeError);
  });

  it('normalizes canonical allergen aliases including Hinglish moongfali -> peanut', () => {
    expect(ALLERGEN_ALIASES.peanuts).toBe('peanut');
    expect(ALLERGEN_ALIASES.moongfali).toBe('peanut');
    expect(ALLERGEN_ALIASES.tree_nut).toBe('tree_nut');
    expect(ALLERGEN_ALIASES.peanut).not.toBe(ALLERGEN_ALIASES.tree_nut);
  });

  it('validates environment config defaults and rejects malformed configuration', () => {
    const cfg = loadConfig({});
    expect(cfg.PORT).toBe(3000);
    expect(cfg.PREVIEW_TTL_MINUTES).toBe(5);
    expect(cfg.HIGH_VALUE_THRESHOLD_PAISE).toBe(200_000);
    expect(cfg.DATABASE_URL).toBeUndefined();

    expect(() => loadConfig({ PORT: '99999' })).toThrow();
    expect(() => loadConfig({ PUBLIC_ORIGIN: 'not-a-url' })).toThrow();
    expect(() => loadConfig({ SIMULATOR_DELAYS_MS: '{bad-json' })).toThrow();
    const customDelays = loadConfig({
      SIMULATOR_DELAYS_MS: JSON.stringify({
        PLACED: 1000,
        ACCEPTED: 2000,
        PREPARING: 3000,
        OUT_FOR_DELIVERY: 4000
      })
    });
    expect(customDelays.SIMULATOR_DELAYS_MS.PLACED).toBe(1000);
  });

  it('maps DomainError codes to CONTRACTS §5 HTTP statuses and redacts sensitive fields in logs', () => {
    const err = new DomainError('ALLERGEN_CONFLICT', 'Dish contains peanut.');
    expect(err.httpStatus).toBe(422);
    expect(err.retryable).toBe(false);
    expect(toErrorEnvelope(err, 'tr_1')).toEqual({
      status: 422,
      envelope: {
        error: {
          code: 'ALLERGEN_CONFLICT',
          message: 'Dish contains peanut.',
          retryable: false,
          trace_id: 'tr_1'
        }
      }
    });

    const entries: LogEntry[] = [];
    const clock = new FakeClock('2026-12-26T10:00:00.000Z');
    const logger = new StructuredLogger((e) => entries.push(e), clock);
    logger.info('checkout_attempt', {
      traceId: 'tr_2',
      owner: 'u_1',
      data: {
        authorization: 'Bearer secret-token-123',
        confirmation_id: 'P_SECRET',
        challenge: 'C_SECRET',
        address: '123 Secret Lane',
        input_text: 'raw user turn',
        safeCount: 2
      }
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]?.timestamp).toBe('2026-12-26T10:00:00.000Z');
    expect(entries[0]?.data).toEqual({
      authorization: '[REDACTED]',
      confirmation_id: '[REDACTED]',
      challenge: '[REDACTED]',
      address: '[REDACTED]',
      input_text: '[REDACTED]',
      safeCount: 2
    });
    expect(redactValue('Bearer abc.def')).toBe('[REDACTED_BEARER]');

    // Verify all 16 newly exported v1.json schemas parse valid fixtures
    expect(TokenSchema.parse({ token: 'tok_1' }).token).toBe('tok_1');
    expect(SessionSchema.parse({ authenticated: true }).authenticated).toBe(true);
    expect(
      CredentialSchema.parse({
        credential_id: 'c1',
        token: 'tok',
        expires_at: '2026-12-27T00:00:00.000Z'
      }).credential_id
    ).toBe('c1');
    expect(SearchSchema.parse({ city: 'Bengaluru', limit: 20 }).limit).toBe(20);
    expect(ResultsSchema.parse({ results: [], next_cursor: null }).results).toEqual([]);
    expect(MenuBodySchema.parse({ query: 'dosa' }).query).toBe('dosa');
    expect(MenuQuerySchema.parse({ restaurant_id: 'R001' }).restaurant_id).toBe('R001');
    expect(
      MenuSchema.parse({
        restaurant: {
          restaurant_id: 'R001',
          name: 'Test',
          city: 'Bengaluru',
          cuisine: 'South Indian',
          rating: 4.5,
          is_open: true,
          open_hours: '09:00-22:00'
        },
        dishes: [],
        next_cursor: null
      }).dishes
    ).toEqual([]);
    expect(EmptySchema.parse({})).toEqual({});
    expect(PreviewSchema.parse({})).toEqual({});
    expect(TrackSchema.parse({ order_id: 'o1' }).order_id).toBe('o1');
    expect(CancelBodySchema.parse({})).toEqual({});
    expect(CancelSchema.parse({ order_id: 'o1' }).order_id).toBe('o1');
    expect(
      CancelledSchema.parse({
        order_id: 'o1',
        restaurant_id: 'R001',
        restaurant_name: 'Test',
        lines: [],
        totals: { subtotal: 0, fees: 0, total: 0, currency: 'INR' },
        address: { label: 'Sim', lat: 12.9, lng: 77.5, simulated: true },
        eta_minutes: 20,
        placed_at: '2026-12-26T10:00:00.000Z',
        status: 'CANCELLED',
        seq: 2
      }).status
    ).toBe('CANCELLED');
    expect(NewConversationSchema.parse({ conversation_id: 'cv1' }).conversation_id).toBe('cv1');
    expect(DisplayedSchema.parse({ displayed: true }).displayed).toBe(true);
  });

  it('strips confirmation_id and step in toPublicQuote', () => {
    const quote = QuoteSchema.parse({
      expires_at: '2026-12-26T12:05:00.000Z',
      cart: {
        ref: null,
        restaurant: null,
        lines: [],
        totals: { subtotal: 0, fees: 0, total: 0, currency: 'INR' },
        task: {},
        eta_minutes: null,
        review_required: false,
        violations: []
      },
      address: { label: 'Sim', lat: 12.968, lng: 77.587, simulated: true },
      high_required: false,
      confirmation_id: 'CONF_SECRET',
      step: 'NORMAL',
      effective_diet_types: ['veg'],
      require_jain: false,
      exclude_allergens: []
    });
    const pub = toPublicQuote(quote);
    expect('confirmation_id' in pub).toBe(false);
    expect('step' in pub).toBe(false);
  });

  it('creates ApplicationContext in offline mode without importing any test files', async () => {
    const app = createApplication({ config: loadConfig({}) });
    expect(app.health().ok).toBe(true);
    expect(app.health().mode).toBe('offline');
    expect((app as { modelInterpreterKind?: string }).modelInterpreterKind).toBe('deterministic');
    const appWithKey = createApplication({ config: loadConfig({ GEMINI_API_KEY: 'AIzaTestPlaceholderKey123456' }) });
    expect((appWithKey as { modelInterpreterKind?: string }).modelInterpreterKind).toBe('google');
    const prodApp = createApplication({
      config: loadConfig({
        NODE_ENV: 'production',
        PUBLIC_ORIGIN: 'https://twiggy.example.com',
        MCP_ORIGIN: 'https://twiggy.example.com'
      })
    });
    expect(prodApp.createServer().app.get('trust proxy')).toBe(1);
    expect(app.createServer().app.get('trust proxy')).toBeFalsy();
    await prodApp.close();
    await appWithKey.close();
    await expect(app.ports.genie.createConversation({
      owner: 'u1',
      accountKind: 'EVAL',
      credentialId: 'c1',
      channel: 'EXTERNAL'
    })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });

    const pkgRoot = path.resolve(process.cwd(), 'packages');
    const tsFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) tsFiles.push(full);
      }
    };
    walk(pkgRoot);
    expect(tsFiles.length).toBeGreaterThan(0);
    for (const file of tsFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toMatch(/from\s+['"][^'"]*tests\//);
    }
  });
});
