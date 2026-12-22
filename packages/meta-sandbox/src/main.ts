import { resolve } from 'node:path';
import { startMetaSandbox } from './server';

// `pnpm sandbox` starts this with the same META_* values it gives the app. Run alone with:
//   META_APP_ID=… META_APP_SECRET=… HOOKS_URL=http://127.0.0.1:3000 pnpm --filter @setubandh/meta-sandbox start

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    process.stderr.write(`Cannot start the Meta sandbox: ${name} is not set.\n`);
    process.exit(1);
  }
  return value;
}

const port = Number(process.env.SANDBOX_META_PORT ?? 4100);
const sandbox = await startMetaSandbox({
  port,
  appId: required('META_APP_ID'),
  appSecret: required('META_APP_SECRET'),
  hooksUrl: required('HOOKS_URL'),
  stateDir: resolve(process.env.SANDBOX_STATE_DIR ?? '.sandbox/meta'),
  publicUrl: process.env.SANDBOX_META_URL,
  facebookConfigId: process.env.META_FBL_CONFIG_ID,
});

process.stdout.write(`Meta sandbox: simulator ${sandbox.url}/  ·  Graph ${sandbox.url}/v24.0/\n`);

const stop = () => void sandbox.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
