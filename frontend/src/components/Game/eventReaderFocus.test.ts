/**
 * B1 — Solo il lettore visibile possiede la mappa.
 * ================================================
 * Il teaser del feed può mostrare il luogo, ma non ricentra; un lettore chiuso
 * non riprende un vecchio comando manuale; ogni evento aperto è una richiesta
 * distinta anche a parità di revisione o di geografia; un luogo attribuito e
 * verificato vince sulla prosa, che resta solo un ripiego esatto.
 */
import { describe, expect, it } from 'vitest';
import type { Region } from '../../types';
import type { MapRegionFocusRequest } from '../Map/mapFocus';
import { buildEventLocationIndex, resolveEventLocation } from './eventLocation';
import {
  describeReaderPage, displayedFocusHighlights, displayedMapFocus, nextFocusIdentity, readerFocusKey,
} from './eventReaderFocus';

const region = (id: string, name: string, owner: string, polityName: string, objects: Region['objects'] = []): Region => ({
  id, name, owner, polityName, objects, color: '#777', population: 0, gdp: 0, militaryPower: 0,
  borders: [], status: 'stable', metadata: {},
});
const index = buildEventLocationIndex([
  region('ug-w', 'Regione occidentale', 'UGA', 'Uganda', [{ id: 'city-k', type: 'city', name: 'Kasese', lng: 30.08, lat: .18 }]),
  region('ug-c', 'Regione centrale', 'UGA', 'Uganda', [{ id: 'city-c', type: 'capital', name: 'Kampala' }]),
  region('ru-c', 'Cecenia', 'RUS', 'Federazione Russa', [{ id: 'g', type: 'city', name: 'Grozny' }]),
]);

const eventA = { id: 'ev-a', headline: 'Scontri a Kasese', detail: '', regionIds: ['ug-w'] };
const eventB = { id: 'ev-b', headline: 'Il porto di Kasese riapre', detail: '', regionIds: ['ug-w'] };

