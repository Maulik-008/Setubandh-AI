import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import type { ReactNode } from 'react';

/**
 * A settings block. Redesign: from `2xl` the title, its one-line explanation and the section's
 * actions sit in a left column and the controls in a hairline card on the right, so a long page
 * of sections reads as a calm index. Below that they stack, so tables keep their full width.
 */
export function SettingsSection({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-4 2xl:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] 2xl:gap-8">
      {/* Below 2xl: title on the left, actions on the right. From 2xl: one column. */}
      <span className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between 2xl:flex-col 2xl:justify-start">
        <Stack gap={1}>
          <Heading level={2}>{title}</Heading>
          {description ? (
            <Text color="secondary" size="sm">
              <span className="text-pretty">{description}</span>
            </Text>
          ) : null}
        </Stack>
        {actions ? <span className="flex shrink-0">{actions}</span> : null}
      </span>
      <Card padding={5}>{children}</Card>
    </section>
  );
}
