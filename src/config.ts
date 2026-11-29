import { z } from 'zod';

const environmentSchema = z.object({
  DATABASE_URL: z.string().min(1),
  SESSION_SECRET: z.string().min(32),
  PARTNER_API_KEY: z.string().min(1),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default('0.0.0.0'),
  COOKIE_SECURE: z.string().optional(),
  TRUST_PROXY: z.string().optional(),
});

export interface AppConfig {
  databaseUrl: string;
  sessionSecret: string;
  partnerApiKey: string;
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  host: string;
  cookieSecure: boolean;
  trustProxy: boolean;
}

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = environmentSchema.safeParse(environment);
  if (!parsed.success) {
    const missing = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`Invalid application configuration: ${missing}`);
  }

  const values = parsed.data;
  return {
    databaseUrl: values.DATABASE_URL,
    sessionSecret: values.SESSION_SECRET,
    partnerApiKey: values.PARTNER_API_KEY,
    nodeEnv: values.NODE_ENV,
    port: values.PORT,
    host: values.HOST,
    cookieSecure: values.COOKIE_SECURE === 'true' || values.NODE_ENV === 'production',
    trustProxy: values.TRUST_PROXY === 'true',
  };
}