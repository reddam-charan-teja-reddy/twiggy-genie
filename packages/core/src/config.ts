import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  HOST: z.string().min(1).default('127.0.0.1'),
  PUBLIC_ORIGIN: z.string().url().default('http://127.0.0.1:3000'),
  MCP_ORIGIN: z.string().url().default('http://127.0.0.1:3000'),
  DATABASE_URL: z.string().min(1).optional(),
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_ANON_KEY: z.string().min(1).optional(),
  GEMINI_API_KEY: z.string().min(1).optional(),
  GEMINI_MODEL: z.string().min(1).default('gemini-3.1-flash-lite'),
  PREVIEW_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(5),
  EXTERNAL_CREDENTIAL_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  GENIE_CREDENTIAL_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  RECEIPT_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(48),
  HIGH_VALUE_THRESHOLD_PAISE: z.coerce.number().int().min(0).default(200_000),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
  SIMULATOR_DELAYS_MS: z
    .preprocess(
      (val) => {
        if (typeof val !== 'string') return val;
        try {
          return JSON.parse(val) as unknown;
        } catch {
          return val;
        }
      },
      z.object({
        PLACED: z.number().int().min(0),
        ACCEPTED: z.number().int().min(0),
        PREPARING: z.number().int().min(0),
        OUT_FOR_DELIVERY: z.number().int().min(0)
      })
    )
    .default({
      PLACED: 15_000,
      ACCEPTED: 30_000,
      PREPARING: 45_000,
      OUT_FOR_DELIVERY: 30_000
    })
});

export type AppConfig = z.infer<typeof EnvSchema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && v !== '') {
      cleaned[k] = v;
    }
  }
  return EnvSchema.parse(cleaned);
}
