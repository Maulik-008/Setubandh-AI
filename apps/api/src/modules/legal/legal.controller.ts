import { Controller, Get, Inject } from '@nestjs/common';
import { LEGAL_VERSION, type LegalInfoResponse } from '@setubandh/shared';
import { Public } from '../../core/access';
import { ENV, type AppEnv } from '../../core/env';

/** The operator's details for the public legal pages (M1-32). Config only; no data. */
@Public()
@Controller('legal')
export class LegalController {
  constructor(@Inject(ENV) private readonly env: AppEnv) {}

  @Get()
  info(): LegalInfoResponse {
    return {
      version: LEGAL_VERSION,
      entity: this.env.LEGAL_ENTITY,
      email: this.env.LEGAL_EMAIL,
      grievanceOfficer: this.env.LEGAL_GRIEVANCE_OFFICER,
    };
  }
}
