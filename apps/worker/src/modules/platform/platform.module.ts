import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { createSecretBox, GraphClient } from '@setubandh/channels';
import {
  EMAIL_QUEUE,
  MEDIA_QUEUE,
  META_QUEUE,
  NOTIFICATIONS_QUEUE,
  OUTBOUND_QUEUE,
} from '@setubandh/shared';
import { ENV, type AppEnv } from '../../core/env';
import { MetricsModule } from '../metrics';
import { ChannelHealthService } from './channel-health.service';
import { DataDeletionService } from './data-deletion.service';
import { RecoveryService } from './recovery.service';
import { RetentionService } from './retention.service';
import { NotificationsProcessor } from './notifications.processor';
import { WorkerNotificationsService } from './notifications.service';
import { PlatformProcessor } from './platform.processor';
import { PushService } from './push.service';
import { TenantStatusService } from './tenant-status.service';
import { PLATFORM_QUEUE } from './queue';
import { GRAPH_CLIENT, SECRET_BOX } from './tokens';

@Module({
  imports: [
    MetricsModule,
    BullModule.registerQueue({ name: PLATFORM_QUEUE }),
    BullModule.registerQueue({ name: MEDIA_QUEUE }),
    BullModule.registerQueue({ name: META_QUEUE }),
    BullModule.registerQueue({ name: OUTBOUND_QUEUE }),
    BullModule.registerQueue({ name: EMAIL_QUEUE }),
    BullModule.registerQueue({ name: NOTIFICATIONS_QUEUE }),
  ],
  providers: [
    PlatformProcessor,
    ChannelHealthService,
    DataDeletionService,
    RetentionService,
    RecoveryService,
    NotificationsProcessor,
    WorkerNotificationsService,
    PushService,
    TenantStatusService,
    {
      provide: GRAPH_CLIENT,
      inject: [ENV],
      useFactory: (env: AppEnv) =>
        new GraphClient({ baseUrl: env.META_GRAPH_BASE_URL, version: env.META_GRAPH_VERSION }),
    },
    {
      provide: SECRET_BOX,
      inject: [ENV],
      useFactory: (env: AppEnv) => createSecretBox(env.ENCRYPTION_KEY),
    },
  ],
  // Channel health (M1-26): the outbound worker flags a channel when a send fails for a token.
  // Admin lite (M1-30): the outbound worker refuses to send for a suspended workspace.
  exports: [ChannelHealthService, WorkerNotificationsService, TenantStatusService],
})
export class PlatformModule {}
