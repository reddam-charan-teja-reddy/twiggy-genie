import fs from 'node:fs';
import path from 'node:path';
import {
  CryptoIdGenerator,
  loadConfig,
  StructuredLogger,
  SystemClock,
  type AppConfig,
  type Clock,
  type DatabaseStore,
  type IdGenerator,
  type Logger,
  type ModelInterpreterPort,
  type RawSeedDish,
  type RawSeedRestaurant,
  type SeedCatalogueResult,
  type SystemPorts
} from '../../core/src/index.js';
import { createMemoryDatabase, createPostgresDatabase } from '../../db/src/index.js';
import {
  createIdentityService,
  LocalProviderVerifier,
  SupabaseProviderVerifier,
  type IdentityService,
  type ProviderVerifier
} from '../../identity/src/index.js';
import { createCatalogueService } from '../../catalogue/src/index.js';
import { createCartService } from '../../cart/src/index.js';
import { createCheckoutService } from '../../checkout/src/index.js';
import { createOrdersService, type OrdersService } from '../../orders/src/index.js';
import {
  createGenieService,
  GoogleModelInterpreter,
  type GenieTurnMetrics
} from '../../genie/src/index.js';
import {
  createHttpServer,
  type HttpServerInstance,
  type RateLimitConfig
} from '../../server/src/index.js';

export interface AppDependencies {
  config?: AppConfig;
  clock?: Clock;
  ids?: IdGenerator;
  logger?: Logger;
  db?: DatabaseStore;
  providerVerifier?: ProviderVerifier;
  modelInterpreter?: ModelInterpreterPort;
  onGenieTurnMetrics?: (metrics: GenieTurnMetrics) => void;
  ports?: Partial<SystemPorts>;
  rateLimits?: RateLimitConfig;
}

export interface ApplicationContext {
  config: AppConfig;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  db: DatabaseStore;
  identityService: IdentityService;
  ordersService: OrdersService;
  ports: SystemPorts;
  readonly modelInterpreterKind: 'google' | 'deterministic' | 'custom';
  createServer(options?: { rateLimits?: RateLimitConfig }): HttpServerInstance;
  seedCatalogueFromDataset(datasetDir?: string): Promise<SeedCatalogueResult>;
  close(): Promise<void>;
  health(): { ok: true; mode: 'offline' | 'postgres'; timestamp: string };
}

