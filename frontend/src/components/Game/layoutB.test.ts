/**
 * P2 Task B — invarianti di layout (CSS) per Diplomazia, HUD e Governo.
 * ====================================================================
 * La verifica geometrica vera (rettangoli + `elementFromPoint` + click reale)
 * vive in `e2e/tests/layout-b.spec.mjs`. Qui si bloccano le regole che, se
 * rimosse, riaprirebbero i difetti misurati:
 *  - il picker Diplomazia non torna una seconda area scorrevole e il submit
 *    non torna `sticky` con margine orizzontale;
 *  - la scrivania mobile della Diplomazia riserva la rail P1;
 *  - nel desk del Governo la lista delle situazioni non apre uno scroll
 *    interno e rispetta la testata sticky;
 *  - il pulsante Avanza mobile non ha più una larghezza fissa che taglia
 *    «Genera…» né uno spinner decorativo che stringe la data.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (relative: string) => fs.readFileSync(path.resolve(__dirname, relative), 'utf8');
const diplomacyCss = read('../../styles/diplomacy-chat.css');
const indexCss = read('../../index.css');
const councilCss = read('councilRoom.css');

/** Contenuto del blocco `@media (...) { … }` che inizia al marker indicato. */
function mediaBlock(css: string, marker: string): string {
  const start = css.indexOf(marker);
  expect(start, `blocco introvabile: ${marker}`).toBeGreaterThanOrEqual(0);
  const from = css.indexOf('{', start);
  let depth = 0;
  for (let i = from; i < css.length; i++) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(from, i + 1);
    }
  }
  throw new Error(`blocco non chiuso: ${marker}`);
}

/** Regola CSS con selettore esatto (prima occorrenza). */
function rule(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `regola introvabile: ${selector}`).toBeGreaterThanOrEqual(0);
  const end = css.indexOf('}', start);
  return css.slice(start, end + 1);
}

describe('P2 layout B — Diplomazia', () => {
  it('il form non è più una seconda area scorrevole con tetto legacy', () => {
    const picker = rule(diplomacyCss, '.diplomacy-chat-wrap .new-chat-picker');
    expect(picker).toMatch(/max-height:\s*none/);
    expect(picker).toMatch(/overflow:\s*visible/);
    const rows = rule(diplomacyCss, '.diplomacy-chat-wrap .polity-pick-list');
    expect(rows).toMatch(/max-height:\s*none/);
    expect(rows).toMatch(/overflow:\s*visible/);
  });

  it('il submit resta nel flusso e dentro il form (niente sticky/margine legacy)', () => {
    const submit = rule(diplomacyCss, '.diplomacy-chat-wrap .btn-create-group-chat');
    expect(submit).toMatch(/position:\s*static/);
    expect(submit).toMatch(/box-sizing:\s*border-box/);
    expect(submit).toMatch(/width:\s*100%/);
    expect(submit).toMatch(/margin:\s*16px 0 0/);
  });

  it('la scrivania mobile riserva la rail del P1', () => {
    const mobile = mediaBlock(diplomacyCss, '@media (max-width: 767px)');
    expect(mobile).toMatch(/bottom:\s*calc\(var\(--ws-rail-h, 56px\) \+ env\(safe-area-inset-bottom, 0px\) \+ 3px\)/);
    expect(mobile).toMatch(/max-height:\s*calc\(100dvh - var\(--ws-hud-h, 56px\) - var\(--ws-rail-h, 56px\)/);
  });
});

describe('P2 layout B — Governo', () => {
  it('con più di 6 situazioni lo scroll resta quello dell’ufficio', () => {
    const list = rule(councilCss, '.government-office.council-office .advisor-situations[data-many="true"] .advisor-situation-list');
    expect(list).toMatch(/max-height:\s*none/);
    expect(list).toMatch(/overflow:\s*visible/);
    expect(councilCss).toMatch(/government-home\s*{[^}]*scroll-padding-top:\s*112px/);
  });

  it('schede e titoli rispettano la testata sticky quando si portano in vista', () => {
    expect(councilCss).toMatch(/\.government-office\.council-office \.advisor-situation-title[^{]*{[^}]*scroll-margin-top:\s*112px/);
    expect(councilCss).toMatch(/\.government-office\.council-office \.advisor-situation-toggle[^{]*{[^}]*scroll-margin-top:\s*112px/);
  });
});

describe('P2 layout B — HUD mobile', () => {
  it('Avanza occupato non ha più larghezza fissa e non taglia «Genera…»', () => {
    const mobile = mediaBlock(indexCss, '@media (max-width: 480px)');
    const advance = rule(mobile, '.game-shell-hud .hud-bar .hud-advance-btn');
    expect(advance).toMatch(/flex:\s*0 0 auto/);
    expect(advance).toMatch(/min-width:\s*68px/);
    expect(advance).toMatch(/max-width:\s*96px/);
    expect(mobile).not.toMatch(/\.hud-advance-btn\s*{[^}]*flex:\s*0 0 68px/);
    expect(mobile).toMatch(/\.hud-bar \.hud-advance-btn--busy \.hud-advance-spinner\s*{\s*display:\s*none/);
  });

  it('a ≤370px il pulsante non torna a 64px fissi', () => {
    const narrow = mediaBlock(indexCss, '@media (max-width: 370px)');
    expect(narrow).not.toMatch(/flex-basis:\s*64px/);
    expect(narrow).toMatch(/\.hud-advance-btn\s*{[^}]*min-width:\s*68px/);
  });
});
