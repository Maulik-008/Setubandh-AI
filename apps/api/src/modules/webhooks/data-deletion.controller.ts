import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import type { DataDeletionStatusResponse } from '@setubandh/shared';
import { Public } from '../../core/access';
import { AuthRateLimitGuard } from '../auth';
import { DataDeletionService } from './data-deletion.service';

/**
 * Meta calls this with a form-encoded `signed_request` when a person removes the app or asks for
 * their data to be deleted (M1-32). Unversioned, next to the webhook, so the hooks host serves it.
 */
@Controller('webhooks/meta/data-deletion')
export class DataDeletionCallbackController {
  constructor(private readonly deletion: DataDeletionService) {}

  @Post()
  @Public()
  @HttpCode(200)
  receive(@Body() body: unknown): Promise<{ url: string; confirmation_code: string }> {
    return this.deletion.receive(body);
  }
}

/** The public status page reads a request by its confirmation code (M1-32). */
@Controller('data-deletion')
@UseGuards(AuthRateLimitGuard)
export class DataDeletionStatusController {
  constructor(private readonly deletion: DataDeletionService) {}

  @Get(':code')
  @Public()
  status(@Param('code') code: string): Promise<DataDeletionStatusResponse> {
    return this.deletion.status(code);
  }
}
