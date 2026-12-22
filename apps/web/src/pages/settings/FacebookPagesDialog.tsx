import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import type {
  ChannelResponse,
  FacebookPageOption,
  FacebookPagesResponse,
  MetaAssetState,
} from '@setubandh/shared';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useConnectFacebook } from '../../api/channels';
import { FormError } from '../../components/FormError';

/** Meta's help on switching to a professional account and linking it to a Page. */
export const INSTAGRAM_LINK_HELP_URL = 'https://www.facebook.com/business/help/898752960195806';

/**
 * The Page picker (M1-24): each Page can connect for Messenger, and its linked Instagram
 * professional account for Instagram. A Page without one shows how to fix it, never an error.
 */
export function FacebookPagesDialog({
  picker,
  onClose,
  onConnected,
}: {
  picker: FacebookPagesResponse;
  onClose: () => void;
  onConnected: (channels: ChannelResponse[]) => void;
}) {
  const { t } = useTranslation();
  const connect = useConnectFacebook();
  // Channels to reconnect (M1-26) start chosen: that is why the person opened the picker.
  const [pageIds, setPageIds] = useState<string[]>(() =>
    picker.pages.filter((p) => p.state === 'reconnect').map((p) => p.pageId),
  );
  const [igIds, setIgIds] = useState<string[]>(() =>
    picker.pages.flatMap((p) =>
      p.instagram?.state === 'reconnect' ? [p.instagram.accountId] : [],
    ),
  );
  const [empty, setEmpty] = useState(false);
  const toggle = (list: string[], id: string, on: boolean) =>
    on ? [...list, id] : list.filter((x) => x !== id);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    // Never disabled until valid: an empty choice says what to do.
    if (pageIds.length + igIds.length === 0) {
      setEmpty(true);
      return;
    }
    try {
      const res = await connect.mutateAsync({
        sessionId: picker.sessionId,
        pageIds,
        instagramAccountIds: igIds,
      });
      onConnected(res.channels);
    } catch {
      // Shown by FormError from the mutation's error.
    }
  };

  return (
    <Dialog
      isOpen
      onOpenChange={(open) => (open ? undefined : onClose())}
      purpose="form"
      width={560}
    >
      <DialogHeader
        title={t('settings.channels.facebook.pickTitle')}
        subtitle={t('settings.channels.facebook.pickLead')}
        onOpenChange={(open) => (open ? undefined : onClose())}
      />
      <form onSubmit={(e) => void onSubmit(e)} noValidate className="mt-5">
        <Stack gap={5}>
          <FormError error={connect.error} />
          {picker.pages.length === 0 ? (
            <Banner
              status="info"
              title={t('settings.channels.facebook.noPagesTitle')}
              description={t('settings.channels.facebook.noPagesLead')}
              collapsible={false}
            />
          ) : (
            picker.pages.map((page) => (
              <PageChoice
                key={page.pageId}
                page={page}
                pageChecked={pageIds.includes(page.pageId)}
                igChecked={page.instagram ? igIds.includes(page.instagram.accountId) : false}
                onPage={(on) => {
                  setEmpty(false);
                  setPageIds((list) => toggle(list, page.pageId, on));
                }}
                onInstagram={(id, on) => {
                  setEmpty(false);
                  setIgIds((list) => toggle(list, id, on));
                }}
              />
            ))
          )}
          {empty ? (
            <div role="alert">
              <Banner status="error" title={t('settings.channels.facebook.chooseOne')} />
            </div>
          ) : null}
          <Button
            type="submit"
            variant="primary"
            width="100%"
            label={t('settings.channels.facebook.connectChosen')}
            isLoading={connect.isPending}
          />
        </Stack>
      </form>
    </Dialog>
  );
}

function PageChoice({
  page,
  pageChecked,
  igChecked,
  onPage,
  onInstagram,
}: {
  page: FacebookPageOption;
  pageChecked: boolean;
  igChecked: boolean;
  onPage: (on: boolean) => void;
  onInstagram: (accountId: string, on: boolean) => void;
}) {
  const { t } = useTranslation();
  const stateText = (state: MetaAssetState) =>
    state === 'available' ? undefined : t(`settings.channels.facebook.state.${state}`);
  // A channel to reconnect can be chosen like a free one; its conversations are kept.
  const selectable = (state: MetaAssetState) => state === 'available' || state === 'reconnect';
  const ig = page.instagram;
  return (
    <fieldset className="min-w-0">
      <legend>
        <Heading level={3}>{page.name}</Heading>
      </legend>
      <Stack gap={3} className="mt-3">
        <CheckboxInput
          label={t('settings.channels.facebook.messenger')}
          description={stateText(page.state)}
          value={selectable(page.state) ? pageChecked : page.state === 'connected_here'}
          isDisabled={!selectable(page.state)}
          disabledMessage={selectable(page.state) ? undefined : stateText(page.state)}
          onChange={(on) => onPage(on)}
        />
        {ig ? (
          <CheckboxInput
            label={t('settings.channels.facebook.instagram', {
              username: ig.username ?? ig.accountId,
            })}
            description={stateText(ig.state)}
            value={selectable(ig.state) ? igChecked : ig.state === 'connected_here'}
            isDisabled={!selectable(ig.state)}
            disabledMessage={selectable(ig.state) ? undefined : stateText(ig.state)}
            onChange={(on) => onInstagram(ig.accountId, on)}
          />
        ) : (
          <Banner
            status="info"
            title={t('settings.channels.facebook.noInstagramTitle')}
            description={t('settings.channels.facebook.noInstagramLead')}
            collapsible={false}
          >
            <Stack gap={2}>
              <ol className="list-decimal space-y-1 ps-5">
                {(['fix1', 'fix2', 'fix3'] as const).map((key) => (
                  <li key={key}>
                    <Text>{t(`settings.channels.facebook.${key}`)}</Text>
                  </li>
                ))}
              </ol>
              <Link href={INSTAGRAM_LINK_HELP_URL} isExternalLink>
                {t('settings.channels.facebook.fixHelp')}
              </Link>
            </Stack>
          </Banner>
        )}
      </Stack>
    </fieldset>
  );
}