describe('reader focus identity', () => {
  it('keys each opened event by run and event, never by revision', () => {
    expect(readerFocusKey(true, 'sim-1', 'ev-a')).toBe('sim-1:ev-a');
    expect(readerFocusKey(false, 'sim-1', 'ev-a')).toBeNull();
    expect(readerFocusKey(true, 'sim-1', 'ev-a')).toBe(readerFocusKey(true, 'sim-1', 'ev-a'));
    expect(readerFocusKey(true, 'sim-1', 'ev-a')).not.toBe(readerFocusKey(true, 'sim-1', 'ev-b'));
  });

  it('gives consecutive events distinct requests even with the same revision and geography', () => {
    let identity = nextFocusIdentity(null, null);
    identity = nextFocusIdentity(identity, 'sim-1:ev-a');
    const first = describeReaderPage({ simulationId: 'sim-1', event: eventA, index, requestId: identity.requestId, scopeKey: 'scope' });
    identity = nextFocusIdentity(identity, 'sim-1:ev-b');
    const second = describeReaderPage({ simulationId: 'sim-1', event: eventB, index, requestId: identity.requestId, scopeKey: 'scope' });
    expect(first.request).not.toBeNull();
    expect(second.request).not.toBeNull();
    expect(second.request!.requestId).toBe(first.request!.requestId + 1);
    expect(second.request).not.toBe(first.request);
    // Lo stesso evento riaperto conserva la sua identità: nessun nuovo comando
    // e nessun ricentro. Tornare a un evento precedente è invece un nuovo passo.
    expect(nextFocusIdentity(identity, 'sim-1:ev-b').requestId).toBe(identity.requestId);
    expect(nextFocusIdentity(identity, 'sim-1:ev-a').requestId).toBe(identity.requestId + 1);
  });

  it('frames the attributed regions with the event presentation and the visible label', () => {
    const decision = describeReaderPage({ simulationId: 'sim-1', event: eventA, index, requestId: 4, scopeKey: 'scope' });
    expect(decision.location?.label).toBe('Regione occidentale');
    expect(decision.request).toEqual({
      regionIds: ['ug-w'], presentation: 'event', requestId: 4, scopeKey: 'scope',
    });
  });

  it('keeps the canonical city coordinates for a legacy event', () => {
    const decision = describeReaderPage({
      simulationId: 'sim-1', requestId: 5, scopeKey: 'scope', index,
      event: { id: 'ev-legacy', headline: 'Soccorsi a Kasese', detail: '' },
    });
    expect(decision.location?.label).toBe('Kasese');
    expect(decision.request).toEqual({
      regionIds: ['ug-w'], center: [30.08, .18], presentation: 'event', requestId: 5, scopeKey: 'scope',
    });
  });

  it('never produces a page for an absent event; a closed dialog is ownership only', () => {
    expect(describeReaderPage({ simulationId: 'sim-1', event: null, index, requestId: 4, scopeKey: 'scope' }))
      .toEqual({ key: null, location: null, request: null });
    // La pagina resta descritta a dialog chiuso, ma `displayedMapFocus` non le
    // lascia comandare la camera: chiuso non significa nascosto.
    const page = describeReaderPage({ simulationId: 'sim-1', event: eventA, index, requestId: 4, scopeKey: 'scope' });
    expect(displayedMapFocus({
      readerVisible: false, readerRequest: page.request, manualRequest: null, retainedRequest: null, scopeKey: 'scope',
    })).toBeNull();
  });

  it('shows a teaser location but cannot turn the teaser into a camera request', () => {
    const teaser = { id: 'news-1', headline: 'Scontri a Kasese', detail: '' };
    expect(resolveEventLocation(teaser, index)?.label).toBe('Kasese');
    // Il teaser non è la pagina del lettore: GameScreen gli passa solo
    // l'etichetta e nessuna richiesta di camera.
    expect(displayedMapFocus({
      readerVisible: false, readerRequest: null, manualRequest: null, retainedRequest: null, scopeKey: 'scope',
    })).toBeNull();
  });

  it('does not guess a location for a visible reader with ambiguous prose', () => {
    const decision = describeReaderPage({
      simulationId: 'sim-1', requestId: 4, scopeKey: 'scope', index,
      event: { id: 'ev-x', headline: 'Scontri a Kasese e a Grozny', detail: '' },
    });
    expect(decision.key).toBe('sim-1:ev-x');
    expect(decision.location).toBeNull();
    expect(decision.request).toBeNull();
  });

  it('keeps the camera but suspends highlight and label on a placeless step', () => {
    const placed = describeReaderPage({ simulationId: 'sim-1', event: eventA, index, requestId: 4, scopeKey: 'scope' });
    const placeless = describeReaderPage({
      simulationId: 'sim-1', requestId: 5, scopeKey: 'scope', index,
      event: { id: 'ev-x', headline: 'Scontri a Kasese e a Grozny', detail: '' },
    });
    expect(displayedFocusHighlights({
      readerVisible: true, readerRequest: placed.request, manualRequest: null, retainedRequest: null, scopeKey: 'scope',
    })).toBe(true);
    // Nessuna camera nuova (la richiesta è null), ma nessuna pittura del passo
    // precedente: la mappa resta inquadrata e perde l'evidenziazione.
    expect(placeless.request).toBeNull();
    expect(displayedFocusHighlights({
      readerVisible: true, readerRequest: placeless.request, manualRequest: null, retainedRequest: placed.request, scopeKey: 'scope',
    })).toBe(false);
    // Chiuso dopo il passo senza luogo: la pittura resta spenta.
    expect(displayedFocusHighlights({
      readerVisible: false, readerRequest: placeless.request, manualRequest: null, retainedRequest: placed.request, scopeKey: 'scope',
    })).toBe(false);
    // Un comando manuale esplicito torna a essere evidenziato.
    expect(displayedFocusHighlights({
      readerVisible: false, readerRequest: placeless.request,
      manualRequest: { regionId: 'manual', requestId: 9, scopeKey: 'scope' },
      retainedRequest: placed.request, scopeKey: 'scope',
    })).toBe(true);
  });
});

