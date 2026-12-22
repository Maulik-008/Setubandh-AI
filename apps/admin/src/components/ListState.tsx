import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { LineIcon } from '@setubandh/ui';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { errorMessage } from '../api/client';

/** Loading, error with retry, empty, or the list: every list screen designs all four. */
export function ListState({
  query,
  isEmpty,
  emptyIcon,
  emptyTitle,
  emptyLead,
  children,
}: {
  query: { isPending: boolean; isLoadingError: boolean; error: unknown; refetch: () => unknown };
  isEmpty: boolean;
  emptyIcon: LucideIcon;
  emptyTitle: string;
  emptyLead: string;
  children: ReactNode;
}) {
  if (query.isPending) {
    return (
      <span role="status" aria-label="Loading" className="flex flex-col gap-2">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} height={44} index={i} />
        ))}
      </span>
    );
  }
  if (query.isLoadingError) {
    return (
      <Banner
        status="error"
        title={errorMessage(query.error)}
        endContent={<Button label="Try again" onClick={() => void query.refetch()} />}
      />
    );
  }
  if (isEmpty) {
    return (
      <EmptyState
        headingLevel={2}
        icon={<LineIcon icon={emptyIcon} />}
        title={emptyTitle}
        description={emptyLead}
      />
    );
  }
  return <>{children}</>;
}