export function createApplication(deps: AppDependencies = {}): ApplicationContext {
  const config = deps.config ?? loadConfig();
  const clock = deps.clock ?? new SystemClock();
  const ids = deps.ids ?? new CryptoIdGenerator();
  const logger = deps.logger ?? new StructuredLogger(undefined, clock);

  const db =
    deps.db ??
    (config.DATABASE_URL
      ? createPostgresDatabase({ connectionString: config.DATABASE_URL, poolMax: config.DB_POOL_MAX })
      : createMemoryDatabase());

  const providerVerifier =
    deps.providerVerifier ??
    (config.SUPABASE_URL && config.SUPABASE_ANON_KEY
      ? new SupabaseProviderVerifier({
          supabaseUrl: config.SUPABASE_URL,
          supabaseAnonKey: config.SUPABASE_ANON_KEY
        })
      : new LocalProviderVerifier());

  const identityService = createIdentityService({
    db,
    clock,
    ids,
    providerVerifier,
    config: {
      externalCredentialTtlMs: config.EXTERNAL_CREDENTIAL_TTL_HOURS * 60 * 60 * 1000,
      sessionTtlMs: config.SESSION_TTL_HOURS * 60 * 60 * 1000,
      genieCredentialTtlMs: config.GENIE_CREDENTIAL_TTL_MINUTES * 60 * 1000
    }
  });

  const catalogueService = createCatalogueService({ db });
  const cartService = createCartService({
    db,
    clock,
    ids,
    config: { receiptTtlMs: config.RECEIPT_TTL_HOURS * 60 * 60 * 1000 }
  });
  const checkoutService = createCheckoutService({
    db,
    clock,
    ids,
    config
  });
  const ordersService = createOrdersService({
    db,
    clock,
    logger,
    config: {
      delaysMs: config.SIMULATOR_DELAYS_MS,
      receiptTtlMs: config.RECEIPT_TTL_HOURS * 60 * 60 * 1000
    }
  });

  let activeExternalMcpUrl: string | null = null;
  let internalMcpServer: HttpServerInstance | null = null;
  let internalMcpUrl: string | null = null;
  let internalStartPromise: Promise<string> | null = null;

  const ports = {} as SystemPorts;

  const getMcpUrl = async (): Promise<string> => {
    if (activeExternalMcpUrl) {
      return activeExternalMcpUrl;
    }
    if (internalMcpUrl) {
      return internalMcpUrl;
    }
    if (!internalStartPromise) {
      internalStartPromise = (async () => {
        const srv = createHttpServer({
          config,
          clock,
          ids,
          logger,
          identityService,
          ports,
          rateLimits: deps.rateLimits ?? {
            evalTokenPerMin: 500,
            toolCallsPerMin: 2000,
            genieTurnsPerMin: 500,
            maxOrderStreamsPerOwner: 20
          }
        });
        const addr = await srv.start(0, '127.0.0.1', { unref: true });
        internalMcpServer = srv;
        internalMcpUrl = `${addr.url}/mcp`;
        return internalMcpUrl;
      })();
    }
    return internalStartPromise;
  };

  const modelInterpreterKind: ApplicationContext['modelInterpreterKind'] =
    deps.modelInterpreter !== undefined
      ? 'custom'
      : config.GEMINI_API_KEY
        ? 'google'
        : 'deterministic';

  const resolvedModelInterpreter =
    deps.modelInterpreter ??
    (config.GEMINI_API_KEY
      ? new GoogleModelInterpreter({
          apiKey: config.GEMINI_API_KEY,
          model: config.GEMINI_MODEL
        })
      : undefined);

  const genieService = createGenieService({
    db,
    clock,
    ids,
    logger,
    identityService,
    getMcpUrl,
    ...(resolvedModelInterpreter !== undefined
      ? { modelInterpreter: resolvedModelInterpreter }
      : {}),
    ...(deps.onGenieTurnMetrics !== undefined ? { onTurnMetrics: deps.onGenieTurnMetrics } : {})
  });

  Object.assign(ports, {
    identity: deps.ports?.identity ?? identityService,
    catalogue: deps.ports?.catalogue ?? catalogueService,
    cart: deps.ports?.cart ?? cartService,
    checkout: deps.ports?.checkout ?? checkoutService,
    orders: deps.ports?.orders ?? ordersService,
    genie: deps.ports?.genie ?? genieService
  });

  return {
    config,
    clock,
    ids,
    logger,
    db,
    identityService,
    ordersService,
    ports,
    modelInterpreterKind,
    createServer(options?: { rateLimits?: RateLimitConfig }): HttpServerInstance {
      const rateLimits = options?.rateLimits ?? deps.rateLimits;
      const srv = createHttpServer({
        config,
        clock,
        ids,
        logger,
        identityService,
        ports,
        ...(rateLimits !== undefined ? { rateLimits } : {})
      });
      return {
        app: srv.app,
        async start(port?: number, host?: string, startOpts?: { unref?: boolean }) {
          const addr = await srv.start(port, host, startOpts);
          activeExternalMcpUrl = `${addr.url}/mcp`;
          return addr;
        },
        async stop() {
          if (activeExternalMcpUrl) {
            activeExternalMcpUrl = null;
          }
          await srv.stop();
        }
      };
    },
    async seedCatalogueFromDataset(
      datasetDir = path.resolve(process.cwd(), 'twiggy-dataset')
    ): Promise<SeedCatalogueResult> {
      const restaurants = JSON.parse(
        fs.readFileSync(path.join(datasetDir, 'restaurants.json'), 'utf8')
      ) as RawSeedRestaurant[];
      const dishes = JSON.parse(
        fs.readFileSync(path.join(datasetDir, 'dishes.json'), 'utf8')
      ) as RawSeedDish[];
      return db.seedCatalogue({
        sourceRevision: 'v1-canonical',
        restaurants,
        dishes
      });
    },
    async close(): Promise<void> {
      if (internalMcpServer) {
        const srv = internalMcpServer;
        internalMcpServer = null;
        internalMcpUrl = null;
        internalStartPromise = null;
        await srv.stop();
      }
      await db.close();
    },
    health() {
      return {
        ok: true,
        mode: config.DATABASE_URL ? 'postgres' : 'offline',
        timestamp: clock.toISOString()
      };
    }
  };
}
