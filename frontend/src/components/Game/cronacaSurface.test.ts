/**
 * A2 — Contrasto reale della Cronaca, misurato sul CSS servito.
 * =============================================================
 * Il tema chiaro dell'edizione (carta `#fffdf7`/`#f8f8f1`, inchiostro
 * `#26382f`, accento `#34664e`) caricava `light-palette.css` DOPO `index.css`:
 * la regola generica `.world-news-panel .event-feed-item :is(strong, span,
 * small)` colorava di scuro anche il testo dei badge (pensati chiari su fondo
 * scuro) e il testo chiaro dei dispacci restava chiaro sulla carta. Il
 * risultato era un contrasto da 1:1 a schermo, invisibile a un test che si
 * limitasse a cercare le classi.
 *
 * Qui si estraggono le dichiarazioni CSS reali, si fondono nell'ordine di
 * caricamento (`index.css` → `light-palette.css`) e si calcola il rapporto
 * WCAG sui valori effettivi. Stessa formula di `dispatchSurface.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const SRC = join(__dirname, '..', '..');
const read = (name: string) => readFileSync(join(SRC, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const lin = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string): number => {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
  const [r, g, b] = [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
const ratio = (fg: string, bg: string): number => {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

/** Dichiarazioni di un selettore esatto, nell'ordine in cui compaiono. */
function declarations(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  const block = /([^{}]*)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = block.exec(css))) {
    if (!match[1].split(',').map(part => part.trim()).includes(selector)) continue;
    for (const decl of match[2].split(';')) {
      const index = decl.indexOf(':');
      if (index < 0) continue;
      const property = decl.slice(0, index).trim().toLowerCase();
      if (!property || property.startsWith('@')) continue;
      out[property] = decl.slice(index + 1).trim().replace(/\s*!important\s*$/i, '');
    }
  }
  return out;
}

const indexCss = read('index.css');
const lightCss = read('styles/light-palette.css');
const effective = (selector: string) => ({ ...declarations(indexCss, selector), ...declarations(lightCss, selector) });
const color = (selector: string, property: string) => {
  const value = effective(selector)[property];
  expect(value, `${selector} deve dichiarare ${property}`).toMatch(/^#[0-9a-f]{6}$/i);
  return value as string;
};

const CARD = color('.world-news-panel .event-feed-item', 'background');
const unread = '.world-news-panel .event-feed-item.unread';

describe('Cronaca, tema chiaro: testo e metadati leggibili', () => {
  it('la carta è quella dell’edizione', () => {
    expect(CARD.toLowerCase()).toBe('#f8f8f1');
  });

  it('il titolo completo supera AA (nessun testo chiaro su carta chiara)', () => {
    const title = '.world-news-panel .event-feed-item .feed-item-text';
    expect(ratio(color(title, 'color'), CARD), 'titolo').toBeGreaterThanOrEqual(4.5);
  });

  it('la data completa GG/MM/AAAA supera AA', () => {
    const date = '.world-news-panel .event-feed-item .feed-item-date';
    expect(ratio(color(date, 'color'), CARD), 'data').toBeGreaterThanOrEqual(4.5);
  });

  it('la riga Scontri resta sulla carta chiara, non su un blocco del tema notturno', () => {
    const war = '.world-news-panel .event-feed-item.cat-war';
    const background = color(war, 'background');
    expect(luminance(background), 'fondo Scontri chiaro').toBeGreaterThan(0.7);
    expect(ratio(color(`${war} .feed-item-text`, 'color'), background), 'titolo Scontri').toBeGreaterThanOrEqual(4.5);
  });

  it('la riga da leggere resta leggibile (nessun fondo scuro con testo scuro)', () => {
    const background = color(unread, 'background');
    expect(ratio(color(`${unread} .feed-item-text`, 'color'), background), 'titolo da leggere').toBeGreaterThanOrEqual(4.5);
    expect(ratio(color('.world-news-panel .event-feed-item .feed-item-new', 'color'), color('.world-news-panel .event-feed-item .feed-item-new', 'background')), 'indicatore NUOVO').toBeGreaterThanOrEqual(4.5);
  });
});

describe('Cronaca, tema chiaro: badge categoria con sfondo e testo coerenti', () => {
  for (const category of ['war', 'diplomacy', 'economy', 'politics', 'society', 'administration']) {
    it(`il badge ${category} supera AA`, () => {
      const badge = `.world-news-panel .event-feed-item .feed-item-badge.cat-${category}`;
      const background = color(badge, 'background');
      expect(ratio(color(badge, 'color'), background), category).toBeGreaterThanOrEqual(4.5);
      // Il tema chiaro non deve perdere la tinta del testo con
      // `-webkit-text-fill-color` (Chrome/WebKit usano quella, non `color`).
      expect(effective(badge)['-webkit-text-fill-color'], `fill ${category}`).toBe(color(badge, 'color'));
    });
  }

  it('i colori dei badge vengono dopo la regola generica del tema chiaro', () => {
    const generic = lightCss.indexOf('.world-news-panel .event-feed-item :is(strong, span, small)');
    for (const category of ['war', 'economy', 'administration']) {
      const badge = lightCss.lastIndexOf(`.world-news-panel .event-feed-item .feed-item-badge.cat-${category}`);
      expect(generic, 'regola generica presente').toBeGreaterThanOrEqual(0);
      expect(badge, `badge ${category} dopo la regola generica`).toBeGreaterThan(generic);
    }
  });
});

describe('Cronaca: badge categoria dell’articolo aperto', () => {
  for (const category of ['war', 'economy']) {
    it(`il badge ${category} dell’articolo non è scuro su scuro`, () => {
      const badge = `.article-overlay .newspaper-article-meta .feed-item-badge.cat-${category}`;
      const background = color(badge, 'background');
      expect(ratio(color(badge, 'color'), background), `${category} testo/sfondo`).toBeGreaterThanOrEqual(4.5);
      expect(effective(badge)['-webkit-text-fill-color'], `fill ${category}`).toBe(color(badge, 'color'));
      expect(color(badge, 'color').toLowerCase()).not.toBe('#202832');
    });
  }

  it('la regola generica dei metadati non colora anche il badge', () => {
    // Il selettore storico `.newspaper-article-meta span` comprendeva il badge
    // e lo rendeva inchiostro scuro sul suo fondo scuro.
    expect(indexCss).not.toMatch(/\.newspaper-article-meta\s+span\)/);
    expect(indexCss).toContain('.newspaper-article-meta > span:not(.feed-item-badge)');
  });
});

