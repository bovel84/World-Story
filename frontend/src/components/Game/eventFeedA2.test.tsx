/**
 * A2 — Cronaca: la lista usa la proiezione di lettura (A1).
 * ========================================================
 * Il difetto composito: la stessa notizia compariva più volte (stesso ID e
 * copie con ID diverso), il titolo era troncato con `compactEventText`, la
 * data era breve e senza cifre, il badge categoria non stava in una riga
 * metadati, le varianti distinte dello stesso titolo erano invisibili e il
 * contatore del pannello contava le copie invece delle voci della cronaca.
 *
 * Qui si renderizza il componente reale (senza jsdom, come il resto della
 * suite) e si difende il contratto: una riga per ID, una voce per contenuto
 * equivalente, varianti distinte accessibili, titolo completo, data
 * GG/MM/AAAA con badge, un solo contatore che viene dallo stesso modello della
 * cronaca.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EventFeed, type FeedItem } from './EventFeed';

const LONG_TITLE =
  'Il governo presenta in Parlamento un piano straordinario per le infrastrutture del Mezzogiorno e per la ricostruzione dei collegamenti ferroviari';

const item = (overrides: Partial<FeedItem> & Pick<FeedItem, 'id' | 'text'>): FeedItem => ({
  kind: 'timeline',
  ...overrides,
} as FeedItem);

/**
 * Fixture Italia 2000: stesse date e contenuti della spec (11/18/24/27/31
 * gennaio), più una copia con ID diverso e una riga ripetuta con lo stesso ID.
 */
function fixture(): FeedItem[] {
  return [
    item({
      id: 'tl-budget-11',
      date: '2000-01-11',
      text: 'Bilancio 2000 in disavanzo',
      detail: 'Le truppe restano al fronte e la guerra assorbe nuove spese.',
    }),
    // Stesso ID ripetuto (replay HTTP/SSE): una sola riga.
    item({
      id: 'tl-budget-11',
      date: '2000-01-11',
      text: 'Bilancio 2000 in disavanzo',
      detail: 'Le truppe restano al fronte e la guerra assorbe nuove spese.',
    }),
    // Copia equivalente con ID diverso: stesse ore, punteggiatura e spazi.
    item({
      id: 'tl-budget-11-copy',
      date: '2000-01-11',
      text: 'BILANCIO 2000 IN DISAVANZO!',
      detail: '  le truppe restano al fronte e la guerra assorbe nuove spese ',
      read: true,
    }),
    // Variante distinta: stesso titolo, stesso mese, corpo e data diversi.
    item({
      id: 'tl-budget-18',
      date: '2000-01-18',
      text: 'Bilancio 2000 in disavanzo',
      detail: 'Il Tesoro copre il disavanzo con nuove entrate straordinarie.',
      read: true,
    }),
    item({
      id: 'tl-long',
      date: '2000-01-24',
      text: LONG_TITLE,
      detail: 'Il piano prevede cantieri, appalti e tempi certi per le opere.',
    }),
    item({
      id: 'tl-kursk',
      date: '2000-01-27',
      text: 'Battaglia di Kursk',
      detail: 'Il bilancio delle vittime è pesante: 20.000 caduti sul fronte.',
    }),
    // Stesso titolo in un altro mese: gruppo distinto, non fuso.
    item({
      id: 'tl-budget-feb',
      date: '2000-02-01',
      text: 'Bilancio 2000 in disavanzo',
      detail: 'Il Tesoro chiude febbraio in pareggio.',
    }),
    // Anteprima live con prefisso «Evento N:» e conferma canonica: stessa voce.
    item({
      id: 'f-live-preview',
      kind: 'live',
      date: '2000-01-31',
      text: 'Evento 3: Nuovo sviluppo sul fronte orientale',
      detail: 'Le delegazioni si incontrano a Vienna.',
    }),
    item({
      id: 'tl-live-confirmed',
      kind: 'timeline',
      date: '2000-01-31',
      text: 'Nuovo sviluppo sul fronte orientale',
      detail: 'Le delegazioni si incontrano a Vienna.',
    }),
  ];
}

