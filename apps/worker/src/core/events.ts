import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { APP_EVENTS_CHANNEL, appEventSchema, type AppEvent } from '@setubandh/shared';
import { Redis } from 'ioredis';
import { ENV, type AppEnv } from './env';

/**
 * Publishes domain events on the Valkey channel `app-events` after their change commits (M1-18).
 * Best effort: a failed publish is logged and never undoes the change; realtime clients refetch
 * on reconnect (M1-19). Events carry ids only (rule 7).
 */
@Injectable()
export class AppEvents implements OnApplicationShutdown {
  private readonly logger = new Logger(AppEvents.name);
  private client: Redis | undefined;

  constructor(@Inject(ENV) private readonly env: AppEnv) {}

  private get redis(): Redis {
    if (!this.client) {
      this.client = new Redis(this.env.REDIS_URL, {
        connectionName: 'setubandh-worker-events',
        // Queue commands while connecting, but give up quickly when Valkey is down.
        maxRetriesPerRequest: 1,
      });
      this.client.on('error', (error: Error) =>
        this.logger.warn({ err: error.message }, 'Events connection error'),
      );
    }
    return this.client;
  }

  async publish(event: AppEvent): Promise<void> {
    const data = appEventSchema.parse(event);
    try {
      await this.redis.publish(APP_EVENTS_CHANNEL, JSON.stringify(data));
    } catch (error) {
      this.logger.warn(
        { type: data.type, tenantId: data.tenantId, err: (error as Error).message },
        'Could not publish an app event',
      );
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client?.quit().catch(() => undefined);
  }
}

@Global()
@Module({ providers: [AppEvents], exports: [AppEvents] })
export class EventsModule {}
