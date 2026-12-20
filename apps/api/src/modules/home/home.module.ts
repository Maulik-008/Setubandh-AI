import { Module } from '@nestjs/common';
import { InboxModule } from '../inbox';
import { TenancyModule } from '../tenancy';
import { UsersModule } from '../users';
import { HomeController } from './home.controller';
import './home.openapi';
import { HomeRepository } from './home.repository';
import { HomeService } from './home.service';

/** Home (M1-28): `GET /v1/home/summary`. The rollup is written by the worker's `metrics.home`. */
@Module({
  imports: [InboxModule, TenancyModule, UsersModule],
  controllers: [HomeController],
  providers: [HomeRepository, HomeService],
})
export class HomeModule {}
