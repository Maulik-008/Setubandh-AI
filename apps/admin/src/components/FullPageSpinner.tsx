import { Center } from '@astryxdesign/core/Center';
import { Spinner } from '@astryxdesign/core/Spinner';

/** Calm loader while the session is restored. */
export function FullPageSpinner() {
  return (
    <Center height="100dvh">
      <Spinner label="Loading" />
    </Center>
  );
}
