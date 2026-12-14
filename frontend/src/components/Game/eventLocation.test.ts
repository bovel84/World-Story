import { describe, expect, it } from 'vitest';
import type { Region } from '../../types';
import { buildEventLocationIndex, resolveEventLocation } from './eventLocation';
import { eventCameraViewBox } from '../Map/mapFocus';

const region = (id: string, name: string, owner: string, polityName: string, objects: Region['objects'] = []): Region => ({
  id, name, owner, polityName, objects, color: '#777', population: 0, gdp: 0, militaryPower: 0,
  borders: [], status: 'stable', metadata: {},
});
const regions = [
  region('ug-w', 'Regione occidentale', 'UGA', 'Uganda', [{ id: 'city-k', type: 'city', name: 'Kasese', lng: 30.08, lat: .18 }]),
  region('ug-c', 'Regione centrale', 'UGA', 'Uganda', [{ id: 'city-c', type: 'capital', name: 'Kampala' }]),
  region('ru-c', 'Cecenia', 'RUS', 'Federazione Russa', [{ id: 'g', type: 'city', name: 'Grozny' }]),
  region('sd', 'Sudan', 'SDN', 'Sudan'),
  region('ss', 'Sud Sudan', 'SSD', 'Sud Sudan'),
];
const index = buildEventLocationIndex(regions);

// Fixture bilingue per la precedenza della scena dichiarata: «in Italia» batte
// l'attore «Parigi», e due città senza marcatore restano ambigue.
const italyAndFrance = buildEventLocationIndex([
  region('it-laz', 'Lazio', 'ITA', 'Italia', [{ id: 'rome', type: 'capital', name: 'Roma', lng: 12.5, lat: 41.9 }]),
  region('fr-idf', 'Île-de-France', 'FRA', 'Francia', [{ id: 'paris', type: 'capital', name: 'Parigi', lng: 2.35, lat: 48.86 }]),
]);

describe('event camera uses disclosed canonical places', () => {
  it('follows the scene, not the foreign actor, with canonical city coordinates', () => {
    expect(resolveEventLocation({ headline: 'Uganda invia soccorsi', detail: 'A Kasese i convogli raggiungono gli sfollati. Kampala segue i lavori.' }, index))
      .toEqual({ label: 'Kasese', regionIds: ['ug-w'], center: [30.08, .18] });
    expect(resolveEventLocation({ headline: 'La Federazione Russa riprende Grozny' }, index)?.regionIds).toEqual(['ru-c']);
  });
  it('frames the whole country for a national event and handles overlapping names', () => {
    expect(resolveEventLocation({ headline: "L’Uganda ottiene una riduzione del debito" }, index)?.regionIds).toEqual(['ug-w', 'ug-c']);
    expect(resolveEventLocation({ headline: 'Il Sud Sudan apre i colloqui' }, index)?.regionIds).toEqual(['ss']);
    expect(resolveEventLocation({ headline: 'Uganda avvia colloqui in Sudan' }, index)?.regionIds).toEqual(['sd']);
  });
  it('does not mistake a substring or unknown location for a map target', () => {
    expect(resolveEventLocation({ headline: 'I sudanesi aprono i colloqui' }, index)).toBeNull();
    expect(resolveEventLocation({ headline: 'Accordo a Nuova Città' }, index)).toBeNull();
    expect(resolveEventLocation(null, index)).toBeNull();
  });
  it('does not guess between homonymous cities in different regions', () => {
    const ambiguous = buildEventLocationIndex([...regions, region('copy', 'Provincia', 'OTH', 'Altro paese', [{ id: 'k2', type: 'city', name: 'Kasese' }])]);
    expect(resolveEventLocation({ headline: 'Riunione a Kasese' }, ambiguous)).toBeNull();
  });
  it('supports old events with accents and uses only the current text', () => {
    const accented = buildEventLocationIndex([region('br', 'Brasile', 'BRA', 'Brasile', [{ id: 'sp', type: 'city', name: 'São Paulo' }])]);
    expect(resolveEventLocation({ headline: 'Manifestazione a SAO PAULO' }, accented)?.regionIds).toEqual(['br']);
    expect(resolveEventLocation({ headline: 'Il mondo entra nel nuovo millennio', detail: 'I sistemi informatici restano operativi.' }, index)).toBeNull();
  });
  it('keeps the SVG scene in the upper half, leaving ordinary camera requests unchanged', () => {
    expect(eventCameraViewBox('0 0 100 100', { regionId: 'r', requestId: 1, presentation: 'event' })).toBe('0 -30 100 240');
    expect(eventCameraViewBox('0 0 100 100', { regionId: 'r', requestId: 1 })).toBe('0 0 100 100');
  });
});

