/**
 * A2 — integrazione del modello di lettura con la cronaca live.
 * ===========================================================
 * La proiezione A1 è pura; qui si difende il cablaggio:
 *  - announcement dedupe per contenuto equivalente (copie e replay non
 *    riattivano un avviso già dato);
 *  - primo caricamento = archivio storico considerato letto (compromesso
 *    dichiarato), mentre i poll successivi non marcano nulla in silenzio e non
 *    riavvolgono le letture già fatte;
 *  - eventi confermati dal turno (scrittore diretto di `useSimulationStream`)
 *    conservano letto/da leggere per ID e contenuto equivalente;
 *  - ID di ripiego stabili quando il server non fornisce un ID canonico.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  mergeCanonicalTimeline,
  mergeConfirmedFeed,
  mergeTimelineEntries,
  normalizeDispatchHeadline,
  recentTimelineWindow,
  rememberAnnouncement,
  stableDispatchId,
  streamEventPosition,
  type TimedFeedItem,
} from './feedIntegration';

const entry = (overrides: Partial<TimedFeedItem> & Pick<TimedFeedItem, 'id' | 'text'>): TimedFeedItem => ({
  kind: 'timeline',
  ...overrides,
} as TimedFeedItem);

describe('normalizeDispatchHeadline', () => {
  it('toglie solo il prefisso di anteprima, non le cifre del titolo', () => {
    expect(normalizeDispatchHeadline('Evento 3: Bilancio 2000 in disavanzo')).toBe('Bilancio 2000 in disavanzo');
    expect(normalizeDispatchHeadline('  Evento 12:  Battaglia di Kursk ')).toBe('Battaglia di Kursk');
    expect(normalizeDispatchHeadline('Il 2000 in cifre')).toBe('Il 2000 in cifre');
    expect(normalizeDispatchHeadline(undefined)).toBe('');
  });
});

describe('annunci: copie e replay non riattivano un avviso', () => {
  it('lo stesso ID annunciato una volta non riapre il bollettino', () => {
    const seen = new Set<string>();
    const first = entry({ id: 'tl-1', text: 'Bilancio 2000 in disavanzo', detail: 'Corpo', date: '2000-01-11' });
    expect(rememberAnnouncement(seen, first)).toBe(true);
    expect(rememberAnnouncement(seen, { ...first })).toBe(false);
  });

  it('una copia equivalente con ID diverso non è un nuovo avviso', () => {
    const seen = new Set<string>();
    expect(rememberAnnouncement(seen, entry({
      id: 'tl-1', text: 'Bilancio 2000 in disavanzo', detail: 'Corpo', date: '2000-01-11',
    }))).toBe(true);
    expect(rememberAnnouncement(seen, entry({
      id: 'tl-2', text: 'BILANCIO 2000 IN DISAVANZO!', detail: ' corpo ', date: '2000-01-12',
    }))).toBe(false);
    expect(rememberAnnouncement(seen, entry({
      id: 'tl-3', text: 'Evento 2: Bilancio 2000 in disavanzo', detail: 'Corpo', date: '2000-01-11',
    }))).toBe(false);
  });

  it('una variante sostanziale è un avviso nuovo, lo stesso contenuto in un altro mese no', () => {
    const seen = new Set<string>();
    expect(rememberAnnouncement(seen, entry({
      id: 'tl-1', text: 'Bilancio 2000 in disavanzo', detail: 'Primo corpo', date: '2000-01-11',
    }))).toBe(true);
    expect(rememberAnnouncement(seen, entry({
      id: 'tl-2', text: 'Bilancio 2000 in disavanzo', detail: 'Secondo corpo', date: '2000-01-18',
    }))).toBe(true);
    expect(rememberAnnouncement(seen, entry({
      id: 'tl-3', text: 'Bilancio 2000 in disavanzo', detail: 'Primo corpo', date: '2000-02-01',
    }))).toBe(false);
  });
});

describe('idratazione della timeline canonica', () => {
  it('al primo caricamento l’archivio storico è letto (compromesso dichiarato)', () => {
    const incoming = [
      entry({ id: 'tl-1', text: 'Primo', date: '2000-01-11' }),
      entry({ id: 'tl-2', text: 'Secondo', date: '2000-01-18' }),
    ];
    const merged = mergeCanonicalTimeline([], incoming, true);
    expect(merged).toHaveLength(2);
    expect(merged.every(entry => entry.read === true)).toBe(true);
  });

  it('il primo caricamento conserva da leggere ciò che SSE/HTTP sapeva già nuovo', () => {
    const previous: TimedFeedItem[] = [
      // Anteprima live ancora da leggere, confluita nell'archivio canonico.
      entry({ id: 'f-live', kind: 'live', text: 'Nuovo sviluppo sul fronte', detail: 'Corpo', date: '2000-01-31' }),
      // Evento HTTP già noto come nuovo, con un ID diverso nella timeline.
      entry({ id: 'world-http', kind: 'world', text: 'Bilancio 2000 in disavanzo', detail: 'Corpo', date: '2000-01-11' }),
      // Già letto: resta letto.
      entry({ id: 'tl-read', text: 'Primo', date: '2000-01-10', read: true }),
    ];
    const incoming: TimedFeedItem[] = [
      entry({ id: 'tl-live', text: 'Nuovo sviluppo sul fronte', detail: 'Corpo', date: '2000-01-31' }),
      entry({ id: 'tl-budget', text: 'Bilancio 2000 in disavanzo', detail: 'Corpo', date: '2000-01-11' }),
      entry({ id: 'tl-read', text: 'Primo', date: '2000-01-10' }),
      entry({ id: 'tl-archive', text: 'Archivio storico', date: '2000-01-05' }),
    ];

    const merged = mergeCanonicalTimeline(previous, incoming, true);
    const byId = new Map(merged.map(item => [item.id, item]));
    // L'archivio scelto (primo caricamento) resta letto...
    expect(byId.get('tl-read')?.read).toBe(true);
    expect(byId.get('tl-archive')?.read).toBe(true);
    // ...tranne ciò che era già noto come nuovo da SSE/HTTP.
    expect(byId.get('tl-live')?.read).toBe(false);
    expect(byId.get('tl-budget')?.read).toBe(false);
  });

  it('un poll non riavvolge le letture e non marca in silenzio un evento nuovo', () => {
    const previous: TimedFeedItem[] = [
      entry({ id: 'tl-1', text: 'Primo', date: '2000-01-11', read: true }),
      // Alias già letto con un ID diverso (copia equivalente).
      entry({ id: 'tl-alias', text: 'Secondo', detail: 'Corpo', date: '2000-01-18', read: true }),
      // Anteprima live ancora da leggere.
      entry({ id: 'f-live', kind: 'live', text: 'Terzo', date: '2000-01-24' }),
    ];
    const incoming: TimedFeedItem[] = [
      entry({ id: 'tl-1', text: 'Primo aggiornato', date: '2000-01-11' }),
      entry({ id: 'tl-2-copy', text: 'Secondo', detail: 'Corpo', date: '2000-01-18' }),
      entry({ id: 'tl-2-copy', text: 'Secondo', detail: 'Corpo', date: '2000-01-18' }),
      entry({ id: 'tl-new', text: 'Quarto', date: '2000-01-31' }),
    ];

    const merged = mergeCanonicalTimeline(previous, incoming, false);
    const byId = new Map(merged.map(item => [item.id, item]));
    // ID ripetuto nella risposta: una sola voce.
    expect(merged.filter(item => item.id === 'tl-2-copy')).toHaveLength(1);
    // Letto conservato per ID (anche se il testo è cambiato).
    expect(byId.get('tl-1')?.read).toBe(true);
    // Letto conservato per contenuto equivalente con ID diverso.
    expect(byId.get('tl-2-copy')?.read).toBe(true);
    // Evento nuovo: resta da leggere, nessuna marcatura silenziosa.
    expect(byId.get('tl-new')?.read).toBe(false);
    // L'anteprima live non viene cancellata dal poll.
    expect(byId.get('f-live')?.kind).toBe('live');
  });

  it('non trasforma un evento nuovo in letto quando il feed precedente è vuoto ma l’archivio è già idratato', () => {
    const merged = mergeCanonicalTimeline([], [entry({ id: 'tl-new', text: 'Nuovo', date: '2000-01-31' })], false);
    expect(merged[0].read).toBe(false);
  });

  it('conserva le voci già note che una pagina recente non contiene', () => {
    const previous: TimedFeedItem[] = [
      entry({
        id: 'tl-11', text: 'Apertura del periodo', date: '2000-01-11', read: true,
        regionIds: ['it-laz'], actionText: 'Ordine del novembre 1999',
      }),
      entry({ id: 'world-61', kind: 'world', text: 'Conferma dal turno', detail: 'Corpo', date: '2000-01-31', read: false }),
    ];
    // La pagina recente contiene solo il turno nuovo: la voce precedente non è
    // sparita, è solo fuori dalla finestra richiesta.
    const incoming: TimedFeedItem[] = [
      entry({ id: 'tl-62', text: 'Turno nuovo', date: '2000-02-01' }),
    ];

    const merged = mergeCanonicalTimeline(previous, incoming, false);
    const byId = new Map(merged.map(item => [item.id, item]));
    expect(byId.has('tl-11'), 'la voce fuori pagina resta').toBe(true);
    expect(byId.has('world-61'), 'la conferma SSE fuori pagina resta').toBe(true);
    expect(byId.get('tl-11')?.read).toBe(true);
    expect(byId.get('tl-11')?.regionIds).toEqual(['it-laz']);
    expect(byId.get('tl-11')?.actionText).toBe('Ordine del novembre 1999');
    expect(byId.get('world-61')?.read).toBe(false);
    expect(byId.get('tl-62')?.read).toBe(false);
  });

  it('conserva una sola voce per contenuto equivalente anche quando la copia vecchia esce dalla pagina', () => {
    const previous: TimedFeedItem[] = [
      entry({ id: 'tl-alias', text: 'Bilancio 2000 in disavanzo', detail: 'Corpo', date: '2000-01-11', read: true }),
    ];
    const incoming: TimedFeedItem[] = [
      entry({ id: 'tl-canonical', text: 'BILANCIO 2000 IN DISAVANZO!', detail: ' corpo ', date: '2000-01-12' }),
    ];

    const merged = mergeCanonicalTimeline(previous, incoming, false);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('tl-canonical');
    expect(merged[0].read).toBe(true);
  });

  it('dopo rewind o caricamento (primo caricamento) non riusa le voci precedenti', () => {
    const previous: TimedFeedItem[] = [
      entry({ id: 'tl-old', text: 'Turno scartato', detail: 'Corpo', date: '2000-01-31', read: true }),
    ];
    const incoming: TimedFeedItem[] = [
      entry({ id: 'tl-restored', text: 'Turno ripristinato', detail: 'Corpo', date: '2000-01-20' }),
    ];

    const merged = mergeCanonicalTimeline(previous, incoming, true);
    expect(merged.map(item => item.id)).toEqual(['tl-restored']);
    expect(merged[0].read).toBe(true);
  });
});

describe('finestra recente della cronaca', () => {
  it('chiede gli ultimi turni a partire dal turno canonico, non i primi 50', () => {
    expect(recentTimelineWindow(60)).toEqual({ after: 10, limit: 50 });
    expect(recentTimelineWindow(1)).toEqual({ after: 0, limit: 50 });
    expect(recentTimelineWindow(undefined)).toEqual({ after: 0, limit: 50 });
    expect(recentTimelineWindow(Number.NaN)).toEqual({ after: 0, limit: 50 });
  });

  it('non chiede un cursore negativo e rispetta il limite della pagina', () => {
    expect(recentTimelineWindow(3)).toEqual({ after: 0, limit: 50 });
    expect(recentTimelineWindow(120, 25)).toEqual({ after: 95, limit: 25 });
  });
});

describe('pagine della timeline canonica', () => {
  const timelineEntry = (turn: number, narration = `Turno ${turn}`) => ({
    turn, date: `2000-01-${String(turn).padStart(2, '0')}`, narration, events: [],
  });

  it('unisce una pagina recente senza perdere i turni già caricati dalla scrivania', () => {
    const existing = [timelineEntry(1), timelineEntry(2, 'Vecchia narrazione')];
    const recent = [timelineEntry(2, 'Narrazione aggiornata'), timelineEntry(3)];

    const merged = mergeTimelineEntries(existing, recent);
    expect(merged.map(entry => entry.turn)).toEqual([1, 2, 3]);
    expect(merged[1].narration).toBe('Narrazione aggiornata');
  });

  it('una pagina vuota non cancella la cronaca già letta', () => {
    const existing = [timelineEntry(1)];
    expect(mergeTimelineEntries(existing, [])).toBe(existing);
  });
});

describe('eventi confermati dal turno (scrittore diretto)', () => {
  it('sostituisce le anteprime live senza duplicare e conserva la lettura equivalente', () => {
    const previous: TimedFeedItem[] = [
      entry({ id: 'f-live', kind: 'live', text: 'Nuovo sviluppo sul fronte', detail: 'Corpo', date: '2000-01-31', read: true }),
      entry({ id: 'tl-1', text: 'Primo', date: '2000-01-11', read: true }),
    ];
    const confirmed = [
      entry({ id: 'tl-2', kind: 'world', text: 'Nuovo sviluppo sul fronte', detail: 'Corpo', date: '2000-01-31' }),
      entry({ id: 'tl-1', kind: 'world', text: 'Primo', date: '2000-01-11' }),
    ];
    const merged = mergeConfirmedFeed(previous, confirmed);
    expect(merged.some(item => item.kind === 'live')).toBe(false);
    const byId = new Map(merged.map(item => [item.id, item]));
    // La conferma eredita la lettura dell'anteprima equivalente.
    expect(byId.get('tl-2')?.read).toBe(true);
    // Lo stesso ID confermato non duplica né riavvolge la lettura.
    expect(merged.filter(item => item.id === 'tl-1')).toHaveLength(1);
    expect(byId.get('tl-1')?.read).toBe(true);
  });

  it('conserva regione e ordine noti dell’anteprima quando la conferma non li ripete', () => {
    const previous: TimedFeedItem[] = [
      entry({
        id: 'f-live', kind: 'live', text: 'Nuovo sviluppo', detail: 'Corpo', date: '2000-01-31',
        regionIds: ['it-laz'], actionText: 'Ordine originale',
      }),
    ];
    const confirmed = [
      entry({ id: 'tl-confirmed', kind: 'world', text: 'Nuovo sviluppo', detail: 'Corpo', date: '2000-01-31' }),
    ];
    const merged = mergeConfirmedFeed(previous, confirmed);
    expect(merged.find(item => item.id === 'tl-confirmed')?.regionIds).toEqual(['it-laz']);
    expect(merged.find(item => item.id === 'tl-confirmed')?.actionText).toBe('Ordine originale');
  });

  it('un evento confermato davvero nuovo resta da leggere', () => {
    const merged = mergeConfirmedFeed(
      [entry({ id: 'tl-1', text: 'Primo', date: '2000-01-11', read: true })],
      [entry({ id: 'tl-new', kind: 'world', text: 'Secondo', date: '2000-01-18' })],
    );
    expect(merged.find(item => item.id === 'tl-new')?.read).toBe(false);
  });
});

describe('stableDispatchId', () => {
  it('è deterministico e distingue i contenuti, non i mesi', () => {
    const base = { text: 'Battaglia di Kursk', detail: 'Corpo', date: '2000-01-27' };
    expect(stableDispatchId({ id: '', ...base })).toBe(stableDispatchId({ id: 'altro', ...base }));
    expect(stableDispatchId({ id: '', ...base })).toBe(stableDispatchId({ id: '', ...base, date: '2000-02-27' }));
    expect(stableDispatchId({ id: '', ...base })).not.toBe(stableDispatchId({ id: '', ...base, detail: 'Altro corpo' }));
    expect(stableDispatchId({ id: '', ...base })).toMatch(/^tc-/);
  });

  // A5: evento di turno senza ID canonico e senza corpo. Il contenuto è
  // identico per costruzione (stesso titolo, stesso mese, nessun dettaglio),
  // quindi senza una posizione stabile il secondo resoconto veniva scartato
  // come «già presente».
  it('due resoconti distinti senza corpo non collassano nello stesso ID', () => {
    const bare = { text: 'Nuovo sviluppo', detail: undefined, date: '2000-01-11' };
    const first = stableDispatchId({ id: '', ...bare }, streamEventPosition(4, 0));
    const second = stableDispatchId({ id: '', ...bare }, streamEventPosition(4, 1));
    expect(first).not.toBe(second);
    const merged = mergeConfirmedFeed([], [
      entry({ id: first, kind: 'world', text: bare.text, date: bare.date }),
      entry({ id: second, kind: 'world', text: bare.text, date: bare.date }),
    ]);
    expect(merged.map(item => item.id)).toEqual([first, second]);
  });

  it('lo stesso replay conserva l’ID e non aggiunge righe', () => {
    const bare = { text: 'Nuovo sviluppo', detail: undefined, date: '2000-01-11' };
    const seed = streamEventPosition(4, 0);
    const id = stableDispatchId({ id: '', ...bare }, seed);
    expect(stableDispatchId({ id: 'canonico', ...bare }, seed)).toBe(id);
    const merged = mergeConfirmedFeed(
      [entry({ id, kind: 'world', text: bare.text, date: bare.date, read: true })],
      [entry({ id, kind: 'world', text: bare.text, date: bare.date })],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].read).toBe(true);
  });

  it('senza posizione mantiene l’ID di ripiego già in uso', () => {
    const bare = { text: 'Nuovo sviluppo', detail: undefined, date: '2000-01-11' };
    expect(stableDispatchId({ id: '', ...bare })).toBe(stableDispatchId({ id: '', ...bare }, ''));
  });
});

describe('streamEventPosition', () => {
  it('è stabile per turno e indice, distinta per posizione', () => {
    expect(streamEventPosition(4, 0)).toBe(streamEventPosition(4, 0));
    expect(streamEventPosition(4, 0)).not.toBe(streamEventPosition(4, 1));
    expect(streamEventPosition(4, 0)).not.toBe(streamEventPosition(5, 0));
    // Turno ignoto: la posizione resta valida e stabile, non diventa «NaN».
    expect(streamEventPosition(undefined, 2)).toBe(streamEventPosition(undefined, 2));
    expect(streamEventPosition(undefined, 2)).not.toContain('NaN');
  });

  it('lo stream semina la posizione solo quando il corpo manca', () => {
    // Con un corpo il contenuto distingue già i resoconti: l'ID di ripiego
    // resta quello di sempre, senza spostare l'autorità della timeline.
    const source = fs.readFileSync(path.resolve(__dirname, 'useSimulationStream.ts'), 'utf8');
    expect(source).toContain("body ? '' : streamEventPosition(");
  });
});
