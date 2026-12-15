import { describe, expect, it } from 'vitest';
import { planOrganization, type OrganizationOp, type OrganizationState } from '../src/core/simulation/ForceOrganization';
import type { MilitaryUnitState } from '../src/core/simulation/OperationalState';

const unit = (over: Partial<MilitaryUnitState> & { id: string }): MilitaryUnitState => ({
  polityId: 'ITA', armyId: 'a1', name: over.id, personnel: 0, equipment: {},
  monthlyNeeds: { fuel: 0, weapons: 0, food: 0 }, readiness: 0.5, status: 'operational',
  regionId: 'milano', regionName: 'Milano', updatedDate: '2000-01-01', legacyDerived: false,
  order: 'defend', frontId: null, ...over,
});

const shell = unit({ id: 'shell', name: 'Nuova divisione', personnel: 0 });
const state = (over: Partial<OrganizationState> = {}): OrganizationState => ({
  units: [
    unit({ id: 'u1', name: '1ª Brigata', personnel: 10_000, equipment: { fucili: 8_000, carri_3: 40 }, establishmentPersonnel: 12_000 }),
    unit({ id: 'u2', name: '2ª Brigata', personnel: 6_000, equipment: { fucili: 5_000 }, establishmentPersonnel: 12_000, regionId: 'roma', regionName: 'Roma' }),
  ],
  depot: { fucili: 30_000, carri_3: 100, missili: 370 },
  reserve: 65_000,
  ...over,
});

let counter = 0;
const ctx = { date: '2000-02-01', newUnitId: () => `new-${++counter}`, shell };

const run = (op: OrganizationOp, over: Partial<OrganizationState> = {}) => planOrganization(state(over), op, ctx);

