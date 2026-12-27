// Diagnostic only. Explicit empty config keeps local credentials and databases out.
import { readFileSync } from 'node:fs';
import { createApplication } from '../dist/app/src/index.js';
import { loadConfig } from '../dist/core/src/index.js';
import { createObservabilityCollector, runDatasetEvaluation } from '../dist/obs/src/index.js';

const intents = JSON.parse(readFileSync('twiggy-dataset/intents.json', 'utf8'));
const collector = createObservabilityCollector();
const app = createApplication({
  config: loadConfig({ NODE_ENV: 'test' }),
  onGenieTurnMetrics: metrics => collector.recordTurn(metrics)
});
const server = app.createServer();
try {
  await app.seedCatalogueFromDataset();
  await server.start(0, '127.0.0.1');
  const report = await runDatasetEvaluation({ app, intents, collector });
  console.log(JSON.stringify({
    mode: 'offline-single-turn', model: app.modelInterpreterKind,
    outcomes: report.cases.reduce((groups, row) => {
      (groups[row.productOutcome] ??= []).push(row.caseId);
      return groups;
    }, {}),
    ...report
  }));
} finally {
  await server.stop();
  await app.close();
}
