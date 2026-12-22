import { Text } from '@astryxdesign/core/Text';
import { PageHeader as TopBarTitle } from '@setubandh/ui';
import type { ReactNode } from 'react';

/**
 * A page's title in the top bar (redesign phase 7), then its one-line explanation and actions at
 * the top of the content.
 */
export function PageHeader({
  title,
  context,
  lead,
  actions,
}: {
  title: string;
  /** A short mono line under the title, such as a slug. */
  context?: string;
  lead?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <>
      <TopBarTitle title={title} context={context} />
      {lead || actions ? (
        <span className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-3">
          {typeof lead === 'string' ? <Text color="secondary">{lead}</Text> : lead}
          {actions}
        </span>
      ) : null}
    </>
  );
}
