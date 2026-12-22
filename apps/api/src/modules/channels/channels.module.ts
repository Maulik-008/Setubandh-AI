import { Module } from '@nestjs/common';
import { GraphClient } from '@setubandh/channels';
import { ENV, type AppEnv } from '../../core/env';
import { AuditModule } from '../audit';
import { BillingModule } from '../billing';
import { ChannelsController } from './channels.controller';
import { ChannelsRepository } from './channels.repository';
import { ChannelsService, GRAPH_CLIENT } from './channels.service';
import { FacebookConnectService } from './facebook-connect.service';
import './channels.openapi';

/** Connected channels (M1-16, M1-24; requirements §10.2, §10.3, FR-CH-01 to FR-CH-03). */
@Module({
  imports: [AuditModule, BillingModule],
  controllers: [ChannelsController],
  providers: [
    ChannelsService,
    FacebookConnectService,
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
