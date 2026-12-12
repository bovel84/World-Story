/**
 * P1 Forze — Aeronautica (Task F2)
 * ===============================
 * La scheda è **sola lettura** e legge il payload reale dell'arsenale:
 *  - distingue aeromobili (dominio `aria`, droni non navali) da missili,
 *    fanteria e marina;
 *  - mostra totale, deposito e assegnazioni **legacy** senza inventare
 *    squadriglie, personale o spesa;
 *  - se il payload non separa deposito e assegnato, lo dichiara invece di
 *    indovinare.
 */
import { describe, expect, it } from 'vitest';
import type { ArsenalCatalogItem, ArsenalResponse } from '../../services/api';
import { airArmView, isAirClassArsenalItem } from './airArm';
import { sectorCards } from './operationalObjects';

const catalogItem = (input: Partial<ArsenalCatalogItem> & { id: string; name: string; domain: string; category: string }): ArsenalCatalogItem => ({
  quality: 50, tier: 'moderno', costMln: 0, weaponsCost: 0, role: '', description: '', specs: [],
  canBuild: false, canBuy: false, buildCostMln: 0, buyCostMln: 0, reasons: [], ...input,
});

const catalog: ArsenalCatalogItem[] = [
  catalogItem({ id: 'caccia_3', name: 'Caccia di 3ª generazione', domain: 'aria', category: 'Aerei da combattimento' }),
  catalogItem({ id: 'aew', name: 'Aerei AEW&C', domain: 'aria', category: 'ISR' }),
  catalogItem({ id: 'droni_attacco', name: 'Droni da attacco', domain: 'droni', category: 'Combattimento' }),
  catalogItem({ id: 'droni_navali', name: 'Droni navali', domain: 'droni', category: 'Navale senza equipaggio' }),
  catalogItem({ id: 'missili_corto', name: 'Missili balistici', domain: 'missili', category: 'Balistico' }),
  catalogItem({ id: 'fucili', name: 'Fucili', domain: 'terra', category: 'Fanteria' }),
];

const arsenal = (overrides: Partial<ArsenalResponse> = {}): ArsenalResponse => ({
  polityId: 'ITA',
  units: { caccia_3: 22, aew: 2, droni_attacco: 4, droni_navali: 3, missili_corto: 8, fucili: 100 },
  stockpile: { caccia_3: 18, aew: 2, droni_attacco: 4, droni_navali: 3, missili_corto: 8, fucili: 100 },
  assigned: { caccia_3: 4, aew: 0, droni_attacco: 0, droni_navali: 0, missili_corto: 0, fucili: 0 },
  strength: 0, qualityIndex: 0, combatFactor: 1, baseMilitaryPower: 0, effectiveMilitaryPower: 0,
  lines: [], naturalResources: {}, naturalResourcesText: '', domains: [], debt: 0, creditLimit: 0,
  production: { orders: [], inProgress: 0 } as never,
  capacity: { factories: 0, ports: 0, universities: 0, money: 0, weapons: 0, credit: 0, technologies: [] },
  catalog,
  epoch: 'moderno', epochLabel: 'Era moderna', establishment: [], manpower: {} as never, coverage: [],
  readiness: {} as never, industrialCapacity: {} as never, objects: {} as never,
  ...overrides,
});

