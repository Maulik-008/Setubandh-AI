import { Module } from '@nestjs/common';
import { ENV, type AppEnv } from '../../core/env';
import {
  DataDeletionCallbackController,
  DataDeletionStatusController,
} from './data-deletion.controller';
import { DataDeletionRepository } from './data-deletion.repository';
import { DataDeletionService } from './data-deletion.service';
import { BullMetaEventQueue, META_EVENT_QUEUE } from './meta-event.queue';
import { BullDataDeletionQueue, DATA_DELETION_QUEUE } from './platform-job.queue';
import { WebhooksController } from './webhooks.controller';
import { WebhooksRepository } from './webhooks.repository';
import { WebhooksService } from './webhooks.service';
import './webhooks.openapi';

/**
 * Meta webhook ingress (M1-15; requirements §10.4): verify, store, enqueue, answer 200. Also
 * Meta's data deletion callback and its public status (M1-32).
 */
@Module({
  controllers: [WebhooksController, DataDeletionCallbackController, DataDeletionStatusController],
  providers: [
    WebhooksService,
    WebhooksRepository,
    {
      provide: META_EVENT_QUEUE,
      inject: [ENV],
      useFactory: (env: AppEnv) => new BullMetaEventQueue(env.REDIS_URL),
    },
    DataDeletionService,
    DataDeletionRepository,
    {
      provide: DATA_DELETION_QUEUE,
      inject: [ENV],
      useFactory: (env: AppEnv) => new BullDataDeletionQueue(env.REDIS_URL),
    },
  ],
})
export class WebhooksModule {}