describe('Cronaca, tema chiaro: contatore e focus', () => {
  it('il contatore e «Segna tutti» superano AA', () => {
    const bar = color('.world-news-panel .event-feed-unread-bar', 'background');
    expect(ratio(color('.world-news-panel .event-feed-unread-count', 'color'), bar), 'contatore').toBeGreaterThanOrEqual(4.5);
    expect(ratio(color('.world-news-panel .event-feed-unread-count.read-all', 'color'), bar), 'tutti letti').toBeGreaterThanOrEqual(4.5);
    expect(ratio(color('.world-news-panel .event-feed-mark-all', 'color'), color('.world-news-panel .event-feed-mark-all', 'background')), 'segna tutti').toBeGreaterThanOrEqual(4.5);
  });

  it('il focus visibile ha un contrasto di almeno 3:1 sulla carta', () => {
    for (const selector of [
      '.world-news-panel .event-feed-item:focus-visible',
      '.world-news-panel .event-feed-variant:focus-visible',
      '.world-news-panel .event-feed-mark-all:focus-visible',
    ]) {
      const decl = effective(selector);
      expect(decl['outline-style'], `${selector} outline`).toBe('solid');
      expect(ratio(decl['outline-color'], CARD), selector).toBeGreaterThanOrEqual(3);
    }
  });

  it('le varianti hanno testo e data leggibili e nessun troncamento', () => {
    const card = color('.world-news-panel .event-feed-variant', 'background');
    expect(ratio(color('.world-news-panel .event-feed-variant .feed-item-variant-text', 'color'), card), 'corpo variante').toBeGreaterThanOrEqual(4.5);
    expect(ratio(color('.world-news-panel .event-feed-variant .feed-item-variant-date', 'color'), card), 'data variante').toBeGreaterThanOrEqual(4.5);
  });
});

describe('Cronaca: struttura scoped presente e senza ellissi sul titolo', () => {
  it('esistono riga metadati, varianti e stato letto', () => {
    for (const selector of [
      '.world-news-panel .feed-item-meta',
      '.world-news-panel .feed-item-source-dates',
      '.world-news-panel .event-feed-group-heading',
      '.world-news-panel .event-feed-group-status',
      '.world-news-panel .event-feed-variants',
      '.world-news-panel .event-feed-variant',
    ]) {
      const decl = { ...declarations(indexCss, selector), ...declarations(lightCss, selector) };
      expect(Object.keys(decl).length, `manca ${selector}`).toBeGreaterThan(0);
    }
  });

  it('il titolo non usa ellissi, nowrap o line-clamp', () => {
    const title = effective('.world-news-panel .event-feed-item .feed-item-text');
    expect(title['text-overflow']).toBeUndefined();
    expect(title['white-space']).not.toBe('nowrap');
    expect(title['-webkit-line-clamp']).toBeUndefined();
    expect(title['display']).not.toBe('-webkit-box');
  });
});
