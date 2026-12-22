import { useTranslation } from 'react-i18next';
import { useChannels } from '../api/channels';
import { useWorkspace } from '../workspace/WorkspaceProvider';

/** The top bar's context line: the workspace and how many channels it has connected. */
export function useWorkspaceLine(): string | undefined {
  const { t } = useTranslation();
  const { active } = useWorkspace();
  const channels = useChannels().data?.channels;
  if (!active) return undefined;
  if (!channels) return active.name;
  const count = channels.filter((c) => c.status !== 'disconnected').length;
  return `${active.name} · ${t('shell.channelCount', { count })}`;
}
