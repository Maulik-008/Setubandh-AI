import { Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import {
  embeddedSignupRequestSchema,
  type ChannelListResponse,
  type ChannelResponse,
  type EmbeddedSignupRequest,
  type WhatsappConfigResponse,
} from '@setubandh/shared';
import type { FastifyRequest } from 'fastify';
import { RequirePermission } from '../../core/access';
import { ZodBody } from '../../core/validation';
import { CurrentUser, RequireVerifiedEmail, type AuthUser } from '../auth';
import { CurrentWorkspace, type WorkspaceContext } from '../tenancy';
import { ChannelsService } from './channels.service';

/** Channels of the current workspace (M1-16). Disconnect and health come with M1-26. */
@Controller('channels')
export class ChannelsController {
  constructor(private readonly channels: ChannelsService) {}

  /** Any member: the sidebar and Settings › Channels list them. */
  @Get()
  @RequirePermission()
  async list(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
  ): Promise<ChannelListResponse> {
    return { channels: await this.channels.list(ws.tenantId, user.id) };
  }

  /** Public Meta ids for the Embedded Signup popup, so one web build works everywhere. */
  @Get('whatsapp/config')
  @RequirePermission('channels.manage')
  whatsappConfig(): WhatsappConfigResponse {
    return this.channels.whatsappConfig();
  }

  /** Finish Embedded Signup: all Meta steps first, then store the channel (all or nothing). */
  @Post('whatsapp/embedded-signup')
  @HttpCode(201)
  @RequirePermission('channels.manage')
  @RequireVerifiedEmail()
  connectWhatsapp(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodBody(embeddedSignupRequestSchema) body: EmbeddedSignupRequest,
    @Req() request: FastifyRequest,
  ): Promise<ChannelResponse> {
    return this.channels.connectWhatsapp(ws.tenantId, user.id, body, request.ip);
  }
}
