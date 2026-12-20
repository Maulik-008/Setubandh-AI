import type { ChannelType } from '@setubandh/shared';
import { Camera, MessageCircle, MessagesSquare, type LucideIcon } from 'lucide-react';

/** One Lucide icon per channel type, used everywhere a channel is shown (Lucide has no brand marks). */
export const CHANNEL_ICON: Record<ChannelType, LucideIcon> = {
  whatsapp: MessageCircle,
  instagram: Camera,
  messenger: MessagesSquare,
};
