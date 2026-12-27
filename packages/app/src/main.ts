import path from 'node:path';
import { loadConfig, type DatabaseStore } from '../../core/src/index.js';
import { createApplication } from './index.js';

interface LifecycleCapableDb extends DatabaseStore {
  applyMigrations?(migrationsDir: string): Promise<{ appliedFiles: string[] }>;
  runRetentionCleanup?(nowIso: string): Promise<unknown>;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const app = createApplication({ config });
  const lifecycleDb = app.db as LifecycleCapableDb;

  if (config.DATABASE_URL && typeof lifecycleDb.applyMigrations === 'function') {
    const migrationsDir = path.resolve(process.cwd(), 'packages/db/migrations');
    await lifecycleDb.applyMigrations(migrationsDir);
  }

  const seed = await app.seedCatalogueFromDataset();
  app.logger.info('app.catalogue_ready', {
    data: {
      restaurants: seed.restaurantsUpserted,
      dishes: seed.dishesUpserted,
      importApplied: seed.importApplied
    }
  });

  if (typeof lifecycleDb.runRetentionCleanup === 'function') {
    await lifecycleDb.runRetentionCleanup(app.clock.toISOString());
  }
  const cleanupTimer = setInterval(() => {
    if (typeof lifecycleDb.runRetentionCleanup === 'function') {
      void lifecycleDb.runRetentionCleanup(app.clock.toISOString()).catch((err: unknown) => {
        app.logger.warn('app.retention_cleanup_failed', {
          data: { message: err instanceof Error ? err.message : String(err) }
        });
      });
    }
  }, 60 * 60 * 1000);
  cleanupTimer.unref();

  const stopPoller = app.ordersService.startSimulatorPoller(1000);
  const server = app.createServer();
  const address = await server.start(config.PORT, config.HOST);

  app.logger.info('app.started', {
    data: {
      mode: app.health().mode,
      interpreter: app.modelInterpreterKind,
      host: address.host,
      port: address.port
    }
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.logger.info('app.stopping', { data: { signal } });
    clearInterval(cleanupTimer);
    stopPoller();
    await server.stop();
    await app.close();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

void main().catch((err: unknown) => {
  console.error('Fatal startup error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