const groups = (html: string) => (html.match(/class="event-feed-group"/g) || []).length;
const rows = (html: string) => (html.match(/class="event-feed-item[ "]/g) || []).length;
const headings = (html: string) => (html.match(/class="event-feed-group-heading"/g) || []).length;
const newBadges = (html: string) => (html.match(/class="feed-item-new"/g) || []).length;

describe('EventFeed — una sola riga per ID e copie equivalenti', () => {
  it('non ripete lo stesso ID né la copia equivalente (con dati diversi nel gruppo)', () => {
    const html = renderToStaticMarkup(<EventFeed items={fixture()} processing={false} onMarkAllRead={() => {}} />);
    // Gruppi: bilancio gennaio, titolo lungo, Kursk, bilancio febbraio, fronte.
    expect(groups(html)).toBe(5);
    // Le voci a variante unica sono righe apribili; il gruppo a più edizioni ha
    // un'intestazione aggregata e una riga per ciascuna edizione (mai copie).
    expect(rows(html)).toBe(4);
    expect(headings(html)).toBe(1);
    expect((html.match(/class="event-feed-variant[ "]/g) || []).length).toBe(2);
    expect(html).toContain('11/01/2000');
    expect(html).toContain('18/01/2000');
    // L'anteprima «Evento 3:» e la conferma sono la stessa voce.
    expect(html).not.toContain('Evento 3:');
    expect(html).toContain('Nuovo sviluppo sul fronte orientale');
  });

  it('l’intestazione del gruppo a più edizioni è solo stato aggregato, senza pallino in più', () => {
    const html = renderToStaticMarkup(<EventFeed items={fixture()} processing={false} onMarkAllRead={() => {}} />);
    expect(html).toContain('event-feed-group-heading');
    expect(html).toContain('2 edizioni');
    // L'intestazione non è una riga da aprire né porta un «NUOVO» proprio:
    // gli indicatori stanno sulle edizioni, uno per ciascuna.
    const heading = html.match(/class="event-feed-group-heading"[\s\S]*?<\/div>/)?.[0] || '';
    expect(heading).toContain('event-feed-group-status');
    expect(heading).not.toContain('feed-item-new');
  });

  it('non inventa date impossibili e dichiara in modo sicuro quelle ignote', () => {
    const html = renderToStaticMarkup(
      <EventFeed
        items={[
          item({ id: 'bad', date: '2000-02-31', text: 'Data impossibile' }),
          item({ id: 'none', text: 'Senza data' }),
        ]}
        processing={false}
      />,
    );
    expect(html).not.toContain('31/02/2000');
    expect((html.match(/feed-item-date/g) || []).length).toBe(2);
    expect((html.match(/>Archivio</g) || []).length).toBe(2);
    expect(html).toContain('Data impossibile');
    expect(html).toContain('Senza data');
  });

  it('la copia equivalente più recente rappresenta la voce e le altre date restano esposte', () => {
    const html = renderToStaticMarkup(
      <EventFeed
        items={[
          item({ id: 'a', date: '2000-01-11', text: 'Notizia con copie', detail: 'Stesso corpo.' }),
          item({ id: 'b', date: '2000-01-12', text: 'NOTIZIA CON COPIE!', detail: ' stesso corpo ' }),
        ]}
        processing={false}
      />,
    );
    // Una sola voce, con la data coerente della copia più recente e l'altra
    // data sorgente ancora leggibile.
    expect(rows(html)).toBe(1);
    expect(html).toContain('12/01/2000');
    expect(html).toContain('11/01/2000');
    expect(html).toContain('feed-item-source-dates');
  });

  it('tiene separati i mesi e mostra il titolo completo, senza ellissi', () => {
    const html = renderToStaticMarkup(<EventFeed items={fixture()} processing={false} onMarkAllRead={() => {}} />);
    expect(html).toContain('01/02/2000');
    expect(html).toContain(LONG_TITLE);
    expect(html).not.toContain('…');
    expect(html).not.toContain('compactEventText');
  });
});

