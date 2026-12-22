import { Injectable } from '@nestjs/common';
import { HOME_WAITING_MAX, type ChannelType, type HomeSummary } from '@setubandh/shared';
import { InboxAccessService, type InboxViewer } from '../inbox';
import { MembershipService } from '../tenancy';
import { UsersService } from '../users';
import { HomeRepository } from './home.repository';

/**
 * Home (M1-28, plan §4.3). The four numbers come from the worker's 5-minute rollup and are the
 * same for every member (counts only); the waiting list follows the viewer's visibility; the
 * setup checklist is for members who can do the setup (`channels.manage`).
 */
@Injectable()
export class HomeService {
  constructor(
    private readonly repo: HomeRepository,
    private readonly inbox: InboxAccessService,
    private readonly membership: MembershipService,
    private readonly users: UsersService,
  ) {}

  async summary(viewer: InboxViewer): Promise<HomeSummary> {
    const [metrics, waiting, checklist] = await Promise.all([
      this.repo.metrics(viewer.tenantId, viewer.userId),
      this.inbox.waiting(viewer, HOME_WAITING_MAX),
      viewer.permissions.includes('channels.manage')
        ? this.checklist(viewer)
        : Promise.resolve(null),
    ]);
    return {
      metrics: metrics
        ? {
            openCount: metrics.openCount,
            unassignedCount: metrics.unassignedCount,
            newToday: metrics.newToday,
            medianFirstReplySeconds: metrics.medianFirstReplySeconds,
            firstReplySample: metrics.firstReplySample,
            computedAt: metrics.computedAt.toISOString(),
          }
        : null,
      waiting: {
        total: waiting.total,
        items: waiting.items.map((w) => ({
          conversationId: w.conversationId,
          contactName: w.contactName,
          channelType: w.channelType as ChannelType,
          preview: w.preview,
          waitingSince: w.waitingSince.toISOString(),
          windowExpiresAt: w.windowExpiresAt?.toISOString() ?? null,
        })),
      },
      checklist,
    };
  }

  /** Read from the database: the access token's email claim lags until the next refresh. */
  private async checklist(viewer: InboxViewer) {
    const [me, types, teammateInvited, firstReplySent] = await Promise.all([
      this.users.getMe(viewer.userId),
      this.repo.activeChannelTypes(viewer.tenantId, viewer.userId),
      this.membership.teamStarted(viewer.tenantId),
      this.repo.agentHasReplied(viewer.tenantId, viewer.userId),
    ]);
    return {
      emailVerified: me.emailVerified,
      whatsappConnected: types.has('whatsapp'),
      metaConnected: types.has('messenger') || types.has('instagram'),
      teammateInvited,
      firstReplySent,
    };
  }
}
