import { Module } from '@nestjs/common';
import { GraphClient } from '@setubandh/channels';
import { ENV, type AppEnv } from '../../core/env';
import { AuditModule } from '../audit';
import { ChannelsController } from './channels.controller';
import { ChannelsRepository } from './channels.repository';
import { ChannelsService, GRAPH_CLIENT } from './channels.service';
import './channels.openapi';

/** Connected channels (M1-16; requirements §10.2, FR-CH-01). */
@Module({
  imports: [AuditModule],
  controllers: [ChannelsController],
  providers: [
    ChannelsService,
    ChannelsRepository,
    {
      provide: GRAPH_CLIENT,
      inject: [ENV],
      useFactory: (env: AppEnv) =>
        new GraphClient({ baseUrl: env.META_GRAPH_BASE_URL, version: env.META_GRAPH_VERSION }),
    },
  ],
  exports: [ChannelsService],
})
export class ChannelsModule {}
