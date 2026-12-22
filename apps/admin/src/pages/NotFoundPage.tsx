import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Link } from '@astryxdesign/core/Link';
import { LineIcon } from '@setubandh/ui';
import { SearchX } from 'lucide-react';
import { usePageTitle } from '../components/usePageTitle';

export function NotFoundPage() {
  usePageTitle('Not found');
  return (
    <EmptyState
      headingLevel={1}
      icon={<LineIcon icon={SearchX} />}
      title="Nothing here"
      description="This address does not match an admin screen."
      actions={<Link href="/tenants">Go to tenants</Link>}
    />
  );
}
