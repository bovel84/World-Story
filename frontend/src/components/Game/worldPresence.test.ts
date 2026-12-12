/**
 * LW05 — Presenza del mondo: osservabilità delle variazioni estere già simulate.
 */
import { describe, expect, it } from 'vitest';
import { deriveWorldPresence } from './worldPresence';
import type { Region } from '../../types';
import { RegionStatus } from '../../types';

function region(id: string, owner: string, over: Partial<Region> = {}): Region {
  return {
    id, name: id, color: '#000', owner, population: 1000, gdp: 10, militaryPower: 1,
    objects: [], borders: [], status: RegionStatus.ACTIVE, metadata: {}, ...over,
  };
}

describe('LW05 — deriveWorldPresence', () => {
  const regions = {
    ita: region('ita', 'ITA', { polityName: 'Italia' }),
    tur: region('tur', 'TUR', { polityName: 'Turchia' }),
    tur2: region('tur2', 'TUR', { polityName: 'Turchia' }),
    sun: region('sun', 'SUN', { polityName: 'Unione Sovietica' }),
  };

  it('raggruppa le regioni estere cambiate per proprietario', () => {
    const presence = deriveWorldPresence({
      regions,
      changedRegionIds: ['tur', 'tur2', 'sun'],
      playerPolityId: 'ITA',
    });
    expect(presence.changedForeignCount).toBe(3);
    const owners = presence.facts.map(f => f.id);
    expect(owners).toContain('world-owner-TUR');
    expect(owners).toContain('world-owner-SUN');
    expect(presence.facts.find(f => f.id === 'world-owner-TUR')?.label).toContain('2 territori aggiornati');
  });

  it('ignora le regioni del giocatore e quelle neutrali', () => {
    const presence = deriveWorldPresence({
      regions: { ita: regions.ita, n: region('n', 'neutral') },
      changedRegionIds: ['ita', 'n'],
      playerPolityId: 'ITA',
    });
    expect(presence.facts).toHaveLength(0);
    expect(presence.changedForeignCount).toBe(0);
  });

  it('segnala una potenza ostile con tono di attenzione', () => {
    const presence = deriveWorldPresence({
      regions,
      changedRegionIds: ['sun'],
      playerPolityId: 'ITA',
      relationships: { ITA: { SUN: 'hostile' } },
    });
    expect(presence.facts[0].severity).toBe('warning');
    expect(presence.facts[0].detail).toContain('potenza ostile');
  });

  it('estrae dal feed solo scontri e diplomazia', () => {
    const presence = deriveWorldPresence({
      regions,
      changedRegionIds: [],
      playerPolityId: 'ITA',
      feedItems: [
        { id: 'a', text: 'Battaglia alla frontiera tra le due armate' },
        { id: 'b', text: 'Vertice diplomatico a Ginevra' },
        { id: 'c', text: 'Il raccolto è stato abbondante' },
      ],
    });
    const ids = presence.facts.map(f => f.id);
    expect(ids).toContain('world-feed-a');
    expect(ids).toContain('world-feed-b');
    expect(ids).not.toContain('world-feed-c');
  });

  it('non inventa fatti quando non c’è nulla da osservare', () => {
    const presence = deriveWorldPresence({ regions: {}, changedRegionIds: [], playerPolityId: 'ITA' });
    expect(presence.facts).toHaveLength(0);
  });

  it('LW06.1/BUG 3 — legge il feed dalla coda: gli ultimi eventi, non i primi', () => {
    const feedItems = [
      { id: 'e1', text: 'Vecchia battaglia dimenticata' },
      { id: 'e2', text: 'Vecchio summit' },
      { id: 'e3', text: 'Battaglia recente sul fronte' },
      { id: 'e4', text: 'Vertice diplomatico recente' },
      { id: 'e5', text: 'Nuova offensiva di artiglieria' },
    ];
    const presence = deriveWorldPresence({ regions: {}, changedRegionIds: [], playerPolityId: 'ITA', feedItems, limit: 3 });
    const ids = presence.facts.map(f => f.id);
    expect(ids).toContain('world-feed-e5');
    expect(ids).toContain('world-feed-e4');
    expect(ids).toContain('world-feed-e3');
    expect(ids).not.toContain('world-feed-e1');
    expect(ids).not.toContain('world-feed-e2');
    expect(ids).toHaveLength(3);
  });

  it('LW06.1/MIGLIORIA 4 — una notizia reale prevale sul movimento territoriale generico', () => {
    const presence = deriveWorldPresence({
      regions,
      changedRegionIds: ['tur', 'tur2', 'sun'],
      playerPolityId: 'ITA',
      feedItems: [{ id: 'a', text: 'Battaglia navale al largo' }],
    });
    const ids = presence.facts.map(f => f.id);
    expect(ids).toEqual(['world-feed-a']);
    expect(ids).not.toContain('world-owner-TUR');
    // Il conteggio territoriale resta comunque disponibile.
    expect(presence.changedForeignCount).toBe(3);
  });

  it('senza notizie reali mostra il cambiamento territoriale con i luoghi', () => {
    const presence = deriveWorldPresence({ regions, changedRegionIds: ['tur', 'tur2'], playerPolityId: 'ITA' });
    const fact = presence.facts.find(f => f.id === 'world-owner-TUR');
    expect(fact?.label).toContain('Turchia');
    expect(fact?.detail).toContain('tur');
  });

  /**
   * Task D2 — La pertinenza del fatto si prova qui, dove esistono le regioni.
   * Una notizia che tocca una regione del giocatore è sua anche se il testo non
   * nomina il paese; l'ID tecnico non è una prova e l'assenza di dati non
   * autorizza a inventare una partecipazione.
   */
  it('conserva un fatto che tocca una regione del giocatore (regionIds→owner)', () => {
    const presence = deriveWorldPresence({
      regions,
      changedRegionIds: [],
      playerPolityId: 'ITA',
      feedItems: [{ id: 'own-region', text: 'Battaglia nelle campagne del nord', regionIds: ['ita'] }],
    });
    expect(presence.facts.find(f => f.id === 'world-feed-own-region')?.playerRelated).toBe(true);
  });

  it('accetta come prova esplicita l’ordine del giocatore che ha originato il dispaccio', () => {
    const fromActionId = deriveWorldPresence({
      regions,
      changedRegionIds: [],
      playerPolityId: 'ITA',
      feedItems: [{ id: 'order-id', text: 'Offensiva sul fronte orientale', sourceActionIds: ['a-1'] }],
    });
    expect(fromActionId.facts.find(f => f.id === 'world-feed-order-id')?.playerRelated).toBe(true);

    const fromActionText = deriveWorldPresence({
      regions,
      changedRegionIds: [],
      playerPolityId: 'ITA',
      feedItems: [{ id: 'order-text', text: 'Offensiva sul fronte orientale', actionText: 'Spostiamo il corpo di spedizione.' }],
    });
    expect(fromActionText.facts.find(f => f.id === 'world-feed-order-text')?.playerRelated).toBe(true);
  });

  it('non inventa la partecipazione quando manca una prova esplicita', () => {
    const presence = deriveWorldPresence({
      regions,
      changedRegionIds: [],
      playerPolityId: 'ITA',
      feedItems: [{ id: 'foreign', text: 'Battaglia tra due paesi terzi' }],
    });
    expect(presence.facts.find(f => f.id === 'world-feed-foreign')?.playerRelated).toBeUndefined();
  });
});
