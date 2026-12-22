import { Avatar } from '@astryxdesign/core/Avatar';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Text } from '@astryxdesign/core/Text';
import { avatarName, BrandLockup, StatTile, StatusPill, type StatusPillTone } from '@setubandh/ui';
import { Clock, Inbox, UserRoundX } from 'lucide-react';
import { useState } from 'react';
import { ChannelChip, ChannelWindow } from '../channels/ChannelChip';
import { DemoSection } from './DemoSection';

/** A fixed clock so the rings and their screenshots never move. */
const NOW = new Date('2026-06-01T12:00:00Z');
const hoursFromNow = (h: number) => new Date(NOW.getTime() + h * 3_600_000).toISOString();

const RINGS = [
  { label: '20h left', type: 'whatsapp', expires: hoursFromNow(20) },
  { label: '9h left', type: 'instagram', expires: hoursFromNow(9) },
  { label: '1h left', type: 'messenger', expires: hoursFromNow(1) },
  { label: 'Window closed', type: 'whatsapp', expires: hoursFromNow(-3) },
  { label: 'No message yet', type: 'messenger', expires: null },
] as const;

const STATES: { tone: StatusPillTone; label: string }[] = [
  { tone: 'success', label: 'Connected' },
  { tone: 'warning', label: 'Needs attention' },
  { tone: 'error', label: 'Suspended' },
  { tone: 'info', label: 'Trialing' },
  { tone: 'neutral', label: 'Disconnected' },
];

/** Redesign phase 0: the shared kit every screen is rebuilt from. */
export function KitSection() {
  const [view, setView] = useState('all');
  return (
    <DemoSection
      eyebrow="Kit"
      title="Pieces every screen shares"
      description="The lockup, channel chips, the 24-hour window ring, status pills, stat tile families and pill tabs."
    >
      <div className="flex flex-col gap-6" data-testid="kit-section">
        <div className="flex flex-wrap items-center gap-6">
          <BrandLockup />
          <BrandLockup size="sm" />
          <BrandLockup size="sm" hasWordmark={false} />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {(['whatsapp', 'instagram', 'messenger'] as const).map((type) => (
            <span
              key={type}
              className="inline-flex items-center gap-2 rounded-full border border-border py-1 pr-3 pl-1"
            >
              <ChannelChip type={type} />
              <Text size="sm">
                {type === 'whatsapp'
                  ? 'WhatsApp'
                  : type === 'instagram'
                    ? 'Instagram'
                    : 'Messenger'}
              </Text>
            </span>
          ))}
        </div>
        <ul className="flex flex-wrap gap-5" aria-label="Window ring states">
          {RINGS.map((ring) => (
            <li key={ring.label} className="flex items-center gap-2">
              <ChannelWindow type={ring.type} windowExpiresAt={ring.expires} now={NOW} size={36} />
              <span className="font-mono text-[12px] text-secondary tabular-nums">
                {ring.label}
              </span>
            </li>
          ))}
        </ul>
        <ul className="flex flex-wrap gap-2" aria-label="Status pills">
          {STATES.map((state) => (
            <li key={state.tone}>
              <StatusPill tone={state.tone}>{state.label}</StatusPill>
            </li>
          ))}
        </ul>
        <div className="grid gap-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
          <StatTile
            variant="featured"
            hue="amber"
            icon={Inbox}
            label="Needs reply"
            value={12}
            hint="Oldest waiting 42 min"
          />
          <StatTile icon={UserRoundX} hue="coral" label="Unassigned" value={4} />
          <StatTile
            variant="minimal"
            icon={Clock}
            hue="teal"
            label="Median first reply"
            value="3m 10s"
          />
        </div>
        <div className="flex flex-wrap items-center gap-6">
          <SegmentedControl label="Conversation view" value={view} onChange={setView}>
            <SegmentedControlItem value="all" label="All" />
            <SegmentedControlItem value="mine" label="Mine" />
            <SegmentedControlItem value="unassigned" label="Unassigned" />
          </SegmentedControl>
          <span className="flex items-center gap-3">
            <Avatar name={avatarName('Visitor #1239')} alt="Visitor #1239" tooltip={false} />
            <Avatar name={avatarName('Asha Mehta')} alt="Asha Mehta" tooltip={false} />
            <Avatar name={avatarName('+91 98765 43210')} alt="+91 98765 43210" tooltip={false} />
          </span>
        </div>
      </div>
    </DemoSection>
  );
}
