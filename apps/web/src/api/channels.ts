import type {
  ChannelHealthResponse,
  ChannelListResponse,
  ChannelResponse,
  EmbeddedSignupRequest,
  FacebookConfigResponse,
  FacebookConnectRequest,
  FacebookConnectResponse,
  FacebookPagesResponse,
  WhatsappConfigResponse,
} from '@setubandh/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useWorkspace } from '../workspace/WorkspaceProvider';
import { api } from './client';

// Channels (M1-16, M1-24). Query keys start with the workspace id (requirements §13.2).

export function useChannels() {
  const { active } = useWorkspace();
  return useQuery({
    queryKey: [active?.id ?? null, 'channels'],
    queryFn: () => api<ChannelListResponse>('/v1/channels'),
    enabled: !!active,
  });
}

/**
 * One channel's stored health, read again when its details open (M1-26). The list already holds a
 * copy, so nothing waits for this; `channel.health` events refresh both.
 */
export function useChannelHealth(id: string, enabled: boolean) {
  const { active } = useWorkspace();
  return useQuery({
    queryKey: [active?.id ?? null, 'channels', id, 'health'],
    queryFn: () => api<ChannelHealthResponse>(`/v1/channels/${id}/health`),
    enabled: enabled && !!active,
  });
}

/** Public Embedded Signup ids; only fetched for members who may connect (channels.manage). */
export function useWhatsappConfig(enabled: boolean) {
  const { active } = useWorkspace();
  return useQuery({
    queryKey: [active?.id ?? null, 'whatsapp-config'],
    queryFn: () => api<WhatsappConfigResponse>('/v1/channels/whatsapp/config'),
    enabled: enabled && !!active,
    staleTime: Infinity,
  });
}

export function useConnectWhatsapp() {
  const queryClient = useQueryClient();
  const { active } = useWorkspace();
  return useMutation({
    mutationFn: (body: EmbeddedSignupRequest) =>
      api<ChannelResponse>('/v1/channels/whatsapp/embedded-signup', { method: 'POST', body }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [active?.id, 'channels'] }),
  });
}

/** Public Facebook Login ids for Pages and Instagram (M1-24); channels.manage only. */
export function useFacebookConfig(enabled: boolean) {
  const { active } = useWorkspace();
  return useQuery({
    queryKey: [active?.id ?? null, 'facebook-config'],
    queryFn: () => api<FacebookConfigResponse>('/v1/channels/facebook/config'),
    enabled: enabled && !!active,
    staleTime: Infinity,
  });
}

/** Step one: exchange the login code; the answer lists the Pages to pick from. */
export function useFacebookPages() {
  return useMutation({
    mutationFn: (code: string) =>
      api<FacebookPagesResponse>('/v1/channels/facebook/pages', { method: 'POST', body: { code } }),
  });
}

/** Step two: connect the chosen Pages and Instagram accounts. */
export function useConnectFacebook() {
  const queryClient = useQueryClient();
  const { active } = useWorkspace();
  return useMutation({
    mutationFn: (body: FacebookConnectRequest) =>
      api<FacebookConnectResponse>('/v1/channels/facebook/connect', { method: 'POST', body }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [active?.id, 'channels'] }),
  });
}

/** Disconnect (M1-26): routes go and replies stop; conversations stay readable. */
export function useDisconnectChannel() {
  const queryClient = useQueryClient();
  const { active } = useWorkspace();
  return useMutation({
    mutationFn: (id: string) => api<ChannelResponse>(`/v1/channels/${id}`, { method: 'DELETE' }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: [active?.id, 'channels'] });
      // Open threads on that channel swap the composer for the disconnected notice.
      void queryClient.invalidateQueries({ queryKey: [active?.id, 'conversations'] });
    },
  });
}
