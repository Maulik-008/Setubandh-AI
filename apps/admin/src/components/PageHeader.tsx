import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import type { ReactNode } from 'react';

export function PageHeader({
  title,
  lead,
  actions,
}: {
  title: string;
  lead?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <span className="flex min-w-0 flex-col gap-1">
        <Heading level={1}>{title}</Heading>
        {lead ? <Text color="secondary">{lead}</Text> : null}
      </span>
      {actions}
    </header>
  );
}
