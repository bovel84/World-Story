/**
 * P2 NewsFlash — il bollettino automatico non è una lettura.
 * =========================================================
 * Il report esatto è «i pallini spariscono solo all'apertura»: il bollettino
 * che compare da solo per un dispaccio nuovo marcava letto il dispaccio anche
 * quando il giocatore lo chiudeva, passava alla notizia successiva o apriva
 * l'archivio senza leggere nulla. Chiudere un avviso non è leggere.
 *
 * Contratto difeso qui:
 *  - `Chiudi` / `Prossima notizia` / `Apri archivio` tolgono solo l'avviso
 *    dalla coda: nessun `read`, il pallino e il contatore restano;
 *  - l'apertura dell'articolo e il «Leggi tutto» **esplicito** del bollettino
 *    marcano la variante annunciata (con le sue copie equivalenti), non le
 *    varianti distinte;
 *  - «Segna tutti come letti» resta l'atto esplicito che marca tutto;
 *  - nel bollettino la data è GG/MM/AAAA (o un'ignota dichiarata, mai «Ora») e
 *    il titolo è completo, senza troncamenti.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { NewsFlashContent } from './NewsFlash';
import { dismissTeaser, readTeaser } from './newsFlashReads';
import { countUnread, markAllRead } from './feedUnread';
import type { FeedItem } from './EventFeed';

const SRC = join(__dirname, '..', '..');
const noop = () => {};

const LONG_TITLE =
  'Il governo presenta in Parlamento un piano straordinario per le infrastrutture del Mezzogiorno e per la ricostruzione dei collegamenti ferroviari';
const LONG_DETAIL =
  'Il piano prevede cantieri, appalti e tempi certi per le opere. Le regioni meridionali chiedono garanzie sui finanziamenti e il Tesoro conferma la copertura per il primo triennio, mentre le opposizioni denunciano ritardi nella pubblicazione dei bandi e chiedono un calendario verificabile.';

const ITEM: FeedItem = {
  id: 'tl-news-1',
  kind: 'world',
  date: '2000-01-11',
  text: LONG_TITLE,
  detail: LONG_DETAIL,
};

function render(item: FeedItem, pendingCount = 1): string {
  return renderToStaticMarkup(
    <NewsFlashContent
      item={item}
      pendingCount={pendingCount}
      onClose={noop}
      onNext={noop}
      onOpenArchive={noop}
      onRead={noop}
    />,
  );
}

describe('NewsFlash — chiudere o saltare non marca letto', () => {
  const items = [
    { id: 'a', text: 'Titolo A', detail: 'Corpo A', date: '2000-01-11' },
    { id: 'b', text: 'Titolo B', detail: 'Corpo B', date: '2000-01-12' },
  ];

  it('«Chiudi» toglie l’avviso e lascia il dispaccio da leggere', () => {
    const next = dismissTeaser(items, [items[0]], false);
    expect(next.queue).toEqual([]);
    expect(next.open).toBe(false);
    // La stessa lista, non una copia marcata letta: il pallino resta.
    expect(next.items).toBe(items);
    expect(countUnread(next.items)).toBe(2);
  });

  it('«Prossima notizia» salta alla successiva senza marcare la saltata', () => {
    const next = dismissTeaser(items, [items[0], items[1]], true);
    expect(next.queue).toEqual([items[1]]);
    expect(next.open).toBe(true);
    expect(next.items).toBe(items);
    expect(countUnread(next.items)).toBe(2);
  });

  it('«Apri archivio» chiude l’avviso senza marcare il dispaccio', () => {
    // GameScreen usa la stessa dismissione del «Chiudi» prima di aprire l'archivio.
    const next = dismissTeaser(items, [items[0]], false);
    expect(countUnread(next.items)).toBe(2);
  });

  it('il codice di `useFeed` dismette tramite il riduttore, senza marcare letture', () => {
    const hook = readFileSync(join(SRC, 'hooks', 'useFeed.ts'), 'utf8');
    const start = hook.indexOf('const dismissNews');
    const end = hook.indexOf('/** Dispacci ancora da leggere');
    expect(start, 'manca dismissNews').toBeGreaterThanOrEqual(0);
    expect(end, 'manca il confine di dismissNews').toBeGreaterThan(start);
    const dismiss = hook.slice(start, end);
    expect(dismiss).toMatch(/dismissTeaser/);
    expect(dismiss).not.toMatch(/markFeedRead/);
  });
});

describe('NewsFlash — lettura solo esplicita, variante giusta', () => {
  const copiesAndVariant = [
    { id: 'a', text: 'Titolo', detail: 'Corpo', date: '2000-01-11' },
    { id: 'a-copy', text: 'TITOLO!', detail: 'corpo', date: '2000-01-11' },
    { id: 'variant', text: 'Titolo', detail: 'Altro corpo', date: '2000-01-12' },
  ];

  it('«Leggi tutto» marca la variante annunciata e le sue copie equivalenti', () => {
    const next = readTeaser(copiesAndVariant, 'a');
    expect(next.map(item => item.read)).toEqual([true, true, undefined]);
    expect(countUnread(next)).toBe(1);
  });

  it('l’apertura dell’articolo usa la stessa lettura per variante', () => {
    // EventFeed apre la variante e passa i suoi sourceIds a `markFeedRead`:
    // il test puro qui sopra è la stessa regola applicata all'ID annunciato.
    const feed = readFileSync(join(SRC, 'components', 'Game', 'EventFeed.tsx'), 'utf8');
    expect(feed).toMatch(/for \(const id of variant\.sourceIds\) onMarkRead\?\.\(id\)/);
  });

  it('«Segna tutti come letti» resta esplicito e marca anche le varianti distinte', () => {
    const all = markAllRead(copiesAndVariant);
    expect(all.map(item => item.read)).toEqual([true, true, true]);
    expect(countUnread(all)).toBe(0);
  });

  it('il bollettino inoltra la lettura al feed, non la esegue da solo', () => {
    const screen = readFileSync(join(SRC, 'components', 'Game', 'GameScreen.tsx'), 'utf8');
    expect(screen).toMatch(/onRead=\{feed\.markFeedRead\}/);
    const flash = readFileSync(join(SRC, 'components', 'Game', 'NewsFlash.tsx'), 'utf8');
    expect(flash).toMatch(/onRead\?\.\(item\.id\)/);
  });
});

describe('NewsFlash — data civile e titolo completo', () => {
  it('mostra la data completa GG/MM/AAAA, non «Ora»', () => {
    const html = render(ITEM);
    expect(html).toContain('<span class="news-flash-date">11/01/2000</span>');
    expect(html).not.toContain('>Ora<');
  });

  it('una data ignota è dichiarata, non inventata', () => {
    const html = render({ ...ITEM, date: undefined });
    expect(html).toContain('<span class="news-flash-date">Data non disponibile</span>');
    expect(html).not.toContain('>Ora<');
    expect(render({ ...ITEM, date: '2000-02-30' }))
      .toContain('<span class="news-flash-date">Data non disponibile</span>');
  });

  it('mostra il titolo completo, senza troncamento né ellissi', () => {
    const html = render(ITEM);
    const headline = /<h2 id="news-flash-title">(.*?)<\/h2>/.exec(html)?.[1] ?? '';
    expect(headline).toContain(LONG_TITLE);
    expect(headline).not.toContain('…');
  });

  it('il dettaglio resta espandibile con «Leggi tutto»', () => {
    const html = render(ITEM);
    expect(html).toContain('Leggi tutto');
    expect(html).toMatch(/aria-expanded="false"/);
    // Il corpo è la parte comprimibile: il titolo non lo è più.
    expect(html).toContain('…');
  });
});
