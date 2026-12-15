import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { META_QUEUE } from '@setubandh/shared';
import { MetaEventProcessor } from './meta-event.processor';

/** Worker side of Meta webhooks (M1-15): processes `meta.event` jobs from the ingress. */
@Module({
  imports: [BullModule.registerQueue({ name: META_QUEUE })],
  providers: [MetaEventProcessor],
})
export class WebhooksModule {}
