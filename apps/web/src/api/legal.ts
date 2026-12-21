import type { LegalInfoResponse } from '@setubandh/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './client';

/** The legal version and operator details (M1-32); public, the same for everyone. */
export const useLegalInfo = () =>
  useQuery({
    queryKey: ['legal'],
    queryFn: () => api<LegalInfoResponse>('/v1/legal', { workspace: false }),
    staleTime: Infinity,
  });
