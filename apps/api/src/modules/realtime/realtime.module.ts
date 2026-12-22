import { Module } from '@nestjs/common';
import { AuthModule } from '../auth';
import { InboxModule } from '../inbox';
import { TenancyModule } from '../tenancy';
import { RealtimeGateway } from './realtime.gateway';

/** Socket.IO gateway `/rt` (M1-19; requirements §12.4). */
@Module({
  imports: [AuthModule, TenancyModule, InboxModule],
  providers: [RealtimeGateway],
  exports: [RealtimeGateway],
})
export class RealtimeModule {}
