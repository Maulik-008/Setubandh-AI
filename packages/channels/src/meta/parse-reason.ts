import type { z } from '@setubandh/shared';

/** First line of a Zod failure, without the offending values (they may be customer data). */
export function zodReason(error: z.ZodError): string {
  const issue = error.issues[0];
  return issue ? `${issue.path.join('.') || '(root)'}: ${issue.code}` : 'invalid';
}
