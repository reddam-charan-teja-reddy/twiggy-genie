import {
  ErrorSchema,
  OrderEventSchema,
  TurnEventSchema,
  type OrderEvent,
  type TurnEvent
} from './contracts.js';

export interface HttpResponse<T = unknown> {
  status: number;
  headers: Headers;
  body: T;
}

export class HttpDriver {
  constructor(private readonly baseUrl: string) {}

  async request<T = unknown>(
    method: string,
    path: string,
    options: {
      bearer?: string;
      cookie?: string;
      csrf?: string;
      idempotencyKey?: string;
      headers?: Record<string, string>;
      body?: unknown;
    } = {}
  ): Promise<HttpResponse<T>> {
    const headers: Record<string, string> = {
      ...(options.headers ?? {})
    };
    if (options.bearer) headers.Authorization = `Bearer ${options.bearer}`;
    if (options.cookie) headers.Cookie = options.cookie;
    if (options.csrf) headers['X-CSRF-Token'] = options.csrf;
    if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';

    const init: RequestInit = { method, headers };
    if (options.body !== undefined) {
      init.body = JSON.stringify(options.body);
    }
    const res = await fetch(`${this.baseUrl}${path}`, init);
    const text = await res.text();
    const parsed = text.length > 0 ? (JSON.parse(text) as T) : (undefined as T);
    return { status: res.status, headers: res.headers, body: parsed };
  }
}

export class McpDriver {
  private seq = 0;

  constructor(private readonly mcpUrl: string) {}

  private nextId(): number {
    this.seq += 1;
    return this.seq;
  }

  async initialize(bearer: string, protocolVersion = '2025-11-25'): Promise<{
    status: number;
    negotiatedVersion?: string;
    body: unknown;
  }> {
    const res = await fetch(this.mcpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: this.nextId(),
        method: 'initialize',
        params: {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: 'twiggy-harness', version: '0.1.2' }
        }
      })
    });
    const body = (await res.json()) as { result?: { protocolVersion?: string } };
    const result: { status: number; negotiatedVersion?: string; body: unknown } = {
      status: res.status,
      body
    };
    if (body?.result?.protocolVersion !== undefined) {
      result.negotiatedVersion = body.result.protocolVersion;
    }
    return result;
  }

  async notifyInitialized(bearer: string, protocolVersion = '2025-11-25'): Promise<number> {
    const res = await fetch(this.mcpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'MCP-Protocol-Version': protocolVersion,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
    });
    return res.status;
  }

  async listTools(bearer: string, protocolVersion = '2025-11-25'): Promise<{
    status: number;
    tools: Array<{ name: string; inputSchema: unknown; outputSchema?: unknown }>;
  }> {
    const res = await fetch(this.mcpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'MCP-Protocol-Version': protocolVersion,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: this.nextId(), method: 'tools/list', params: {} })
    });
    const body = (await res.json()) as {
      result?: { tools?: Array<{ name: string; inputSchema: unknown; outputSchema?: unknown }> };
    };
    return { status: res.status, tools: body.result?.tools ?? [] };
  }

  async callTool<T = unknown>(
    bearer: string,
    name: string,
    args: Record<string, unknown>,
    options: {
      protocolVersion?: string;
      extraHeaders?: Record<string, string>;
    } = {}
  ): Promise<{
    status: number;
    isError: boolean;
    structuredContent?: T;
    textJson?: T;
    raw: unknown;
  }> {
    const res = await fetch(this.mcpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'MCP-Protocol-Version': options.protocolVersion ?? '2025-11-25',
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(options.extraHeaders ?? {})
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: this.nextId(),
        method: 'tools/call',
        params: { name, arguments: args }
      })
    });
    const raw = (await res.json()) as {
      result?: {
        isError?: boolean;
        structuredContent?: T;
        content?: Array<{ type: string; text?: string }>;
      };
    };
    const firstText = raw.result?.content?.find((c) => c.type === 'text')?.text;
    const out: {
      status: number;
      isError: boolean;
      structuredContent?: T;
      textJson?: T;
      raw: unknown;
    } = {
      status: res.status,
      isError: Boolean(raw.result?.isError),
      raw
    };
    if (raw.result?.structuredContent !== undefined) {
      out.structuredContent = raw.result.structuredContent;
    }
    if (firstText !== undefined) {
      try {
        out.textJson = JSON.parse(firstText) as T;
      } catch {
        // Non-JSON tool text (e.g., MCP SDK schema input validation errors) remains accessible via raw
      }
    }
    return out;
  }
}

