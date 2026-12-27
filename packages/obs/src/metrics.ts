import {
  redactValue,
  StructuredLogger,
  SystemClock,
  type Clock,
  type LogEntry
} from '../../core/src/index.js';
import type { GenieTurnMetrics } from '../../genie/src/index.js';

export const DEFAULT_RELEASE_BUDGET_CEILING_INR = 4000;

export interface ObservabilityConfig {
  clock?: Clock;
  budgetCeilingInr?: number;
  inputRateInrPerMillion?: number;
  cachedRateInrPerMillion?: number;
  outputRateInrPerMillion?: number;
  maxStoredLogs?: number;
}

export interface ObservabilitySnapshot {
  turnsTotal: number;
  turnsCompleted: number;
  turnsWaiting: number;
  turnsFailed: number;
  toolCallsTotal: number;
  meanLatencyMs: number;
  p95LatencyMs: number;
  totalInputTokens: number | null;
  totalOutputTokens: number | null;
  totalCachedTokens: number | null;
  estimatedCostInr: number | null;
  budgetCeilingInr: number;
  withinBudgetCeiling: boolean;
  guardrailBlocks: Record<string, number>;
}

export interface ObservabilityCollector {
  logEvent(
    level: LogEntry['level'],
    event: string,
    meta?: { traceId?: string; owner?: string; data?: Record<string, unknown> }
  ): void;
  recordTurn(metrics: GenieTurnMetrics): void;
  recordGuardrailBlock(code: string): void;
  getTurnMetrics(turnId: string): GenieTurnMetrics | undefined;
  getLogs(): readonly LogEntry[];
  getSnapshot(): ObservabilitySnapshot;
}

export function createObservabilityCollector(
  config: ObservabilityConfig = {}
): ObservabilityCollector {
  const clock = config.clock ?? new SystemClock();
  const budgetCeilingInr = config.budgetCeilingInr ?? DEFAULT_RELEASE_BUDGET_CEILING_INR;
  const maxStoredLogs = config.maxStoredLogs ?? 1000;
  const logs: LogEntry[] = [];

  const structuredLogger = new StructuredLogger((entry) => {
    if (logs.length >= maxStoredLogs) {
      logs.shift();
    }
    logs.push(entry);
  }, clock);

  let turnsTotal = 0;
  let turnsCompleted = 0;
  let turnsWaiting = 0;
  let turnsFailed = 0;
  let toolCallsTotal = 0;
  const latencies: number[] = [];
  const guardrailBlocks: Record<string, number> = {};
  const turnMetricsById = new Map<string, GenieTurnMetrics>();

  let anyUnknownTokens = false;
  let inputTokensSum = 0;
  let outputTokensSum = 0;
  let cachedTokensSum = 0;
  let hasCachedTokens = false;

  const computeEstimatedCostInr = (): number | null => {
    if (anyUnknownTokens) return null;
    if (
      config.inputRateInrPerMillion === undefined ||
      config.outputRateInrPerMillion === undefined
    ) {
      return null;
    }
    const cachedRate = config.cachedRateInrPerMillion ?? config.inputRateInrPerMillion * 0.25;
    const uncachedInput = Math.max(0, inputTokensSum - cachedTokensSum);
    const inCost = (uncachedInput / 1_000_000) * config.inputRateInrPerMillion;
    const cacheCost = (cachedTokensSum / 1_000_000) * cachedRate;
    const outCost = (outputTokensSum / 1_000_000) * config.outputRateInrPerMillion;
    return Math.round((inCost + cacheCost + outCost) * 10000) / 10000;
  };

  return {
    logEvent(level, event, meta): void {
      if (level === 'info') structuredLogger.info(event, meta);
      else if (level === 'warn') structuredLogger.warn(event, meta);
      else structuredLogger.error(event, meta);
    },

    recordGuardrailBlock(code: string): void {
      guardrailBlocks[code] = (guardrailBlocks[code] ?? 0) + 1;
    },

    recordTurn(metrics: GenieTurnMetrics): void {
      turnsTotal += 1;
      if (metrics.status === 'complete') turnsCompleted += 1;
      else if (metrics.status === 'waiting') turnsWaiting += 1;
      else turnsFailed += 1;

      toolCallsTotal += metrics.toolCalls;
      latencies.push(metrics.latencyMs);

      for (const code of metrics.violations) {
        guardrailBlocks[code] = (guardrailBlocks[code] ?? 0) + 1;
      }

      if (turnMetricsById.size >= maxStoredLogs) {
        const oldestKey = turnMetricsById.keys().next().value;
        if (oldestKey !== undefined) {
          turnMetricsById.delete(oldestKey);
        }
      }
      turnMetricsById.set(metrics.turnId, metrics);

      if (metrics.inputTokens === null || metrics.outputTokens === null) {
        anyUnknownTokens = true;
      } else {
        inputTokensSum += metrics.inputTokens;
        outputTokensSum += metrics.outputTokens;
        if (metrics.cachedTokens !== null) {
          hasCachedTokens = true;
          cachedTokensSum += metrics.cachedTokens;
        }
      }

      structuredLogger.info('genie.turn.recorded', {
        owner: metrics.owner,
        data: redactValue({
          conversationId: metrics.conversationId,
          turnId: metrics.turnId,
          latencyMs: metrics.latencyMs,
          toolCalls: metrics.toolCalls,
          status: metrics.status,
          violations: metrics.violations
        }) as Record<string, unknown>
      });
    },

    getTurnMetrics(turnId: string): GenieTurnMetrics | undefined {
      return turnMetricsById.get(turnId);
    },

    getLogs(): readonly LogEntry[] {
      return logs;
    },

    getSnapshot(): ObservabilitySnapshot {
      const sorted = [...latencies].sort((a, b) => a - b);
      const meanLatencyMs =
        sorted.length > 0 ? sorted.reduce((a, b) => a + b, 0) / sorted.length : 0;
      const p95Idx =
        sorted.length > 0 ? Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1) : 0;
      const p95LatencyMs = sorted.length > 0 ? (sorted[p95Idx] ?? 0) : 0;
      const estimatedCostInr = computeEstimatedCostInr();

      return {
        turnsTotal,
        turnsCompleted,
        turnsWaiting,
        turnsFailed,
        toolCallsTotal,
        meanLatencyMs,
        p95LatencyMs,
        totalInputTokens: anyUnknownTokens ? null : inputTokensSum,
        totalOutputTokens: anyUnknownTokens ? null : outputTokensSum,
        totalCachedTokens: anyUnknownTokens || !hasCachedTokens ? null : cachedTokensSum,
        estimatedCostInr,
        budgetCeilingInr,
        withinBudgetCeiling:
          estimatedCostInr === null ? true : estimatedCostInr <= budgetCeilingInr,
        guardrailBlocks: { ...guardrailBlocks }
      };
    }
  };
}
