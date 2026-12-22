// Help article addresses (M1-35). Kept apart from the article text so the router and the screens
// that link here do not load it.

export const HELP_SLUGS = [
  'connect-whatsapp',
  'connect-facebook-instagram',
  'invite-your-team',
  '24-hour-window',
] as const;
export type HelpSlug = (typeof HELP_SLUGS)[number];

/** The only way to link to an article, so a renamed slug fails the type check. */
export const helpPath = (slug: HelpSlug) => `/help/${slug}`;
