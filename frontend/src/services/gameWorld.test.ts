import { describe, expect, it } from 'vitest';
import type { Region, World } from '../types';
import { combinePolityNames, normalizeGameWorld } from './gameWorld';

/**
 * C — plumbing dei nomi autorevoli del mondo.
 *
 * B2 pubblica `world.polityNames` (codice polity → nome canonico) e, per ogni
 * regione, il `polityName` della polity che la possiede. La chiave di lettura è
 * però **l'owner effettivo** della regione: quando la mappa cambia proprietario
 * (HTTP, SSE, restore) il nome deve seguire l'owner nuovo, non restare quello
 * vecchio scritto nella regione.
 */

const region = (over: Partial<Region> & Pick<Region, 'id' | 'owner'>): Region => ({
  name: over.id,
  color: '#334455',
  population: 0,
  gdp: 0,
  militaryPower: 0,
  objects: [],
  borders: [],
  status: 'active' as Region['status'],
  metadata: {},
  ...over,
});

const world = (over: Partial<World> & Pick<World, 'regions'>): World => ({
  id: 'world-1',
  name: 'Mondo',
  ...over,
}) as World;

describe('normalizeGameWorld — nomi autorevoli keyed by actual owner', () => {
  it('indicizza le regioni per ID e conserva le altre proprietà del mondo', () => {
    const italia = region({ id: 'ITA-1', name: 'Lazio', owner: 'ITA' });
    const normalized = normalizeGameWorld(world({
      regions: [italia] as unknown as World['regions'],
      polityNames: { ITA: 'Repubblica Italiana' },
    }));

    expect(Array.isArray(normalized.regions)).toBe(false);
    expect(normalized.regions['ITA-1']).toMatchObject({ name: 'Lazio', owner: 'ITA', polityName: 'Repubblica Italiana' });
    expect(normalized.polityNames).toEqual({ ITA: 'Repubblica Italiana' });
    expect(normalized.name).toBe('Mondo');
  });

  it('il nome della polity viene dall’owner, non dal polityName stale della regione', () => {
    const normalized = normalizeGameWorld(world({
      regions: {
        BEOGRAD: region({ id: 'BEOGRAD', name: 'Belgrado', owner: 'SRB', polityName: 'Serbia' }),
        PODGORICA: region({ id: 'PODGORICA', name: 'Podgorica', owner: 'SRB', polityName: 'Serbia' }),
      },
      polityNames: { SRB: 'Repubblica Federale di Jugoslavia' },
    }));

    expect(normalized.regions.BEOGRAD.polityName).toBe('Repubblica Federale di Jugoslavia');
    expect(normalized.regions.PODGORICA.polityName).toBe('Repubblica Federale di Jugoslavia');
    // Il nome locale della provincia non è il nome della nazione e non va toccato.
    expect(normalized.regions.BEOGRAD.name).toBe('Belgrado');
    expect(normalized.regions.PODGORICA.name).toBe('Podgorica');
  });

  it('un cambio di owner ricalcola il nome dalla stessa mappa autorevole', () => {
    const polityNames = { SRB: 'Repubblica Federale di Jugoslavia', HRV: 'Repubblica di Croazia' };
    const normalized = normalizeGameWorld(world({
      regions: { VOJVODINA: region({ id: 'VOJVODINA', name: 'Novi Sad', owner: 'SRB', polityName: 'Serbia' }) },
      polityNames,
    }));
    expect(normalized.regions.VOJVODINA.polityName).toBe('Repubblica Federale di Jugoslavia');

    const afterOwnerChange = normalizeGameWorld({
      ...normalized,
      regions: {
        ...normalized.regions,
        VOJVODINA: { ...normalized.regions.VOJVODINA, owner: 'HRV' },
      },
    });
    expect(afterOwnerChange.regions.VOJVODINA.polityName).toBe('Repubblica di Croazia');
    expect(afterOwnerChange.regions.VOJVODINA.name).toBe('Novi Sad');
  });

  it('senza polityNames il percorso legacy resta intatto, anche nell’identità', () => {
    const original = region({ id: 'R1', name: 'Alaska', owner: 'USA', polityName: 'Stati Uniti d’America' });
    const source = world({ regions: { R1: original } });
    const normalized = normalizeGameWorld(source);

    expect(normalized).toBe(source);
    expect(normalized.regions.R1).toBe(original);
    expect(normalized.regions.R1.polityName).toBe('Stati Uniti d’America');
  });

  it('un polityNames vuoto o malformato non inventa nomi', () => {
    const source = world({
      regions: { R1: region({ id: 'R1', name: 'Alaska', owner: 'USA', polityName: 'Stati Uniti d’America' }) },
      polityNames: { USA: '   ', FRA: 42 } as unknown as Record<string, string>,
    });
    const normalized = normalizeGameWorld(source);

    expect(normalized.regions.R1.polityName).toBe('Stati Uniti d’America');
    expect(normalized.polityNames).toBeUndefined();
  });

  it('gli owner con codice in minuscolo usano la stessa mappa senza creare sinonimi', () => {
    const normalized = normalizeGameWorld(world({
      regions: { R1: region({ id: 'R1', name: 'Lazio', owner: 'ita' }) },
      polityNames: { ITA: 'Repubblica Italiana' },
    }));

    expect(normalized.regions.R1.polityName).toBe('Repubblica Italiana');
  });

  it('normalizzare due volte è idempotente', () => {
    const once = normalizeGameWorld(world({
      regions: [region({ id: 'R1', name: 'Lazio', owner: 'ITA' })] as unknown as World['regions'],
      polityNames: { ITA: 'Repubblica Italiana' },
    }));
    const twice = normalizeGameWorld(once);
    expect(twice).toBe(once);
  });
});

describe('combinePolityNames — relazioni e nomi del mondo', () => {
  it('i nomi del server vincono, il mondo riempie solo le voci mancanti', () => {
    expect(combinePolityNames(
      { SRB: 'Repubblica Federale di Jugoslavia', ITA: 'Repubblica Italiana' },
      { SRB: 'Serbia e Montenegro' },
    )).toEqual({ SRB: 'Serbia e Montenegro', ITA: 'Repubblica Italiana' });
  });

  it('una risposta server vuota non nasconde i nomi autorevoli del mondo', () => {
    expect(combinePolityNames({ SRB: 'Repubblica Federale di Jugoslavia' }, {}))
      .toEqual({ SRB: 'Repubblica Federale di Jugoslavia' });
  });

  it('senza alcuna fonte restituisce null: il percorso legacy non inventa nomi', () => {
    expect(combinePolityNames(undefined, null)).toBeNull();
    expect(combinePolityNames({}, {})).toBeNull();
  });
});
