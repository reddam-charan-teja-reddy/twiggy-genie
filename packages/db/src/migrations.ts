import fs from 'node:fs';
import path from 'node:path';
import { DomainError } from '../../core/src/index.js';

export interface MigrationFile {
  filename: string;
  sql: string;
}

const DEFAULT_MIGRATIONS_DIR = path.resolve(process.cwd(), 'packages/db/migrations');

export function loadMigrationFiles(migrationsDir = DEFAULT_MIGRATIONS_DIR): MigrationFile[] {
  if (!fs.existsSync(migrationsDir)) {
    throw new DomainError(
      'INVALID_INPUT',
      `Migrations directory does not exist: ${migrationsDir}`
    );
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  if (files.length === 0) {
    throw new DomainError('INVALID_INPUT', `No .sql migrations found in ${migrationsDir}`);
  }

  return files.map((filename) => ({
    filename,
    sql: fs.readFileSync(path.join(migrationsDir, filename), 'utf8')
  }));
}
