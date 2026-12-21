import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Text } from '@astryxdesign/core/Text';
import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLegalInfo } from '../../api/legal';
import { usePageTitle } from '../../components/usePageTitle';
import { HELP_ARTICLES, type HelpBlock } from './articles';
import { HELP_SLUGS, helpPath, type HelpSlug } from './slugs';

const LABEL = /\[\[([\w.-]+)\]\]/g;

/** Text with `[[key]]` replaced by the on-screen label, in bold. */
function Prose({ text }: { text: string }) {
  const { t } = useTranslation();
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(LABEL)) {
    parts.push(text.slice(last, match.index));
    parts.push(
      <strong key={match.index} className="font-semibold">
        {t(match[1]!)}
      </strong>,
    );
    last = match.index + match[0].length;
  }
  parts.push(text.slice(last));
  return <>{parts}</>;
}

function Block({ block }: { block: HelpBlock }) {
  if (typeof block === 'string') {
    return (
      <p className="leading-relaxed text-pretty">
        <Prose text={block} />
      </p>
    );
  }
  const items = ('steps' in block ? block.steps : block.list).map((item) => (
    <li key={item} className="text-pretty">
      <Prose text={item} />
    </li>
  ));
  return 'steps' in block ? (
    <ol className="flex list-decimal flex-col gap-2 ps-5 leading-relaxed">{items}</ol>
  ) : (
    <ul className="flex list-disc flex-col gap-2 ps-5 leading-relaxed">{items}</ul>
  );
}

/** "Still stuck?" with the support email the server publishes; left out until it loads. */
function ContactLine() {
  const { t } = useTranslation();
  const info = useLegalInfo();
  if (!info.data) return null;
  return (
    <Text color="secondary">
      {t('help.contact')} <Link href={`mailto:${info.data.email}`}>{info.data.email}</Link>
    </Text>
  );
}

/** One help article (M1-35), public, in the reading layout. */
export function HelpArticlePage({ slug }: { slug: HelpSlug }) {
  const { t } = useTranslation();
  const article = HELP_ARTICLES[slug];
  usePageTitle(article.title);
  return (
    <>
      <header className="flex flex-col gap-3">
        <Link href="/help">{t('help.all')}</Link>
        <Heading level={1}>{article.title}</Heading>
        <p className="text-base leading-relaxed text-pretty">{article.summary}</p>
      </header>
      {article.sections.map((section) => (
        <section key={section.heading} className="flex flex-col gap-3">
          <Heading level={2}>{section.heading}</Heading>
          {section.blocks.map((block, i) => (
            <Fragment key={i}>
              <Block block={block} />
            </Fragment>
          ))}
        </section>
      ))}
      <ContactLine />
    </>
  );
}

/** The list of help articles (M1-35). */
export function HelpIndexPage() {
  const { t } = useTranslation();
  usePageTitle(t('help.title'));
  return (
    <>
      <header className="flex flex-col gap-3">
        <Heading level={1}>{t('help.title')}</Heading>
        <p className="text-base leading-relaxed text-pretty">{t('help.lead')}</p>
      </header>
      <ul className="flex flex-col gap-5">
        {HELP_SLUGS.map((slug) => (
          <li key={slug} className="flex flex-col gap-1">
            <Link href={helpPath(slug)}>
              <span className="text-lg font-semibold">{HELP_ARTICLES[slug].title}</span>
            </Link>
            <Text color="secondary">{HELP_ARTICLES[slug].summary}</Text>
          </li>
        ))}
      </ul>
      <ContactLine />
    </>
  );
}
