import { z } from 'zod';

/**
 * Configuration is validated once at startup (spec 12): a missing or malformed value stops
 * the process instead of failing later inside a request.
 */
const DEV_JWT_SECRET = 'dev-only-insecure-secret-change-me-32chars';

/**
 * A boolean that arrives as text. z.coerce.boolean() is wrong for configuration: it follows
 * JavaScript truthiness, so EXPOSE_DEV_TOKENS=false became true and a production stack refused
 * to start. Only the words below are accepted, case-insensitive; unset or empty means the default.
 */
const envFlag = (defaultValue: boolean) =>
  z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value.trim() === '') return defaultValue;
      const normalized = value.trim().toLowerCase();
      if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
      if (['false', '0', 'no', 'off'].includes(normalized)) return false;
      ctx.addIssue({ code: 'custom', message: `expected a boolean (true or false), got "${value}"` });
      return z.NEVER;
    });

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    STORE: z.enum(['memory', 'postgres']).default('memory'),
    DATABASE_URL: z.string().min(1).optional(),
    // Connection pool ceiling for the application role. Rule of thumb: at most 2-3x the cores
    // PostgreSQL has, because a bigger pool only moves the queue from the app to the database.
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    REDIS_QUEUE_URL: z.string().min(1).optional(),
    REDIS_CACHE_URL: z.string().min(1).optional(),
    JWT_SECRET: z.string().min(32).default(DEV_JWT_SECRET),
    JWT_ISSUER: z.string().min(1).default('orderflow'),
    JWT_AUDIENCE: z.string().min(1).default('orderflow-api'),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
    APP_ORIGIN: z.string().min(1).default('http://localhost:5173'),
    PAYMENT_PROVIDER: z.enum(['mock', 'stripe', 'paymob']).default('mock'),
    STRIPE_SECRET_KEY: z.string().min(1).optional(),
    STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
    STRIPE_API_BASE: z.string().min(1).default('https://api.stripe.com'),
    // Paymob (Egypt). Test credentials today; the Integration ID arrives later, so it is
    // optional here and the adapter reports it as a precondition at payment time.
    PAYMOB_SECRET_KEY: z.string().min(1).optional(),
    PAYMOB_PUBLIC_KEY: z.string().min(1).optional(),
    PAYMOB_HMAC_SECRET: z.string().min(1).optional(),
    PAYMOB_INTEGRATION_ID: z.string().regex(/^\d+$/, 'PAYMOB_INTEGRATION_ID is numeric').optional(),
    PAYMOB_MODE: z.enum(['test', 'live']).default('test'),
    PAYMOB_ALLOW_LIVE: envFlag(false),
    PAYMOB_BASE_URL: z.string().min(1).default('https://accept.paymob.com'),
    PAYMOB_NOTIFICATION_URL: z.string().min(1).optional(),
    PAYMOB_REDIRECTION_URL: z.string().min(1).optional(),
    PAYMENT_ACCOUNT: z.string().min(1).default('acct_mock_default'),
    PAYMENT_WEBHOOK_SECRET: z.string().min(8).default('whsec_dev_mock_secret'),
    SHIPPING_CARRIER: z.string().min(1).default('mock-carrier'),
    RESERVATION_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(900),
    RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(100_000).default(300),
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(10),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    // Development convenience only: returns verification/reset tokens in the response body
    // because no mail catcher is reachable from this environment. Never enabled in production.
    EXPOSE_DEV_TOKENS: envFlag(false),
    // Two-factor (P2). The secret is encrypted with this key; it defaults to the JWT secret,
    // which means rotating that secret also invalidates enrolled authenticators.
    MFA_ENCRYPTION_KEY: z.string().min(16).optional(),
    MFA_ISSUER: z.string().min(1).default('OrderFlow'),
    // When on, owners and managers cannot use the tenant API until they have confirmed a
    // second factor. Off by default so the demo stays usable.
    MFA_REQUIRED_FOR_PRIVILEGED: envFlag(false),
    SMTP_URL: z.string().min(1).optional(),
    MAIL_FROM: z.string().min(1).default('no-reply@orderflow.local'),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV === 'production') {
      if (value.JWT_SECRET === DEV_JWT_SECRET) {
        ctx.addIssue({ code: 'custom', path: ['JWT_SECRET'], message: 'JWT_SECRET must be set in production' });
      }
      if (value.EXPOSE_DEV_TOKENS) {
        ctx.addIssue({
          code: 'custom',
          path: ['EXPOSE_DEV_TOKENS'],
          message: 'EXPOSE_DEV_TOKENS must be off in production',
        });
      }
      if (value.STORE === 'postgres' && !value.DATABASE_URL) {
        ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'DATABASE_URL is required with STORE=postgres' });
      }
    }
    if (value.PAYMENT_PROVIDER === 'paymob') {
      if (!value.PAYMOB_SECRET_KEY) {
        ctx.addIssue({ code: 'custom', path: ['PAYMOB_SECRET_KEY'], message: 'PAYMOB_SECRET_KEY is required with PAYMENT_PROVIDER=paymob' });
      }
      if (!value.PAYMOB_PUBLIC_KEY) {
        ctx.addIssue({ code: 'custom', path: ['PAYMOB_PUBLIC_KEY'], message: 'PAYMOB_PUBLIC_KEY is required with PAYMENT_PROVIDER=paymob' });
      }
      if (!value.PAYMOB_HMAC_SECRET) {
        ctx.addIssue({ code: 'custom', path: ['PAYMOB_HMAC_SECRET'], message: 'PAYMOB_HMAC_SECRET is required with PAYMENT_PROVIDER=paymob' });
      }
      if (value.PAYMOB_MODE === 'live' && !value.PAYMOB_ALLOW_LIVE) {
        ctx.addIssue({ code: 'custom', path: ['PAYMOB_MODE'], message: 'PAYMOB_MODE=live needs PAYMOB_ALLOW_LIVE=true' });
      }
    }
    if (value.PAYMENT_PROVIDER === 'stripe') {
      if (!value.STRIPE_SECRET_KEY) {
        ctx.addIssue({ code: 'custom', path: ['STRIPE_SECRET_KEY'], message: 'STRIPE_SECRET_KEY is required with PAYMENT_PROVIDER=stripe' });
      }
      if (!value.STRIPE_WEBHOOK_SECRET) {
        ctx.addIssue({ code: 'custom', path: ['STRIPE_WEBHOOK_SECRET'], message: 'STRIPE_WEBHOOK_SECRET is required with PAYMENT_PROVIDER=stripe' });
      }
    }
  });

export type AppConfig = z.infer<typeof schema> & { readonly exposeDevTokens: boolean };

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`Invalid configuration: ${details}`);
  }
  return { ...parsed.data, exposeDevTokens: parsed.data.EXPOSE_DEV_TOKENS };
}
