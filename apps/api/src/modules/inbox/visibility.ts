import type { Permission } from '@setubandh/shared';

/**
 * Who may see a conversation (requirements §6.2, §7.4): `inbox.view_all`, or it is assigned to
 * them, or it is unassigned and they have `inbox.view_unassigned`. M1-20 lists use the same rule.
 */
export function canSeeConversation(
  viewer: { membershipId: string; permissions: readonly Permission[] },
  conversation: { assigneeMembershipId: string | null },
): boolean {
  if (viewer.permissions.includes('inbox.view_all')) return true;
  if (conversation.assigneeMembershipId === viewer.membershipId) return true;
  return (
    conversation.assigneeMembershipId === null &&
    viewer.permissions.includes('inbox.view_unassigned')
  );
}
