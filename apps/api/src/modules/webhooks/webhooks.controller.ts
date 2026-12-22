import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
  type RawBodyRequest,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../../core/access';
import { WebhooksService } from './webhooks.service';

/**
 * Meta webhooks, outside `/v1` (M1-15). In production `hooks.yourdomain.com` forwards only
 * `/webhooks/*` here; the API host serves the same path for local tunnels. Not rate-limited per
 * IP (Meta sends from many addresses at volume): the signature check is the gate.
 */
@Controller('webhooks/meta')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  /** Plain text on success only: a refusal keeps the standard JSON error shape. */
  @Get()
  @Public()
  verify(
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): string {
    const challenge = this.webhooks.verifySubscription(query);
    void reply.type('text/plain; charset=utf-8');
    return challenge;
  }

  /**
   * The body is validated after the signature check, by the routing schema in packages/shared
   * (rule 2); a delivery that does not match it is still stored, unrouted, so nothing is lost.
   */
  @Post()
  @Public()
  @HttpCode(200)
  async receive(
    @Req() request: RawBodyRequest<FastifyRequest>,
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Body() body: unknown,
  ): Promise<void> {
    await this.webhooks.receive(request.rawBody, signature, body);
  }
}
