import { describe, expect, it } from 'vitest';
import { flagEmojiFor, hasFlagCode } from './flagEmoji';

describe('bandiere — solo dove la nazione è giusta', () => {
  it('usa le emoji corrette per Italia, Vaticano e San Marino', () => {
    expect(flagEmojiFor('ITA')).toBe('🇮🇹');
    expect(flagEmojiFor('VAT')).toBe('🇻🇦');
    expect(flagEmojiFor('SMR')).toBe('🇸🇲');
  });

  it('la provincia Vatican della mappa Pax non prende la bandiera italiana', () => {
    expect(flagEmojiFor('ITA', 'Vatican')).toBe('🇻🇦');
    expect(flagEmojiFor('ITA', 'Vaticano')).toBe('🇻🇦');
    expect(flagEmojiFor('SMR', 'San Marino')).toBe('🇸🇲');
    expect(flagEmojiFor('ITA', 'Rome')).toBe('🇮🇹');
  });

  it('codici sconosciuti o inventati non producono segnaposto né lettere', () => {
    expect(flagEmojiFor('ZZZ')).toBe('');
    expect(flagEmojiFor('ITA1', 'Atlantide')).toBe('');
    expect(flagEmojiFor('')).toBe('');
    expect(flagEmojiFor(null)).toBe('');
    expect(hasFlagCode('ZZZ')).toBe(false);
    expect(hasFlagCode('VAT')).toBe(true);
  });
});
