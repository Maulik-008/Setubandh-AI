import type { ContactResponse, UpdateContactRequest } from '@setubandh/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { inboxKeys } from '../realtime/bind';
import { useWorkspace } from '../workspace/WorkspaceProvider';
import { api } from './client';

/**
 * The contact panel (M1-27). The key sits under `conversations`, so every inbox event, including a
 * teammate's edit, refreshes it.
 */
export function useContact(contactId: string | undefined) {
  const { active } = useWorkspace();
  const workspaceId = active?.id ?? '';
  return useQuery({
    queryKey: inboxKeys.contact(workspaceId, contactId ?? ''),
    queryFn: () => api<ContactResponse>(`/v1/contacts/${contactId}`),
    enabled: !!active && !!contactId,
  });
}

/** Saves the name and/or tags; the list, the open conversation and the panel refresh. */
export function useUpdateContact(contactId: string) {
  const { active } = useWorkspace();
  const queryClient = useQueryClient();
  const workspaceId = active?.id ?? '';
  return useMutation({
    mutationFn: (body: UpdateContactRequest) =>
      api<ContactResponse>(`/v1/contacts/${contactId}`, {
        method: 'PATCH',
        body,
      }),
    onSuccess: (contact) => {
      queryClient.setQueryData(inboxKeys.contact(workspaceId, contactId), contact);
      void queryClient.invalidateQueries({ queryKey: inboxKeys.conversations(workspaceId) });
    },
  });
}
