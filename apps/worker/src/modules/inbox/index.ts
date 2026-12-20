// Public entry of the worker's inbox module.
export { InboxModule } from './inbox.module';
export {
  InboxRepository,
  type ChannelRef,
  type EchoOutcome,
  type InboundMessage,
  type SenderProfile,
  type MessageOutcome,
  type StatusOutcome,
  type StoredMessage,
} from './inbox.repository';
