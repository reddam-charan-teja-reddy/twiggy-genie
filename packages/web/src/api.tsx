import type {
  Conversation,
  DisplayedResponse,
  ErrorEnvelope,
  NewConversationResponse,
  OrderEvent,
  Profile,
  ProfileWrite,
  Turn,
  TurnEvent
} from '../../contracts/src/index.js';
import { parseSseDataLines } from './state.js';

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface AuthConfig {
  mode: 'supabase' | 'local';
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  demoLoginEnabled: boolean;
}

export class WebApiClient {
  private csrfToken = '';

  private async requestJson<T>(
    method: string,
    path: string,
    options: {
      body?: unknown;
      bearer?: string;
      csrf?: boolean;
    } = {}
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (options.bearer) {
      headers.Authorization = `Bearer ${options.bearer}`;
    }
    if (options.csrf && this.csrfToken) {
      headers['X-CSRF-Token'] = this.csrfToken;
    }

    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
    });

    const headerCsrf = res.headers.get('x-csrf-token');
    if (headerCsrf) {
      this.csrfToken = headerCsrf;
    }

    if (res.status === 204) {
      return undefined as T;
    }

    const data = (await res.json()) as T | ErrorEnvelope;
    if (!res.ok) {
      const errEnv = data as ErrorEnvelope;
      throw new ApiClientError(
        errEnv.error?.code ?? 'TEMPORARY_FAILURE',
        errEnv.error?.message ?? `Request failed (${res.status})`,
        res.status
      );
    }
    return data as T;
  }

  async getAuthConfig(): Promise<AuthConfig> {
    return this.requestJson<AuthConfig>('GET', '/api/v1/auth/config');
  }

  async startDemoSession(): Promise<void> {
    await this.requestJson('POST', '/api/v1/session/demo', {
      body: {}
    });
  }

  async authenticateSupabaseEmail(opts: {
    supabaseUrl: string;
    supabaseAnonKey: string;
    email: string;
    password: string;
    action: 'signin' | 'signup';
  }): Promise<void> {
    const endpoint =
      opts.action === 'signup'
        ? `${opts.supabaseUrl.replace(/\/+$/, '')}/auth/v1/signup`
        : `${opts.supabaseUrl.replace(/\/+$/, '')}/auth/v1/token?grant_type=password`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        apikey: opts.supabaseAnonKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ email: opts.email, password: opts.password })
    });
    const payload = (await res.json()) as {
      access_token?: string;
      error_description?: string;
      msg?: string;
      message?: string;
    };
    if (!res.ok) {
      throw new ApiClientError(
        'UNAUTHENTICATED',
        payload.error_description ?? payload.msg ?? payload.message ?? `Auth failed (${res.status})`,
        res.status
      );
    }
    if (!payload.access_token) {
      throw new ApiClientError(
        'CONFIRMATION_REQUIRED',
        'Account created — check your email to confirm before signing in, or use Quick Demo Diner below.',
        401
      );
    }
    await this.exchangeSession(payload.access_token);
  }

  async exchangeSession(providerToken: string): Promise<void> {
    await this.requestJson('POST', '/api/v1/session', {
      body: {},
      bearer: providerToken
    });
  }

  async checkSession(): Promise<boolean> {
    try {
      await this.requestJson('GET', '/api/v1/session');
      return true;
    } catch {
      return false;
    }
  }

  async logout(): Promise<void> {
    await this.requestJson('DELETE', '/api/v1/session', { csrf: true });
    this.csrfToken = '';
  }

  async getProfile(): Promise<Profile> {
    return this.requestJson<Profile>('GET', '/api/v1/profile');
  }

  async putProfile(input: ProfileWrite): Promise<Profile> {
    return this.requestJson<Profile>('PUT', '/api/v1/profile', {
      body: input,
      csrf: true
    });
  }

  async createConversation(): Promise<NewConversationResponse> {
    return this.requestJson<NewConversationResponse>('POST', '/api/v1/conversations', {
      body: {},
      csrf: true
    });
  }

  async getConversation(conversationId: string): Promise<Conversation> {
    return this.requestJson<Conversation>(
      'GET',
      `/api/v1/conversations/${encodeURIComponent(conversationId)}`
    );
  }

  async acknowledgeDisplayed(
    conversationId: string,
    questionId: string
  ): Promise<DisplayedResponse> {
    return this.requestJson<DisplayedResponse>(
      'POST',
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/questions/${encodeURIComponent(questionId)}/displayed`,
      { body: {}, csrf: true }
    );
  }

  async submitTurnStream(
    conversationId: string,
    turn: Turn,
    onEvent?: (event: TurnEvent) => void
  ): Promise<TurnEvent[]> {
    const res = await fetch(
      `/api/v1/conversations/${encodeURIComponent(conversationId)}/turns`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': this.csrfToken
        },
        body: JSON.stringify(turn)
      }
    );

    if (!res.ok) {
      const errEnv = (await res.json()) as ErrorEnvelope;
      throw new ApiClientError(
        errEnv.error?.code ?? 'TEMPORARY_FAILURE',
        errEnv.error?.message ?? 'Turn request failed',
        res.status
      );
    }

    if (!res.body) {
      const rawText = await res.text();
      const events = parseSseDataLines<TurnEvent>(rawText);
      if (onEvent) {
        for (const evt of events) {
          onEvent(evt);
        }
      }
      return events;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const events: TurnEvent[] = [];

    const flushChunks = (final: boolean): void => {
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = final ? '' : (parts.pop() ?? '');
      for (const chunk of parts) {
        const parsed = parseSseDataLines<TurnEvent>(chunk);
        for (const evt of parsed) {
          events.push(evt);
          onEvent?.(evt);
        }
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        flushChunks(true);
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      flushChunks(false);
    }

    return events;
  }

  subscribeOrderEvents(
    orderId: string,
    onEvent: (event: OrderEvent) => void,
    onError: () => void
  ): () => void {
    const source = new EventSource(`/api/v1/orders/${encodeURIComponent(orderId)}/events`, {
      withCredentials: true
    });

    const handleSnapshot = (msg: MessageEvent<string>): void => {
      onEvent({ event: 'snapshot', data: JSON.parse(msg.data) as OrderEvent['data'] & { order_id: string; restaurant_id: string; restaurant_name: string; lines: never[]; totals: { subtotal: number; fees: number; total: number; currency: 'INR' }; address: { label: string; lat: number; lng: number; simulated: boolean }; eta_minutes: number; placed_at: string } });
    };

    const handleStatus = (msg: MessageEvent<string>): void => {
      onEvent({
        event: 'status',
        data: JSON.parse(msg.data) as Extract<OrderEvent, { event: 'status' }>['data']
      });
    };

    source.addEventListener('snapshot', handleSnapshot as EventListener);
    source.addEventListener('status', handleStatus as EventListener);
    source.onerror = () => {
      onError();
    };

    return () => {
      source.close();
    };
  }
}
