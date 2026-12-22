/**
 * The name to draw avatar initials from (redesign phase 0). Astryx takes the first character of
 * each word, so "Visitor #1239" drew "V#" and a phone number drew digits. Keep only the words
 * that start with a letter; with none left, return '' so the avatar shows its plain glyph.
 * Pass the full name as `alt` so assistive technology still hears it.
 */
export function avatarName(name: string | null | undefined): string {
  if (!name) return '';
  return name
    .split(/\s+/)
    .filter((word) => /^\p{L}/u.test(word))
    .join(' ');
}
