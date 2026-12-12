/**
 * B2 — trasporto del luogo **attribuibile** di un evento.
 *
 * Un evento può portare `regionIds` solo quando il motore ha davvero mutato
 * quelle regioni applicando la sua `mapChanges`: è una prova per evento, non
 * il nome grezzo proposto dal modello né il diff dell'intero lotto. Qui si
 * verificano le tre regole pure:
 *  - la derivazione dagli id delle regioni mutate, con deduplica e senza
 *    inventare nulla quando non c'è alcuna mutazione applicata;
 *  - la conservazione del campo nella timeline, con scarto dei valori
 *    malformati letti da JSON persistiti (save/replay legacy);
 *  - l'attribuzione per **posizione e identità** della fonte: un titolo non è
 *    una chiave, quindi un titolo ripetuto non fa indossare a una riga la
 *    geografia (o la descrizione) di un'altra.
 */
import { describe, it, expect } from 'vitest';
import { eventRegionIds, buildTimelineRows } from '../src/domain/event-regions';
import { TimelineService } from '../src/game/TimelineService';

describe('eventRegionIds — prova geografica per evento applicato', () => {
  it('restituisce gli id delle regioni mutate, in ordine e senza duplicati', () => {
    expect(eventRegionIds([{ id: 'reg-b' }, { id: 'reg-a' }, { id: 'reg-b' }]))
      .toEqual(['reg-b', 'reg-a']);
  });

  it('senza mutazioni applicate non inventa un luogo', () => {
    expect(eventRegionIds([])).toBeUndefined();
    expect(eventRegionIds(undefined)).toBeUndefined();
    expect(eventRegionIds([{ id: '' }, { id: '   ' }])).toBeUndefined();
  });

  it('scarta valori che non sono id canonici', () => {
    expect(eventRegionIds([{ id: 42 }, { id: null }, { id: 'reg-a' }])).toEqual(['reg-a']);
  });

  it('normalizza gli spazi ai bordi senza riscrivere l’id', () => {
    expect(eventRegionIds([{ id: ' reg-a ' }])).toEqual(['reg-a']);
  });
});

describe('TimelineService — regionIds opzionali dell’evento', () => {
  const service = () => new TimelineService('game-b2', value => String(value ?? ''));

  it('conserva i regionIds provati dall’evento strutturato', () => {
    const entries = service().buildEntries([{
      id: 'r1',
      turn: 1,
      date: '1951-01-10',
      timelineEvents: [{
        id: 'e1', date: '1951-01-05', headline: 'Beta passa di mano',
        detail: 'Il motore ha applicato il passaggio.', source: 'world', regionIds: ['reg-b'],
      }],
    }]);
    expect(entries[0].events[0].regionIds).toEqual(['reg-b']);
  });

  it('non trasmette il campo quando l’evento non ha prova geografica', () => {
    const entries = service().buildEntries([{
      id: 'r2',
      turn: 1,
      date: '1951-01-10',
      timelineEvents: [{
        id: 'e2', date: '1951-01-05', headline: 'Riforma narrativa',
        detail: 'Nessuna regione toccata.', source: 'world',
      }],
    }]);
    expect('regionIds' in entries[0].events[0]).toBe(false);
  });

  it('scarta elenchi vuoti o malformati letti da un salvataggio', () => {
    const entries = service().buildEntries([{
      id: 'r3',
      turn: 1,
      date: '1951-01-10',
      timelineEvents: [
        { id: 'e3', date: '1951-01-05', headline: 'Vuoto', detail: '', source: 'world', regionIds: [] },
        { id: 'e4', date: '1951-01-06', headline: 'Malformato', detail: '', source: 'world', regionIds: ['reg-b', 7] as any },
        { id: 'e5', date: '1951-01-07', headline: 'Non elenco', detail: '', source: 'world', regionIds: 'reg-b' as any },
      ],
    }]);
    expect('regionIds' in entries[0].events[0]).toBe(false);
    expect(entries[0].events[1].regionIds).toEqual(['reg-b']);
    expect('regionIds' in entries[0].events[2]).toBe(false);
  });
});

/**
 * La cronaca nasce da fonti ordinate, una per titolo: la riga eredita data,
 * testo e luogo dalla fonte **della sua posizione**. Le fonti che non sono
 * eventi applicati non hanno geografia, nemmeno quando il loro testo coincide
 * con il titolo di un evento applicato.
 */
