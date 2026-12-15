/**
 * Audit 15/12 — contrasto dei testi secondari e dei controlli di gioco.
 * Le coppie sono quelle dichiarate nel CSS dell'edizione chiara/mobile; il test
 * fallisce se qualcuno torna a un colore sotto WCAG AA (4,5:1).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function luminance(hex: string): number {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean;
  const [r, g, b] = [0, 2, 4]
    .map(i => parseInt(full.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(foreground: string, background: string): number {
  const a = luminance(foreground);
  const b = luminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

const PAIRS: Array<[string, string, string]> = [
  ['Salta il briefing su carta beige', '#3a463f', '#eae3d5'],
  ['Stato OPERATIVA su carta', '#1f5f3a', '#eef7f0'],
  ['Stato attenzione su carta', '#6b4a12', '#fff7e6'],
  ['Stato critico su carta', '#8d2f27', '#fff1ee'],
  ['Conti delle forze su carta', '#26382f', '#fffdf7'],
  ['Badge nav cifra bianca', '#ffffff', '#9f3028'],
  ['Badge non letti chat', '#ffffff', '#9f3028'],
  ['Pulsante primario diplomazia', '#fffdf7', '#245c43'],
  ['Pulsante primario disabilitato', '#3f5147', '#dfe6dc'],
  ['Attribuzione mappa', '#284235', '#fffdf7'],
  ['Controllo mappa disabilitato', '#576d60', '#fffdf7'],
];

describe('Audit 15/12 — contrasto ≥ 4,5:1', () => {
  it.each(PAIRS)('%s', (_label, foreground, background) => {
    expect(contrastRatio(foreground, background)).toBeGreaterThanOrEqual(4.5);
  });

  it('le regole CSS contengono i colori verificati', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
    const editorial = read('editorial.css');
    const mobile = read('styles/operational-mobile-fixes.css');
    const diplomacy = read('styles/diplomacy-chat.css');
    expect(editorial).toMatch(/\.opening-skip\s*\{[^}]*color:\s*#3a463f/);
    expect(mobile).toMatch(/\.op-status\.tone-positive\s*\{[^}]*color:\s*#1f5f3a/);
    expect(mobile).toMatch(/\.game-shell-rail \.rail-badge[\s\S]*?-webkit-text-fill-color:\s*#ffffff/);
    expect(diplomacy).toMatch(/\.btn-create-group-chat[\s\S]*?background:\s*#245c43/);
    expect(mobile).toMatch(/\.map-attribution\s*\{[^}]*background:\s*#fffdf7/);
  });
});
