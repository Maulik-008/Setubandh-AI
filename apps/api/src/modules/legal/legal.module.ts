import { Module } from '@nestjs/common';
import { LegalController } from './legal.controller';
import './legal.openapi';

/** Legal pages (M1-32): `GET /v1/legal`. */
@Module({ controllers: [LegalController] })
export class LegalModule {}
