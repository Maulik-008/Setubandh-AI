// The sandbox's fixed ports and stand-in values (not secrets), shared by scripts/sandbox.mjs and
// load/local-target.mjs (M1-34). Every value only ever unlocks the local sandbox.
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const stateDir = join(root, '.sandbox');

export const SANDBOX_PORTS = {
  web: 5273,
  admin: 5274,
  api: 3100,
  meta: 4100,
  postgres: 55432,
  valkey: 56379,
  s3: 58333,
  smtp: 51025,
  mailpit: 58025,
};

/** Not secrets: fixed values that only ever unlock this local sandbox. */
export const SANDBOX_ENV = {
  NODE_ENV: 'development',
  // Points the env loader at a file that does not exist, so your own .env is never read.
  SETUBANDH_ENV_FILE: join(stateDir, 'no-dotenv'),
  APP_URL: `http://localhost:${SANDBOX_PORTS.web}`,
  ADMIN_URL: `http://localhost:${SANDBOX_PORTS.admin}`,
  API_URL: `http://localhost:${SANDBOX_PORTS.api}`,
  HOOKS_URL: `http://127.0.0.1:${SANDBOX_PORTS.api}`,
  DATABASE_URL: `postgres://orbit_app:orbit_app_sandbox@127.0.0.1:${SANDBOX_PORTS.postgres}/setubandh`,
  DATABASE_ADMIN_URL: `postgres://orbit_admin:orbit_admin_local@127.0.0.1:${SANDBOX_PORTS.postgres}/setubandh`,
  REDIS_URL: `redis://127.0.0.1:${SANDBOX_PORTS.valkey}`,
  S3_ENDPOINT: `http://127.0.0.1:${SANDBOX_PORTS.s3}`,
  S3_BUCKET: 'setubandh-sandbox',
  S3_ACCESS_KEY: 'sandboxaccesskey',
  S3_SECRET_KEY: 'sandbox-secret-key-not-a-real-secret',
  JWT_ACCESS_SECRET: 'sandbox-only-jwt-access-secret-not-a-real-secret',
  JWT_REFRESH_SECRET: 'sandbox-only-jwt-refresh-secret-not-a-real-secret',
  ENCRYPTION_KEY: Buffer.from('sandbox-only-key-not-a-secret!!!').toString('base64'),
  META_APP_ID: '100000000000001',
  META_APP_SECRET: 'sandbox-meta-app-secret-not-a-real-secret',
  META_VERIFY_TOKEN: 'sandbox-verify-token',
  META_GRAPH_VERSION: 'v24.0',
  META_GRAPH_BASE_URL: `http://127.0.0.1:${SANDBOX_PORTS.meta}`,
  META_SDK_URL: `http://127.0.0.1:${SANDBOX_PORTS.meta}/sdk.js`,
  META_ES_CONFIG_ID: '200000000000002',
  META_FBL_CONFIG_ID: '200000000000003',
  ANTHROPIC_API_KEY: 'sandbox-placeholder',
  AI_MODEL_DEFAULT: 'sandbox-placeholder',
  AI_MODEL_ESCALATION: 'sandbox-placeholder',
  EMBEDDINGS_PROVIDER: 'sandbox-placeholder',
  EMBEDDINGS_API_KEY: 'sandbox-placeholder',
  RAZORPAY_KEY_ID: 'sandbox-placeholder',
  RAZORPAY_KEY_SECRET: 'sandbox-placeholder',
  RAZORPAY_WEBHOOK_SECRET: 'sandbox-placeholder',
  STRIPE_SECRET_KEY: 'sandbox-placeholder',
  STRIPE_WEBHOOK_SECRET: 'sandbox-placeholder',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: String(SANDBOX_PORTS.smtp),
  SMTP_USER: '',
  SMTP_PASS: '',
  SMTP_FROM: 'Setubandh Sandbox <sandbox@setubandh.local>',
  LEGAL_ENTITY: 'Setubandh AI (sandbox)',
  LEGAL_EMAIL: 'privacy@setubandh.local',
  LEGAL_GRIEVANCE_OFFICER: 'Sandbox Grievance Officer, privacy@setubandh.local',
  SENTRY_DSN: '',
  // For the compose file's interpolation (S3 keys, bucket, CORS origin).
  COMPOSE_PROJECT_NAME: 'setubandh-sandbox',
};

/** A real P-256 VAPID pair (base64url): the uncompressed public point and the private scalar. */
function vapidKeys() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x, 'base64url'),
    Buffer.from(jwk.y, 'base64url'),
  ]);
  return { publicKey: point.toString('base64url'), privateKey: jwk.d };
}

/** Browser push (M1-29): a pair made once per sandbox and kept in its state folder. */
export function sandboxVapid(stateDir) {
  const file = join(stateDir, 'vapid.json');
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const keys = vapidKeys();
  writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  return keys;
}
