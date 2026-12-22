import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { createSecretBox, GraphClient } from '@setubandh/channels';
import { CHANNELS_QUEUE } from '@setubandh/shared';
import { ENV, type AppEnv } from '../../core/env';
import { TemplatesSyncProcessor } from './templates-sync.processor';
import { GRAPH_CLIENT, SECRET_BOX } from './tokens';

/** Channel upkeep jobs (M1-22 template sync). */
@Module({
  imports: [BullModule.registerQueue({ name: CHANNELS_QUEUE })],
  providers: [
    TemplatesSyncProcessor,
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
})
export class ChannelsModule {}
