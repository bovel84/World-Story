/**
 * Forze — prima schermata: i numeri in testa e i payload di organizzazione.
 * Superficie di presentazione: nessuna chiamata al motore, nessun numero
 * inventato; i payload sono funzioni pure verificate qui.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ArsenalResponse } from '../../services/api';
import { ForzeOverview } from './ForzeOverview';
import { createDivisionRequest, unitOrganizationRequest } from './ForzeOrganize';

const arsenal: Partial<ArsenalResponse> = {
  polityId: 'ITA',
  units: { fucili: 144_432, missili_medio: 370, f35: 587 },
  assigned: { fucili: 144_000, missili_medio: 0, f35: 0 },
  stockpile: { fucili: 432, missili_medio: 370, f35: 587 },
  catalog: [
    { id: 'fucili', name: 'Fucili d’assalto', domain: 'terra', category: 'Fanteria', canBuild: true, canBuy: true, buildCostMln: 4, buyCostMln: 5 },
    { id: 'missili_medio', name: 'Missili a medio raggio', domain: 'missili', category: 'Missili', canBuild: true, canBuy: false, buildCostMln: 2_000, buyCostMln: 2_500 },
    { id: 'f35', name: 'Caccia F-35', domain: 'aria', category: 'Caccia', canBuild: false, canBuy: true, buildCostMln: 80_000, buyCostMln: 90_000 },
  ] as any,
  domains: [{ domain: 'terra', label: 'Terra', weight: 1, description: '' }] as any,
  manpower: {
    population: 57_000_000, eligiblePopulation: 8_795_574, totalMilitaryPool: 8_795_574,
    activePersonnel: 192_575, reservePersonnel: 65_000, mobilizedPersonnel: 0, availableReserve: 65_000,
    formations: 12, mobilizedFormations: 0, menPerFormation: 12_000, mobilizationCap: 4_397_787,
    mobilizationHeadroom: 4_397_787, overMobilized: false,
  },
  personnel: { land: 192_575, navy: 7_425, air: 0 },
  readiness: { readinessPct: 60.4, status: 'pressure', drivers: [{ tone: 'warning', label: 'Copertura armi', detail: 'Mancano 432 fucili.' }] },
  unitDetails: [{ id: 'u1', name: '1ª Brigata', armyId: 'a1', personnel: 12_000, establishmentPersonnel: 12_000, equipment: { fucili: 8_000 }, regionId: 'milano', regionName: 'Milano', status: 'operational', order: 'defend', frontId: null, moving: false }],
  objects: { objects: [], chains: [], conventions: [], regions: [{ id: 'milano', name: 'Milano', owner: 'ITA' }] } as any,
};

describe('ForzeOverview — prima schermata', () => {
  it('mostra uomini, massimo richiamabile, armi con deposito, missili e aeromobili', () => {
    const html = renderToStaticMarkup(<ForzeOverview arsenal={arsenal as ArsenalResponse} />);
    expect(html).toContain('192.575');
    expect(html).toContain('4.397.787');
    expect(html).toContain('8.795.574');
    expect(html).toContain('Missili a medio raggio');
    expect(html).toContain('Caccia F-35');
    expect(html).toContain('In deposito');
    expect(html).toContain('Organizza forze');
    expect(html).toContain('Produci / Importa');
  });

  it('non promette azioni che non esistono e non inventa numeri mancanti', () => {
    const html = renderToStaticMarkup(<ForzeOverview arsenal={{ ...arsenal, personnel: undefined } as ArsenalResponse} />);
    expect(html).toContain('192.575');
    expect(html).not.toContain('undefined');
  });

  it('costruisce il payload della nuova divisione con i numeri scelti', () => {
    expect(createDivisionRequest({ men: '5000', name: ' Divisione Milano ', regionId: 'milano', equipment: { fucili: 4_000 } }))
      .toEqual({ op: 'create', men: 5_000, name: 'Divisione Milano', regionId: 'milano', equipment: { fucili: 4_000 } });
  });

  it('costruisce i payload di rinomina, dividi, fondi, sciogli, riassegna e organico', () => {
    expect(unitOrganizationRequest({ action: 'rename', unitId: 'u1', name: 'Alpina' })).toEqual({ op: 'rename', unitId: 'u1', name: 'Alpina' });
    expect(unitOrganizationRequest({ action: 'split', unitId: 'u1', men: '1000', equipment: { fucili: 500 }, name: '' }))
      .toEqual({ op: 'split', unitId: 'u1', men: 1_000, equipment: { fucili: 500 }, name: undefined });
    expect(unitOrganizationRequest({ action: 'merge', unitId: 'u1', target: 'u2' })).toEqual({ op: 'merge', fromUnitId: 'u1', intoUnitId: 'u2' });
    expect(unitOrganizationRequest({ action: 'merge', unitId: 'u1' })).toBeNull();
    expect(unitOrganizationRequest({ action: 'dissolve', unitId: 'u1' })).toEqual({ op: 'dissolve', unitId: 'u1' });
    expect(unitOrganizationRequest({ action: 'reallocate', unitId: 'u1', target: 'u2', men: 100, equipment: { fucili: 50 } }))
      .toEqual({ op: 'reallocate', fromUnitId: 'u1', toUnitId: 'u2', men: 100, equipment: { fucili: 50 } });
    expect(unitOrganizationRequest({ action: 'establishment', unitId: 'u1', men: 0 })).toEqual({ op: 'establishment', unitId: 'u1', men: 0 });
  });

  it('a mobile espone carte leggibili per armi e reparti, senza table a 6 colonne obbligatoria', () => {
    const withUnit = {
      ...arsenal,
      objects: {
        ...arsenal.objects,
        objects: [{
          id: 'u1', kind: 'unit', label: '1ª Brigata', subtitle: '', status: 'operational', statusLabel: 'Operativa',
          parentId: 'a1', regionId: 'milano', regionName: 'Milano',
          facts: [
            { section: 'stato', label: 'Uomini', value: 12_000, unit: 'numero', tone: 'neutral' },
            { section: 'capacita', label: 'Prontezza', value: 62, unit: 'pct', tone: 'warning' },
            { section: 'stato', label: 'Ordine', value: null, unit: 'testo', text: 'Difesa — presidio', tone: 'neutral' },
            { section: 'stato', label: 'Equipaggiamento assegnato', value: 8_000, unit: 'numero', text: 'Fucili d’assalto 8.000' },
          ],
          problems: [], actions: [],
        }],
      },
    } as unknown as ArsenalResponse;
    const html = renderToStaticMarkup(<ForzeOverview arsenal={withUnit} />);
    expect(html).toContain('forze-weapon-card');
    expect(html).toContain('forze-unit-card');
    expect(html).toContain('forze-weapon-figures');
    expect(html).toContain('Composizione ed equipaggiamento');
    expect(html).toContain('Prontezza');
    // Il dominio resta come intestazione di gruppo, non ripetuto su ogni riga.
    expect(html).toContain('forze-weapon-group-title');
  });
});