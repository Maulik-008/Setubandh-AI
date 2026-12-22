import { Center } from '@astryxdesign/core/Center';
import { Spinner } from '@astryxdesign/core/Spinner';

/** Calm loader while the session is restored; says so when the API is unreachable. */
export function FullPageSpinner({ isOffline = false }: { isOffline?: boolean }) {
  return (
    <Center height="100dvh">
      <span className="flex flex-col items-center gap-4 px-4 text-center">
        <Spinner label="Loading" />
        <span role="status" className="text-sm text-balance text-secondary">
          {isOffline ? 'We cannot reach the API right now. Trying again.' : null}
        </span>
      </span>
    </Center>
  );
}
