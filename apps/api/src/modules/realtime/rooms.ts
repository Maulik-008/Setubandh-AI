// Socket.IO rooms (requirements §12.4). Inbox events go to the rooms that may see them, so the
// server never sends an agent ids of conversations assigned to someone else (M1-19).

export const rooms = {
  user: (userId: string) => `user:${userId}`,
  /** Every member of the workspace: tenant-wide events (channel health, usage...). */
  tenant: (tenantId: string) => `tenant:${tenantId}`,
  /** Members with inbox.view_all. */
  inboxAll: (tenantId: string) => `tenant:${tenantId}:inbox:all`,
  /** Members with inbox.view_unassigned (and not view_all). */
  inboxUnassigned: (tenantId: string) => `tenant:${tenantId}:inbox:unassigned`,
  /** One member's assigned conversations. */
  member: (membershipId: string) => `member:${membershipId}`,
  conversation: (conversationId: string) => `conversation:${conversationId}`,
};

/** The rooms that may receive an event about a conversation with this assignee. */
export function conversationAudience(
  tenantId: string,
  conversationId: string,
  assigneeMembershipId: string | null,
): string[] {
  return [
    rooms.inboxAll(tenantId),
    assigneeMembershipId ? rooms.member(assigneeMembershipId) : rooms.inboxUnassigned(tenantId),
    rooms.conversation(conversationId),
  ];
}
