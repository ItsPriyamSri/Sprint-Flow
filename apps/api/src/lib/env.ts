const req = (key: string): string => {
  const v = process.env[key];
  if (!v) throw new Error(`Missing required env var: ${key}`);
  return v;
};

const opt = (key: string, fallback: string): string => process.env[key] ?? fallback;

const isProduction = (process.env['NODE_ENV'] ?? 'development') === 'production';

// CORS: required in production; supports comma-separated list for multiple origins
const rawCorsOrigin = isProduction
  ? req('CORS_ORIGIN')
  : opt('CORS_ORIGIN', 'http://localhost:3002');

export const CORS_ORIGINS: string[] = rawCorsOrigin
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const storageDriver = opt('STORAGE_DRIVER', 'local') as 'local' | 's3';

export const env = {
  NODE_ENV: opt('NODE_ENV', 'development'),
  API_PORT: parseInt(process.env['PORT'] ?? process.env['API_PORT'] ?? '3001', 10),
  DATABASE_URL: req('DATABASE_URL'),
  JWT_ACCESS_SECRET: req('JWT_ACCESS_SECRET'),
  JWT_REFRESH_SECRET: req('JWT_REFRESH_SECRET'),
  JWT_ACCESS_EXPIRES_IN: opt('JWT_ACCESS_EXPIRES_IN', '15m'),
  JWT_REFRESH_EXPIRES_IN: opt('JWT_REFRESH_EXPIRES_IN', '7d'),
  CORS_ORIGINS,
  STORAGE_DRIVER: storageDriver,
  STORAGE_LOCAL_DIR: opt('STORAGE_LOCAL_DIR', './storage'),
  STORAGE_MAX_FILE_SIZE_MB: parseInt(opt('STORAGE_MAX_FILE_SIZE_MB', '20'), 10),
  // Rate limiting — defaults match production hardening. Raise these (e.g. via Railway
  // env vars) during a load test, then revert. Per-IP; `trust proxy` resolves real client IP.
  RATE_LIMIT_WINDOW_MS: parseInt(opt('RATE_LIMIT_WINDOW_MS', String(15 * 60 * 1000)), 10),
  RATE_LIMIT_MAX: parseInt(opt('RATE_LIMIT_MAX', '500'), 10),
  LOGIN_RATE_LIMIT_WINDOW_MS: parseInt(opt('LOGIN_RATE_LIMIT_WINDOW_MS', String(60 * 1000)), 10),
  LOGIN_RATE_LIMIT_MAX: parseInt(opt('LOGIN_RATE_LIMIT_MAX', '10'), 10),
  // S3 — only required when STORAGE_DRIVER=s3
  S3_BUCKET: process.env['S3_BUCKET'] ?? '',
  S3_REGION: process.env['S3_REGION'] ?? '',
  // Auth / RBAC
  ALLOWED_EMAIL_DOMAINS: opt('ALLOWED_EMAIL_DOMAINS', ''),
  DEFAULT_MEMBER_PASSWORD: process.env['DEFAULT_MEMBER_PASSWORD'] ?? '',
  SUPER_ADMIN_EMAILS: opt('SUPER_ADMIN_EMAILS', ''),
  DEFAULT_WORKSPACE_SLUG: process.env['DEFAULT_WORKSPACE_SLUG'] ?? '',
  DEFAULT_PROJECT_ID: process.env['DEFAULT_PROJECT_ID'] ?? '',
  // AI sprint generation. Optional: the feature returns 503 when the key is unset.
  // Use a paid-tier key: free-tier prompts may be used by Google to improve products.
  GEMINI_API_KEY: opt('GEMINI_API_KEY', ''),
  GEMINI_MODEL: opt('GEMINI_MODEL', 'gemini-3.5-flash-lite'),
  // A typo must not disable the cost guard: fall back to 10
  AI_GENERATE_PER_HOUR: parseInt(opt('AI_GENERATE_PER_HOUR', '10'), 10) || 10,
  // Caps on the server's own key, shared by every user (stay under the Gemini plan's quota)
  GEMINI_MAX_PER_MINUTE: parseInt(opt('GEMINI_MAX_PER_MINUTE', '10'), 10) || 10,
  GEMINI_MAX_PER_DAY: parseInt(opt('GEMINI_MAX_PER_DAY', '200'), 10) || 200,
} as const;
