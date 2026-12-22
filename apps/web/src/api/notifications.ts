import type {
  MarkNotificationsRead,
  NotificationList,
  NotificationPreferencesResponse,
  PushSubscriptionInput,
  UpdateNotificationPreference,
} from '@setubandh/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { notificationKeys } from '../realtime/bind';
import { useWorkspace } from '../workspace/WorkspaceProvider';
import { api } from './client';

/** The bell (M1-29): the latest page and the unread count. Live events mark it stale. */
export function useNotifications() {
  const { active } = useWorkspace();
  return useQuery({
    queryKey: notificationKeys.list(active?.id ?? ''),
    queryFn: () => api<NotificationList>('/v1/notifications'),
    enabled: !!active,
  });
}

export function useMarkNotificationsRead() {
  const queryClient = useQueryClient();
  const { active } = useWorkspace();
  return useMutation({
    mutationFn: (body: MarkNotificationsRead) =>
      api<{ unreadCount: number }>('/v1/notifications/read', { method: 'POST', body }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: notificationKeys.list(active?.id ?? '') }),
  });
}

/** This member's switches in this workspace, and the server's push key. */
export function useNotificationPreferences() {
  const { active } = useWorkspace();
  return useQuery({
    queryKey: notificationKeys.preferences(active?.id ?? ''),
    queryFn: () => api<NotificationPreferencesResponse>('/v1/me/notification-preferences'),
    enabled: !!active,
    staleTime: 60_000,
  });
}

export function useSetNotificationPreference() {
  const queryClient = useQueryClient();
  const { active } = useWorkspace();
  const key = notificationKeys.preferences(active?.id ?? '');
  return useMutation({
    mutationFn: (body: UpdateNotificationPreference) =>
      api<NotificationPreferencesResponse>('/v1/me/notification-preferences', {
        method: 'PUT',
        body,
      }),
    onSuccess: (data) => queryClient.setQueryData(key, data),
  });
}

export const savePushSubscription = (subscription: PushSubscriptionInput) =>
  api<void>('/v1/me/push-subscriptions', { method: 'POST', body: subscription, workspace: false });

export const deletePushSubscription = (endpoint: string) =>
  api<void>('/v1/me/push-subscriptions', {
    method: 'DELETE',
    body: { endpoint },
    workspace: false,
  });
