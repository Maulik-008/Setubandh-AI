import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { createSecretBox, GraphClient } from '@setubandh/channels';
import { OUTBOUND_QUEUE } from '@setubandh/shared';
import { ENV, type AppEnv } from '../../core/env';
import { PlatformModule } from '../platform';
import { MessageSendProcessor } from './outbound.processor';
import { GRAPH_CLIENT, SECRET_BOX } from './tokens';

/** Sends the team's replies through the channel (M1-21). */
@Module({
  imports: [BullModule.registerQueue({ name: OUTBOUND_QUEUE }), PlatformModule],
  providers: [
    MessageSendProcessor,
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
export class OutboundModule {}
