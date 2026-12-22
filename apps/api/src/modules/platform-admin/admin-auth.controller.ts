import { Controller, Get, HttpCode, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import {
  adminLoginRequestSchema,
  type AdminLoginRequest,
  type AdminProfile,
  type AdminSessionResponse,
} from '@setubandh/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AdminPermission, Public } from '../../core/access';
import { ENV, type AppEnv } from '../../core/env';
import { ZodBody } from '../../core/validation';
import { AuthRateLimitGuard, SessionRefresh } from '../auth';
import { adminProfile, AdminAuthService, type IssuedAdminSession } from './admin-auth.service';
import { CurrentAdmin, type CurrentAdminContext } from './admin.guard';

export const ADMIN_REFRESH_COOKIE = 'sb_admin_refresh';
const COOKIE_PATH = '/admin/auth';

/** The admin realm's sign-in (M1-30). Its own cookie, path and strict same-site rule. */
@Controller('admin/auth')
export class AdminAuthController {
  constructor(
    private readonly auth: AdminAuthService,
    @Inject(ENV) private readonly env: AppEnv,
  ) {}

  private withCookie(reply: FastifyReply, issued: IssuedAdminSession): AdminSessionResponse {
    void reply.setCookie(ADMIN_REFRESH_COOKIE, issued.refreshToken, {
      httpOnly: true,
      secure: this.env.NODE_ENV !== 'development',
      sameSite: 'strict',
      path: COOKIE_PATH,
      expires: issued.expiresAt,
    });
    return issued.session;
  }

  @Public()
  @AdminPermission()
  @UseGuards(AuthRateLimitGuard)
  @Post('login')
  @HttpCode(200)
  async login(
    @ZodBody(adminLoginRequestSchema) body: AdminLoginRequest,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AdminSessionResponse> {
    const issued = await this.auth.login(body, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return this.withCookie(reply, issued);
  }

  @Public()
  @AdminPermission()
  @UseGuards(AuthRateLimitGuard)
  @SessionRefresh()
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AdminSessionResponse> {
    return this.withCookie(reply, await this.auth.refresh(req.cookies[ADMIN_REFRESH_COOKIE]));
  }

  @Public()
  @AdminPermission()
  @Post('logout')
  @HttpCode(204)
  async logout(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    await this.auth.logout(req.cookies[ADMIN_REFRESH_COOKIE]);
    void reply.clearCookie(ADMIN_REFRESH_COOKIE, { path: COOKIE_PATH });
  }
}

/** Who is signed in (any admin role). */
@Controller('admin/me')
export class AdminMeController {
  @AdminPermission()
  @Get()
  me(@CurrentAdmin() admin: CurrentAdminContext): AdminProfile {
    return adminProfile(admin);
  }
}
