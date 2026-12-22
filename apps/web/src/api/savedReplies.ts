import type {
  CreateSavedReplyRequest,
  SavedReply,
  SavedReplyListResponse,
  UpdateSavedReplyRequest,
} from '@setubandh/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useWorkspace } from '../workspace/WorkspaceProvider';
import { api } from './client';

// Saved replies (M1-21, `/v1/canned-responses`). Key [workspaceId, 'saved-replies'], so a
// workspace switch never shows another workspace's replies.

function useKey() {
  const { active } = useWorkspace();
  return [active?.id ?? null, 'saved-replies'] as const;
}

/** The shared replies and my own, by shortcut. */
export function useSavedReplies() {
  const key = useKey();
  return useQuery({
    queryKey: key,
    queryFn: async () => (await api<SavedReplyListResponse>('/v1/canned-responses')).data,
    enabled: key[0] !== null,
    staleTime: 60_000,
  });
}

function useSavedReplyMutation<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const queryClient = useQueryClient();
  const key = useKey();
  return useMutation({
    mutationFn: fn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
}

export const useCreateSavedReply = () =>
  useSavedReplyMutation((body: CreateSavedReplyRequest) =>
    api<SavedReply>('/v1/canned-responses', { method: 'POST', body }),
  );

export const useUpdateSavedReply = () =>
  useSavedReplyMutation(({ id, ...body }: UpdateSavedReplyRequest & { id: string }) =>
    api<SavedReply>(`/v1/canned-responses/${id}`, { method: 'PATCH', body }),
  );

export const useDeleteSavedReply = () =>
  useSavedReplyMutation((id: string) =>
    api<void>(`/v1/canned-responses/${id}`, { method: 'DELETE' }),
  );
