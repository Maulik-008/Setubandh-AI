// Public entry of the platform jobs module.
export { PlatformModule } from './platform.module';
export { ChannelHealthService, type ChannelCheckOutcome } from './channel-health.service';
export {
  AUDIT_PARTITIONS_JOB,
  AUDIT_PARTITIONS_SCHEDULE,
  MEDIA_SWEEP_JOB,
  MEDIA_SWEEP_SCHEDULE,
  PLATFORM_QUEUE,
  PlatformProcessor,
} from './platform.processor';
