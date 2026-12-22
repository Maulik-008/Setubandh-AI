import type { DataDeletionStatusResponse, LegalInfoResponse } from '@setubandh/shared';
import { useQuery } from '@tanstack/react-query';
import { ApiError, api } from './client';

/** The legal version and operator details (M1-32); public, the same for everyone. */
export const useLegalInfo = () =>
  useQuery({
    queryKey: ['legal'],
    queryFn: () => api<LegalInfoResponse>('/v1/legal', { workspace: false }),
    staleTime: Infinity,
  });

/** A data deletion request's status, by its confirmation code (M1-32); public. */
export const useDataDeletionStatus = (code: string | null) =>
  useQuery({
    queryKey: ['data-deletion', code],
    queryFn: () =>
      api<DataDeletionStatusResponse>(`/v1/data-deletion/${encodeURIComponent(code!)}`, {
        workspace: false,
      }),
    enabled: Boolean(code),
    retry: (failures, error) =>
      !(error instanceof ApiError && error.status === 404) && failures < 2,
  });
