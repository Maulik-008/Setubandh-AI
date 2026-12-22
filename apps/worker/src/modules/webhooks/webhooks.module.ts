import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { createSecretBox, GraphClient } from '@setubandh/channels';
import { CHANNELS_QUEUE, MEDIA_QUEUE, META_QUEUE, NOTIFICATIONS_QUEUE } from '@setubandh/shared';
import { ENV, type AppEnv } from '../../core/env';
import { InboxModule } from '../inbox';
import { MessagingProfiles } from './messaging-profiles';
import { MetaEventProcessor } from './meta-event.processor';
import { GRAPH_CLIENT, SECRET_BOX } from './tokens';

/** Worker side of Meta webhooks (M1-15, M1-18, M1-25): turns `meta.event` jobs into inbox rows. */
@Module({
  imports: [
    BullModule.registerQueue({ name: META_QUEUE }),
    BullModule.registerQueue({ name: MEDIA_QUEUE }),
    BullModule.registerQueue({ name: CHANNELS_QUEUE }),
    BullModule.registerQueue({ name: NOTIFICATIONS_QUEUE }),
    InboxModule,
  ],
  providers: [
    MetaEventProcessor,
    MessagingProfiles,
    {
      provide: GRAPH_CLIENT,
      inject: [ENV],
      // Profile lookups only: a short timeout, so a slow Graph never holds up the inbox.
      useFactory: (env: AppEnv) =>
        new GraphClient({
          baseUrl: env.META_GRAPH_BASE_URL,
          version: env.META_GRAPH_VERSION,
          timeoutMs: 5_000,
        }),
    },
    {
      provide: SECRET_BOX,
      inject: [ENV],
      useFactory: (env: AppEnv) => createSecretBox(env.ENCRYPTION_KEY),
    },
  ],
})
export class WebhooksModule {}
