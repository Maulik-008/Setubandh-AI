import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { LineIcon } from '@setubandh/ui';
import { TriangleAlert } from 'lucide-react';

/** A screen that failed to load or render. */
export function RouteError() {
  return (
    <Center minHeight="100dvh" padding={4}>
      <EmptyState
        headingLevel={1}
        icon={<LineIcon icon={TriangleAlert} />}
        title="This screen did not load"
        description="Reload the page. If it keeps happening, check the API logs."
        actions={
          <Button variant="primary" label="Reload" onClick={() => window.location.reload()} />
        }
      />
    </Center>
  );
}
