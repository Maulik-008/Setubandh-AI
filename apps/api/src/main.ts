import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { loadEnvOrExit } from '@setubandh/env';
import { AppModule } from './app.module';
import { APP_OPTIONS, configureApp, createFastifyAdapter } from './app.setup';
import { startMetricsServer } from './core/metrics';
import { flushSentry, initSentry } from './core/sentry';

/** API entry point. Config is validated before anything else (M1-02). */
async function bootstrap(): Promise<void> {
  const env = loadEnvOrExit();
  initSentry(env);
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, createFastifyAdapter(), {
    ...APP_OPTIONS,
    bufferLogs: true,
  });
  const metrics = await configureApp(app, env);
  const port = Number(new URL(env.API_URL).port || 3000);
  await app.listen({ port, host: '0.0.0.0' });
  process.stdout.write(`api listening on ${env.API_URL}\n`);
  // Metrics stay off the public port (M1-34): a separate server on the internal network.
  const metricsServer = env.METRICS_PORT
    ? await startMetricsServer(metrics.registry, env.METRICS_PORT)
    : undefined;
  closeOnSignal({
    close: async () => {
      metricsServer?.close();
      await app.close();
      await flushSentry();
    },
  });
}

/** Stop accepting requests, close Nest (shutdown hooks), then exit 0; force-exit after 25 s. */
function closeOnSignal(app: { close: () => Promise<void> }): void {
  const shutdown = (signal: NodeJS.Signals) => {
    process.stdout.write(`api stopping (${signal})\n`);
    setTimeout(() => process.exit(1), 25_000).unref();
    void app.close().then(() => process.exit(0));
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

void bootstrap();
