import { Avatar } from '@astryxdesign/core/Avatar';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Token } from '@astryxdesign/core/Token';
import { Tokenizer } from '@astryxdesign/core/Tokenizer';
import { createStaticSource } from '@astryxdesign/core/Typeahead';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  CONTACT_TAGS_MAX,
  contactNameSchema,
  z,
  type ContactConversation,
  type ContactResponse,
} from '@setubandh/shared';
import { CATEGORY_BADGE_VARIANT, LineIcon } from '@setubandh/ui';
import { Pencil } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../../../api/client';
import { useContact, useUpdateContact } from '../../../../api/contacts';
import { FormError } from '../../../../components/FormError';
import { TextField } from '../../../../components/TextField';
import { useCan } from '../../../../workspace/WorkspaceProvider';
import { channelHue } from '../ConversationRow';
import { formatActivity } from '../format';

interface Props {
  contactId: string;
  /** The open conversation: marked in the list of the contact's conversations. */
  conversationId: string;
}

/**
 * The contact panel (M1-27; plan §4.4, FR-INBOX-48): name (editable with `contacts.edit`), how the
 * customer is known on each channel, first seen, tags and their conversations on any channel.
 * The same content is the 2xl rail and the drawer below it.
 */
export function ContactPanel({ contactId, conversationId }: Props) {
  const { t } = useTranslation();
  const query = useContact(contactId);

  if (query.isError && !query.data) {
    const gone = query.error instanceof ApiError && query.error.status === 404;
    return (
      <Banner
        status={gone ? 'info' : 'error'}
        title={gone ? t('inbox.contact.missing') : t('inbox.contact.loadFailed')}
        endContent={
          gone ? undefined : (
            <Button label={t('routeError.retry')} onClick={() => void query.refetch()} />
          )
        }
      />
    );
  }
  if (!query.data) {
    return (
      <Stack gap={3} aria-busy="true" aria-label={t('inbox.contact.loading')}>
        <Skeleton height={44} />
        <Skeleton height={72} />
        <Skeleton height={96} />
      </Stack>
    );
  }
  return <ContactDetails contact={query.data} conversationId={conversationId} />;
}

function ContactDetails({
  contact,
  conversationId,
}: {
  contact: ContactResponse;
  conversationId: string;
}) {
  const { t, i18n } = useTranslation();
  const firstSeen = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(
    new Date(contact.firstSeenAt),
  );
  return (
    <span className="flex flex-col gap-6">
      <NameBlock contact={contact} />
      <dl className="grid grid-cols-1 gap-y-1">
        {contact.identities.map((identity) => (
          <Fact
            key={`${identity.channelType}:${identity.channelName}:${identity.value ?? ''}`}
            label={
              <span className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={CATEGORY_BADGE_VARIANT[channelHue(identity.channelType)]}
                  label={t(`inbox.channels.${identity.channelType}`)}
                />
                <Text color="secondary" size="sm">
                  {identity.channelName}
                </Text>
              </span>
            }
          >
            {identity.value ? (
              <span
                className={
                  identity.channelType === 'whatsapp'
                    ? 'font-mono text-sm tabular-nums break-all'
                    : 'text-sm break-all'
                }
              >
                {identity.value}
              </span>
            ) : (
              <Text color="secondary" size="sm">
                {t('inbox.contact.noHandle')}
              </Text>
            )}
          </Fact>
        ))}
        <Fact
          label={
            <Text color="secondary" size="sm">
              {t('inbox.contact.firstSeen')}
            </Text>
          }
        >
          <span className="text-sm">{firstSeen}</span>
        </Fact>
      </dl>
      <TagsField contact={contact} />
      <Conversations items={contact.conversations} current={conversationId} />
    </span>
  );
}

const nameFormSchema = z.object({ name: contactNameSchema });
type NameForm = z.infer<typeof nameFormSchema>;

