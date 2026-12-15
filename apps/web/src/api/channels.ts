import type {
  ChannelListResponse,
  ChannelResponse,
  EmbeddedSignupRequest,
  WhatsappConfigResponse,
} from '@setubandh/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useWorkspace } from '../workspace/WorkspaceProvider';
import { api } from './client';

// Channels (M1-16). Query keys start with the workspace id (requirements §13.2).

export function useChannels() {
  const { active } = useWorkspace();
  return useQuery({
    queryKey: [active?.id ?? null, 'channels'],
    queryFn: () => api<ChannelListResponse>('/v1/channels'),
    enabled: !!active,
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
