import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

const hkdf = (master, info) =>
  Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), info, 32));

/** Build the runtime configuration from environment variables (plus optional overrides, used by tests). */
export function loadConfig(overrides = {}) {
  const env = { ...process.env, ...overrides };
  const isProd = env.NODE_ENV === 'production';
  const dataDir = path.resolve(env.DATA_DIR || path.join(root, 'data'));
  fs.mkdirSync(path.join(dataDir, 'files'), { recursive: true, mode: 0o700 });

  let masterHex = env.MASTER_KEY;
  if (!masterHex) {
    if (isProd) throw new Error('MASTER_KEY is required in production (64 hex characters).');
    const keyFile = path.join(dataDir, '.master.key');
    if (fs.existsSync(keyFile)) {
      masterHex = fs.readFileSync(keyFile, 'utf8').trim();
    } else {
      masterHex = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(keyFile, masterHex, { mode: 0o600 });
      console.warn(`[config] Generated a development master key at ${keyFile}. Set MASTER_KEY for real deployments.`);
    }
  }
  if (!/^[0-9a-fA-F]{64}$/.test(masterHex)) throw new Error('MASTER_KEY must be exactly 64 hex characters.');
  const masterKey = Buffer.from(masterHex, 'hex');

  return {
    isProd,
    port: Number(env.PORT || 4000),
    host: env.HOST || '0.0.0.0',
    dataDir,
    dbPath: env.DB_PATH || path.join(dataDir, 'securevault.db'),
    clientDist: path.resolve(env.CLIENT_DIST || path.join(root, '..', 'client', 'dist')),
    masterKey,
    // Independent sub-keys derived from the master key so one secret is enough to manage.
    keys: {
      jwt: hkdf(masterKey, 'securevault/jwt'),
      field: hkdf(masterKey, 'securevault/fields'),
      file: hkdf(masterKey, 'securevault/file-urls'),
    },
    adminEmail: (env.ADMIN_EMAIL || '').trim().toLowerCase(),
    corsOrigins: (env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : isProd,
    trustProxy: env.TRUST_PROXY === 'true',
    requireEmailVerification: env.REQUIRE_EMAIL_VERIFICATION === 'true',
    mailWebhookUrl: env.MAIL_WEBHOOK_URL || '',
    mailWebhookToken: env.MAIL_WEBHOOK_TOKEN || '',
    mailFrom: env.MAIL_FROM || 'SecureVault <no-reply@securevault.local>',
    quotaBytes: Number(env.QUOTA_BYTES || 100 * 1024 * 1024),
    maxUploadBytes: Number(env.MAX_UPLOAD_BYTES || 10 * 1024 * 1024),
    maxFailedLogins: Number(env.MAX_FAILED_LOGINS || 5),
    lockMinutes: Number(env.LOCK_MINUTES || 15),
    accessTokenSeconds: 15 * 60,
    refreshDays: 30,
    trashDays: 30,
    rateLimitScale: Number(env.RATE_LIMIT_SCALE || 1),
    runJobs: env.RUN_JOBS !== 'false',
  };
}
