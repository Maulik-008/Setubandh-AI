import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Text } from '@astryxdesign/core/Text';
import { LEGAL_PAGES, type LegalInfoResponse, type LegalPageSlug } from '@setubandh/shared';
import { useTranslation } from 'react-i18next';
import { useLegalInfo } from '../../api/legal';
import { usePageTitle } from '../../components/usePageTitle';
import { LEGAL_CONTENT, type LegalDocument } from './content';

const fill = (text: string, info: LegalInfoResponse) =>
  text
    .replaceAll('{entity}', info.entity)
    .replaceAll('{email}', info.email)
    .replaceAll('{grievance}', info.grievanceOfficer);

/** A legal document's lead and sections, with the operator's details filled in (M1-32). */
export function LegalBody({ doc, info }: { doc: LegalDocument; info: LegalInfoResponse }) {
  return (
    <>
      <p className="text-base leading-relaxed text-pretty">{fill(doc.lead, info)}</p>
      {doc.sections.map((section) => (
        <section key={section.heading} className="flex flex-col gap-3">
          <Heading level={2}>{section.heading}</Heading>
          {section.blocks.map((block, i) =>
            Array.isArray(block) ? (
              <ul key={i} className="flex list-disc flex-col gap-2 ps-5 leading-relaxed">
                {block.map((item) => (
                  <li key={item} className="text-pretty">
                    {fill(item, info)}
                  </li>
                ))}
              </ul>
            ) : (
              <p key={i} className="leading-relaxed text-pretty">
                {fill(block, info)}
              </p>
            ),
          )}
        </section>
      ))}
    </>
  );
}

/** One legal document (M1-32): Terms, Privacy Policy or Acceptable Use Policy. */
function LegalPage({ slug }: { slug: LegalPageSlug }) {
  const { t, i18n } = useTranslation();
  const meta = LEGAL_PAGES.find((p) => p.slug === slug)!;
  usePageTitle(meta.title);
  const info = useLegalInfo();
  const doc = LEGAL_CONTENT[slug];

  return (
    <>
      <header className="flex flex-col gap-2">
        <Heading level={1}>{meta.title}</Heading>
        {info.data ? (
          <Text size="sm" color="secondary">
            {t('legal.version', {
              date: new Intl.DateTimeFormat(i18n.language, { dateStyle: 'long' }).format(
                new Date(`${info.data.version}T00:00:00`),
              ),
            })}
          </Text>
        ) : null}
      </header>
      {info.isPending ? (
        <span role="status" aria-label={t('common.loading')} className="flex flex-col gap-3">
          {[0, 1, 2, 3].map((i) => (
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
        <LegalBody doc={doc} info={info.data} />
      )}
    </>
  );
}

export const TermsPage = () => <LegalPage slug="terms" />;
export const PrivacyPage = () => <LegalPage slug="privacy" />;
export const AcceptableUsePage = () => <LegalPage slug="acceptable-use" />;