describe('EventFeed — riga metadati, categoria e varianti', () => {
  it('mette data completa e badge categoria nella stessa riga metadati', () => {
    const html = renderToStaticMarkup(<EventFeed items={fixture()} processing={false} onMarkAllRead={() => {}} />);
    expect(html).toContain('feed-item-meta');
    expect(html).toContain('feed-item-variant-meta');
    expect(html).toContain('11/01/2000');
    expect(html).toContain('24/01/2000');
    expect(html).toContain('27/01/2000');
  });

  it('un titolo di bilancio resta Economia anche se il corpo nomina la guerra', () => {
    const html = renderToStaticMarkup(<EventFeed items={fixture()} processing={false} onMarkAllRead={() => {}} />);
    // Le edizioni di bilancio (gennaio e febbraio) sono Economia.
    expect((html.match(/cat-economy/g) || []).length).toBeGreaterThanOrEqual(2);
    // Il resoconto di scontri resta Scontri, non Economia.
    expect(html).toContain('Scontri');
  });

  it('le varianti distinte restano leggibili con data e corpo propri', () => {
    const html = renderToStaticMarkup(<EventFeed items={fixture()} processing={false} onMarkAllRead={() => {}} />);
    expect(html).toContain('Il Tesoro copre il disavanzo con nuove entrate straordinarie.');
    expect(html).toContain('Le truppe restano al fronte e la guerra assorbe nuove spese.');
  });
});

describe('EventFeed — un solo contatore coerente con la cronaca', () => {
  it('conta le varianti di contenuto, non le copie', () => {
    const html = renderToStaticMarkup(<EventFeed items={fixture()} processing={false} onMarkAllRead={() => {}} />);
    // Da leggere: titolo lungo, Kursk, bilancio febbraio, fronte.
    // Il bilancio di gennaio è letto perché una copia equivalente è letta:
    // le tre righe grezze di quel contenuto non contano tre volte.
    expect(html).toContain('4 dispacci da leggere');
    expect((html.match(/dispacci da leggere/g) || []).length).toBe(1);
    expect((html.match(/role="status"/g) || []).length).toBe(1);
    expect((html.match(/class="event-feed-unread-dot"/g) || []).length).toBe(1);
    expect(newBadges(html)).toBe(4);
    expect(html).toContain('Segna tutti come letti');
  });

  it('con due varianti distinte da leggere il numero e gli indicatori coincidono', () => {
    const items = fixture().map(entry => (
      entry.id.startsWith('tl-budget') ? { ...entry, read: false } : entry
    ));
    const html = renderToStaticMarkup(<EventFeed items={items} processing={false} onMarkAllRead={() => {}} />);
    // Bilancio gennaio ha due edizioni distinte da leggere, più le quattro
    // voci a variante unica: sei voci e sei indicatori, non un pallino di gruppo.
    expect(html).toContain('6 dispacci da leggere');
    expect(newBadges(html)).toBe(6);
    expect((html.match(/class="event-feed-variant[^"]* unread/g) || []).length).toBe(2);
    expect(html).toContain('2 edizioni · 2 da leggere');
    expect((html.match(/class="event-feed-item[^"]* unread/g) || []).length).toBe(4);
  });

  it('a zero non mostra badge, pallino né azione «Segna tutti»', () => {
    const html = renderToStaticMarkup(
      <EventFeed items={fixture().map(entry => ({ ...entry, read: true }))} processing={false} onMarkAllRead={() => {}} />,
    );
    expect(html).toContain('Tutti i dispacci letti');
    expect(html).not.toContain('event-feed-unread-dot');
    expect(html).not.toContain('feed-item-new');
    expect(html).not.toContain('Segna tutti come letti');
  });
});
