import { WA_TEMPLATE_STATUSES } from './channels';
import { z } from './zod';

// WhatsApp message templates in the inbox (M1-22; requirements FR-TPL-01, FR-TPL-04). Templates are
// synced from the business's WABA; the composer sends an approved one when the window is closed.

/** A template's components as Meta returns them (`GET /{waba-id}/message_templates`). */
export interface TemplateComponent {
  type?: string;
  format?: string;
  text?: string;
  buttons?: { type?: string; text?: string; url?: string }[];
  [key: string]: unknown;
}

export interface TemplateSource {
  components: readonly TemplateComponent[] | readonly Record<string, unknown>[];
}

/** One variable to fill: where it lives and its key (`1` for `{{1}}`, `first_name` for named). */
export interface TemplatePlaceholder {
  part: 'header' | 'body';
  key: string;
}

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
const HAS_PLACEHOLDER = /\{\{\s*[A-Za-z0-9_]+\s*\}\}/;

const componentsOf = (t: TemplateSource) => t.components as readonly TemplateComponent[];
const partOf = (t: TemplateSource, type: string) =>
  componentsOf(t).find((c) => String(c.type).toUpperCase() === type);

function keysIn(text: string | undefined): string[] {
  if (!text) return [];
  const keys: string[] = [];
  for (const match of text.matchAll(PLACEHOLDER)) {
    if (!keys.includes(match[1]!)) keys.push(match[1]!);
  }
  // Positional variables are sent by number, whatever order they appear in.
  return keys.every((k) => /^\d+$/.test(k)) ? keys.sort((a, b) => Number(a) - Number(b)) : keys;
}

const textHeader = (t: TemplateSource) => {
  const header = partOf(t, 'HEADER');
  return header && String(header.format ?? 'TEXT').toUpperCase() === 'TEXT' ? header : undefined;
};

/** Header-text variables first, then body variables, each in the order Meta expects them. */
export function templatePlaceholders(t: TemplateSource): TemplatePlaceholder[] {
  return [
    ...keysIn(textHeader(t)?.text).map((key) => ({ part: 'header' as const, key })),
    ...keysIn(partOf(t, 'BODY')?.text).map((key) => ({ part: 'body' as const, key })),
  ];
}

/** Why a template cannot be sent from the inbox, or null when it can. */
export function templateUnsendableReason(t: TemplateSource): string | null {
  const header = partOf(t, 'HEADER');
  const headerFormat = header ? String(header.format ?? 'TEXT').toUpperCase() : null;
  const buttons = partOf(t, 'BUTTONS')?.buttons ?? [];
  const plainButton = (b: { type?: string; url?: string }) => {
    const type = String(b.type ?? '').toUpperCase();
    if (type === 'QUICK_REPLY' || type === 'PHONE_NUMBER') return true;
    return type === 'URL' && !HAS_PLACEHOLDER.test(b.url ?? '');
  };
  if ((headerFormat && headerFormat !== 'TEXT') || !buttons.every(plainButton)) {
    return 'This template needs a file, code or link for each send, so it cannot be sent from the inbox yet.';
  }
  if (!partOf(t, 'BODY')?.text) return 'This template has no text to send.';
  return null;
}

/** The text the customer reads: header, body and footer with the variables filled in. */
export function renderTemplate(t: TemplateSource, values: readonly string[]): string {
  const placeholders = templatePlaceholders(t);
  const fill = (part: 'header' | 'body', text: string | undefined) =>
    (text ?? '').replace(PLACEHOLDER, (whole, key: string) => {
      const index = placeholders.findIndex((p) => p.part === part && p.key === key);
      const value = index >= 0 ? values[index] : undefined;
      return value ? value : whole;
    });
  return [
    fill('header', textHeader(t)?.text),
    fill('body', partOf(t, 'BODY')?.text),
    partOf(t, 'FOOTER')?.text ?? '',
  ]
    .map((s) => s.trim())
    .filter(Boolean)
    .join('\n\n');
}

/** The text parts of a template, for the picker's preview. */
export function templateTextParts(t: TemplateSource) {
  return componentsOf(t)
    .filter((c) => ['HEADER', 'BODY', 'FOOTER'].includes(String(c.type).toUpperCase()))
    .map((c) => ({
      type: String(c.type).toUpperCase(),
      ...(c.format ? { format: String(c.format) } : {}),
      ...(typeof c.text === 'string' ? { text: c.text } : {}),
    }));
}

/** Meta refuses variables with new lines, tabs or more than four spaces in a row (error 132018). */
export const TEMPLATE_VARIABLE_MAX = 1024;
export const templateVariableSchema = z
  .string()
  .trim()
  .min(1, 'Fill in this value.')
  .max(TEMPLATE_VARIABLE_MAX)
  .refine((v) => !/[\n\t]/.test(v), 'Use one line, without tabs.')
  .refine((v) => !/ {5,}/.test(v), 'Use at most four spaces in a row.');

/** `GET /v1/conversations/:id/templates`: approved templates the picker offers. */
export const inboxTemplateSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    language: z.string(),
    category: z.string().nullable(),
    status: z.enum(WA_TEMPLATE_STATUSES),
    /** The template with its variables still showing, e.g. "Hi {{1}}, your order {{2}} …". */
    text: z.string(),
    placeholders: z.array(z.object({ part: z.enum(['header', 'body']), key: z.string() })),
    /** Header, body and footer text, for the live preview (`renderTemplate`). */
    components: z.array(
      z.object({ type: z.string(), format: z.string().optional(), text: z.string().optional() }),
    ),
    unsendableReason: z.string().nullable(),
  })
  .openapi('InboxTemplate');
export type InboxTemplate = z.infer<typeof inboxTemplateSchema>;

export const inboxTemplateListResponseSchema = z
  .object({ data: z.array(inboxTemplateSchema) })
  .openapi('InboxTemplateList');
export type InboxTemplateListResponse = z.infer<typeof inboxTemplateListResponseSchema>;
