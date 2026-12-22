import { Center } from '@astryxdesign/core/Center';
import { Spinner } from '@astryxdesign/core/Spinner';
import { useTranslation } from 'react-i18next';

/** Calm loader while the session is restored (decision 17); says so when the API is unreachable. */
export function FullPageSpinner({ isOffline = false }: { isOffline?: boolean }) {
  const { t } = useTranslation();
  return (
    <Center height="100dvh">
      <span className="flex flex-col items-center gap-4 px-4 text-center">
        <Spinner label={t('common.loading')} />
        <span role="status" className="text-sm text-balance text-secondary">
          {isOffline ? t('common.unreachable') : null}
        </span>
      </span>
    </Center>
  );
}
