import { Controller, Get, Module, Post } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createTestApp, testEnv, type CreateTestAppOptions } from '@setubandh/testing';
import { AppError, z } from '@setubandh/shared';
import { AppModule } from '../../src/app.module';
import { APP_OPTIONS, configureApp, createFastifyAdapter } from '../../src/app.setup';
import { ENV } from '../../src/core/env';
import type { ApiMetrics } from '../../src/core/metrics';
import { ZodBody } from '../../src/core/validation';
import { UserScoped } from '../../src/core/access';
import { Public, RequireVerifiedEmail } from '../../src/modules/auth';

export const echoSchema = z.object({
  name: z.string().min(1),
  email: z.email(),
});

/** Test-only routes that exercise the global error filter and validation pipe. */
@Controller('test')
export class ProbeController {
  @Public()
  @Get('app-error')
  appError(): never {
    throw new AppError('FORBIDDEN', { details: { permission: 'members.invite' } });
  }

  @Public()
  @Get('crash')
  crash(): never {
    throw new Error('secret internal detail: db password is hunter2');
  }

  /** Shaped like drizzle-orm's DrizzleQueryError, whose message carries the query parameters. */
  @Public()
  @Get('query-crash')
  queryCrash(): never {
    const error = new Error(
      'Failed query: insert into "webhook_events" values ($1)\nparams: {"text":"Private Customer Message"}',
    );
    throw Object.assign(error, {
      name: 'DrizzleQueryError',
      query: 'insert into "webhook_events" values ($1)',
      params: ['{"text":"Private Customer Message"}'],
    });
  }

  /** Stands in for "connect a channel" (M1-16) in the EMAIL_NOT_VERIFIED acceptance test. */
  @Get('verified-only')
  @UserScoped()
  @RequireVerifiedEmail()
  verifiedOnly() {
    return { ok: true };
  }

  @Public()
  @Post('echo')
  echo(@ZodBody(echoSchema) body: z.infer<typeof echoSchema>) {
    return body;
  }
}

@Module({ controllers: [ProbeController] })
class ProbeModule {}

const metricsByApp = new WeakMap<NestFastifyApplication, ApiMetrics>();

/** The metrics registry configureApp made for an app booted by bootApi (M1-34). */
export function metricsOf(app: NestFastifyApplication): ApiMetrics {
  const metrics = metricsByApp.get(app);
  if (!metrics) throw new Error('App was not booted with bootApi');
  return metrics;
}

/** Boot the real API (same adapter and setup as main.ts) plus probe routes, with a test env. */
export async function bootApi(
  envOverrides: Record<string, string> = {},
  override?: CreateTestAppOptions['override'],
): Promise<NestFastifyApplication> {
  const env = { ...testEnv(), NODE_ENV: 'test', ...envOverrides };
  return createTestApp(
    { imports: [AppModule, ProbeModule] },
    {
      adapter: createFastifyAdapter(),
      rawBody: APP_OPTIONS.rawBody,
      override: (builder) => {
        const b = builder.overrideProvider(ENV).useValue(env);
        return override ? override(b) : b;
      },
      configure: async (app) => {
        metricsByApp.set(app, await configureApp(app, env as never));
      },
    },
  );
}
