import { Button } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import type { ChannelResponse, FacebookPagesResponse } from '@setubandh/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFacebookConfig, useFacebookPages } from '../../api/channels';
import { ApiError } from '../../api/client';
import { launchFacebookLogin, loadFacebookSdk, type FacebookSdk } from '../../channels/facebookSdk';
import { FacebookPagesDialog } from './FacebookPagesDialog';

export type FacebookNotice =
  | { kind: 'success'; channels: ChannelResponse[] }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string };

type Phase = 'idle' | 'popup' | 'loading';

/**
 * Connect Facebook and Instagram (M1-24): Facebook Login from the click, the code to the API,
 * then the Page picker. The Page tokens never reach the browser.
 */
export function ConnectFacebook({
  disabledReason,
  onNotice,
}: {
  disabledReason: string | undefined;
  onNotice: (notice: FacebookNotice | null) => void;
}) {
  const { t } = useTranslation();
  const allowed = disabledReason === undefined;
  const config = useFacebookConfig(allowed);
  const pages = useFacebookPages();
  const [sdk, setSdk] = useState<FacebookSdk | null>(null);
  const [sdkFailed, setSdkFailed] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [picker, setPicker] = useState<FacebookPagesResponse | null>(null);

  useEffect(() => {
    if (!allowed || !config.data) return;
    let active = true;
    loadFacebookSdk(config.data.appId, config.data.graphVersion, config.data.sdkUrl).then(
      (loaded) => active && setSdk(loaded),
      () => active && setSdkFailed(true),
    );
    return () => {
      active = false;
    };
  }, [allowed, config.data]);

  const start = async () => {
    if (!sdk || !config.data) return;
    onNotice(null);
    setPhase('popup');
    const result = await launchFacebookLogin(sdk, config.data.configId);
    if (result.kind === 'cancelled') {
      setPhase('idle');
      onNotice({ kind: 'cancelled' });
      return;
    }
    setPhase('loading');
    try {
      setPicker(await pages.mutateAsync(result.code));
    } catch (error) {
      onNotice({
        kind: 'error',
        message: error instanceof ApiError ? error.message : t('common.unexpectedError'),
      });
    } finally {
      setPhase('idle');
    }
  };

  const loading = allowed && !sdkFailed && (!sdk || config.isPending);
  const hint = !allowed
    ? disabledReason
    : config.isError || sdkFailed
      ? t('settings.channels.facebookUnavailable')
      : phase === 'popup'
        ? t('settings.channels.waitingForPopup')
        : phase === 'loading'
          ? t('settings.channels.facebook.loadingPages')
          : undefined;

  return (
    <Stack gap={2} align="start">
      <Button
        label={t('settings.channels.facebook.connect')}
        isDisabled={!allowed || loading || sdkFailed || config.isError}
        isLoading={phase !== 'idle'}
        tooltip={disabledReason}
        onClick={() => void start()}
      />
      {hint ? (
        <Text color="secondary" size="sm" role="status">
          {hint}
        </Text>
      ) : null}
      {picker ? (
        <FacebookPagesDialog
          picker={picker}
          onClose={() => setPicker(null)}
          onConnected={(channels) => {
            setPicker(null);
            onNotice({ kind: 'success', channels });
          }}
        />
      ) : null}
    </Stack>
  );
}
