import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Text } from '@astryxdesign/core/Text';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useDataDeletionStatus, useLegalInfo } from '../../api/legal';
import { ApiError } from '../../api/client';
import { usePageTitle } from '../../components/usePageTitle';
import { DATA_DELETION_CONTENT } from './content';
import { LegalBody } from './LegalPage';

/** The status of the request named by `?code=`, as Meta's link opens it (M1-32). */
function RequestStatus({ code }: { code: string }) {
  const { t, i18n } = useTranslation();
  const status = useDataDeletionStatus(code);
  const date = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: 'long' }).format(new Date(iso));

  return (
    <section aria-labelledby="deletion-status" className="flex flex-col gap-3">
      <Heading level={2} id="deletion-status">
        {t('legal.dataDeletion.statusTitle')}
      </Heading>
      <Text size="sm" color="secondary">
        <span className="font-mono">{t('legal.dataDeletion.code', { code })}</span>
      </Text>
      {status.isPending ? (
        <span role="status" aria-label={t('common.loading')}>
          <Skeleton height={56} />
        </span>
      ) : status.isError ? (
        status.error instanceof ApiError && status.error.status === 404 ? (
          <Banner status="warning" title={t('legal.dataDeletion.notFound')} />
        ) : (
          <Banner
            status="error"
            title={t('legal.dataDeletion.loadError')}
            endContent={<Button label={t('common.retry')} onClick={() => void status.refetch()} />}
          />
        )
      ) : status.data.status === 'completed' ? (
        <Banner
          status="success"
          title={t('legal.dataDeletion.completed', { date: date(status.data.completedAt!) })}
        />
      ) : (
        <Banner
          status="info"
          title={t('legal.dataDeletion.pending', { date: date(status.data.requestedAt) })}
        />
      )}
    </section>
  );
}

/** Meta's data deletion instructions URL (M1-32; requirements §5.5), public. */
export function DataDeletionPage() {
  const { t } = useTranslation();
  usePageTitle(t('legal.dataDeletion.title'));
  const [params] = useSearchParams();
  const code = params.get('code')?.trim() || null;
  const info = useLegalInfo();

  return (
    <>
      <header>
        <Heading level={1}>{t('legal.dataDeletion.title')}</Heading>
      </header>
      {code ? <RequestStatus code={code} /> : null}
      {info.isPending ? (
        <span role="status" aria-label={t('common.loading')} className="flex flex-col gap-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} height={i === 0 ? 48 : 96} index={i} />
          ))}
        </span>
      ) : info.isError ? (
        <Banner
          status="error"
          title={t('legal.loadError')}
          endContent={<Button label={t('common.retry')} onClick={() => void info.refetch()} />}
        />
      ) : (
        <LegalBody doc={DATA_DELETION_CONTENT} info={info.data} />
      )}
    </>
  );
}
