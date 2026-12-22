import type {
  AdminAuditList,
  AdminChannelHealth,
  AdminCreatedInviteCode,
  AdminCreateInviteCodeRequest,
  AdminInviteCode,
  AdminInviteCodeList,
  AdminSetLimitsRequest,
  AdminSignupSettings,
  SignupMode,
  AdminReplayResponse,
  AdminTenantDetail,
  AdminTenantList,
  AdminWebhookDetail,
  AdminWebhookList,
  TenantStatus,
} from '@setubandh/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, query } from './client';

export interface TenantFilter {
  q?: string;
  status?: TenantStatus;
}

export interface WebhookFilter {
  tenantId?: string;
  unrouted?: 'true';
  assetId?: string;
}

export interface AuditFilter {
  tenantId?: string;
  action?: string;
}

/** A keyset-paged list: pages are joined, "Load more" fetches the next. */
function usePaged<T extends { nextCursor: string | null }>(
  key: unknown[],
  path: string,
  params: Record<string, string | undefined>,
) {
  return useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => api<T>(`${path}${query({ ...params, cursor: pageParam })}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export const useTenants = (filter: TenantFilter) =>
  usePaged<AdminTenantList>(['tenants', filter], '/admin/tenants', { ...filter });

export const useTenant = (id: string) =>
  useQuery({
    queryKey: ['tenant', id],
    queryFn: () => api<AdminTenantDetail>(`/admin/tenants/${id}`),
  });

/** Suspend, unsuspend or the note: the answer is the tenant after the change. */
export function useTenantAction(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (
      input:
        | { action: 'suspend' | 'unsuspend'; reason: string }
        | { action: 'note'; note: string; reason: string },
    ) =>
      input.action === 'note'
        ? api<AdminTenantDetail>(`/admin/tenants/${id}/note`, {
            method: 'PUT',
            body: { note: input.note, reason: input.reason },
          })
        : api<AdminTenantDetail>(`/admin/tenants/${id}/${input.action}`, {
            method: 'POST',
            body: { reason: input.reason },
          }),
    onSuccess: async (tenant) => {
      client.setQueryData(['tenant', id], tenant);
      await client.invalidateQueries({ queryKey: ['tenants'] });
      await client.invalidateQueries({ queryKey: ['audit'] });
    },
  });
}

export const useWebhooks = (filter: WebhookFilter) =>
  usePaged<AdminWebhookList>(['webhooks', filter], '/admin/webhook-events', { ...filter });

export const useWebhook = (id: string) =>
  useQuery({
    queryKey: ['webhook', id],
    queryFn: () => api<AdminWebhookDetail>(`/admin/webhook-events/${id}`),
  });

export function useReplay() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { ids: string[]; reason: string }) =>
      api<AdminReplayResponse>('/admin/webhook-events/replay', { method: 'POST', body }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['webhooks'] });
      await client.invalidateQueries({ queryKey: ['webhook'] });
      await client.invalidateQueries({ queryKey: ['audit'] });
    },
  });
}

export const useChannelHealth = () =>
  useQuery({
    queryKey: ['channel-health'],
    queryFn: () => api<AdminChannelHealth>('/admin/channels/health'),
  });

export const useAudit = (filter: AuditFilter) =>
  usePaged<AdminAuditList>(['audit', filter], '/admin/audit-logs', { ...filter });

/** Plan overrides for one tenant (M1-31): the answer is the tenant after the change. */
export function useSetLimits(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: AdminSetLimitsRequest) =>
      api<AdminTenantDetail>(`/admin/tenants/${id}/limits`, { method: 'POST', body }),
    onSuccess: async (tenant) => {
      client.setQueryData(['tenant', id], tenant);
      await client.invalidateQueries({ queryKey: ['audit'] });
    },
  });
}

export const useSignupSettings = () =>
  useQuery({
    queryKey: ['signup'],
    queryFn: () => api<AdminSignupSettings>('/admin/signup'),
  });

export function useSetSignupMode() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { mode: SignupMode; reason: string }) =>
      api<AdminSignupSettings>('/admin/signup', { method: 'PUT', body }),
    onSuccess: async (settings) => {
      client.setQueryData(['signup'], settings);
      await client.invalidateQueries({ queryKey: ['audit'] });
    },
  });
}

export const useInviteCodes = () =>
  usePaged<AdminInviteCodeList>(['invite-codes'], '/admin/invite-codes', {});

/** Create or revoke an invite code; creating answers the plain code, once. */
export function useInviteCodeActions() {
  const client = useQueryClient();
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ['invite-codes'] });
    await client.invalidateQueries({ queryKey: ['audit'] });
  };
  const create = useMutation({
    mutationFn: (body: AdminCreateInviteCodeRequest) =>
      api<AdminCreatedInviteCode>('/admin/invite-codes', { method: 'POST', body }),
    onSuccess: refresh,
  });
  const revoke = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api<AdminInviteCode>(`/admin/invite-codes/${id}/revoke`, {
        method: 'POST',
        body: { reason },
      }),
    onSuccess: refresh,
  });
  return { create, revoke };
}
