import i18n from 'i18next';
import { beforeAll, describe, expect, it } from 'vitest';
import en from '../../../i18n/en.json';
import { formatDuration } from './duration';

describe('formatDuration (M1-28)', () => {
  beforeAll(async () => {
    await i18n.init({
      lng: 'en',
      resources: { en: { translation: en } },
      interpolation: { escapeValue: false },
    });
  });

  it.each([
    [30, 'under 1 min'],
    [60, '1 min'],
    [59 * 60, '59 min'],
    [2 * 3600, '2 h'],
    [80 * 60, '1 h 20 min'],
    [27 * 3600, '1 d 3 h'],
    [48 * 3600, '2 d'],
    [990 * 3600 + 240, '41 d'],
  ])('%i seconds reads "%s"', (seconds, expected) => {
    expect(formatDuration(seconds, i18n.t)).toBe(expected);
  });
});
