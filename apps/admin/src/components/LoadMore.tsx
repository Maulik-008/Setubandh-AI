import { Button } from '@astryxdesign/core/Button';

export function LoadMore({
  hasMore,
  isLoading,
  onLoad,
}: {
  hasMore: boolean;
  isLoading: boolean;
  onLoad: () => void;
}) {
  if (!hasMore) return null;
  return (
    <span className="flex justify-center">
      <Button label="Load more" isLoading={isLoading} onClick={onLoad} />
    </span>
  );
}