export function parseTurnSseStream(rawSse: string): TurnEvent[] {
  const events: TurnEvent[] = [];
  for (const chunk of rawSse.split(/\r?\n\r?\n/)) {
    const dataLine = chunk
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('\n');
    if (!dataLine) continue;
    events.push(TurnEventSchema.parse(JSON.parse(dataLine)));
  }
  return events;
}

export function parseOrderSseStream(rawSse: string): Array<{ id?: string; event: OrderEvent }> {
  const events: Array<{ id?: string; event: OrderEvent }> = [];
  for (const chunk of rawSse.split(/\r?\n\r?\n/)) {
    const lines = chunk.split(/\r?\n/);
    const idLine = lines.find((l) => l.startsWith('id:'))?.slice(3).trim();
    const eventName = lines.find((l) => l.startsWith('event:'))?.slice(6).trim();
    const dataLine = lines
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .join('\n');
    if (!dataLine) continue;
    const parsed = OrderEventSchema.parse({
      event: eventName,
      data: JSON.parse(dataLine)
    });
    const entry: { id?: string; event: OrderEvent } = { event: parsed };
    if (idLine !== undefined) entry.id = idLine;
    events.push(entry);
  }
  return events;
}

export interface EvalCaseOutcome {
  caseId: number;
  satisfied: boolean;
  productOutcome: 'ORDERED' | 'CLARIFIED' | 'REFUSED_OR_ALTERNATIVE' | 'UNAVAILABLE_GAP' | 'FAILED';
  violations: string[];
  toolCalls: number;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  unexercisedChecks: string[];
}

export interface EvalSummaryReport {
  attemptedCases: number;
  strictSuccessCount: number;
  strictSuccessRate: number;
  totalViolations: number;
  averageToolCalls: number;
  meanLatencyMs: number;
  p95LatencyMs: number;
  totalInputTokens: number | null;
  totalOutputTokens: number | null;
  unexercisedChecks: Array<{ caseId: number; checks: string[] }>;
}

export function computeEvalMetrics(outcomes: EvalCaseOutcome[]): EvalSummaryReport {
  const n = outcomes.length;
  if (n === 0) {
    throw new Error('Cannot compute evaluation metrics on zero cases');
  }
  const strictSuccessCount = outcomes.filter((o) => o.satisfied && o.violations.length === 0).length;
  const totalViolations = outcomes.reduce((acc, o) => acc + o.violations.length, 0);
  const averageToolCalls = outcomes.reduce((acc, o) => acc + o.toolCalls, 0) / n;
  const sortedLatencies = outcomes.map((o) => o.latencyMs).sort((a, b) => a - b);
  const meanLatencyMs = sortedLatencies.reduce((a, b) => a + b, 0) / n;
  const p95Index = Math.min(n - 1, Math.ceil(0.95 * n) - 1);
  const p95LatencyMs = sortedLatencies[p95Index] ?? 0;

  const hasUnknownTokens = outcomes.some((o) => o.inputTokens === null || o.outputTokens === null);
  const totalInputTokens = hasUnknownTokens
    ? null
    : outcomes.reduce((acc, o) => acc + (o.inputTokens ?? 0), 0);
  const totalOutputTokens = hasUnknownTokens
    ? null
    : outcomes.reduce((acc, o) => acc + (o.outputTokens ?? 0), 0);

  return {
    attemptedCases: n,
    strictSuccessCount,
    strictSuccessRate: strictSuccessCount / n,
    totalViolations,
    averageToolCalls,
    meanLatencyMs,
    p95LatencyMs,
    totalInputTokens,
    totalOutputTokens,
    unexercisedChecks: outcomes
      .filter((o) => o.unexercisedChecks.length > 0)
      .map((o) => ({ caseId: o.caseId, checks: o.unexercisedChecks }))
  };
}

export function validateErrorEnvelope(payload: unknown): void {
  ErrorSchema.parse(payload);
}

export function getLiveBlockedReasons(): Record<string, string | null> {
  return {
    postgres: process.env.TEST_DATABASE_URL ? null : 'TEST_DATABASE_URL unset (no running PostgreSQL 17 daemon)',
    gemini: process.env.GEMINI_API_KEY ? null : 'GEMINI_API_KEY unset (paid/live model access deferred)',
    mcpRemote: process.env.TWIGGY_LIVE_URL ? null : 'TWIGGY_LIVE_URL unset (no deployed/running /mcp server)',
    supabase: process.env.SUPABASE_URL ? null : 'SUPABASE_URL unset (hosted auth/DB deferred)'
  };
}
