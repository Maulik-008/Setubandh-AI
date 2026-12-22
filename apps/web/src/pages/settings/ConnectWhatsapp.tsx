import { Button } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import type { ChannelResponse } from '@setubandh/shared';
import { useEffect, useImperativeHandle, useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../api/client';
import { useConnectWhatsapp, useWhatsappConfig } from '../../api/channels';
import {
  launchEmbeddedSignup,
  loadFacebookSdk,
  type FacebookSdk,
} from '../../channels/facebookSdk';

export type ConnectNotice =
  | { kind: 'success'; channel: ChannelResponse }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string };

type Phase = 'idle' | 'popup' | 'connecting';

/** Lets a channel card's Reconnect (M1-26) open the same flow from its own click. */
export interface ConnectHandle {
  start: () => void;
  isReady: boolean;
}

/**
 * Connect WhatsApp (M1-16): loads the Facebook SDK when shown to someone who may connect, opens
 * Embedded Signup from the click itself, and sends the code and ids to the API only when the
 * popup finished. Disabled, with the reason in words, for everyone else.
 */
export function ConnectWhatsapp({
  disabledReason,
  canLoad,
  variant,
  onNotice,
  ref,
  onReadyChange,
}: {
  /** Why the person cannot connect a new number (no permission, unverified email, limit). */
  disabledReason: string | undefined;
  /** May this person use Embedded Signup at all (Reconnect works at the limit too)? */
  canLoad: boolean;
  variant: 'primary' | 'secondary';
  onNotice: (notice: ConnectNotice | null) => void;
  ref?: Ref<ConnectHandle>;
  /** Tells the page when the flow can open, so a card's Reconnect is enabled only then. */
  onReadyChange?: (ready: boolean) => void;
}) {
  const { t } = useTranslation();
  const allowed = disabledReason === undefined;
  const config = useWhatsappConfig(canLoad);
  const connect = useConnectWhatsapp();
  const [sdk, setSdk] = useState<FacebookSdk | null>(null);
  const [sdkFailed, setSdkFailed] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');

  useEffect(() => {
    if (!canLoad || !config.data) return;
    let active = true;
    loadFacebookSdk(config.data.appId, config.data.graphVersion, config.data.sdkUrl).then(
      (loaded) => active && setSdk(loaded),
      () => active && setSdkFailed(true),
    );
    return () => {
      active = false;
    };
  }, [canLoad, config.data]);

  const start = async () => {
    if (!sdk || !config.data) return;
    onNotice(null);
    setPhase('popup');
    const result = await launchEmbeddedSignup(sdk, config.data.configId, config.data.sdkUrl);
    if (result.kind === 'cancelled') {
      setPhase('idle');
      onNotice({ kind: 'cancelled' });
      return;
    }
    if (result.kind === 'error') {
      setPhase('idle');
      onNotice({
        kind: 'error',
        message: t(
          result.reason === 'no_number'
            ? 'settings.channels.noNumber'
            : 'settings.channels.facebookError',
        ),
      });
      return;
    }
    setPhase('connecting');
    try {
      const channel = await connect.mutateAsync({
        code: result.code,
        wabaId: result.wabaId,
        phoneNumberId: result.phoneNumberId,
      });
      onNotice({ kind: 'success', channel });
    } catch (error) {
      onNotice({
        kind: 'error',
        message: error instanceof ApiError ? error.message : t('common.unexpectedError'),
      });
    } finally {
      setPhase('idle');
    }
  };

  const isReady = !!sdk && !!config.data && phase === 'idle';
  useImperativeHandle(ref, () => ({ start: () => void start(), isReady }));
  useEffect(() => onReadyChange?.(isReady), [isReady, onReadyChange]);

  const loading = allowed && !sdkFailed && (!sdk || config.isPending);
  const busy = phase !== 'idle';
  // The phase first: a Reconnect from a card runs this flow even when Connect is unavailable.
  const hint =
    phase === 'popup'
      ? t('settings.channels.waitingForPopup')
      : phase === 'connecting'
        ? t('settings.channels.connecting')
        : !allowed
          ? disabledReason
          : config.isError || sdkFailed
            ? t('settings.channels.facebookUnavailable')
            : loading
              ? t('settings.channels.loadingFacebook')
              : undefined;

  return (
    <Stack gap={2} align="start">
      <Button
        variant={variant}
        label={t('settings.channels.connectWhatsApp')}
        isDisabled={!allowed || loading || sdkFailed || config.isError}
        isLoading={busy}
        tooltip={disabledReason}
        onClick={() => void start()}
      />
      {hint ? (
        <Text color="secondary" size="sm" role="status">
          {hint}
        </Text>
      ) : null}
    </Stack>
  );
}
