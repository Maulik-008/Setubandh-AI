import type { ChannelType } from '@setubandh/shared';
import type { CategoryHue } from '@setubandh/ui';
import { Camera, MessageCircle, MessagesSquare, type LucideIcon } from 'lucide-react';

/** One Lucide icon per channel type, used everywhere a channel is shown (Lucide has no brand marks). */
export const CHANNEL_ICON: Record<ChannelType, LucideIcon> = {
  whatsapp: MessageCircle,
  instagram: Camera,
  messenger: MessagesSquare,
};

/** Each channel keeps one category hue across the app: WhatsApp emerald, Instagram coral, Messenger blue. */
export const CHANNEL_HUE: Record<ChannelType, CategoryHue> = {
  whatsapp: 'emerald',
  instagram: 'coral',
  messenger: 'blue',
};