describe('displayed map focus', () => {
  const manual: MapRegionFocusRequest = { regionId: 'manual', requestId: 7, scopeKey: 'scope' };
  const reader: MapRegionFocusRequest = { regionIds: ['ug-w'], presentation: 'event', requestId: 1, scopeKey: 'scope' };

  it('lets the visible reader own the map and supersedes an older manual command', () => {
    expect(displayedMapFocus({ readerVisible: true, readerRequest: reader, manualRequest: manual, retainedRequest: null, scopeKey: 'scope' })).toBe(reader);
  });

  it('does not reinstate the old manual request just because the reader was dismissed', () => {
    // GameScreen annulla il comando manuale quando il lettore prende la mappa:
    // alla chiusura resta l'inquadratura dell'evento, nessun salto indietro.
    expect(displayedMapFocus({ readerVisible: false, readerRequest: null, manualRequest: null, retainedRequest: reader, scopeKey: 'scope' })).toBe(reader);
    expect(displayedMapFocus({ readerVisible: false, readerRequest: null, manualRequest: null, retainedRequest: reader, scopeKey: 'scope' })).not.toBe(manual);
  });

  it('keeps explicit focus elsewhere and the next-turn homeland recenter', () => {
    const homeland: MapRegionFocusRequest = { regionId: 'homeland', requestId: 9, scopeKey: 'scope' };
    expect(displayedMapFocus({ readerVisible: false, readerRequest: reader, manualRequest: homeland, retainedRequest: reader, scopeKey: 'scope' })).toBe(homeland);
    // Un comando di un altro mondo/snapshot non appartiene a questa mappa.
    expect(displayedMapFocus({
      readerVisible: false, readerRequest: null, retainedRequest: reader, scopeKey: 'scope',
      manualRequest: { regionId: 'homeland', requestId: 9, scopeKey: 'other' },
    })).toBe(reader);
  });

  it('keeps the same camera across a normal checkpoint update, not across a restore', () => {
    const input = {
      readerVisible: true, readerRequest: null, manualRequest: null, retainedRequest: reader,
      scopeKey: '2026-02-01:turn:revision:command',
      readerScopeKey: 'scope',
    };
    expect(displayedMapFocus(input)).toBe(reader);
    expect(displayedFocusHighlights(input)).toBe(false);
    expect(displayedMapFocus({ ...input, readerScopeKey: 'restored-snapshot' })).toBeNull();
  });

  it('keeps the last reader framing when the next event has no verifiable place', () => {
    expect(displayedMapFocus({ readerVisible: true, readerRequest: null, manualRequest: manual, retainedRequest: reader, scopeKey: 'scope' })).toBe(reader);
  });

  it('never carries a retained framing across a world/branch/snapshot restore', () => {
    // Il ripristino cambia lo scope: la vecchia inquadratura non appartiene
    // alla nuova mappa e non deve né ricentrarla né evidenziarla.
    expect(displayedMapFocus({
      readerVisible: false, readerRequest: null, manualRequest: null, retainedRequest: reader, scopeKey: 'restored',
    })).toBeNull();
    expect(displayedMapFocus({
      readerVisible: true, readerRequest: null, manualRequest: null, retainedRequest: reader, scopeKey: 'restored',
    })).toBeNull();
    // Un comando manuale di un altro scope non sostituisce il fuoco corrente.
    expect(displayedMapFocus({
      readerVisible: false, readerRequest: null, retainedRequest: null, scopeKey: 'restored',
      manualRequest: { regionId: 'homeland', requestId: 9, scopeKey: 'scope' },
    })).toBeNull();
  });
});

describe('Prova del 13/12 — evento senza luogo: la mappa torna sulla patria', () => {
  it('nessun luogo verificabile → inquadra la regione del giocatore senza evidenziarla', () => {
    const placeless = { id: 'ev-x', headline: 'Il governo federale si riunisce', detail: '' };
    const page = describeReaderPage({ simulationId: 'sim-1', event: placeless, index, requestId: 7, scopeKey: 'scope', homelandRegionId: 'ita-roma' });
    expect(page.location).toBeNull();
    expect(page.request).toMatchObject({ regionId: 'ita-roma', homeland: true, presentation: 'event', requestId: 7, scopeKey: 'scope' });
    const input = { readerVisible: true, readerRequest: page.request, manualRequest: null, retainedRequest: null, scopeKey: 'scope' };
    expect(displayedMapFocus(input)).toBe(page.request);
    expect(displayedFocusHighlights(input)).toBe(false);
  });

  it('un evento localizzato vince sempre sulla patria', () => {
    const page = describeReaderPage({ simulationId: 'sim-1', event: eventA, index, requestId: 8, scopeKey: 'scope', homelandRegionId: 'ita-roma' });
    expect(page.request?.homeland).toBeUndefined();
    expect(page.request?.regionIds).toEqual(['ug-w']);
  });
});
