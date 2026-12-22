import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import {
  NOTIFICATION_CHANNELS,
  type NotificationChannel,
  type NotificationPreferenceRow,
} from '@setubandh/shared';
import { Fragment, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../api/client';
import { useNotificationPreferences, useSetNotificationPreference } from '../../api/notifications';
import { pushDevice, type PushState } from '../../notifications/push';
import { SettingsSection } from './SettingsSection';

/**
 * Notifications (M1-29, plan §4.5): this device's browser push, then one switch per event and
 * delivery channel. Each switch saves at once; turning one off leaves the others alone.
 */
export function NotificationsSection() {
  const { t } = useTranslation();
  const prefs = useNotificationPreferences();
  return (
    <SettingsSection
      title={t('notifications.settings.title')}
      description={t('notifications.settings.lead')}
    >
      {prefs.isLoadingError ? (
        <Banner
          status="error"
          title={
            prefs.error instanceof ApiError ? prefs.error.message : t('settings.pageLoadFailed')
          }
          endContent={<Button label={t('routeError.retry')} onClick={() => void prefs.refetch()} />}
        />
      ) : !prefs.data ? (
        <Skeleton height={160} />
      ) : (
        <Stack gap={5}>
          <PushDevice publicKey={prefs.data.push.publicKey} />
          <Divider />
          <Stack gap={4}>
            {prefs.data.preferences.map((row, i) => (
              <Fragment key={row.event}>
                {i > 0 ? <Divider /> : null}
                <EventRow row={row} />
              </Fragment>
            ))}
          </Stack>
        </Stack>
      )}
    </SettingsSection>
  );
}

function EventRow({ row }: { row: NotificationPreferenceRow }) {
  const { t } = useTranslation();
  const showToast = useToast();
  const set = useSetNotificationPreference();
  const [pending, setPending] = useState<NotificationChannel | null>(null);
  const event = t(`notifications.events.${row.event}.title`);
  const channels = NOTIFICATION_CHANNELS.filter((c) => row.channels[c] !== undefined);

  const change = (channel: NotificationChannel, enabled: boolean) => {
    setPending(channel);
    set.mutate(
      { event: row.event, channel, enabled },
      {
        onError: (error) =>
          showToast({
            body:
              error instanceof ApiError ? error.message : t('notifications.settings.saveFailed'),
            type: 'error',
          }),
        onSettled: () => setPending(null),
      },
    );
  };

  // A fieldset names the group, so each short switch label ("In app") is read with its event.
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      {/* The legend must be the fieldset's first child to name the group. */}
      <legend className="mb-3 p-0">
        <Stack gap={1}>
          <Heading level={3}>{event}</Heading>
          <Text color="secondary">{t(`notifications.events.${row.event}.lead`)}</Text>
        </Stack>
      </legend>
      <Stack direction="horizontal" gap={5} wrap="wrap">
        {channels.map((channel) => {
          const soundBlocked = channel === 'sound' && row.channels.inApp === false;
          return (
            <Switch
              key={channel}
              label={t(`notifications.channels.${channel}`)}
              value={row.channels[channel] === true && !soundBlocked}
              isLoading={pending === channel}
              isDisabled={soundBlocked}
              disabledMessage={
                soundBlocked ? t('notifications.settings.soundNeedsInApp') : undefined
              }
              onChange={(enabled) => change(channel, enabled)}
            />
          );
        })}
      </Stack>
    </fieldset>
  );
}

function PushDevice({ publicKey }: { publicKey: string | null }) {
  const { t } = useTranslation();
  const showToast = useToast();
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void pushDevice
      .state(publicKey)
      .then((s) => live && setState(s))
      .catch(() => live && setState('unsupported'));
    return () => {
      live = false;
    };
  }, [publicKey]);

  const run = async (action: () => Promise<PushState>) => {
    setBusy(true);
    try {
      setState(await action());
    } catch {
      showToast({ body: t('notifications.push.failed'), type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  if (state === null) return <Skeleton height={48} />;
  const text = t(`notifications.push.${state}`);
  return (
    <Stack direction="horizontal" gap={4} justify="between" align="center" wrap="wrap">
      <Stack gap={1}>
        <Heading level={3}>{t('notifications.push.title')}</Heading>
        <Text color="secondary">{text}</Text>
      </Stack>
      {state === 'off' && publicKey ? (
        <Button
          label={t('notifications.push.turnOn')}
          isLoading={busy}
          onClick={() => void run(() => pushDevice.turnOn(publicKey))}
        />
      ) : null}
      {state === 'on' ? (
        <Button
          label={t('notifications.push.turnOff')}
          isLoading={busy}
          onClick={() => void run(pushDevice.turnOff)}
        />
      ) : null}
    </Stack>
  );
}