describe('buildTimelineRows — il luogo segue la fonte, non il titolo', () => {
  const options = {
    idPrefix: 'tr1',
    fallbackDate: '1951-02-01',
    narration: 'Narrazione del periodo.',
    voidedHeadlines: ['La direttiva «X» non viene attuata: fuori competenza.'],
  };

  it('due eventi applicati con lo stesso titolo conservano ciascuno la propria regione', () => {
    const rows = buildTimelineRows(
      ['Il confine orientale cambia', 'Il confine orientale cambia'],
      [
        { headline: 'Il confine orientale cambia', date: '1951-01-05', detail: 'Beta passa di mano.', regionIds: ['reg-b'] },
        { headline: 'Il confine orientale cambia', date: '1951-01-12', detail: 'Gamma passa di mano.', regionIds: ['reg-c'] },
      ],
      options,
    );
    expect(rows[0]).toMatchObject({ date: '1951-01-05', detail: 'Beta passa di mano.', regionIds: ['reg-b'] });
    expect(rows[1]).toMatchObject({ date: '1951-01-12', detail: 'Gamma passa di mano.', regionIds: ['reg-c'] });
  });

  it('un duplicato senza mutazione resta senza luogo senza cancellare quello del primo', () => {
    const rows = buildTimelineRows(
      ['Delta passa di mano', 'Delta passa di mano'],
      [
        { headline: 'Delta passa di mano', date: '1951-01-06', detail: 'Delta passa di mano davvero.', regionIds: ['reg-d'] },
        { headline: 'Delta passa di mano', date: '1951-01-14', detail: 'Conferma senza nuovi effetti.' },
      ],
      options,
    );
    expect(rows[0].regionIds).toEqual(['reg-d']);
    expect('regionIds' in rows[1]).toBe(false);
  });

  it('una riga non applicata non eredita la geografia dell’evento omonimo', () => {
    // Fonti in ordine di cronaca: una nota economica, l'evento applicato e una
    // direttiva respinta. La nota e la direttiva ripetono il titolo dell'evento.
    const rows = buildTimelineRows(
      ['Il confine cambia', 'Il confine cambia', 'Il confine cambia'],
      [
        { headline: 'Il confine cambia' },
        { headline: 'Il confine cambia', date: '1951-01-05', detail: 'Beta passa di mano.', regionIds: ['reg-b'] },
        { headline: 'Il confine cambia' },
      ],
      options,
    );
    // Solo la riga dell'evento applicato prova una regione; le altre no.
    expect(rows[0] && 'regionIds' in rows[0]).toBe(false);
    expect(rows[1].regionIds).toEqual(['reg-b']);
    expect(rows[2] && 'regionIds' in rows[2]).toBe(false);
    // E non indossano nemmeno la descrizione o la data dell'altro evento.
    expect(rows[0].detail).toBe('Narrazione del periodo.');
    expect(rows[0].date).toBe('1951-02-01');
    expect(rows[2].detail).toBe('Narrazione del periodo.');
  });

  it('una direttiva respinta conserva il proprio testo, non la descrizione dell’evento omonimo', () => {
    const voided = options.voidedHeadlines[0];
    const rows = buildTimelineRows(
      [voided, voided],
      [
        { headline: voided },
        { headline: voided, date: '1951-01-05', detail: 'Descrizione dell’evento applicato.', regionIds: ['reg-b'] },
      ],
      options,
    );
    expect(rows[0].detail).toBe(voided);
    expect('regionIds' in rows[0]).toBe(false);
    expect(rows[1]).toMatchObject({ detail: 'Descrizione dell’evento applicato.', regionIds: ['reg-b'] });
  });

  it('se le fonti non fossero allineate, la riga resta senza prova', () => {
    // Mai per costruzione, ma un futuro disallineamento non deve attribuire a
    // una riga la geografia di un altro evento.
    const rows = buildTimelineRows(
      ['Titolo della cronaca'],
      [{ headline: 'Altro titolo', date: '1951-01-05', detail: 'Altro testo.', regionIds: ['reg-z'] }],
      options,
    );
    expect('regionIds' in rows[0]).toBe(false);
    expect(rows[0].detail).toBe('Narrazione del periodo.');
    expect(rows[0].date).toBe('1951-02-01');
  });

  it('conserva gli ordini collegati per titolo e la provenienza del run', () => {
    const rows = buildTimelineRows(
      ['Il confine cambia'],
      [{ headline: 'Il confine cambia', date: '1951-01-05', detail: 'Beta passa di mano.', regionIds: ['reg-b'] }],
      { ...options, simulationId: 'run-1', sourceActionIdsByHeadline: new Map([['Il confine cambia', ['act-1']]]) },
    );
    expect(rows[0]).toMatchObject({
      id: 'tr1-0', source: 'world', simulationId: 'run-1', sourceActionIds: ['act-1'],
    });
    expect(rows[0].sourceActionIds).toEqual(['act-1']);
  });
});
