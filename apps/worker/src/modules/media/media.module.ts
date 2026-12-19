import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { createSecretBox, GraphClient } from '@setubandh/channels';
import { MEDIA_QUEUE } from '@setubandh/shared';
import { ENV, type AppEnv } from '../../core/env';
import { MediaDownloadProcessor } from './media.processor';
import { GRAPH_CLIENT, SECRET_BOX } from './tokens';

/** Copies inbound media into object storage (M1-18). */
@Module({
  imports: [BullModule.registerQueue({ name: MEDIA_QUEUE })],
  providers: [
    MediaDownloadProcessor,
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
export class MediaModule {}
