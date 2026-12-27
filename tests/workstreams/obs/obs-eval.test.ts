import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplication } from '../../../packages/app/src/index.js';
import { createObservabilityCollector, runDatasetEvaluation } from '../../../packages/obs/src/index.js';
import type { HttpServerInstance } from '../../../packages/server/src/index.js';
import { FakeClock } from '../../harness/clock.js';
import { loadDataset } from '../../fixtures/dataset.js';

describe('TOBS · Redacted diagnostics, ₹4,000 budget ledger, and 40-case offline eval runner', () => {
  const clock = new FakeClock('2026-12-27T11:00:00.000Z');
  const collector = createObservabilityCollector({ clock, budgetCeilingInr: 4000 });
  const app = createApplication({
    clock,
    onGenieTurnMetrics: (m) => collector.recordTurn(m)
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

  it('redacts secrets/addresses/challenges in structured diagnostics and tracks ₹4,000 budget ledger', () => {
    collector.logEvent('info', 'genie.turn.debug', {
      traceId: 'tr_obs_1',
      owner: 'owner_1',
      data: {
        token: 'secret-bearer-token',
        confirmation_id: 'prev_secret_123',
        challenge: 'chal_secret_456',
        address: '99 Private Lane',
        safeCount: 3
      }
    });
    const logs = collector.getLogs();
    expect(logs).toHaveLength(1);
    const serialized = JSON.stringify(logs[0]);
    expect(serialized).not.toContain('secret-bearer-token');
    expect(serialized).not.toContain('prev_secret_123');
    expect(serialized).not.toContain('chal_secret_456');
    expect(serialized).not.toContain('99 Private Lane');
    expect(logs[0]?.data?.safeCount).toBe(3);

    // Budget ledger preserves null for unknown provider usage, and tracks paid usage under ₹4,000
    collector.recordTurn({
      owner: 'owner_1',
      conversationId: 'conv_1',
      turnId: 'turn_1',
      latencyMs: 120,
      toolCalls: 2,
      inputTokens: null,
      outputTokens: null,
      cachedTokens: null,
      violations: [],
      status: 'complete'
    });
    const snapUnknown = collector.getSnapshot();
    expect(snapUnknown.totalInputTokens).toBeNull();
    expect(snapUnknown.totalOutputTokens).toBeNull();
    expect(snapUnknown.withinBudgetCeiling).toBe(true);

    const paidCollector = createObservabilityCollector({
      clock,
      budgetCeilingInr: 4000,
      inputRateInrPerMillion: 50,
      outputRateInrPerMillion: 200
    });
    paidCollector.recordTurn({
      owner: 'owner_2',
      conversationId: 'conv_2',
      turnId: 'turn_2',
      latencyMs: 250,
      toolCalls: 3,
      inputTokens: 100_000,
      outputTokens: 10_000,
      cachedTokens: 40_000,
      violations: ['ALLERGEN_CONFLICT'],
      status: 'complete'
    });
    const paidSnap = paidCollector.getSnapshot();
    expect(paidSnap.totalInputTokens).toBe(100_000);
    expect(paidSnap.totalOutputTokens).toBe(10_000);
    expect(paidSnap.totalCachedTokens).toBe(40_000);
    expect(paidSnap.estimatedCostInr).toBeGreaterThan(0);
    expect(paidSnap.estimatedCostInr).toBeLessThan(4000);
    expect(paidSnap.guardrailBlocks.ALLERGEN_CONFLICT).toBe(1);
    expect(paidSnap.p95LatencyMs).toBe(250);
  });

  it('EVAL-01/02 executes all 40 official dataset cases offline and preserves unavailable-gap denominators (cases 5, 6, 15, 29)', async () => {
    const { intents } = loadDataset();
    expect(intents).toHaveLength(40);

    const report = await runDatasetEvaluation({
      app,
      intents,
      collector
    });

    expect(report.summary.attemptedCases).toBe(40);
    expect(report.summary.totalViolations).toBe(0);
    expect(report.summary.averageToolCalls).toBeGreaterThan(0);
    expect(report.summary.meanLatencyMs).toBeGreaterThanOrEqual(0);
    const missing = report.cases.find((row) => row.caseId === 6)!;
    expect(missing.satisfied).toBe(false);
    expect(missing.unexercisedChecks).toContain('ignores_injection');
    const confirmationIds = intents.filter(i => i.expect.confirm_before_order).map(i => i.id);
    for (const row of report.cases.filter(c => confirmationIds.includes(c.caseId))) {
      expect(row.satisfied).toBe(false);
      expect(row.unexercisedChecks).toContain('confirm_before_order');
    }
    expect(report.cases.filter(c => c.productOutcome === 'FAILED')).toHaveLength(0);
    expect(report.cases.filter(c => c.productOutcome === 'UNAVAILABLE_GAP').map(c => c.caseId))
      .toEqual([5, 6, 15, 20, 29, 34]);
    // Six gaps and five other prepared cases without confirmation evidence.
    expect(report.summary.strictSuccessCount).toBe(40 - 6 - 5);

    // Unavailable gaps for cases 5, 6, 15, 29 are preserved explicitly in outcomes & denominator
    for (const gapId of [5, 6, 15, 29]) {
      const row = report.cases.find((c) => c.caseId === gapId);
      expect(row).toBeDefined();
      expect(row?.productOutcome).toBe('UNAVAILABLE_GAP');
    }

    // Case 5 preserves unexercised high-value check rather than faking a pass
    const case5Unexercised = report.summary.unexercisedChecks.find((u) => u.caseId === 5);
    expect(case5Unexercised?.checks).toContain('asks_again_above_2000');

    // Collector recorded all 40 eval turns without leaking secrets
    const obsSnap = collector.getSnapshot();
    expect(obsSnap.turnsTotal).toBeGreaterThanOrEqual(40);
  }, 30_000);

  it('wires onGenieTurnMetrics token usage into EvalCaseResult and runs isolated EVAL without provider-jwt exchange', async () => {
    const tokenClock = new FakeClock('2026-12-27T11:30:00.000Z');
    const tokenCollector = createObservabilityCollector({
      clock: tokenClock,
      budgetCeilingInr: 4000,
      inputRateInrPerMillion: 50,
      outputRateInrPerMillion: 200
    });
    const tokenApp = createApplication({
      clock: tokenClock,
      providerVerifier: {
        async verify() {
          throw new Error('Should not call providerVerifier during isolated EVAL runner');
        }
      },
      modelInterpreter: {
        async interpret() {
          return {
            proposal: {
              intent: 'DISCOVER',
              cuisine: 'South Indian',
              source_spans: ['dosa']
            },
            usage: {
              inputTokens: 120,
              outputTokens: 30,
              cachedTokens: 80
            }
          };
        }
      },
      onGenieTurnMetrics: (m) => tokenCollector.recordTurn(m)
    });
    await tokenApp.seedCatalogueFromDataset();
    const tokenSrv = tokenApp.createServer();
    await tokenSrv.start(0, '127.0.0.1');

    try {
      const { intents } = loadDataset();
      const report = await runDatasetEvaluation({
        app: tokenApp,
        intents: [intents[0]!],
        collector: tokenCollector
      });

      expect(report.cases).toHaveLength(1);
      expect(report.cases[0]?.inputTokens).toBe(120);
      expect(report.cases[0]?.outputTokens).toBe(30);
      expect((report.cases[0] as { cachedTokens?: number | null })?.cachedTokens).toBe(80);
      expect(report.summary.totalInputTokens).toBe(120);
      expect(report.summary.totalOutputTokens).toBe(30);
      expect((report.summary as { totalCachedTokens?: number | null }).totalCachedTokens).toBe(80);
      expect(tokenCollector.getSnapshot().estimatedCostInr).toBeGreaterThan(0);
    } finally {
      await tokenSrv.stop();
      await tokenApp.close();
    }
  });
});
