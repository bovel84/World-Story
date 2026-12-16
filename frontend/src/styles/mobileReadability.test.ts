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
  ['Salta il rapporto su carta beige', '#3a463f', '#eae3d5'],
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
  // Audit 15/12 residui: testi secondari e disabilitati misurati a 390 px.
  ['Leggi di più su carta', '#245c43', '#f7f3e9'],
  ['★ consigliata su riga selezionata', '#7a4f14', '#d7ebdb'],
  ['Sottotitolo salvataggio in Landing', '#4f5d55', '#fffdf7'],
  ['Nome nazione nel salvataggio', '#26382f', '#fffdf7'],
  ['Pulsante Anteprima disabilitato', '#35403a', '#e5e7e1'],
  ['Punti di forza nella scheda paese', '#1f6b3a', '#fffdf7'],
  ['Sfide iniziali nella scheda paese', '#8d2f27', '#fffdf7'],
  ['Aggiornamenti nelle Notizie', '#4f5d55', '#fffdf7'],
  ['Esito salvataggio positivo', '#1f5f3a', '#f7f3e9'],
  ['Esito salvataggio negativo', '#8d2f27', '#f7f3e9'],
  // Audit 16/12 notte — Nazione/Dossier e Rapporti strategici a 390 px.
  ['Riepilogo crisi su carta', '#34463c', '#fffdf7'],
  ['Stato vuoto Nazione su carta', '#34463c', '#fffdf7'],
  ['Approfondimenti richiudibili su carta', '#26382f', '#f3ecdd'],
  ['Voce di sezione Nazione su carta', '#34463c', '#fffdf7'],
  ['Intestazione gruppo Nazione su carta', '#4b3a8f', '#fffdf7'],
  ['Nota Nazione su carta', '#4f5d55', '#fffdf7'],
  ['Tecnologie possedute su carta', '#26382f', '#fffdf7'],
  ['Epilogo crisi su carta rosa', '#7a231e', '#f7e4e0'],
  ['Pulsante aliquota su carta', '#fffdf7', '#245c43'],
  ['Riga bilancio materiale su carta scura', '#e6eaff', '#101d31'],
  ['Chip risorsa su carta scura', '#86a79a', '#13241f'],
  ['Dominio arsenale su carta scura', '#cfc8e8', '#101d31'],
  ['Attenzione quadro su carta scura', '#eaf1ff', '#101d31'],
  ['Rapporto strategico occhiello su carta', '#4b3a8f', '#fff9ea'],
  ['Rapporto strategico stato critico su carta', '#9b2c2c', '#fff9ea'],
  ['Rapporto strategico stato attenzione su carta', '#7a5400', '#fff9ea'],
  ['Rapporto strategico stato stabile su carta', '#1f6b3a', '#fff9ea'],
  ['Rapporto strategico contesto su carta', '#4f5d55', '#fff9ea'],
  ['Rapporto strategico testo voce su carta', '#1f2b26', '#f7e4e0'],
  ['Rapporto strategico dettaglio voce su carta', '#4f5d55', '#f7e4e0'],
  ['Rapporto compatto stato su carta', '#604a23', '#fff9ea'],
  ['Rapporto compatto tono critico su carta', '#9d3d30', '#fff9ea'],
  ['Rapporto compatto tono opportunità su carta', '#1f6b3a', '#fff9ea'],
  ['Dossier ministro: nota su navy', '#7d8ea8', '#0f1a2c'],
  ['Dossier paese: effetto difficoltà su carta', '#916329', '#fffdf7'],
  ['Dossier provincia: tag su carta', '#675f52', '#f7f3e9'],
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
    // Regole dei residui: i colori verificati sono davvero nel CSS.
    expect(mobile).toMatch(/\.template-description-toggle\s*\{[^}]*color:\s*#245c43/);
    expect(mobile).toMatch(/\.country-selector \.country-recommended[\s\S]*?color:\s*#7a4f14/);
    expect(mobile).toMatch(/\.landing-save-identity[\s\S]*?color:\s*#4f5d55/);
    expect(mobile).toMatch(/\.forces-desk \.forze-organize button:disabled[\s\S]*?color:\s*#35403a/);
    // Audit 16/12: i colori verificati delle schermate Nazione e Rapporti sono nel CSS.
    expect(mobile).toMatch(/\.nation-empty\s*\{[^}]*color:\s*#34463c/);
    expect(mobile).toMatch(/\.nation-crisis-summary[\s\S]*?color:\s*#34463c/);
    expect(mobile).toMatch(/:is\(\.nation-deepdive, \.nation-synthesis-detail\) > summary[\s\S]*?background:\s*#f3ecdd/);
    expect(mobile).toMatch(/\.strategic-briefing \.strategic-briefing-kicker[\s\S]*?color:\s*#4b3a8f/);
    expect(mobile).toMatch(/\.strategic-briefing\.level-critical \.strategic-briefing-status[\s\S]*?color:\s*#9b2c2c/);
    expect(mobile).toMatch(/\.strategic-briefing \.strategic-briefing-text small[\s\S]*?color:\s*#4f5d55/);
    expect(mobile).toMatch(/\.nation-tax-actions button\s*\{[^}]*background:\s*#245c43/);
    expect(mobile).toMatch(/\.material-balance-row\s*\{[^}]*background:\s*#101d31/);
    expect(mobile).toMatch(/\.arms-domain h4\s*\{[^}]*color:\s*#4b3a8f/);
    expect(mobile).toMatch(/\.compact-briefing-list li\.tone-opportunity \.compact-briefing-label[\s\S]*?color:\s*#1f6b3a/);
  });

  it('ogni contenitore scorrevole riserva il footer e il footer è opaco', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
    const mobile = read('styles/operational-mobile-fixes.css');
    const diplomacy = read('styles/diplomacy-chat.css');
    expect(mobile).toMatch(/--ws-footer-h:\s*calc\(var\(--ws-rail-h/);
    expect(mobile).toMatch(/--ws-composer-h:\s*72px/);
    expect(mobile).toMatch(/\.country-selector\s*\{[\s\S]*?padding-bottom:\s*calc\(var\(--ws-country-footer-h\)/);
    expect(mobile).toMatch(/\.country-selector \.country-list\s*\{[\s\S]*?padding-bottom:\s*calc\(var\(--ws-country-footer-h\)/);
    expect(mobile).toMatch(/\.country-confirm-bar\s*\{[^}]*background:\s*#fffdf7/);
    expect(diplomacy).toMatch(/\.chat-messages\s*\{[^}]*padding-bottom:\s*calc\(var\(--ws-footer-h[^}]*var\(--ws-composer-h/);
    expect(diplomacy).toMatch(/\.chats-list\s*\{[^}]*padding-bottom:\s*calc\(var\(--ws-footer-h/);
    expect(mobile).toMatch(/\.game-shell-desk > \.nation-desk[\s\S]*?padding-bottom:\s*calc\(var\(--ws-footer-h\)/);
  });

  it('titoli e nomi non si spezzano a metà e i numeri della Tavola non hanno spazi', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
    const mobile = read('styles/operational-mobile-fixes.css');
    expect(mobile).toMatch(/\.template-name\s*\{[\s\S]*?text-wrap:\s*balance/);
    expect(mobile).toMatch(/\.template-name\s*\{[\s\S]*?word-break:\s*keep-all/);
    expect(mobile).toMatch(/\.forze-card-name[\s\S]*?overflow-wrap:\s*normal/);
    expect(mobile).toMatch(/\.council-board-measure-value[\s\S]*?letter-spacing:\s*0/);
    expect(mobile).toMatch(/\.council-board-measure-value[\s\S]*?font-variant-numeric:\s*tabular-nums/);
  });
});
