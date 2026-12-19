import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { APP_EVENTS_CHANNEL, type AppEvent } from '@setubandh/shared';
import { Redis } from 'ioredis';
import { ENV, type AppEnv } from './env';

/** Shared Valkey client for counters, locks and caches. Keys are prefixed (requirements §5.2). */
export const VALKEY = Symbol('VALKEY');

/**
 * Publishes domain events on the Valkey channel `app-events`, which the realtime gateway of every
 * API instance relays to browsers (M1-19). Best effort: a lost event only delays a refresh, so a
 * Valkey error is logged and never fails the request. Events carry ids only (rule 7).
 */
@Injectable()
export class AppEventsPublisher {
  private readonly logger = new Logger(AppEventsPublisher.name);

  constructor(@Inject(VALKEY) private readonly valkey: Redis) {}

  async publish(event: AppEvent): Promise<void> {
    try {
      await this.valkey.publish(APP_EVENTS_CHANNEL, JSON.stringify(event));
    } catch (error) {
      this.logger.warn(
        { type: event.type, tenantId: event.tenantId, err: (error as Error).message },
        'Could not publish an app event',
      );
    }
  }
}

@Global()
@Module({
  providers: [
    {
      provide: VALKEY,
      inject: [ENV],
      useFactory: (env: AppEnv) =>
        new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, connectionName: 'setubandh-api' }),
    },
    AppEventsPublisher,
  ],
  exports: [VALKEY, AppEventsPublisher],
})
export class ValkeyModule implements OnApplicationShutdown {
  constructor(@Inject(VALKEY) private readonly valkey: Redis) {}

  onApplicationShutdown(): void {
    this.valkey.disconnect();
  }
}