/** The name, with an inline editor for members who may edit contacts. */
function NameBlock({ contact }: { contact: ContactResponse }) {
  const { t } = useTranslation();
  const canEdit = useCan('contacts.edit');
  const [isEditing, setEditing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const update = useUpdateContact(contact.id);
  const form = useForm<NameForm>({
    resolver: zodResolver(nameFormSchema),
    defaultValues: { name: contact.name },
  });

  const start = () => {
    form.reset({ name: contact.name });
    setError(null);
    setEditing(true);
  };
  const onSubmit = form.handleSubmit(async ({ name }) => {
    setError(null);
    try {
      await update.mutateAsync({ name });
      setEditing(false);
    } catch (e) {
      setError(e);
    }
  });

  if (isEditing) {
    return (
      <form onSubmit={(e) => void onSubmit(e)} noValidate className="flex flex-col gap-3">
        <FormError error={error} />
        <TextField
          control={form.control}
          name="name"
          label={t('inbox.contact.nameLabel')}
          autoComplete="off"
          hasAutoFocus
        />
        <span className="flex flex-wrap gap-2">
          <Button
            type="submit"
            size="sm"
            label={t('inbox.contact.saveName')}
            isLoading={form.formState.isSubmitting}
          />
          <Button size="sm" label={t('inbox.contact.cancel')} onClick={() => setEditing(false)} />
        </span>
      </form>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-3">
      <Avatar name={contact.name} size="md" tooltip={false} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Heading level={3}>
          <span className="break-words">{contact.name}</span>
        </Heading>
        {contact.phone ? (
          <span className="font-mono text-xs text-secondary tabular-nums">{contact.phone}</span>
        ) : null}
      </span>
      {canEdit ? (
        <Button
          size="sm"
          icon={<LineIcon icon={Pencil} />}
          label={t('inbox.contact.editName')}
          isIconOnly
          onClick={start}
        />
      ) : null}
    </span>
  );
}

interface TagItem {
  id: string;
  label: string;
}
const toItems = (tags: string[]): TagItem[] => tags.map((tag) => ({ id: tag, label: tag }));
const NO_SUGGESTIONS = createStaticSource<TagItem>([]);

/** Free-text tags, saved as soon as one is added or removed. */
function TagsField({ contact }: { contact: ContactResponse }) {
  const { t } = useTranslation();
  const canEdit = useCan('contacts.edit');
  const update = useUpdateContact(contact.id);
  const [error, setError] = useState<unknown>(null);
  // While a save is in flight it shows what was asked for; then the server's list (ours, or a
  // teammate's edit that arrived through realtime).
  const tags = toItems(
    update.isPending && update.variables.tags ? update.variables.tags : contact.tags,
  );
  const save = (next: TagItem[]) => {
    setError(null);
    update.mutate({ tags: next.map((item) => item.label) }, { onError: setError });
  };

  if (!canEdit) {
    return (
      <span className="flex flex-col gap-2">
        <Text color="secondary" size="sm">
          {t('inbox.contact.tags')}
        </Text>
        {tags.length ? (
          <span className="flex flex-wrap gap-2">
            {tags.map((tag) => (
              <Token key={tag.id} label={tag.label} />
            ))}
          </span>
        ) : (
          <Text color="secondary" size="sm">
            {t('inbox.contact.noTags')}
          </Text>
        )}
      </span>
    );
  }
  return (
    <span className="flex flex-col gap-2">
      <Tokenizer<TagItem>
        label={t('inbox.contact.tags')}
        description={t('inbox.contact.tagsHelp', { max: CONTACT_TAGS_MAX })}
        placeholder={t('inbox.contact.addTag')}
        searchSource={NO_SUGGESTIONS}
        value={tags}
        onChange={save}
        hasCreate
        // Nothing to look up: Enter works the moment the tag is typed.
        debounceMs={0}
        maxEntries={CONTACT_TAGS_MAX}
        emptySearchText=""
        presentation="popover"
        width="100%"
      />
      <FormError error={error} />
    </span>
  );
}

/** The contact's conversations on any channel, newest first; the open one is marked. */
function Conversations({ items, current }: { items: ContactConversation[]; current: string }) {
  const { t, i18n } = useTranslation();
  const now = new Date();
  return (
    <section aria-labelledby="contact-conversations" className="flex flex-col gap-2">
      <Heading level={4} id="contact-conversations">
        {t('inbox.contact.conversations')}
      </Heading>
      <ul className="flex flex-col gap-1">
        {items.map((c) => {
          const isCurrent = c.id === current;
          const status =
            c.status === 'resolved' ? t('inbox.views.resolved') : t('inbox.contact.open');
          return (
            <li key={c.id}>
              <span className="flex flex-col gap-1 rounded-[12px] px-2 py-2">
                <span className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={CATEGORY_BADGE_VARIANT[channelHue(c.channel.type)]}
                    label={t(`inbox.channels.${c.channel.type}`)}
                  />
                  {isCurrent ? (
                    <Text size="sm" weight="semibold" aria-current="page">
                      {t('inbox.contact.thisConversation')}
                    </Text>
                  ) : (
                    <Link href={`/inbox/${c.id}`}>
                      {t('inbox.contact.openConversation', { status })}
                    </Link>
                  )}
                  <span className="ms-auto font-mono text-xs text-secondary tabular-nums">
                    {formatActivity(c.lastActivityAt, now, i18n.language)}
                  </span>
                </span>
                {c.lastMessagePreview ? (
                  <Text color="secondary" size="sm" maxLines={1}>
                    {c.lastMessagePreview}
                  </Text>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd className="mb-3 last:mb-0">{children}</dd>
    </>
  );
}
