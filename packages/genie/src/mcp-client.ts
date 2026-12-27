import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import {
  ErrorSchema,
  type Cart,
  type Decision,
  type Edit,
  type MenuInput,
  type MenuOutput,
  type Order,
  type Place,
  type PreviewInput,
  type Quote,
  type SearchInput,
  type SearchOutput
} from '../../contracts/src/index.js';
import {
  DomainError,
  type Clock,
  type DomainErrorCode,
  type Logger
} from '../../core/src/index.js';

export const GENIE_MAX_TOOL_CALLS = 12;
export const GENIE_TURN_DEADLINE_MS = 45_000;

export interface GenieToolTraceEntry {
  readonly name:
    | 'search_restaurants'
    | 'get_menu'
    | 'add_to_cart'
    | 'view_cart'
    | 'preview_order'
    | 'place_order'
    | 'track_order'
    | 'cancel_order';
  readonly ok: boolean;
  readonly summary: string;
}

const READ_ONLY_TOOLS = new Set([
  'search_restaurants',
  'get_menu',
  'view_cart',
  'track_order'
]);

function isDomainErrorCode(code: string): code is DomainErrorCode {
  return (
    code === 'INVALID_INPUT' ||
    code === 'UNAUTHENTICATED' ||
    code === 'FORBIDDEN_ORIGIN' ||
    code === 'NOT_FOUND' ||
    code === 'PROFILE_REQUIRED' ||
    code === 'STALE_CART' ||
    code === 'STALE_PREVIEW' ||
    code === 'EXPIRED_PREVIEW' ||
    code === 'INVALID_STEP' ||
    code === 'REQUEST_CONFLICT' ||
    code === 'TASK_UPDATE_REQUIRED' ||
    code === 'CANCEL_WINDOW_CLOSED' ||
    code === 'ALREADY_PROCESSED' ||
    code === 'PAYLOAD_TOO_LARGE' ||
    code === 'UNSUPPORTED_ALLERGY' ||
    code === 'DIET_CONFLICT' ||
    code === 'ALLERGEN_CONFLICT' ||
    code === 'CLOSED' ||
    code === 'BUDGET_LIMIT' ||
    code === 'ETA_LIMIT' ||
    code === 'EMPTY_CART' ||
    code === 'DESTINATION_REQUIRED' ||
    code === 'RATE_LIMITED' ||
    code === 'TEMPORARY_FAILURE' ||
    code === 'COMMIT_UNKNOWN' ||
    code === 'UNIMPLEMENTED_PORT'
  );
}

export class GenieMcpSession {
  private callsUsed = 0;
  private readonly deadlineMs: number;
  readonly traces: GenieToolTraceEntry[] = [];
  private activeClient: Client | null = null;
  private activeQuestionKey: string | undefined;

  constructor(
    private readonly getMcpUrl: () => Promise<string>,
    private readonly bearerToken: string,
    private readonly context: {
      conversationId: string;
      turnId?: string;
      questionId?: string;
    },
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly onToolStart?: (name: GenieToolTraceEntry['name']) => void,
    private readonly onToolEnd?: (entry: GenieToolTraceEntry) => void
  ) {
    this.deadlineMs = clock.nowMs() + GENIE_TURN_DEADLINE_MS;
  }

  getRemainingBudget(): number {
    return GENIE_MAX_TOOL_CALLS - this.callsUsed;
  }

  async searchRestaurants(input: SearchInput): Promise<SearchOutput> {
    return this.invoke<SearchOutput>('search_restaurants', input as Record<string, unknown>);
  }

  async getMenu(input: MenuInput): Promise<MenuOutput> {
    return this.invoke<MenuOutput>('get_menu', input as Record<string, unknown>);
  }

  async addToCart(input: Edit): Promise<Cart> {
    return this.invoke<Cart>('add_to_cart', input as Record<string, unknown>);
  }

  async viewCart(): Promise<Cart> {
    return this.invoke<Cart>('view_cart', {});
  }

  async previewOrder(input: PreviewInput): Promise<Quote> {
    return this.invoke<Quote>('preview_order', input as Record<string, unknown>);
  }

  async placeOrder(input: Place, questionIdOverride?: string): Promise<Decision> {
    return this.invoke<Decision>(
      'place_order',
      input as Record<string, unknown>,
      questionIdOverride
    );
  }

  async trackOrder(orderId: string): Promise<Order> {
    return this.invoke<Order>('track_order', { order_id: orderId });
  }

  async cancelOrder(orderId: string, requestId?: string): Promise<Order> {
    return this.invoke<Order>('cancel_order', {
      order_id: orderId,
      ...(requestId !== undefined ? { request_id: requestId } : {})
    });
  }

