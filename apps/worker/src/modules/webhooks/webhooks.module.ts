import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { CHANNELS_QUEUE, MEDIA_QUEUE, META_QUEUE } from '@setubandh/shared';
import { InboxModule } from '../inbox';
import { MetaEventProcessor } from './meta-event.processor';

/** Worker side of Meta webhooks (M1-15, M1-18): turns `meta.event` jobs into inbox rows. */
@Module({
  imports: [
    BullModule.registerQueue({ name: META_QUEUE }),
    BullModule.registerQueue({ name: MEDIA_QUEUE }),
    BullModule.registerQueue({ name: CHANNELS_QUEUE }),
    InboxModule,
  ],
  providers: [MetaEventProcessor],
})
export class WebhooksModule {}
