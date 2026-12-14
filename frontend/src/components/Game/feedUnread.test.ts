import { describe, expect, it } from 'vitest';
import { countUnread, markAllRead, markItemRead, reconcileFeedReads } from './feedUnread';
import { projectFeed } from './feedProjection';

describe('feedUnread — dispacci nuovi vs letti', () => {
  const items = [
    { id: 'a', read: true },
    { id: 'b' },
    { id: 'c' },
  ];

  it('conta i dispacci senza flag read come da leggere', () => {
    expect(countUnread(items)).toBe(2);
    expect(countUnread([])).toBe(0);
    expect(countUnread([{ id: 'x', read: true }])).toBe(0);
  });

  it('marca letto un solo dispaccio e conserva gli altri', () => {
    const next = markItemRead(items, 'b');
    expect(next.map(i => i.read)).toEqual([true, true, undefined]);
    expect(countUnread(next)).toBe(1);
    // L'id sconosciuto o già letto non cambia l'array (nessun re-render inutile).
    expect(markItemRead(items, 'zzz')).toBe(items);
    expect(markItemRead(items, 'a')).toBe(items);
  });

  it('marca tutti i dispacci come letti una volta sola', () => {
    const next = markAllRead(items);
    expect(countUnread(next)).toBe(0);
    expect(next).not.toBe(items);
    // Già tutti letti: stessa referenza, nessun aggiornamento.
    expect(markAllRead(next)).toBe(next);
  });
});

describe('feedUnread — copie equivalenti, varianti e idratazione', () => {
  const copiesAndVariant = [
    { id: 'a', text: 'Titolo', detail: 'Corpo', date: '2000-01-11' },
    { id: 'b', text: 'TITOLO!', detail: 'corpo', date: '2000-01-12' },
    { id: 'c', text: 'Titolo', detail: 'Altro corpo', date: '2000-01-12' },
  ];

  it('aprendo un contenuto segna lette tutte le copie equivalenti, non le varianti distinte', () => {
    const next = markItemRead(copiesAndVariant, 'a');
    expect(next.map(i => i.read)).toEqual([true, true, undefined]);
    // Una sola voce visiva resta da leggere: la variante distinta.
    expect(countUnread(next)).toBe(1);
  });

  it('conta una copia equivalente una volta sola e ogni variante distinta come voce', () => {
    const groupsCopiesOnly = copiesAndVariant.slice(0, 2);
    expect(countUnread(groupsCopiesOnly)).toBe(1);
    // Due varianti distinte ancora da leggere sono due voci visibili, non una.
    expect(countUnread(copiesAndVariant)).toBe(2);
    expect(countUnread([])).toBe(0);
  });

  it('aprendo una variante resta da leggere solo l’altra', () => {
    const next = markItemRead(copiesAndVariant, 'c');
    expect(next.map(i => i.read)).toEqual([undefined, undefined, true]);
    expect(countUnread(next)).toBe(1);
  });

  it('due record con corpo vuoto non si marcano letti insieme senza prova di copia', () => {
    const emptyBodies = [
      { id: 'a', text: 'Titolo', detail: '', date: '2000-01-11' },
      { id: 'b', text: 'Titolo', detail: '', date: '2000-01-11' },
    ];
    const next = markItemRead(emptyBodies, 'a');
    expect(next.map(i => i.read)).toEqual([true, undefined]);
    expect(countUnread(next)).toBe(1);
  });

  it('«Segna tutti» è un atto esplicito e marca anche le varianti distinte', () => {
    const next = markAllRead(copiesAndVariant);
    expect(next.map(i => i.read)).toEqual([true, true, true]);
    expect(countUnread(next)).toBe(0);
  });

  it('idrata la timeline preservando letture e alias senza riattivare copie note', () => {
    const previous = [
      {
        id: 'tl-1',
        text: 'Bilancio 2000 in disavanzo',
        detail: 'Il Tesoro copre il disavanzo.',
        date: '2000-01-11',
        read: true,
      },
    ];
    const incoming = [
      {
        id: 'tl-1',
        text: 'Bilancio 2000 in disavanzo',
        detail: 'Il Tesoro copre il disavanzo.',
        date: '2000-01-11',
        read: false,
      },
      {
        id: 'tl-2',
        text: 'BILANCIO 2000 IN DISAVANZO!',
        detail: 'Il Tesoro copre il disavanzo.',
        date: '2000-01-12',
        read: false,
      },
      {
        id: 'tl-3',
        text: 'Bilancio 2000 in disavanzo',
        detail: 'Una variante sostanziale con nuovi dati.',
        date: '2000-01-18',
        read: false,
      },
    ];

    const next = reconcileFeedReads(previous, incoming);
    expect(next.map(i => i.read)).toEqual([true, true, false]);
    // La nuova variante distinta non viene dedotta letta.
    expect(countUnread(next)).toBe(1);
  });

  it('idrata senza cambiare la referenza quando non c’è nulla da preservare', () => {
    const incoming = [
      { id: 'x', text: 'Titolo', detail: 'Corpo', date: '2000-01-11', read: false },
    ];
    expect(reconcileFeedReads([], incoming)).toBe(incoming);
  });
});

describe('Notizie con cifre sostanziali', () => {
  it('la lettura di un resoconto non marca letto quello con un bilancio diverso', () => {
    const items = [
      { id: 'iniziale', text: 'Alluvione nel delta', detail: 'Sono state evacuate 20 persone.', date: '2000-01-08' },
      { id: 'aggiornato', text: 'Alluvione nel delta', detail: 'Sono state evacuate 200 persone.', date: '2000-01-09' },
    ];
    expect(projectFeed(items)[0].variants).toHaveLength(2);
    expect(countUnread(markItemRead(items, 'iniziale'))).toBe(1);
  });
});

describe('Prova del 13/12 — bollettini periodici ripetuti a ogni checkpoint', () => {
  it('le edizioni che cambiano solo le cifre sono un dispaccio, con le cifre più recenti', () => {
    const report = (id: string, date: string, saldo: string) => ({
      id, date, text: 'Il bilancio del periodo chiude in avanzo',
      detail: `Il saldo mensile del periodo si chiude in avanzo di ${saldo} miliardi.`,
    });
    const items = [report('cp1-b0', '2000-01-08', '3,63'), report('cp2-b0', '2000-01-18', '3,64'),
      report('cp3-b0', '2000-01-30', '3,65'), report('cp4-b0', '2000-02-01', '3,65')];
    expect(countUnread(items)).toBe(2); // gennaio e febbraio
    const january = projectFeed(items)[0];
    expect(january.variants).toHaveLength(1);
    expect(january.variants[0].item.detail).toContain('3,65');
    expect(countUnread(markItemRead(items, 'cp3-b0'))).toBe(1);
  });
});
