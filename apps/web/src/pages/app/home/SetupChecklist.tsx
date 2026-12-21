import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { HOME_CHECKLIST_ITEMS, type HomeChecklist } from '@setubandh/shared';
import { CATEGORY_CLASSES, LineIcon } from '@setubandh/ui';
import { Circle, CircleCheck } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { authApi } from '../../../api/auth';
import { useSession } from '../../../auth/SessionProvider';

/** Where each step is done (plan §4.3). Verifying the email happens in the inbox of that email. */
const STEP_HREF: Record<(typeof HOME_CHECKLIST_ITEMS)[number], string | null> = {
  emailVerified: null,
  whatsappConnected: '/settings/channels',
  metaConnected: '/settings/channels',
  teammateInvited: '/settings/members',
  firstReplySent: '/inbox',
};

const DONE_ICON = ['shrink-0 text-lg', CATEGORY_CLASSES.teal.glyph].join(' ');
const SEGMENT = 'h-1.5 flex-1 rounded-full transition-[background-color] duration-300';
const SEGMENT_DONE = [SEGMENT, 'bg-chip-teal'].join(' ');
const SEGMENT_OPEN = [SEGMENT, 'bg-surface-4'].join(' ');

/**
 * The setup checklist (M1-28) for Owners and Admins, shown until every step is done. A done step
 * has a check and the word "Done", never colour alone; an open step links to where it is done.
 */
export function SetupChecklist({ checklist }: { checklist: HomeChecklist }) {
  const { t } = useTranslation();
  const done = HOME_CHECKLIST_ITEMS.filter((item) => checklist[item]).length;
  return (
    <Card padding={5}>
      <section aria-labelledby="home-setup">
        <Stack gap={4}>
          <Stack gap={1}>
            <Heading level={2} id="home-setup">
              {t('home.setup.title')}
            </Heading>
            <Text color="secondary">
              {t('home.setup.progress', { done, total: HOME_CHECKLIST_ITEMS.length })}
            </Text>
          </Stack>
          {/* The same progress as a segmented strip; the line above says it in words. */}
          <span className="flex gap-1.5" aria-hidden data-testid="setup-strip">
            {HOME_CHECKLIST_ITEMS.map((item) => (
              <span
                key={item}
                className={checklist[item] ? SEGMENT_DONE : SEGMENT_OPEN}
                data-done={checklist[item] ? 'true' : 'false'}
              />
            ))}
          </span>
          <ol className="flex flex-col gap-3">
            {HOME_CHECKLIST_ITEMS.map((item) => (
              <li key={item} className="flex min-h-11 items-center gap-3">
                {checklist[item] ? (
                  <>
                    <LineIcon icon={CircleCheck} className={DONE_ICON} />
                    <Text color="secondary">{t(`home.setup.items.${item}`)}</Text>
                    <Text size="sm" color="secondary">
                      {t('home.setup.done')}
                    </Text>
                  </>
                ) : (
                  <>
                    <LineIcon icon={Circle} className="shrink-0 text-lg text-secondary" />
                    {item === 'emailVerified' ? (
                      <VerifyEmailStep />
                    ) : (
                      <Link href={STEP_HREF[item] ?? '/'}>{t(`home.setup.items.${item}`)}</Link>
                    )}
                  </>
                )}
              </li>
            ))}
          </ol>
        </Stack>
      </section>
    </Card>
  );
}

/** The email is verified from the link in it: offer to send the link again. */
function VerifyEmailStep() {
  const { t } = useTranslation();
  const { state } = useSession();
  const [sent, setSent] = useState(false);
  const email = state.status === 'signedIn' ? state.user.email : '';
  return (
    <span className="flex flex-wrap items-center gap-3">
      <Text>{t('home.setup.items.emailVerified')}</Text>
      {sent ? (
        <Text size="sm" color="secondary" aria-live="polite">
          {t('home.setup.linkSent', { email })}
        </Text>
      ) : (
        <Button
          size="sm"
          label={t('home.setup.resend')}
          clickAction={async () => {
            await authApi.resendVerification(email).catch(() => undefined);
            setSent(true);
          }}
        />
      )}
    </span>
  );
}
