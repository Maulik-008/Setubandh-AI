import { Module } from '@nestjs/common';
import { HomeMetricsService } from './home-metrics.service';

/** Rollups read by the API (M1-28 Home). Queued by the platform module's fan-out. */
@Module({ providers: [HomeMetricsService], exports: [HomeMetricsService] })
export class MetricsModule {}
