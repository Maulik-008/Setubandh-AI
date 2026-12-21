import type { AdminPermission } from '@setubandh/shared';
import type { LucideIcon } from 'lucide-react';
import { Building2, HeartPulse, ScrollText, Ticket, Webhook } from 'lucide-react';

/** Admin lite navigation; each item shows only to roles that may open it. */
export const NAV_ITEMS: {
  to: string;
  label: string;
  icon: LucideIcon;
  permission: AdminPermission;
}[] = [
  { to: '/tenants', label: 'Tenants', icon: Building2, permission: 'tenants.view' },
  { to: '/webhooks', label: 'Webhooks', icon: Webhook, permission: 'webhooks.view' },
  { to: '/channels', label: 'Channel health', icon: HeartPulse, permission: 'channels.view' },
  { to: '/signup', label: 'Signup', icon: Ticket, permission: 'signup.manage' },
  { to: '/audit', label: 'Audit log', icon: ScrollText, permission: 'audit.view' },
];