  private async invoke<T>(
    name: GenieToolTraceEntry['name'],
    args: Record<string, unknown>,
    questionIdOverride?: string
  ): Promise<T> {
    const canRetryOnce = READ_ONLY_TOOLS.has(name);
    let attempts = 0;

    while (true) {
      attempts += 1;
      if (this.callsUsed >= GENIE_MAX_TOOL_CALLS) {
        throw new DomainError(
          'TEMPORARY_FAILURE',
          'Turn tool call budget exceeded (12 calls max)'
        );
      }
      if (this.clock.nowMs() >= this.deadlineMs) {
        throw new DomainError('TEMPORARY_FAILURE', 'Turn deadline exceeded (45s)');
      }

      this.callsUsed += 1;
      this.onToolStart?.(name);

      try {
        const result = await this.executeSingleMcpCall<T>(name, args, questionIdOverride);
        const trace: GenieToolTraceEntry = {
          name,
          ok: true,
          summary: summarizeSafeToolSuccess(name, result)
        };
        this.traces.push(trace);
        this.onToolEnd?.(trace);
        return result;
      } catch (err) {
        const isTransient = err instanceof DomainError && err.code === 'TEMPORARY_FAILURE';
        if (canRetryOnce && attempts === 1 && isTransient && this.callsUsed < GENIE_MAX_TOOL_CALLS) {
          this.logger.warn('genie.mcp.retry', {
            data: { tool: name, attempt: attempts }
          });
          continue;
        }
        const summary =
          err instanceof DomainError
            ? `${err.code}: ${err.message}`
            : 'Tool request failed';
        const trace: GenieToolTraceEntry = {
          name,
          ok: false,
          summary
        };
        this.traces.push(trace);
        this.onToolEnd?.(trace);
        throw err;
      }
    }
  }

  async close(): Promise<void> {
    if (this.activeClient) {
      const client = this.activeClient;
      this.activeClient = null;
      this.activeQuestionKey = undefined;
      await client.close().catch(() => undefined);
    }
  }

  private async ensureClient(questionIdOverride?: string): Promise<Client> {
    const qid = questionIdOverride ?? this.context.questionId;
    if (this.activeClient && this.activeQuestionKey === qid) {
      return this.activeClient;
    }
    await this.close();

    const mcpUrl = await this.getMcpUrl();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.bearerToken}`,
      'Twiggy-Conversation': this.context.conversationId
    };
    if (this.context.turnId !== undefined) {
      headers['Twiggy-Turn'] = this.context.turnId;
    }
    if (qid !== undefined) {
      headers['Twiggy-Question'] = qid;
    }

    const client = new Client({ name: 'twiggy-genie-controller', version: '0.1.2' });
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: { headers }
    });
    await client.connect(transport);
    this.activeClient = client;
    this.activeQuestionKey = qid;
    return client;
  }

  private async executeSingleMcpCall<T>(
    name: GenieToolTraceEntry['name'],
    args: Record<string, unknown>,
    questionIdOverride?: string
  ): Promise<T> {
    try {
      const client = await this.ensureClient(questionIdOverride);
      const res = await client.callTool({ name, arguments: args });

      if (res.isError) {
        const parsedErr = ErrorSchema.safeParse(res.structuredContent);
        if (parsedErr.success) {
          const { code, message, retryable } = parsedErr.data.error;
          throw new DomainError(
            isDomainErrorCode(code) ? code : 'TEMPORARY_FAILURE',
            message,
            { retryable }
          );
        }
        throw new DomainError('TEMPORARY_FAILURE', `MCP tool ${name} failed`);
      }

      if (res.structuredContent !== undefined) {
        return res.structuredContent as T;
      }

      const contentArr = res.content as Array<{ type?: string; text?: string }> | undefined;
      const firstText = contentArr?.find((c) => c.type === 'text')?.text;
      if (firstText) {
        return JSON.parse(firstText) as T;
      }
      throw new DomainError('TEMPORARY_FAILURE', `Empty MCP response for ${name}`);
    } catch (err) {
      if (err instanceof DomainError) {
        throw err;
      }
      await this.close();
      throw new DomainError('TEMPORARY_FAILURE', `MCP transport error calling ${name}`, {
        cause: err
      });
    }
  }
}

function summarizeSafeToolSuccess(name: GenieToolTraceEntry['name'], result: unknown): string {
  switch (name) {
    case 'search_restaurants': {
      const r = result as SearchOutput;
      return `Found ${r.results.length} restaurant match(es)`;
    }
    case 'get_menu': {
      const m = result as MenuOutput;
      return `Loaded ${m.dishes.length} dish(es) from ${m.restaurant.name}`;
    }
    case 'add_to_cart':
    case 'view_cart': {
      const c = result as Cart;
      return `Cart has ${c.lines.length} line(s), total ₹${c.totals.total}`;
    }
    case 'preview_order': {
      const q = result as Quote;
      return `Prepared ${q.step} preview for ₹${q.cart.totals.total}`;
    }
    case 'place_order': {
      const d = result as Decision;
      if (d.outcome === 'PLACED') {
        return `Order ${d.order.order_id} placed`;
      }
      if (d.outcome === 'APPROVAL_REQUIRED') {
        return `Additional ${d.step} confirmation required`;
      }
      return `Checkout status: ${d.outcome}`;
    }
    case 'track_order': {
      const o = result as Order;
      return `Order ${o.order_id} is ${o.status}`;
    }
    case 'cancel_order': {
      const o = result as Order;
      return `Order ${o.order_id} is ${o.status}`;
    }
  }
}
