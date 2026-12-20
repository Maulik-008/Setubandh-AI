import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu, type DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import { useToast } from '@astryxdesign/core/Toast';
import type { AvailabilityStatus, ConversationListItem } from '@setubandh/shared';
import { LineIcon } from '@setubandh/ui';
import {
  Check,
  CircleCheck,
  RotateCcw,
  UserRound,
  UserRoundMinus,
  UserRoundPlus,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../../../api/client';
import { useOwnership } from '../../../../api/inbox';
import { useMembers } from '../../../../api/settings';
import { useCan, useWorkspace } from '../../../../workspace/WorkspaceProvider';

const DOT: Record<AvailabilityStatus, StatusDotVariant> = {
  online: 'success',
  away: 'warning',
  offline: 'neutral',
};

/** Roles that work in the inbox (Manager and Viewer arrive in M3 with no inbox rights yet). */
const INBOX_ROLES = new Set(['owner', 'admin', 'agent']);

/**
 * Who owns the conversation and its status (M1-23; plan §3, §4.4). Owners and Admins assign
 * anyone; Agents see only "Assign to me" and "Unassign" for themselves. Resolve / Reopen is an
 * outline button: the one ink button in this view is the composer's Send.
 */
export function OwnershipBar({ conversation }: { conversation: ConversationListItem }) {
  const { t } = useTranslation();
  const showToast = useToast();
  const me = useWorkspace().current?.membershipId ?? null;
  const canAssignSelf = useCan('inbox.assign_self');
  const canAssignAny = useCan('inbox.assign_any');
  const canResolve = useCan('inbox.resolve');
  const members = useMembers();
  const { assign, setStatus } = useOwnership(conversation.id);
  const onError = (e: unknown) =>
    showToast({
      body: e instanceof ApiError ? e.message : t('common.unexpectedError'),
      type: 'error',
    });

  const assignee = conversation.assignee;
  const isMine = assignee?.membershipId === me;
  const doAssign = (membershipId: string | null, done: string) =>
    assign.mutate(membershipId, { onSuccess: () => showToast({ body: done }), onError });

  const items: DropdownMenuOption[] = [];
  if (canAssignSelf && me && !isMine) {
    items.push({
      id: 'assign-me',
      label: t('inbox.ownership.assignMe'),
      icon: <LineIcon icon={UserRoundPlus} />,
      onClick: () => doAssign(me, t('inbox.ownership.assignedToYou')),
    });
  }
  if (canAssignAny) {
    const team = (members.data?.members ?? []).filter(
      (m) => INBOX_ROLES.has(m.role) && m.id !== me,
    );
    if (team.length > 0) {
      items.push({
        type: 'section',
        title: t('inbox.ownership.assignTo'),
        items: team.map((m) => ({
          id: `assign-${m.id}`,
          label: m.name,
          description: t(`availability.${m.availability}`),
          icon: (
            <StatusDot variant={DOT[m.availability]} label={t(`availability.${m.availability}`)} />
          ),
          endContent: assignee?.membershipId === m.id ? <LineIcon icon={Check} /> : undefined,
          onClick: () => doAssign(m.id, t('inbox.ownership.assignedTo', { name: m.name })),
        })),
      });
    }
  }
  if (assignee && (isMine || canAssignAny)) {
    items.push({ type: 'divider' });
    items.push({
      id: 'unassign',
      label: t('inbox.ownership.unassign'),
      icon: <LineIcon icon={UserRoundMinus} />,
      onClick: () => doAssign(null, t('inbox.ownership.unassigned')),
    });
  }

  const owner = assignee
    ? isMine
      ? t('inbox.ownership.you')
      : assignee.name
    : t('inbox.ownership.nobody');
  const resolved = conversation.status === 'resolved';

  return (
    <span className="flex flex-wrap items-center gap-2" data-testid="ownership-bar">
      {items.length > 0 ? (
        <DropdownMenu
          items={items}
          alignment="end"
          button={{
            label: t('inbox.ownership.button', { name: owner }),
            size: 'sm',
            icon: <LineIcon icon={UserRound} />,
            isDisabled: assign.isPending,
          }}
        />
      ) : (
        <span className="text-sm text-secondary">
          {t('inbox.ownership.button', { name: owner })}
        </span>
      )}
      {canResolve ? (
        <Button
          size="sm"
          icon={<LineIcon icon={resolved ? RotateCcw : CircleCheck} />}
          label={resolved ? t('inbox.ownership.reopen') : t('inbox.ownership.resolve')}
          isLoading={setStatus.isPending}
          onClick={() =>
            setStatus.mutate(resolved ? 'open' : 'resolved', {
              onSuccess: () =>
                showToast({
                  body: resolved ? t('inbox.ownership.reopened') : t('inbox.ownership.resolved'),
                }),
              onError,
            })
          }
        />
      ) : null}
    </span>
  );
}
