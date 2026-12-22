import type { HomeSummary } from '@setubandh/shared';
import { useQuery } from '@tanstack/react-query';
import { inboxKeys } from '../realtime/bind';
import { useWorkspace } from '../workspace/WorkspaceProvider';
import { api } from './client';

/**
 * Home (M1-28). The key sits under `conversations`, so every inbox event refreshes the waiting
 * list and the checklist; it also refetches each time Home opens.
 */
export function useHomeSummary() {
  const { active } = useWorkspace();
  return useQuery({
    queryKey: inboxKeys.home(active?.id ?? ''),
    queryFn: () => api<HomeSummary>('/v1/home/summary'),
    enabled: !!active,
    refetchOnMount: 'always',
  });
}
