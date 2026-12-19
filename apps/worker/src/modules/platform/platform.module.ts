import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { MEDIA_QUEUE } from '@setubandh/shared';
import { PLATFORM_QUEUE, PlatformProcessor } from './platform.processor';

@Module({
  imports: [
    BullModule.registerQueue({ name: PLATFORM_QUEUE }),
    BullModule.registerQueue({ name: MEDIA_QUEUE }),
  ],
  providers: [PlatformProcessor],
})
export class PlatformModule {}
