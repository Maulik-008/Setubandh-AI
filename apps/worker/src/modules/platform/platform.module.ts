import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { createSecretBox, GraphClient } from '@setubandh/channels';
import { EMAIL_QUEUE, MEDIA_QUEUE } from '@setubandh/shared';
import { ENV, type AppEnv } from '../../core/env';
import { MetricsModule } from '../metrics';
import { ChannelHealthService } from './channel-health.service';
import { PlatformProcessor } from './platform.processor';
import { PLATFORM_QUEUE } from './queue';
import { GRAPH_CLIENT, SECRET_BOX } from './tokens';

@Module({
  imports: [
    MetricsModule,
    BullModule.registerQueue({ name: PLATFORM_QUEUE }),
    BullModule.registerQueue({ name: MEDIA_QUEUE }),
    BullModule.registerQueue({ name: EMAIL_QUEUE }),
  ],
  providers: [
    PlatformProcessor,
    ChannelHealthService,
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
  exports: [ChannelHealthService],
})
export class PlatformModule {}
