import { Controller, Delete, Get, HttpCode, Post, Req } from '@nestjs/common';
import {
  channelParamsSchema,
  embeddedSignupRequestSchema,
  facebookConnectRequestSchema,
  facebookPagesRequestSchema,
  type FacebookConfigResponse,
  type FacebookConnectRequest,
  type FacebookConnectResponse,
  type FacebookPagesRequest,
  type FacebookPagesResponse,
  type ChannelHealthResponse,
  type ChannelListResponse,
  type ChannelParams,
  type ChannelResponse,
  type EmbeddedSignupRequest,
  type WhatsappConfigResponse,
} from '@setubandh/shared';
import type { FastifyRequest } from 'fastify';
import { RequirePermission } from '../../core/access';
import { ZodBody, ZodParams } from '../../core/validation';
import { CurrentUser, RequireVerifiedEmail, type AuthUser } from '../auth';
import { CurrentWorkspace, type WorkspaceContext } from '../tenancy';
import { ChannelsService } from './channels.service';
import { FacebookConnectService } from './facebook-connect.service';

/** Channels of the current workspace (M1-16, M1-24); health and Disconnect (M1-26). */
@Controller('channels')
export class ChannelsController {
  constructor(
    private readonly channels: ChannelsService,
    private readonly facebook: FacebookConnectService,
  ) {}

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

  /** Public Meta ids for Facebook Login for Business (Pages and Instagram). */
  @Get('facebook/config')
  @RequirePermission('channels.manage')
  facebookConfig(): FacebookConfigResponse {
    return this.facebook.config();
  }

  /** Step one: exchange the login code and list the Pages. Tokens never leave the server. */
  @Post('facebook/pages')
  @HttpCode(200)
  @RequirePermission('channels.manage')
  @RequireVerifiedEmail()
  facebookPages(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodBody(facebookPagesRequestSchema) body: FacebookPagesRequest,
  ): Promise<FacebookPagesResponse> {
    return this.facebook.listPages(ws.tenantId, user.id, body.code);
  }

  /** Step two: subscribe the chosen Pages, then store their channels (all or nothing). */
  @Post('facebook/connect')
  @HttpCode(201)
  @RequirePermission('channels.manage')
  @RequireVerifiedEmail()
  async facebookConnect(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodBody(facebookConnectRequestSchema) body: FacebookConnectRequest,
    @Req() request: FastifyRequest,
  ): Promise<FacebookConnectResponse> {
    return { channels: await this.facebook.connect(ws.tenantId, user.id, body, request.ip) };
  }

  /** Any member, like the list: the health fields of one channel (FR-CH-04). */
  @Get(':id/health')
  @RequirePermission()
  health(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(channelParamsSchema) params: ChannelParams,
  ): Promise<ChannelHealthResponse> {
    return this.channels.health(ws.tenantId, user.id, params.id);
  }

  /** Disconnect (FR-CH-05): routes go, Meta is unsubscribed, history stays read-only. */
  @Delete(':id')
  @HttpCode(200)
  @RequirePermission('channels.manage')
  disconnect(
    @CurrentWorkspace() ws: WorkspaceContext,
    @CurrentUser() user: AuthUser,
    @ZodParams(channelParamsSchema) params: ChannelParams,
    @Req() request: FastifyRequest,
  ): Promise<ChannelResponse> {
    return this.channels.disconnect(ws.tenantId, user.id, params.id, request.ip);
  }
}
