import { describe, expect, it } from 'vitest';
import {
  dispatchContentKey,
  dispatchGroupKey,
  dispatchMonth,
  normalizeDispatchText,
  projectFeed,
} from './feedProjection';

describe('feedProjection — normalizzazione', () => {
  it('normalizza titolo/forma senza perdere cifre', () => {
    expect(normalizeDispatchText('  Bilancio 2000: DISAVANZO! ')).toBe('bilancio 2000 disavanzo');
    expect(normalizeDispatchText('Presa di Roma — 11/01/2000')).toBe('presa di roma 11 01 2000');
    expect(normalizeDispatchText('Città')).toBe('citta');
  });

  it('ricava il mese solo da date gregoriane complete e valide', () => {
    expect(dispatchMonth('2000-01-11')).toBe('2000-01');
    expect(dispatchMonth('2000-02-29')).toBe('2000-02');
    expect(dispatchMonth('2000-02-01T09:30:00Z')).toBe('2000-02');
    expect(dispatchMonth(undefined)).toBeNull();
    expect(dispatchMonth('')).toBeNull();
    expect(dispatchMonth('2000-13-01')).toBeNull();
    expect(dispatchMonth('2000-00-10')).toBeNull();
    expect(dispatchMonth('2000-02-31')).toBeNull();
    expect(dispatchMonth('1900-02-29')).toBeNull();
    expect(dispatchMonth('2000-04-31')).toBeNull();
    expect(dispatchMonth('2000-01-11extra')).toBeNull();
    expect(dispatchMonth('2000-01-11T25:00:00Z')).toBeNull();
    expect(dispatchMonth('2000-01')).toBeNull();
    expect(dispatchMonth('gennaio 2000')).toBeNull();
  });

  it('non trasforma una data ignota in gennaio', () => {
    const unknown = { id: 'a', text: 'Titolo', date: undefined };
    expect(dispatchGroupKey(unknown)).toBe('titolo');
    expect(dispatchGroupKey({ ...unknown, date: '2000-01-11' })).toBe('titolo');
  });
});

describe('feedProjection — un solo record per ID e copie equivalenti', () => {
  it('fonde lo stesso ID in un solo record conservando la lettura', () => {
    const groups = projectFeed([
      { id: 'tl-1', text: 'Titolo', date: '2000-01-11' },
      { id: 'tl-1', text: 'Titolo', date: '2000-01-11', read: true },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].sourceIds).toEqual(['tl-1']);
    expect(groups[0].variants).toHaveLength(1);
    expect(groups[0].unread).toBe(false);
  });

  it('riconosce come copia lo stesso contenuto con punteggiatura, spazi e case diversi', () => {
    const groups = projectFeed([
      {
        id: 'a',
        text: 'Bilancio 2000 in disavanzo',
        detail: 'Il Tesoro copre il disavanzo.',
        date: '2000-01-11',
      },
      {
        id: 'b',
        text: 'BILANCIO 2000 IN DISAVANZO!',
        detail: '  il tesoro   copre il disavanzo ',
        date: '2000-01-12',
      },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].variants).toHaveLength(1);
    expect(groups[0].variants[0].sourceIds).toEqual(['a', 'b']);
    expect(groups[0].sourceIds).toEqual(['a', 'b']);
    expect(groups[0].unread).toBe(true);
    // La copia più recente e coerente rappresenta il contenuto; le altre date
    // sorgente restano esposte, non si perde il giorno 11.
    expect(groups[0].variants[0].item.date).toBe('2000-01-12');
    expect(groups[0].variants[0].sourceDates).toEqual(['2000-01-11', '2000-01-12']);
  });

  it('conserva regione e ordine noti quando una copia equivalente non li porta', () => {
    const groups = projectFeed([
      {
        id: 'a', text: 'Titolo', detail: 'Corpo', date: '2000-01-11',
        regionIds: ['it-laz'], actionText: 'Ordine originale',
      },
      { id: 'b', text: 'Titolo', detail: 'Corpo', date: '2000-01-12' },
    ]);
    expect(groups[0].variants).toHaveLength(1);
    expect(groups[0].variants[0].item.date).toBe('2000-01-12');
    expect(groups[0].variants[0].item.regionIds).toEqual(['it-laz']);
    expect(groups[0].variants[0].item.actionText).toBe('Ordine originale');
  });

  it('considera letta la copia equivalente quando una qualsiasi copia è letta', () => {
    const groups = projectFeed([
      { id: 'a', text: 'Titolo', detail: 'Corpo', date: '2000-01-11', read: true },
      { id: 'b', text: 'Titolo', detail: 'Corpo', date: '2000-01-12' },
    ]);
    expect(groups[0].unread).toBe(false);
    expect(groups[0].variants[0].unread).toBe(false);
  });

  it('conserva varianti distinte con lo stesso titolo nello stesso mese', () => {
    const groups = projectFeed([
      { id: 'a', text: 'Titolo', detail: 'Primo corpo', date: '2000-01-11' },
      { id: 'b', text: 'Titolo', detail: 'Secondo corpo', date: '2000-01-18', read: true },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].variants).toHaveLength(2);
    expect(groups[0].variants[0].sourceIds).toEqual(['a']);
    expect(groups[0].variants[1].sourceIds).toEqual(['b']);
    expect(groups[0].sourceIds).toEqual(['a', 'b']);
    // Una variante distinta resta da leggere anche se l'altra è stata aperta.
    expect(groups[0].unread).toBe(true);
  });

  it('unisce lo stesso titolo e corpo fra mesi, conservando le date', () => {
    const groups = projectFeed([
      { id: 'a', text: 'Titolo', detail: 'Corpo', date: '2000-01-31' },
      { id: 'b', text: 'Titolo', detail: 'Corpo', date: '2000-02-01' },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].variants).toHaveLength(1);
    expect(groups[0].variants[0].sourceIds).toEqual(['a', 'b']);
    expect(groups[0].variants[0].sourceDates).toEqual(['2000-01-31', '2000-02-01']);
  });

  it('non fonde record distinti con corpo vuoto: manca la prova della copia', () => {
    const groups = projectFeed([
      { id: 'a', text: 'Titolo', detail: '', date: '2000-01-11' },
      { id: 'b', text: 'Titolo', detail: '   ', date: '2000-01-11' },
    ]);
    // Stesso titolo/mese: un gruppo editoriale, ma due contenuti distinti.
    expect(groups).toHaveLength(1);
    expect(groups[0].variants).toHaveLength(2);
    expect(groups[0].variants[0].sourceIds).toEqual(['a']);
    expect(groups[0].variants[1].sourceIds).toEqual(['b']);
    expect(groups[0].sourceIds).toEqual(['a', 'b']);
  });

  it('non unisce una data ignota con gennaio e non fonde titoli vuoti diversi', () => {
    const groups = projectFeed([
      { id: 'a', text: 'Titolo', detail: 'Corpo', date: undefined },
      { id: 'b', text: 'Titolo', detail: 'Corpo', date: '2000-01-11' },
      { id: 'c', text: '', detail: 'Corpo', date: undefined },
      { id: 'd', text: '', detail: 'Corpo', date: undefined },
    ]);
    expect(groups).toHaveLength(3);
    expect(dispatchContentKey({ id: 'c', text: '', detail: 'Corpo' }))
      .not.toBe(dispatchContentKey({ id: 'd', text: '', detail: 'Corpo' }));
  });
});
