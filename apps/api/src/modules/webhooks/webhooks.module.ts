import { Module } from '@nestjs/common';
import { ENV, type AppEnv } from '../../core/env';
import { BullMetaEventQueue, META_EVENT_QUEUE } from './meta-event.queue';
import { WebhooksController } from './webhooks.controller';
import { WebhooksRepository } from './webhooks.repository';
import { WebhooksService } from './webhooks.service';
import './webhooks.openapi';

/** Meta webhook ingress (M1-15; requirements §10.4): verify, store, enqueue, answer 200. */
@Module({
  controllers: [WebhooksController],
  providers: [
    WebhooksService,
    WebhooksRepository,
    {
      provide: META_EVENT_QUEUE,
      inject: [ENV],
      useFactory: (env: AppEnv) => new BullMetaEventQueue(env.REDIS_URL),
    },
  ],
})
export class WebhooksModule {}