describe('Forze F2 — Aeronautica, sola lettura', () => {
  it('classifica aria e droni non navali; esclude missili, fanteria e droni navali', () => {
    expect(isAirClassArsenalItem(catalog[0])).toBe(true);
    expect(isAirClassArsenalItem(catalog[1])).toBe(true);
    expect(isAirClassArsenalItem(catalog[2])).toBe(true);
    expect(isAirClassArsenalItem(catalog[3])).toBe(false);
    expect(isAirClassArsenalItem(catalog[4])).toBe(false);
    expect(isAirClassArsenalItem(catalog[5])).toBe(false);
  });

  it('mostra totale, deposito e assegnazioni legacy senza inventare squadriglie', () => {
    const view = airArmView(arsenal());
    expect(view).not.toBeNull();
    expect(view!.items.map(item => item.id)).toEqual(['caccia_3', 'droni_attacco', 'aew']);
    expect(view!.total).toBe(28);
    expect(view!.inDepot).toBe(24);
    expect(view!.assigned).toBe(4);
    expect(view!.hasSplit).toBe(true);
    expect(view!.legacyAssigned).toBe(true);
    expect(view!.note).toMatch(/assegnati a reparti di terra/i);
    // Nessun dato di personale, squadriglie o spesa viene inventato.
    expect(JSON.stringify(view)).not.toMatch(/squadrigl|personale|spesa/i);
  });

  it('senza separazione deposito/assegnato mostra il totale e lo dichiara', () => {
    const view = airArmView(arsenal({ stockpile: undefined, assigned: undefined }));
    expect(view).not.toBeNull();
    expect(view!.hasSplit).toBe(false);
    expect(view!.inDepot).toBeNull();
    expect(view!.assigned).toBeNull();
    expect(view!.total).toBe(28);
    expect(view!.note).toMatch(/non separa deposito/i);
  });

  it('se manca una metà della separazione non inventa zero e non somma il totale', () => {
    // Il payload pubblica il deposito ma non le assegnazioni, e non pubblica il
    // totale nazionale: l'altra metà non è «0», è **non nota**.
    const partial = airArmView(arsenal({ units: undefined, assigned: undefined }));
    expect(partial).not.toBeNull();
    expect(partial!.hasSplit).toBe(true);
    const caccia = partial!.items.find(item => item.id === 'caccia_3')!;
    expect(caccia.inDepot).toBe(18);
    expect(caccia.assigned).toBeNull();
    expect(caccia.total).toBeNull();
    expect(partial!.total).toBeNull();
    expect(partial!.assigned).toBeNull();
    expect(partial!.note).toMatch(/parte|non.*zero/i);
    // Nessun doppio conteggio: quando il totale nazionale c'è, non si somma
    // deposito + assegnato per farlo crescere.
    const complete = airArmView(arsenal({
      catalog: [catalogItem({ id: 'caccia_3', name: 'Caccia', domain: 'aria', category: 'Aerei da combattimento' })],
      units: { caccia_3: 22 },
      stockpile: { caccia_3: 18 },
      assigned: { caccia_3: 4 },
    }));
    expect(complete!.items[0].total).toBe(22);
  });

  it('gli ID di catalogo non sono oggetti di gioco: la scheda non li conta come tali', () => {
    const view = airArmView(arsenal());
    const cards = sectorCards({ objects: [], counts: {}, conventions: [], chains: [] } as never, { air: view });
    const card = cards.find(item => item.id === 'aeronautica')!;
    expect(card.objectIds).toEqual([]);
    expect(card.objectIds).not.toContain('caccia_3');
  });

  it('scenario senza aria: nessuna scheda inventata', () => {
    const view = airArmView(arsenal({
      units: { fucili: 100 },
      stockpile: { fucili: 100 },
      assigned: {},
    }));
    expect(view).toBeNull();
    const cards = sectorCards({ objects: [], counts: {}, conventions: [], chains: [] } as never, { air: view });
    expect(cards.some(card => card.id === 'aeronautica')).toBe(false);
  });

  it('la scheda di settore porta i totali e il problema legacy, non azioni finte', () => {
    const view = airArmView(arsenal());
    const cards = sectorCards({ objects: [], counts: {}, conventions: [], chains: [] } as never, { air: view });
    const card = cards.find(item => item.id === 'aeronautica');
    expect(card).toBeTruthy();
    expect(card!.label).toBe('Aeronautica');
    expect(card!.facts.find(fact => fact.label === 'Totale aeromobili')?.value).toBe('28');
    expect(card!.facts.find(fact => fact.label === 'In deposito')?.value).toBe('24');
    expect(card!.problems.some(problem => /assegnati a reparti di terra/i.test(problem.label))).toBe(true);
    // La scheda non promette azioni: l'unica azione è aprire il dettaglio.
    expect(JSON.stringify(card)).not.toMatch(/Addestra|Riorganizza|Arruola|Smantella/);
  });
});