// B1 — il luogo attribuito all'evento dal motore vince sulla prosa; la prosa
// resta solo un ripiego legacy esatto e non ambiguo.
describe('event location — scena e chip sulla stessa città', () => {
  it('il luogo del titolo vince sugli effetti del motore in un’altra capitale', () => {
    const baghdad = buildEventLocationIndex([
      region('iq-bag', 'Baghdad', 'IRQ', 'Iraq', [{ id: 'bag', type: 'capital', name: 'Baghdad', lng: 44.36, lat: 33.31 }]),
      region('us-dc', 'Washington DC', 'USA', 'Stati Uniti', [{ id: 'dc', type: 'capital', name: 'Washington, D.C.', lng: -77.01, lat: 38.9 }]),
    ]);
    expect(resolveEventLocation({
      headline: 'Baghdad sfida di nuovo gli ispettori ONU sulle armi',
      detail: 'Washington annuncia una vigilanza aerea rafforzata.',
      regionIds: ['us-dc'],
    } as any, baghdad)).toEqual({ label: 'Baghdad', regionIds: ['iq-bag'] });
  });
});

describe('event location prefers attributable regions and refuses ambiguous prose', () => {
  it('uses the canonical regionIds of the same event instead of the actor in the sentence', () => {
    expect(resolveEventLocation({
      headline: 'La Federazione Russa condanna le violenze',
      detail: 'A Kasese i convogli restano fermi.',
      regionIds: ['ug-w'],
    } as any, index)).toEqual({ label: 'Regione occidentale', regionIds: ['ug-w'] });
  });

  it('is all-or-nothing: one unknown attributed region never focuses a reduced territory', () => {
    expect(resolveEventLocation({ headline: 'Kasese', regionIds: ['ug-w', 'non-esiste'] } as any, index)).toBeNull();
    expect(resolveEventLocation({ headline: 'Kasese', regionIds: ['non-esiste'] } as any, index)).toBeNull();
  });

  it('fails closed on an explicit but unusable attribution: [] or malformed elements', () => {
    // `undefined`/assente = nessuna prova (evento legacy) → ripiego testuale;
    // `[]` o elementi non canonici = dichiarazione non usabile → nessun luogo.
    expect(resolveEventLocation({ headline: 'Scontri a Kasese', regionIds: [] } as any, index)).toBeNull();
    expect(resolveEventLocation({ headline: 'Scontri a Kasese', regionIds: ['ug-w', ''] } as any, index)).toBeNull();
    expect(resolveEventLocation({ headline: 'Scontri a Kasese', regionIds: ['ug-w', 7] } as any, index)).toBeNull();
    expect(resolveEventLocation({ headline: 'Scontri a Kasese', regionIds: 'ug-w' } as any, index)).toBeNull();
    expect(resolveEventLocation({ headline: 'Scontri a Kasese' }, index)?.regionIds).toEqual(['ug-w']);
  });

  it('dedupes attributed regions and labels them with the visible names of the index', () => {
    const decision = resolveEventLocation({ headline: 'Piano nazionale', regionIds: ['ug-c', 'ug-w', 'ug-c'] } as any, index);
    expect(decision?.regionIds).toEqual(['ug-c', 'ug-w']);
    expect(decision?.label).toBe('Uganda');
  });

  it('labels places with the same display helpers as the map and accepts the visible variant as text', () => {
    const italy = buildEventLocationIndex([
      region('it-laz', 'Lazio', 'ITA', 'Italia', [{ id: 'rome', type: 'capital', name: 'Rome', lng: 12.5, lat: 41.9 }]),
    ]);
    expect(resolveEventLocation({ headline: 'Manifestazione a Rome' }, italy)).toEqual({ label: 'Roma', regionIds: ['it-laz'], center: [12.5, 41.9] });
    expect(resolveEventLocation({ headline: 'Manifestazione a Roma' }, italy)?.regionIds).toEqual(['it-laz']);
    expect(resolveEventLocation({ headline: 'Piano per il Lazio', regionIds: ['it-laz'] } as any, italy)?.label).toBe('Lazio');
  });

  it('leaves the Panama country name to the country, not to its capital', () => {
    const panama = buildEventLocationIndex([
      region('pa-cap', 'Provincia di Panama', 'PAN', 'Panama', [{ id: 'pty', type: 'capital', name: 'Panama City', lng: -79.53, lat: 8.97 }]),
      region('pa-col', 'Colón', 'PAN', 'Panama'),
    ]);
    // «Panama» da solo è il paese: la capitale non gli ruba il nome nel ripiego testuale.
    expect(resolveEventLocation({ headline: 'A Panama la crisi si aggrava' }, panama))
      .toEqual({ label: 'Panama', regionIds: ['pa-cap', 'pa-col'] });
    // La capitale resta raggiungibile con il nome visibile italiano.
    expect(resolveEventLocation({ headline: 'Manifestazione a Città di Panama' }, panama))
      .toEqual({ label: 'Città di Panama', regionIds: ['pa-cap'], center: [-79.53, 8.97] });
  });

  it('refuses legacy prose that names two different places with equal standing', () => {
    expect(resolveEventLocation({ headline: 'Scontri a Kasese e a Grozny' }, index)).toBeNull();
    expect(resolveEventLocation({ headline: 'Kasese e Grozny in allerta' }, index)).toBeNull();
    expect(resolveEventLocation({ headline: 'Uganda e Sudan firmano un accordo' }, index)).toBeNull();
  });

  it('treats an explicit place in the lead and another in the headline as ambiguous', () => {
    // La scena non dipende da quale riga arriva prima: due luoghi espliciti e
    // diversi valgono un'ambiguità, non un'arbitraria preferenza.
    expect(resolveEventLocation({ headline: 'Scontri a Kasese', detail: 'Scontri anche a Grozny in serata.' }, index)).toBeNull();
    expect(resolveEventLocation({ headline: 'Vertice a Roma', detail: 'Nuovo incontro a Parigi in serata.' }, italyAndFrance)).toBeNull();
  });

  it('prefers an explicit different country over an unmarked actor place', () => {
    // «Parigi» apre la frase ma è l'attore; «in Italia» è la scena dichiarata.
    expect(resolveEventLocation({ headline: 'Parigi annuncia novità in Italia' }, italyAndFrance)?.regionIds).toEqual(['it-laz']);
    expect(resolveEventLocation({ headline: 'A Parigi l’Italia annuncia novità' }, italyAndFrance)?.regionIds).toEqual(['fr-idf']);
  });

  it('treats two unmarked cities in the same sentence as ambiguous, including Roma e Parigi', () => {
    expect(resolveEventLocation({ headline: 'Roma e Parigi firmano un accordo' }, italyAndFrance)).toBeNull();
  });

  it('still accepts a unique place even when a country is named around it', () => {
    expect(resolveEventLocation({ headline: 'Kasese resta isolata' }, index)?.regionIds).toEqual(['ug-w']);
    expect(resolveEventLocation({ headline: 'Grozny resta in contatto con la Federazione Russa' }, index)?.regionIds).toEqual(['ru-c']);
    expect(resolveEventLocation({ headline: 'Colloqui a Grozny' }, index)?.regionIds).toEqual(['ru-c']);
  });
});

describe('event location index — identità canoniche', () => {
  it('does not focus a country name that two polities claim', () => {
    const contested = buildEventLocationIndex([...regions, region('x', 'Altra regione', 'OTH', 'Uganda')]);
    expect(resolveEventLocation({ headline: "L’Uganda ottiene un accordo" }, contested)).toBeNull();
  });

  it('validates a verified region id by identity, even when its name is too short for prose matching', () => {
    const short = buildEventLocationIndex([region('zz', 'Zz', 'ZZZ', 'Paese Zeta')]);
    expect(resolveEventLocation({ headline: 'Evento nazionale', regionIds: ['zz'] } as any, short))
      .toEqual({ label: 'Zz', regionIds: ['zz'] });
  });
});
