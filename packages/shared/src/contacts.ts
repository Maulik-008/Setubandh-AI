import { CHANNEL_TYPES } from './channels';
import { CONVERSATION_STATUSES } from './enums';
import { z } from './zod';

/**
 * The contact panel (M1-27; plan §4.4, FR-INBOX-48, FR-CON-02 subset): name, how the contact is
 * known on each channel, tags, first seen and the same contact's conversations.
 */

export const CONTACT_NAME_MAX = 120;
export const CONTACT_TAG_MAX = 32;
export const CONTACT_TAGS_MAX = 20;
/** Conversations listed in the panel, newest first. */
export const CONTACT_CONVERSATIONS_MAX = 20;

export const contactParamsSchema = z.object({ id: z.uuid() }).strict();

export const contactNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter a name.')
  .max(CONTACT_NAME_MAX, `Keep the name to ${CONTACT_NAME_MAX} characters.`);

/** Free-text tags; a tag typed twice in another case is kept once, as first written. */
export const contactTagsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, 'A tag cannot be empty.')
      .max(CONTACT_TAG_MAX, `Keep each tag to ${CONTACT_TAG_MAX} characters.`),
  )
  .max(CONTACT_TAGS_MAX, `A contact can have up to ${CONTACT_TAGS_MAX} tags.`)
  .transform((tags) => {
    const seen = new Set<string>();
    return tags.filter((tag) => {
      const key = tag.toLocaleLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });

/** `PATCH /v1/contacts/:id`: the name, the tags, or both. */
export const updateContactRequestSchema = z
  .object({ name: contactNameSchema.optional(), tags: contactTagsSchema.optional() })
  .strict()
  .refine((body) => body.name !== undefined || body.tags !== undefined, {
    message: 'Send a name or tags.',
  });
export type UpdateContactRequest = z.infer<typeof updateContactRequestSchema>;

export const contactIdentitySchema = z.object({
  channelType: z.enum(CHANNEL_TYPES),
  channelName: z.string(),
  /** The WhatsApp number, the Instagram `@username` or the Messenger profile name. */
  value: z.string().nullable(),
});
export type ContactIdentity = z.infer<typeof contactIdentitySchema>;

export const contactConversationSchema = z.object({
  id: z.uuid(),
  status: z.enum(CONVERSATION_STATUSES),
  channel: z.object({ id: z.uuid(), type: z.enum(CHANNEL_TYPES), name: z.string() }),
  lastActivityAt: z.iso.datetime(),
  lastMessagePreview: z.string().nullable(),
});
export type ContactConversation = z.infer<typeof contactConversationSchema>;

export const contactResponseSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  phone: z.string().nullable(),
  tags: z.array(z.string()),
  firstSeenAt: z.iso.datetime(),
  identities: z.array(contactIdentitySchema),
  /** Only the conversations the member may see, newest first, at most 20. */
  conversations: z.array(contactConversationSchema),
});
export type ContactResponse = z.infer<typeof contactResponseSchema>;