describe('ForceOrganization — aritmetica delle forze', () => {
  it('crea una divisione dalla riserva e dal deposito, senza creare nulla dal nulla', () => {
    const plan = run({ op: 'create', name: 'Divisione Milano', men: 15_000, equipment: { fucili: 12_000, carri_3: 25 }, regionId: 'milano' });
    expect(plan.ok).toBe(true);
    expect(plan.blockers).toEqual([]);
    expect(plan.reserve).toBe(50_000);
    expect(plan.depot.fucili).toBe(18_000);
    expect(plan.depot.carri_3).toBe(75);
    const created = plan.units.find(item => item.id === plan.createdUnitId)!;
    expect(created).toMatchObject({ personnel: 15_000, establishmentPersonnel: 15_000, regionId: 'milano', status: 'operational' });
    expect(created.equipment).toEqual({ fucili: 12_000, carri_3: 25 });
    expect(plan.units.reduce((sum, item) => sum + item.personnel, 0)).toBe(31_000);
  });

  it('non supera riserva né deposito, e dice quanto manca', () => {
    const men = run({ op: 'create', men: 70_000, regionId: 'milano' });
    expect(men.ok).toBe(false);
    expect(men.blockers[0]).toContain('65.000');
    expect(men.units).toHaveLength(2);
    const arms = run({ op: 'create', men: 100, equipment: { carri_3: 101 }, regionId: 'milano' });
    expect(arms.ok).toBe(false);
    expect(arms.blockers.join(' ')).toContain('Carri');
    expect(arms.depot.carri_3).toBe(100);
  });

  it('rinomina senza toccare uomini, armi o scorte', () => {
    const plan = run({ op: 'rename', unitId: 'u1', name: 'Divisione corazzata' });
    expect(plan.ok).toBe(true);
    expect(plan.units.find(item => item.id === 'u1')!.name).toBe('Divisione corazzata');
    expect(plan.reserve).toBe(65_000);
    expect(plan.depot).toEqual(state().depot);
  });

  it('divide una divisione in due con quantità scelte: i totali non cambiano', () => {
    const before = state();
    const plan = run({ op: 'split', unitId: 'u1', name: 'Distaccamento', men: 4_000, equipment: { fucili: 3_000, carri_3: 15 } });
    expect(plan.ok).toBe(true);
    const source = plan.units.find(item => item.id === 'u1')!;
    const child = plan.units.find(item => item.id === plan.createdUnitId)!;
    expect(source.personnel).toBe(6_000);
    expect(source.equipment).toEqual({ fucili: 5_000, carri_3: 25 });
    expect(child).toMatchObject({ personnel: 4_000, equipment: { fucili: 3_000, carri_3: 15 }, regionId: 'milano', armyId: 'a1' });
    expect(plan.units.reduce((sum, item) => sum + item.personnel, 0)).toBe(before.units.reduce((sum, item) => sum + item.personnel, 0));
    expect(plan.depot).toEqual(before.depot);
    expect(plan.reserve).toBe(before.reserve);
  });

  it('divide oltre il disponibile: rifiuta e non scrive nulla', () => {
    const plan = run({ op: 'split', unitId: 'u1', men: 10_001 });
    expect(plan.ok).toBe(false);
    expect(plan.blockers.join(' ')).toContain('10.000');
    expect(plan.units.find(item => item.id === 'u1')!.personnel).toBe(10_000);
  });

  it('fonde due reparti: somme esatte, la fonte sparisce', () => {
    const before = state();
    const plan = run({ op: 'merge', fromUnitId: 'u2', intoUnitId: 'u1' });
    expect(plan.ok).toBe(true);
    const merged = plan.units.find(item => item.id === 'u1')!;
    expect(merged.personnel).toBe(16_000);
    expect(merged.equipment).toEqual({ fucili: 13_000, carri_3: 40 });
    expect(merged.establishmentPersonnel).toBe(24_000);
    expect(plan.units.map(item => item.id)).toEqual(['u1']);
    expect(plan.removedUnitIds).toEqual(['u2']);
    expect(plan.reserve).toBe(before.reserve);
  });

  it('scioglie un reparto: uomini in riserva, armi in deposito, nessuna perdita', () => {
    const before = state();
    const plan = run({ op: 'dissolve', unitId: 'u1' });
    expect(plan.ok).toBe(true);
    expect(plan.units.map(item => item.id)).toEqual(['u2']);
    expect(plan.reserve).toBe(before.reserve + 10_000);
    expect(plan.depot.fucili).toBe(before.depot.fucili + 8_000);
    expect(plan.depot.carri_3).toBe(before.depot.carri_3 + 40);
    expect(plan.notes.join(' ')).toContain('riserva');
  });

  it('riassegna uomini e armi fra reparti della stessa provincia: totali invariati', () => {
    const before = state();
    const sameRegion = state({ units: [before.units[0], unit({ id: 'u3', name: '3ª Brigata', personnel: 1_000, equipment: { fucili: 500 } })] });
    const plan = planOrganization(sameRegion, { op: 'reallocate', fromUnitId: 'u1', toUnitId: 'u3', men: 2_000, equipment: { fucili: 1_000 } }, ctx);
    expect(plan.ok).toBe(true);
    expect(plan.units.find(item => item.id === 'u1')!.personnel).toBe(8_000);
    expect(plan.units.find(item => item.id === 'u3')!.personnel).toBe(3_000);
    expect(plan.units.reduce((sum, item) => sum + item.personnel, 0)).toBe(11_000);
    expect(plan.depot).toEqual(before.depot);
  });

  it('rifiuta la riassegnazione fra province diverse (serve un trasferimento)', () => {
    const plan = run({ op: 'reallocate', fromUnitId: 'u1', toUnitId: 'u2', men: 100 });
    expect(plan.ok).toBe(false);
    expect(plan.blockers.join(' ')).toContain('province diverse');
  });

  it('cambia l’organico: può scendere sotto gli uomini presenti senza dire «già completo»', () => {
    const plan = run({ op: 'establishment', unitId: 'u1', men: 9_000 });
    expect(plan.ok).toBe(true);
    const changed = plan.units.find(item => item.id === 'u1')!;
    expect(changed.establishmentPersonnel).toBe(9_000);
    expect(changed.personnel).toBe(10_000);
    expect(plan.notes.join(' ')).toContain('sopra organico');
  });

  it('un reparto svuotato del tutto sparisce dall’elenco, con nota', () => {
    const small = state({ units: [unit({ id: 'u1', name: '1ª Brigata', personnel: 500, equipment: { fucili: 500 } }), state().units[1]] });
    const plan = planOrganization(small, { op: 'split', unitId: 'u1', men: 500, equipment: { fucili: 500 }, name: 'Distaccamento' }, ctx);
    expect(plan.ok).toBe(true);
    expect(plan.units.map(item => item.id)).not.toContain('u1');
    expect(plan.removedUnitIds).toContain('u1');
    expect(plan.notes.join(' ')).toContain('svuotato');
  });

  it('un reparto in marcia non si organizza', () => {
    const marching = state({ units: [unit({ id: 'u1', personnel: 10_000, movement: { targetRegionId: 'roma', targetRegionName: 'Roma', startedDate: '2000-01-01', arriveDate: '2000-02-01', daysTotal: 31, daysElapsed: 5, path: [] } as any }), state().units[1]] });
    const plan = planOrganization(marching, { op: 'dissolve', unitId: 'u1' }, ctx);
    expect(plan.ok).toBe(false);
    expect(plan.blockers.join(' ')).toContain('trasferimento');
  });

  it('nome vuoto o troppo corto: blocco in italiano', () => {
    const plan = run({ op: 'rename', unitId: 'u1', name: '  ' });
    expect(plan.ok).toBe(false);
    expect(plan.blockers.join(' ')).toContain('nome');
  });
});
