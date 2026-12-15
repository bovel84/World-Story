import { describe, expect, it } from 'vitest';
import { forzeOverview, weaponsOf } from './forzeOverviewModel';
import type { ArsenalResponse } from '../../services/api';

const object = (over: any) => ({
  id: 'u1', kind: 'unit', label: '1ª Brigata', subtitle: '', status: 'operational', statusLabel: 'Operativa',
  parentId: 'a1', regionId: 'milano', regionName: 'Milano', facts: [], problems: [], actions: [], ...over,
});

const arsenal = (over: Partial<ArsenalResponse> = {}): Partial<ArsenalResponse> => ({
  units: { fucili: 144_432, carri_3: 384, missili_medio: 370, f35: 587 },
  assigned: { fucili: 144_000, carri_3: 384, missili_medio: 0, f35: 0 },
  stockpile: { fucili: 432, carri_3: 0, missili_medio: 370, f35: 587 },
  catalog: [
    { id: 'fucili', name: 'Fucili d’assalto', domain: 'terra', category: 'Fanteria' },
    { id: 'carri_3', name: 'Carri armati di 3ª generazione', domain: 'terra', category: 'Corazzati' },
    { id: 'missili_medio', name: 'Missili a medio raggio', domain: 'missili', category: 'Missili' },
    { id: 'f35', name: 'Caccia F-35', domain: 'aria', category: 'Caccia' },
  ] as any,
  domains: [
    { domain: 'terra', label: 'Terra', weight: 1, description: '' },
    { domain: 'aria', label: 'Aria', weight: 0.3, description: '' },
    { domain: 'missili', label: 'Missili', weight: 0.4, description: '' },
  ] as any,
  manpower: {
    population: 57_000_000, eligiblePopulation: 8_795_574, totalMilitaryPool: 8_795_574,
    activePersonnel: 192_575, reservePersonnel: 65_000, mobilizedPersonnel: 0, availableReserve: 65_000,
    formations: 12, mobilizedFormations: 0, menPerFormation: 12_000, mobilizationCap: 4_397_787,
    mobilizationHeadroom: 4_397_787, overMobilized: false,
  },
  personnel: { land: 192_575, navy: 7_425, air: 0 },
  readiness: { readinessPct: 60.4, status: 'pressure', drivers: [{ tone: 'warning', label: 'Copertura armi', detail: 'Mancano 432 fucili.' }] },
  objects: {
    objects: [
      { id: 'a1', kind: 'army', label: '1ª Armata', subtitle: '', status: 'operational', statusLabel: 'Operativa', parentId: null, regionName: null, facts: [], problems: [], actions: [] },
      object({ facts: [
        { section: 'stato', label: 'Uomini', value: 12_000, unit: 'numero', tone: 'neutral' },
        { section: 'capacita', label: 'Prontezza', value: 62, unit: 'pct', tone: 'warning' },
        { section: 'stato', label: 'Ordine', value: null, unit: 'testo', text: 'Difesa — presidio. Pressione ×1', tone: 'neutral' },
        { section: 'stato', label: 'Equipaggiamento assegnato', value: 8_000, unit: 'numero', text: 'Fucili d’assalto 8.000 · Carri 40' },
      ] }),
      { id: 'navy', kind: 'navy', label: 'Marina', subtitle: '', status: 'operational', statusLabel: 'Operativa', parentId: null, facts: [
        { section: 'personale', label: 'Equipaggi', value: 7_425, unit: 'numero', tone: 'neutral' },
        { section: 'stato', label: 'Navi in servizio', value: 49, unit: 'numero', tone: 'neutral' },
      ], problems: [], actions: [] },
    ],
    chains: [], conventions: [],
  } as any,
  ...over,
});

describe('forzeOverview — i numeri in testa', () => {
  it('uomini: terra, marina, totale, riserva, massimo e bacino', () => {
    const view = forzeOverview(arsenal())!;
    expect(view.manpower).toMatchObject({ land: 192_575, navy: 7_425, air: 0, total: 200_000, reserve: 65_000, max: 4_397_787, pool: 8_795_574 });
    expect(view.manpower.fillPct).toBeCloseTo(4.5, 1);
  });

  it('armi: una riga per tipo con totale, assegnate e deposito, missili e aerei inclusi', () => {
    const rows = weaponsOf(arsenal());
    expect(rows.find(row => row.id === 'missili_medio')).toMatchObject({ total: 370, assigned: 0, depot: 370, domainLabel: 'Missili' });
    expect(rows.find(row => row.id === 'f35')).toMatchObject({ total: 587, depot: 587, domainLabel: 'Aria' });
    expect(rows.find(row => row.id === 'fucili')).toMatchObject({ total: 144_432, assigned: 144_000, depot: 432 });
    expect(rows[0].domain).toBe('terra');
  });

  it('dispiegate: reparto con armata, provincia, uomini, prontezza e composizione', () => {
    const view = forzeOverview(arsenal())!;
    expect(view.deployed.land[0]).toMatchObject({
      name: '1ª Brigata', army: '1ª Armata', region: 'Milano', men: 12_000, readinessPct: 62, order: 'Difesa',
    });
    expect(view.deployed.land[0].composition).toContain('Carri 40');
    expect(view.deployed.navy).toMatchObject({ ships: 49, crew: 7_425 });
  });

  it('prontezza: valore, stato in italiano, formula e driver del motore', () => {
    const view = forzeOverview(arsenal())!;
    expect(view.readiness).toMatchObject({ pct: 60.4, label: 'in pressione' });
    expect(view.readiness!.formula).toContain('equipaggiamento');
    expect(view.readiness!.drivers[0].label).toBe('Copertura armi');
  });

  it('senza payload non inventa nulla', () => {
    expect(forzeOverview(null)).toBeNull();
    expect(forzeOverview({})).toBeNull();
  });
});

import { weaponGroups } from './forzeOverviewModel';

describe('forzeOverview — gruppi armi per dominio', () => {
  it('raggruppa le armi per dominio mantenendo l’ordine del modello', () => {
    const groups = weaponGroups(weaponsOf(arsenal()));
    expect(groups.map(group => group.domainLabel)).toEqual(['Terra', 'Aria', 'Missili']);
    expect(groups[0].weapons.map(row => row.label)).toEqual(['Carri armati di 3ª generazione', 'Fucili d’assalto']);
  });
});
