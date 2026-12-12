/**
 * Forze reali del paese — i reparti iniziali nascono dal profilo militare.
 * ========================================================================
 *
 * Riproduce il bootstrap **reale** del giocatore (`OperationalStateStore`) su
 * un profilo BIH 2000-like: 22 formazioni, 44.000 attivi, mezzi pesanti nel
 * profilo, prontezza 36. Prima della correzione i reparti nascevano tutti
 * uguali (soli fucili, nessuna provincia, prontezza 1): qui si verifica che i
 * mezzi del profilo raggiungano i reparti per categoria d'organico, che ogni
 * reparto stia in una provincia **vera** e che la prontezza iniziale sia quella
 * dichiarata dal paese.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { epochForDate, militaryManpower } from '../src/core/simulation/MilitaryDoctrine';
import { bootstrapEquipmentGroup, materializeNpcMilitary, readinessAnchorAt, unitManoeuvreType, unitReadiness } from '../src/core/simulation/OperationalState';
import { buildVerifiedWorldSnapshot } from '../src/core/government/VerifiedWorldSnapshot';
import { governmentSalienceContext } from '../src/core/government/GovernmentSalienceSnapshot';

const profiles = vi.hoisted(() => new Map<string, any>());
vi.mock('../src/repositories/country-initial-profile.repository', () => ({
  countryInitialProfiles: { get: (gameId: string, polityId: string) => profiles.get(`${gameId}:${polityId}`) ?? null },
}));
const TEST_DB = path.join(os.tmpdir(), `country-initial-forces-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;
let db: any;
let MilitaryService: any;
let OperationalStateStore: any;
let repos: any;
let sequence = 0;

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  repos = await import('../src/repositories');
  ({ MilitaryService } = await import('../src/game/MilitaryService'));
  ({ OperationalStateStore } = await import('../src/game/OperationalStateStore'));
});
afterAll(() => {
  db?.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TEST_DB + suffix, { force: true });
});

/** Profilo BIH 2000 misurato sul DB della partita (evidenza del bug report). */
const BIH_MILITARY = {
  activePersonnel: 44_000, reservePersonnel: 96_000, formations: 22, averageFormationSize: 2_000,
  readinessPct: 36, defenceBurdenPct: 4.9, trainingPct: 34, qualityPct: 32, logisticsPct: 28,
  equipmentProfile: {
    fucili: 50_000, apc: 110, carri_3: 70, artiglieria: 850, mlrs: 45,
    sam_corto: 25, trasporto: 12, elicotteri: 28,
  },
};

const BIH_REGIONS = [
  { id: 'bih-sarajevo', name: 'Sarajevo', militaryPower: 40 },
  { id: 'bih-tuzla', name: 'Tuzla', militaryPower: 30 },
  { id: 'bih-banjaluka', name: 'Banja Luka', militaryPower: 20 },
  { id: 'bih-mostar', name: 'Mostar', militaryPower: 10 },
];

function fixture(input: {
  polityId: string;
  military?: Record<string, unknown>;
  regions?: Array<{ id: string; name: string; militaryPower?: number }>;
  startDate?: string;
  /** Provenienza della sezione militare del profilo (stima LLM o fallback). */
  militarySource?: 'llm-estimate' | 'fallback-deterministico';
  /** Provenienza complessiva del profilo: decide i profili legacy senza sezioni. */
  profileSource?: 'deterministic' | 'historical+map' | 'llm-estimate';
  /** `false` = profilo vecchio, senza provenienza per sezione. */
  sections?: boolean;
  /** Mondo strict: inventari authored, il bootstrap dal profilo non si applica. */
  strict?: boolean;
  /** Oggetti `army` della mappa (reparti già collocati in una provincia). */
  armies?: Array<{ id: string; name: string; regionId: string; regionName?: string; formations: number }>;
}) {
  const gameId = `initial-forces-${++sequence}`;
  const polityId = input.polityId;
  const startDate = input.startDate ?? '2000-01-01';
  // Data di gioco **mobile** per i test dell'ancora: `advance()` sposta il
  // calendario senza cambiare il bootstrap (che resta quello di `startDate`).
  let now = startDate;
  const armySeeds = input.armies ?? [];
  const savedArmies: any[] = [];
  const profile = {
    startDate,
    military: { ...BIH_MILITARY, ...(input.military ?? {}) },
    provenance: {
      source: input.profileSource ?? 'llm-estimate', generatedAt: `${startDate}T00:00:00.000Z`, confidence: 'low', notes: [],
      ...(input.sections === false ? {} : {
        sections: {
          economy: { source: 'llm-estimate', fallbackFields: [], repairedFields: [] },
          'national-state': { source: 'llm-estimate', fallbackFields: [], repairedFields: [] },
          'military-resources': { source: input.militarySource ?? 'llm-estimate', fallbackFields: [], repairedFields: [] },
        },
      }),
    },
  };
  profiles.set(`${gameId}:${polityId}`, profile);
  const regions = input.regions ?? BIH_REGIONS;
  const account = {
    population: 4_500_000, forces: profile.military.formations, mobilized: 0,
    factories: 2, ports: 0, universities: 1,
  };
  const stock = { money: 100, food: 100, clothing: 100, weapons: 100, fuel: 100, research: 0, technologies: [] };
  let store: any;
  const context = {
    gameId, currentTurn: () => 0, currentDate: () => now, worldStartDate: () => startDate,
    playerPolityId: () => polityId, isStrictGame: () => Boolean(input.strict),
    accounts: () => ({ [polityId]: account }), initialAccounts: () => ({ [polityId]: account }),
    resourceStock: () => stock, saveResourceStock: () => {}, adoptResourceStock: () => {}, invalidateResourceStock: () => {},
    operationalObjects: () => store,
  };
  const service = new MilitaryService(context);
  const inputs = {
    gameId, playerPolityId: context.playerPolityId, currentDate: context.currentDate,
    epoch: () => epochForDate(startDate),
    depotUnits: () => service.depotUnits(polityId), saveDepotUnits: (units: any) => service.saveArsenal(polityId, units),
    factories: () => 2, ports: () => 0, universities: () => 1,
    // Mappa del giocatore: nessun oggetto `army` (il caso BIH del bug report),
    // province reali con la loro potenza dichiarata.
    regions: () => regions,
    isStrictGame: () => Boolean(input.strict),
    armyObjects: () => armySeeds.map(army => ({ ...army, objectId: army.id })),
    totalFormations: () => account.forces,
    manpower: () => militaryManpower({
      population: account.population, formations: account.forces, mobilizedFormations: 0, epoch: 'moderno',
    }),
    endowment: () => ({}), projects: () => [], stock: () => stock,
    saveArmies: (armies: any[]) => { savedArmies.splice(0, savedArmies.length, ...armies); },
  };
  store = new OperationalStateStore(inputs);
  return {
    gameId, polityId, profile, service, store, regions, savedArmies,
    advance: (date: string) => { now = date; },
    reload: () => new MilitaryService(context),
  };
}

const bagOf = (units: any[]): Record<string, number> => {
  const bag: Record<string, number> = {};
  for (const unit of units) for (const [id, quantity] of Object.entries(unit.equipment || {})) {
    bag[id] = (bag[id] ?? 0) + Number(quantity);
  }
  return bag;
};

describe('forze reali — i reparti iniziali vengono dal profilo del paese', () => {
  it('RED/GREEN — BIH 2000: mezzi per categoria, provincia vera, prontezza del profilo', () => {
    const f = fixture({ polityId: 'BIH' });
    const snapshot = f.store.snapshot();
    const units = snapshot.units;
    expect(units).toHaveLength(22);
    // Uomini: gli attivi del profilo, divisi fra i reparti dichiarati.
    expect(units.every((unit: any) => unit.personnel === 2_000)).toBe(true);
    expect(units.reduce((sum: number, unit: any) => sum + unit.personnel, 0)).toBe(44_000);
    // Collocazione: ogni reparto in una provincia **reale** del paese.
    const regionIds = f.regions.map(region => region.id);
    expect(units.every((unit: any) => regionIds.includes(String(unit.regionId)))).toBe(true);
    // La provincia più potente ospita più reparti (stessa logica del seed NPC).
    const counts = new Map<string, number>();
    for (const unit of units) counts.set(String(unit.regionId), (counts.get(String(unit.regionId)) ?? 0) + 1);
    expect(counts.size).toBe(f.regions.length);
    expect(counts.get('bih-sarajevo')!).toBeGreaterThan(counts.get('bih-mostar')!);
    // Mezzi: quelli del profilo raggiungono i reparti, nessuno inventato.
    const assigned = bagOf(units);
    for (const [id, quantity] of Object.entries(f.profile.military.equipmentProfile)) {
      const stock = f.service.arsenalUnits('BIH')[id] ?? 0;
      expect((assigned[id] ?? 0) + stock).toBe(quantity);
    }
    // I fucili coprono la quota d'epoca dei reparti (1.500 su 2.000 uomini).
    expect(assigned.fucili).toBe(33_000);
    // I mezzi pesanti del profilo sono in mano ai reparti, tranne la **riserva
    // dichiarata**: i carri oltre la quota organica diffusa (22 × 1,5 = 33) non
    // fanno una brigata corazzata (37 < 90) e restano in deposito.
    expect(assigned.carri_3).toBe(33);
    expect(f.service.arsenalUnits('BIH').carri_3).toBe(37);
    expect(assigned.apc).toBe(110);
    expect(assigned.artiglieria).toBe(850);
    expect(assigned.mlrs).toBe(45);
    expect(assigned.elicotteri).toBe(28);
    expect(assigned.trasporto).toBe(12);
    // Nessun reparto con più pezzi dei suoi uomini (capacità d'equipaggio).
    // La capienza vale per i **mezzi** (i fucili sono uno per uomo, non un pezzo
    // servito da un equipaggio): nessun reparto ha più mezzi dei suoi uomini.
    expect(units.every((unit: any) => Object.entries(unit.equipment as Record<string, number>)
      .filter(([id]) => id !== 'fucili')
      .reduce((sum: number, [, value]) => sum + Number(value), 0) <= unit.personnel)).toBe(true);
    // Prontezza: quella dichiarata dal paese, non un 1 fittizio.
    expect(units.every((unit: any) => Math.abs(unit.readiness - 0.36) < 0.005)).toBe(true);
    // Il Consulente/Governo legge la **misura** (media pesata sui reparti vivi):
    // senza l'ancora del paese sarebbe 100%, in contraddizione col profilo.
    const rows = repos.operationalObjectRepository.list(f.gameId);
    const verified = buildVerifiedWorldSnapshot({ gameData: {
      id: f.gameId, playerPolityId: 'BIH', currentTurn: 2, currentDate: '2000-01-01',
      world: { regions: Object.fromEntries(f.regions.map(region => [region.id, {
        id: region.id, name: region.name, owner: 'BIH', objects: [],
      }])) },
      worldState: { accounts: { BIH: {} }, resources: { stock: { money: 2, food: 10 }, needs: { food: 1 } } },
    }, operationalRows: rows, commitments: [] });
    expect(Math.round(governmentSalienceContext(verified).readinessPct!)).toBe(36);
  });

  it('BIH 2000 — mezzi organici: artiglieria a ogni brigata, tipi di manovra, riserva dichiarata', () => {
    // Evidenza del piano: 22 formazioni, 44.000 attivi, 850 pezzi d'artiglieria,
    // 70 carri, 110 APC, 25 SAM, 40 velivoli. I supporti (artiglieria, difesa
    // aerea, missili, aviazione) e la mobilità sono **organici**: ogni brigata
    // ne porta la sua quota. Solo i carri oltre la quota organica d'epoca
    // (22 × 1,5 = 33) possono tipizzare una brigata corazzata, e solo a blocchi
    // interi di `ARMOURED_BRIGADE_TANKS` (90): 70 − 33 = 37 < 90 ⇒ nessuna.
    const f = fixture({ polityId: 'BIH' });
    const units = f.store.snapshot().units;
    expect(units).toHaveLength(22);
    const names: string[] = units.map((unit: any) => String(unit.name));
    // Niente tipi di supporto nel nome e nessuna brigata corazzata: il profilo
    // non ha carri per una formazione corazzata.
    expect(names.some(name => /corazzat/i.test(name))).toBe(false);
    expect(names.some(name => /di artiglieria$/.test(name))).toBe(false);
    // Tipo **per formazione** da ciò che la formazione porta: 5 APC × 10 fanti
    // imbarcati = 50 su 2 000 uomini (2,5%, sotto la metà) ⇒ «di fanteria».
    // Nessuna media nazionale che fabbrichi una «meccanizzata» che non c'è.
    expect(names.every(name => / di fanteria$/.test(name))).toBe(true);
    // Ogni brigata porta la sua artiglieria: è dotazione organica, non un tipo.
    expect(units.every((unit: any) => Number(unit.equipment.artiglieria) > 0)).toBe(true);
    expect(units.every((unit: any) => Number(unit.equipment.sam_corto) > 0)).toBe(true);
    // Conservazione: deposito + assegnato = profilo, per ogni mezzo.
    const assigned = bagOf(units);
    const depot = f.service.arsenalUnits('BIH');
    for (const [id, quantity] of Object.entries(f.profile.military.equipmentProfile)) {
      expect((assigned[id] ?? 0) + (depot[id] ?? 0)).toBe(quantity);
    }
    // Riserva dichiarata: solo i carri oltre la quota organica restano in
    // deposito (37), nessun pezzo è inventato.
    expect(assigned.carri_3).toBe(33);
    expect(depot.carri_3).toBe(37);
    // Nessun reparto con più mezzi dei suoi uomini (capacità d'equipaggio).
    expect(units.every((unit: any) => Object.entries(unit.equipment as Record<string, number>)
      .filter(([id]) => id !== 'fucili')
      .reduce((sum: number, [, value]) => sum + Number(value), 0) <= unit.personnel)).toBe(true);
  });

  it('carri oltre la quota organica: 300 carri su 20 formazioni fanno 3 brigate corazzate', () => {
    const f = fixture({
      polityId: 'ARMOUR',
      military: {
        activePersonnel: 40_000, formations: 20, averageFormationSize: 2_000,
        equipmentProfile: { fucili: 40_000, carri_3: 300 },
      },
    });
    const units = f.store.snapshot().units;
    expect(units).toHaveLength(20);
    // Quota organica: 20 × 1,5 = 30 carri diffusi; il surplus (270) fa brigate
    // corazzate a blocchi interi di 90 carri.
    const armoured = units.filter((unit: any) => /corazzata$/.test(String(unit.name)));
    expect(armoured).toHaveLength(3);
    expect(armoured.every((unit: any) => Number(unit.equipment.carri_3) >= 90)).toBe(true);
    // Le altre formazioni non hanno un tipo corazzato inventato: senza trasporto
    // protetto sono di fanteria.
    expect(units.filter((unit: any) => /di fanteria$/.test(String(unit.name)))).toHaveLength(17);
    // Conservazione: i carri assegnati sono quelli del profilo, il deposito è vuoto.
    expect(bagOf(units).carri_3).toBe(300);
    expect(f.service.arsenalUnits('ARMOUR').carri_3 ?? 0).toBe(0);
  });

  it('deterministico — due bootstrap identici danno gli stessi reparti', () => {
    const first = fixture({ polityId: 'DET1' }).store.snapshot().units;
    const second = fixture({ polityId: 'DET1' }).store.snapshot().units;
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it.each([
    {
      label: 'grande guerra',
      polityId: 'FIK',
      startDate: '1914-01-01',
      military: {
        activePersonnel: 40_000, reservePersonnel: 20_000, formations: 5, averageFormationSize: 8_000,
        readinessPct: 52, equipmentProfile: { fucili: 36_000, artiglieria: 40, carri_3: 20 },
      },
      regions: [{ id: 'fik-front', name: 'Frontiera', militaryPower: 10 }, { id: 'fik-rear', name: 'Interno' }],
    },
    {
      label: 'era moderna',
      polityId: 'MOR',
      startDate: '2000-01-01',
      military: {
        activePersonnel: 36_000, reservePersonnel: 20_000, formations: 3, averageFormationSize: 12_000,
        readinessPct: 61,
        equipmentProfile: { fucili: 27_000, artiglieria: 12, apc: 18, carri_3: 9 },
      },
      regions: [{ id: 'mor-front', name: 'Frontiera', militaryPower: 6 }, { id: 'mor-rear', name: 'Interno', militaryPower: 4 }],
    },
  ] as Array<{
    label: string; polityId: string; startDate: string;
    military: Record<string, unknown>;
    regions: Array<{ id: string; name: string; militaryPower?: number }>;
  }>)(
    'stessa assegnazione del giocatore per il primo seed NPC — $label',
    spec => {
      const f = fixture({ polityId: spec.polityId, startDate: spec.startDate, military: spec.military, regions: spec.regions });
      const playerUnits = f.store.snapshot().units as any[];
      const profile = f.profile;
      // Stesse fixture fittizie (due epoche), stesso profilo persistito e
      // stesso deposito della polity: il seed NPC
      // riusa `equipBootstrapForces`, quindi mezzi, nomi, collocazione e
      // prontezza devono coincidere con il bootstrap del giocatore.
      const npc = materializeNpcMilitary({
        polityId: spec.polityId,
        epoch: epochForDate(spec.startDate),
        date: spec.startDate,
        formations: profile.military.formations,
        activePersonnel: profile.military.activePersonnel,
        regions: spec.regions,
        depot: { ...profile.military.equipmentProfile },
        existing: [],
        estimatedProfile: { startDate: spec.startDate, readinessPct: profile.military.readinessPct },
      });
      expect(npc.units.map(unit => unit.equipment)).toEqual(playerUnits.map(unit => unit.equipment));
      expect(npc.units.map(unit => unit.regionId)).toEqual(playerUnits.map(unit => unit.regionId));
      expect(npc.units.map(unit => unit.name)).toEqual(playerUnits.map(unit => unit.name));
      expect(npc.units.map(unit => unit.readiness)).toEqual(playerUnits.map(unit => unit.readiness));
      expect(npc.depot).toEqual(f.service.arsenalUnits(spec.polityId));
    },
  );

  it('epoca 1914 senza mezzi pesanti: nessun tipo corazzato vuoto', () => {
    const f = fixture({
      polityId: 'SER', startDate: '1914-01-01',
      military: {
        activePersonnel: 40_000, reservePersonnel: 20_000, formations: 5, averageFormationSize: 8_000,
        readinessPct: 52, equipmentProfile: { fucili: 36_000, artiglieria: 40, carri_3: 20 },
      },
      regions: [{ id: 'ser-belgrado', name: 'Belgrado', militaryPower: 10 }, { id: 'ser-nis', name: 'Niš' }],
    });
    const units = f.store.snapshot().units;
    expect(units).toHaveLength(5);
    expect(units.every((unit: any) => !/corazzat/i.test(String(unit.name)))).toBe(true);
    expect(units.every((unit: any) => /di fanteria$/.test(String(unit.name)))).toBe(true);
    expect(units.every((unit: any) => unit.regionId !== null)).toBe(true);
    // L'artiglieria è organica d'epoca: 40 pezzi vanno a tutti i reparti.
    expect(bagOf(units).artiglieria).toBe(40);
    // I carri del profilo restano in deposito: la dottrina 1914 non prevede la
    // categoria corazzata, quindi nessuna formazione li assorbe.
    expect(bagOf(units).carri_3).toBeUndefined();
    expect(f.service.arsenalUnits('SER').carri_3).toBe(20);
    expect(units.every((unit: any) => Math.abs(unit.readiness - 0.52) < 0.005)).toBe(true);
  });

  it('profilo stimato (llm-estimate): la readinessPct del profilo ancora i reparti', () => {
    const f = fixture({ polityId: 'EST' });
    const units = f.store.snapshot().units;
    expect(units).toHaveLength(22);
    expect(units.every((unit: any) => unit.readinessAnchor === 0.36)).toBe(true);
    expect(units.every((unit: any) => unit.readinessAnchorDate === '2000-01-01')).toBe(true);
    expect(units.every((unit: any) => Math.abs(unit.readiness - 0.36) < 0.005)).toBe(true);
  });

  it('profilo deterministico (fallback): nessuna ancora, la prontezza resta quella derivata', () => {
    // Il fallback ripete gli stessi valori per ogni paese: non è una misura del
    // paese, quindi non ancora i reparti (identico al comportamento del ramo
    // prima del ruling revocato).
    const f = fixture({ polityId: 'FALL', militarySource: 'fallback-deterministico' });
    const units = f.store.snapshot().units;
    expect(units).toHaveLength(22);
    expect(units.every((unit: any) => unit.readinessAnchor === undefined)).toBe(true);
    expect(units.every((unit: any) => unit.readinessAnchorDate === undefined)).toBe(true);
    expect(units.every((unit: any) => unit.readiness === 1)).toBe(true);
  });

  it.each(['llm-estimate', 'historical+map'] as const)(
    'profilo legacy senza sezioni (source %s): la prontezza è ancora una stima del paese',
    profileSource => {
      const f = fixture({ polityId: 'LEGACY', sections: false, profileSource });
      const units = f.store.snapshot().units;
      expect(units.every((unit: any) => unit.readinessAnchor === 0.36)).toBe(true);
      expect(units.every((unit: any) => Math.abs(unit.readiness - 0.36) < 0.005)).toBe(true);
    });

  it('profilo legacy deterministico senza sezioni: nessuna ancora', () => {
    const f = fixture({ polityId: 'LEGACYDET', sections: false, profileSource: 'deterministic' });
    const units = f.store.snapshot().units;
    expect(units.every((unit: any) => unit.readinessAnchor === undefined)).toBe(true);
    expect(units.every((unit: any) => unit.readiness === 1)).toBe(true);
  });

  it('una sola provincia: tutti i reparti lì, nessun reparto senza collocazione', () => {
    const f = fixture({ polityId: 'ONE', regions: [{ id: 'one-capital', name: 'Capitale' }] });
    const units = f.store.snapshot().units;
    expect(units).toHaveLength(22);
    expect(units.every((unit: any) => unit.regionId === 'one-capital')).toBe(true);
  });

  it('tipi di manovra: il trasporto protetto rende «meccanizzata», i supporti non danno il nome', () => {
    // I supporti sono organici a ogni formazione e non la tipizzano: nessuna
    // brigata «di artiglieria», «contraerea» o «missilistica».
    const artillery = fixture({
      polityId: 'ART',
      military: { equipmentProfile: { fucili: 50_000, artiglieria: 850 } },
    }).store.snapshot().units;
    expect(artillery.every((unit: any) => / di fanteria$/.test(String(unit.name)))).toBe(true);
    expect(artillery.every((unit: any) => !/artiglieria$/.test(String(unit.name)))).toBe(true);

    const missiles = fixture({
      polityId: 'MSL',
      military: { activePersonnel: 4_000, formations: 2, equipmentProfile: { fucili: 3_000, missili_corto: 20 } },
    }).store.snapshot().units;
    expect(missiles.every((unit: any) => / di fanteria$/.test(String(unit.name)))).toBe(true);

    const airDefence = fixture({
      polityId: 'ADA',
      military: { activePersonnel: 4_000, formations: 2, equipmentProfile: { fucili: 3_000, sam_corto: 20 } },
    }).store.snapshot().units;
    expect(airDefence.every((unit: any) => / di fanteria$/.test(String(unit.name)))).toBe(true);
    expect(airDefence.every((unit: any) => !/contraerea/i.test(String(unit.name)))).toBe(true);

    // Il trasporto protetto, invece, è la manovra: 120 APC per formazione × 10
    // fanti imbarcati = 1 200 ≥ metà dei 2 000 uomini ⇒ meccanizzata.
    const mechanised = fixture({
      polityId: 'MECH',
      military: { activePersonnel: 4_000, formations: 2, equipmentProfile: { fucili: 3_000, apc: 240 } },
    }).store.snapshot().units;
    expect(mechanised.every((unit: any) => / meccanizzata$/.test(String(unit.name)))).toBe(true);
  });

  it('tipo per formazione: i carri e la fanteria imbarcata della formazione, non la media del paese', () => {
    const type = (equipment: Record<string, number>, personnel = 2_000) =>
      unitManoeuvreType({ personnel, equipment } as any);
    // 30 carri non fanno una formazione corazzata: la soglia è metà del blocco
    // corazzato di brigata (90 / 2 = 45).
    expect(type({ carri_3: 30 })).toBe('infantry');
    expect(type({ carri_3: 44 })).toBe('infantry');
    expect(type({ carri_3: 45 })).toBe('armoured');
    // L'APC imbarca 10 fanti: 120 × 10 = 1 200 ≥ 50% di 2 000 ⇒ meccanizzata;
    // 99 × 10 = 990 < 1 000 ⇒ di fanteria.
    expect(type({ apc: 120 })).toBe('mechanised');
    expect(type({ apc: 100 })).toBe('mechanised');
    expect(type({ apc: 99 })).toBe('infantry');
    // Piccola dotazione di APC: la formazione resta di fanteria, anche se il
    // paese nel suo insieme ha molti mezzi.
    expect(type({ apc: 5 })).toBe('infantry');
  });

  it('guerra fredda: l’etichetta maschile del Reggimento concorda col tipo di manovra', () => {
    // L'epoca «guerra_fredda» chiama i reparti «Reggimento» (maschile): il tipo
    // di manovra segue il genere dichiarato dall'etichetta, non una euristica
    // sulla stringa del nome.
    const infantry = fixture({
      polityId: 'SOV', startDate: '1980-01-01',
      military: { activePersonnel: 22_000, formations: 2, averageFormationSize: 11_000, equipmentProfile: { fucili: 20_000 } },
    }).store.snapshot().units;
    expect(infantry.map((unit: any) => String(unit.name))).toEqual([
      '1° Reggimento di fanteria', '2° Reggimento di fanteria',
    ]);
    const mechanised = fixture({
      polityId: 'SOVM', startDate: '1980-01-01',
      military: { activePersonnel: 4_000, formations: 2, averageFormationSize: 2_000, equipmentProfile: { fucili: 3_000, apc: 240 } },
    }).store.snapshot().units;
    expect(mechanised.every((unit: any) => /° Reggimento meccanizzato$/.test(String(unit.name)))).toBe(true);
  });

  it('riarmo di un mezzo che l’epoca non prevede: quota 0, l’ancora del paese resta', () => {
    // 1914 non ha la categoria corazzata: i carri restano in deposito e il
    // fabbisogno d'organico è `null`. La quota ricevuta è 0 (non 1): l'ancora
    // iniziale non si muove per un pezzo che la dottrina non prevede.
    const f = fixture({
      polityId: 'NOSHARE', startDate: '1914-01-01',
      military: {
        activePersonnel: 40_000, reservePersonnel: 20_000, formations: 5, averageFormationSize: 8_000,
        readinessPct: 52, equipmentProfile: { fucili: 36_000, artiglieria: 40, carri_3: 20 },
      },
      regions: [{ id: 'ser-belgrado', name: 'Belgrado', militaryPower: 10 }, { id: 'ser-nis', name: 'Niš' }],
    });
    const target = f.store.snapshot().units[0];
    expect(target.readinessAnchor).toBe(0.52);
    const result = f.service.unitAction({ action: 'reequip', unitId: target.id, equipmentId: 'carri_3', quantity: 5 });
    expect(result.applied).toBe(true);
    expect(result.unit.equipment.carri_3).toBe(5);
    expect(result.unit.readinessAnchor).toBe(0.52);
    expect(result.unit.readinessAnchorDate).toBe('1914-01-01');
    expect(f.service.arsenalUnits('NOSHARE').carri_3).toBe(15);
  });

  it('classificazione dei mezzi dai tratti di catalogo, non da un elenco di id', () => {
    // Corazzati: i carri sono manovra corazzata, l'APC è la mobilità della fanteria.
    expect(bootstrapEquipmentGroup('carri_3')).toBe('armoredMobility');
    expect(bootstrapEquipmentGroup('carri_4')).toBe('armoredMobility');
    expect(bootstrapEquipmentGroup('apc')).toBe('mobility');
    // Artiglieria (MLRS compreso) e difesa aerea.
    expect(bootstrapEquipmentGroup('artiglieria')).toBe('artillery');
    expect(bootstrapEquipmentGroup('mlrs')).toBe('artillery');
    expect(bootstrapEquipmentGroup('sam_corto')).toBe('supportWeapons');
    // I missili balistici NON sono difesa aerea: hanno un gruppo proprio.
    expect(bootstrapEquipmentGroup('missili_corto')).toBe('missiles');
    expect(bootstrapEquipmentGroup('cruise')).toBe('missiles');
    // Aria e droni; marina e armi individuali restano fuori (nessun reparto di terra).
    expect(bootstrapEquipmentGroup('caccia_4')).toBe('airSupport');
    expect(bootstrapEquipmentGroup('droni_attacco')).toBe('airSupport');
    expect(bootstrapEquipmentGroup('fregate')).toBeNull();
    expect(bootstrapEquipmentGroup('droni_navali')).toBeNull();
    expect(bootstrapEquipmentGroup('fucili')).toBeNull();
    expect(bootstrapEquipmentGroup('immaginario')).toBeNull();
  });

  it('soli APC: nessun nome «corazzata» (è la mobilità della fanteria)', () => {
    const units = fixture({
      polityId: 'APC',
      military: { activePersonnel: 4_000, formations: 2, equipmentProfile: { fucili: 3_000, apc: 40 } },
    }).store.snapshot().units;
    expect(units.every((unit: any) => !/corazzat/i.test(String(unit.name)))).toBe(true);
  });

  it('capacità d’equipaggio: i pezzi oltre gli uomini restano in deposito (conservazione)', () => {
    const f = fixture({
      polityId: 'CREW',
      military: { activePersonnel: 4_000, formations: 2, equipmentProfile: { fucili: 3_000, apc: 5_000 } },
    });
    const units = f.store.snapshot().units;
    expect(units).toHaveLength(2);
    // Un uomo per pezzo: 2.000 APC per reparto, il resto resta nel deposito.
    expect(bagOf(units).apc).toBe(4_000);
    expect(f.service.arsenalUnits('CREW').apc).toBe(1_000);
    // La capienza vale per i **mezzi** (i fucili sono uno per uomo, non un pezzo
    // servito da un equipaggio): nessun reparto ha più mezzi dei suoi uomini.
    expect(units.every((unit: any) => Object.entries(unit.equipment as Record<string, number>)
      .filter(([id]) => id !== 'fucili')
      .reduce((sum: number, [, value]) => sum + Number(value), 0) <= unit.personnel)).toBe(true);
  });

  it('la guarnigione senza oggetto mappa prende la provincia dei suoi reparti', () => {
    const f = fixture({ polityId: 'GARR' });
    f.store.snapshot();
    const garrison = f.savedArmies.find((army: any) => String(army.id) === 'GARR-garrison');
    expect(garrison).toBeTruthy();
    // Sarajevo (militaryPower 40) ospita più reparti: è la provincia dell'armata,
    // non più `null` mentre i suoi reparti stanno in province reali.
    expect(garrison.regionId).toBe('bih-sarajevo');
    expect(garrison.regionName).toBe('Sarajevo');
    expect(garrison.formations).toBe(22);
  });

  it('un reparto che ha già una provincia la tiene', () => {
    const f = fixture({
      polityId: 'HOLD',
      armies: [{ id: 'army-mostar', name: 'Armata di Mostar', regionId: 'bih-mostar', regionName: 'Mostar', formations: 4 }],
    });
    const units = f.store.snapshot().units;
    expect(units).toHaveLength(22);
    const located = units.filter((unit: any) => String(unit.armyId) === 'army-mostar');
    expect(located).toHaveLength(4);
    expect(located.every((unit: any) => unit.regionId === 'bih-mostar')).toBe(true);
    // La guarnigione (senza provincia) viene collocata nelle province reali.
    const garrison = units.filter((unit: any) => String(unit.armyId) !== 'army-mostar');
    expect(garrison.every((unit: any) => Boolean(unit.regionId))).toBe(true);
  });

  it('mondo strict: il bootstrap dal profilo non si applica (inventari authored)', () => {
    const f = fixture({ polityId: 'STRICT', strict: true });
    const units = f.store.snapshot().units;
    expect(units).toHaveLength(22);
    // Nessun mezzo pesante assegnato e nessuna ancora: resta il percorso legacy.
    expect(bagOf(units).apc).toBeUndefined();
    expect(f.service.arsenalUnits('STRICT').apc).toBe(110);
    expect(units.every((unit: any) => unit.readinessAnchor === undefined)).toBe(true);
  });

  it('stato legacy parziale: le armate della mappa sopravvivono al seed', () => {
    const f = fixture({
      polityId: 'PART',
      armies: [{ id: 'army-1', name: 'Prima armata', regionId: 'bih-sarajevo', regionName: 'Sarajevo', formations: 3 }],
    });
    // Reparti persistiti **senza** sentinella di personale: stato militare vivo,
    // seed non completato (il caso «legacy parziale»).
    const legacy = [1, 2, 3].map(index => ({
      id: `army-1-unit-${String(index).padStart(3, '0')}`,
      polityId: 'PART', armyId: 'army-1', name: `${index}ª Brigata`, personnel: 1_000,
      establishmentPersonnel: 1_000, equipment: { fucili: 700 },
      monthlyNeeds: { fuel: 0, weapons: 0, food: 0 }, readiness: 0.7, status: 'operational',
      regionId: 'bih-sarajevo', regionName: 'Sarajevo', updatedDate: '2000-01-01',
      legacyDerived: true, order: 'garrison', frontId: null,
    }));
    repos.operationalObjectRepository.upsertMany(f.gameId,
      legacy.map(unit => ({ kind: 'unit' as const, id: unit.id, data: unit })));
    const snapshot = f.store.snapshot();
    expect(snapshot.units.map((unit: any) => unit.id).sort()).toEqual(legacy.map(unit => unit.id).sort());
    // L'aggregato dell'armata non perde uomini e reparti (era ri-aggregato da zero).
    const army = f.savedArmies.find((item: any) => item.id === 'army-1');
    expect(army.personnel).toBe(3_000);
    expect(army.formations).toBe(3);
    expect(army.equipment.fucili).toBe(2_100);
  });

  it('l’ancora iniziale converge alla prontezza piena in 24 mesi e non è un tetto permanente', () => {
    const f = fixture({ polityId: 'BIH' });
    const [unit] = f.store.snapshot().units;
    expect(unit.readinessAnchor).toBe(0.36);
    expect(unit.readinessAnchorDate).toBe('2000-01-01');
    expect(unitReadiness({ unit, epoch: 'moderno', date: '2000-01-01' })).toBeCloseTo(0.36, 3);
    // Metà del percorso: 0,36 → 0,68 (lineare su 24 mesi).
    expect(unitReadiness({ unit, epoch: 'moderno', date: '2001-01-01' })).toBeCloseTo(0.68, 2);
    expect(readinessAnchorAt(unit, '2001-01-01')).toBeCloseTo(0.68, 3);
    // Dopo 24 mesi l'ancora non cappella più nulla.
    expect(readinessAnchorAt(unit, '2002-01-01')).toBeUndefined();
    expect(unitReadiness({ unit, epoch: 'moderno', date: '2002-01-01' })).toBe(1);
  });

  it('riarmo: l’ancora si sposta verso 1 in proporzione ai pezzi ricevuti', () => {
    // Reparto con 1.500 fucili su 2.000 uomini: il fabbisogno d'organico è 1.500.
    // 150 fucili ricevuti = 10% della dotazione → ancora 0,36 + 0,64 × 0,10.
    const f = fixture({ polityId: 'REEQ' });
    const unit = f.store.snapshot().units[0];
    // Reparto con 1.350 fucili su 1.500 di fabbisogno: 150 mancanti.
    repos.operationalObjectRepository.upsertMany(f.gameId, [{
      kind: 'unit', id: unit.id, data: { ...unit, equipment: { ...unit.equipment, fucili: 1_350 } },
    }]);
    f.store.invalidate();
    const target = f.store.snapshot().units[0];
    expect(target.readinessAnchor).toBe(0.36);
    const partial = f.service.unitAction({ action: 'reequip', unitId: target.id, equipmentId: 'fucili', quantity: 150 });
    expect(partial.applied).toBe(true);
    expect(partial.unit.readinessAnchor).toBeCloseTo(0.36 + 0.64 * 0.1, 4);
    expect(partial.unit.readiness).toBeGreaterThan(target.readiness);
    // La dotazione piena arriva a 1: l'ancora non è più un tetto e i campi si staccano.
    const full = f.service.unitAction({ action: 'reequip', unitId: target.id, equipmentId: 'carri_4', quantity: 5 });
    expect(full.applied).toBe(false); // deposito senza carri_4: nessun pezzo mosso
    expect(full.unit.readinessAnchor).toBeCloseTo(0.36 + 0.64 * 0.1, 4);
  });

  it('riarmo: pezzi che coprono la dotazione d’organico staccano l’ancora', () => {
    const f = fixture({
      polityId: 'REEQ2',
      military: { activePersonnel: 4_000, formations: 2, equipmentProfile: { fucili: 3_000, apc: 5_000 } },
    });
    const target = f.store.snapshot().units[0];
    const result = f.service.unitAction({ action: 'reequip', unitId: target.id, equipmentId: 'apc', quantity: 50 });
    expect(result.applied).toBe(true);
    // Blocco d'organico dell'APC (moderno): 1,5 → 2 pezzi. 50 ≥ 2 ⇒ quota 1.
    expect(result.unit.readinessAnchor).toBeUndefined();
    expect(result.unit.readinessAnchorDate).toBeUndefined();
    expect(result.unit.readiness).toBeGreaterThan(target.readiness);
    // Il deposito ha pagato i pezzi: la conservazione resta nazionale.
    expect(result.unit.equipment.apc).toBe(2_050);
    expect(f.service.arsenalUnits('REEQ2').apc).toBe(950);
  });

  it('ricostituzione: l’ancora si sposta solo per i pezzi ricevuti, non per i soli uomini', () => {
    const f = fixture({ polityId: 'RECON' });
    const damaged = f.store.snapshot().units[0];
    // Reparto sotto organico **e** sotto dotazione: 1.000 uomini, 750 fucili.
    repos.operationalObjectRepository.upsertMany(f.gameId, [{
      kind: 'unit', id: damaged.id, data: { ...damaged, personnel: 1_000, equipment: { fucili: 750 } },
    }]);
    f.store.invalidate();
    // Uomini dalla riserva e 750 fucili dal deposito (fabbisogno 1.500): la
    // quota ricevuta è metà della dotazione, quindi l'ancora si sposta a metà
    // strada (0,36 → 0,68), non si stacca.
    const rebuilt = f.service.unitAction({ action: 'reconstitute', unitId: damaged.id });
    expect(rebuilt.applied).toBe(true);
    expect(rebuilt.unit.readinessAnchor).toBeCloseTo(0.36 + 0.64 * 0.5, 4);
    expect(rebuilt.unit.personnel).toBe(2_000);
    expect(rebuilt.unit.equipment.fucili).toBe(1_500);
  });

  it('ricostituzione senza pezzi in movimento: l’ancora resta quella del paese', () => {
    const f = fixture({ polityId: 'RECON2' });
    const damaged = f.store.snapshot().units[0];
    // Organico sotto, dotazione **piena**: si muovono solo uomini.
    repos.operationalObjectRepository.upsertMany(f.gameId, [{
      kind: 'unit', id: damaged.id, data: { ...damaged, personnel: 1_500 },
    }]);
    f.store.invalidate();
    const rebuilt = f.service.unitAction({ action: 'reconstitute', unitId: damaged.id });
    expect(rebuilt.applied).toBe(true);
    expect(rebuilt.unit.personnel).toBe(2_000);
    expect(rebuilt.unit.equipment.fucili).toBe(1_500);
    expect(rebuilt.unit.readinessAnchor).toBe(0.36);
    expect(rebuilt.unit.readinessAnchorDate).toBe('2000-01-01');
  });

  it('ancora converguta: dopo 24 mesi la riga non la porta più (nessuna ancora morta)', () => {
    const f = fixture({ polityId: 'SETTLE' });
    const unit = f.store.snapshot().units[0];
    expect(unit.readinessAnchor).toBe(0.36);
    // 24 mesi dal bootstrap: `readinessAnchorAt` non ha più un valore.
    f.advance('2002-01-01');
    repos.operationalObjectRepository.upsertMany(f.gameId, [{
      kind: 'unit', id: unit.id, data: { ...unit, personnel: 1_500 },
    }]);
    f.store.invalidate();
    const after = f.service.unitAction({ action: 'reinforce', unitId: unit.id });
    expect(after.applied).toBe(true);
    expect(after.unit.readinessAnchor).toBeUndefined();
    expect(after.unit.readinessAnchorDate).toBeUndefined();
    // La prontezza non è più cappata dall'ancora: uomini e fucili sono pieni.
    expect(after.unit.readiness).toBe(1);
    const persisted = f.store.persistedUnits().find((row: any) => row.id === unit.id);
    expect(persisted.readinessAnchor).toBeUndefined();
    expect(persisted.readinessAnchorDate).toBeUndefined();
  });

  it('ancora converguta: una scrittura dello store la stacca, anche se la riga la portava', () => {
    const f = fixture({ polityId: 'SETTLE2' });
    const rows = f.store.persistedUnits().map((row: any) => ({ ...row }));
    expect(rows.every((row: any) => row.readinessAnchor === 0.36)).toBe(true);
    f.advance('2003-06-01');
    // Rewind/riscrittura di righe vecchie dopo la convergenza: lo stato segue il
    // database, ma nessuna ancora morta viene riscritta.
    f.store.saveUnits(rows);
    const after = f.store.persistedUnits();
    expect(after.some((row: any) => row.readinessAnchor !== undefined)).toBe(false);
    expect(after.some((row: any) => row.readinessAnchorDate !== undefined)).toBe(false);
    expect(after.map((row: any) => row.equipment)).toEqual(rows.map((row: any) => row.equipment));
  });

  it('rinforzo di soli uomini: l’ancora del paese resta', () => {
    const f = fixture({ polityId: 'REINF' });
    const unit = f.store.snapshot().units[0];
    repos.operationalObjectRepository.upsertMany(f.gameId, [{
      kind: 'unit', id: unit.id, data: { ...unit, personnel: 1_500 },
    }]);
    f.store.invalidate();
    const reinforced = f.service.unitAction({ action: 'reinforce', unitId: unit.id });
    expect(reinforced.applied).toBe(true);
    expect(reinforced.unit.personnel).toBe(2_000);
    expect(reinforced.unit.readinessAnchor).toBe(0.36);
    expect(reinforced.unit.readinessAnchorDate).toBe('2000-01-01');
  });

  it('attrito: colpisce deposito e reparti, i pezzi perduti sono la somma (conservazione)', () => {
    const f = fixture({ polityId: 'BIH' });
    const units = f.store.snapshot().units;
    const total = (bag: Record<string, number>) => Object.values(bag).reduce((sum, value) => sum + Number(value), 0);
    const beforeAssigned = bagOf(units);
    const beforeDepot = f.service.arsenalUnits('BIH');
    const lost = f.service.applyArsenalAttrition('BIH', 0.2);
    expect(lost).toBeGreaterThan(0);
    const afterAssigned = bagOf(f.store.persistedUnits().filter((unit: any) => unit.polityId === 'BIH'));
    const afterDepot = f.service.arsenalUnits('BIH');
    // L'attrito tocca anche i pezzi in mano ai soldati, non solo il deposito
    // (artiglieria organica, 850 pezzi su 22 brigate: 14×39 e 8×38 → 14×31 e
    // 8×30 = 674 pezzi).
    expect(afterAssigned.artiglieria).toBe(674);
    expect(afterAssigned.artiglieria).toBeLessThan(beforeAssigned.artiglieria!);
    expect(total(afterAssigned) + total(afterDepot)).toBe(total(beforeAssigned) + total(beforeDepot) - lost);
  });

  it('arsenale nazionale NPC: i pezzi di un reparto distrutto non contano più', () => {
    const f = fixture({ polityId: 'PLY2' });
    f.store.snapshot();
    f.service.saveArsenal('NPC2', { carri_3: 10 });
    const base = {
      polityId: 'NPC2', armyId: 'npc-army-2', name: '1ª Brigata', personnel: 1_000,
      equipment: { fucili: 500, carri_3: 20 }, monthlyNeeds: { fuel: 0, weapons: 0, food: 0 },
      readiness: 1, regionId: 'bih-sarajevo', regionName: 'Sarajevo',
      updatedDate: '2000-01-01', legacyDerived: true, order: 'garrison', frontId: null,
    };
    repos.operationalObjectRepository.upsertMany(f.gameId, [
      { kind: 'unit' as const, id: 'npc-2a', data: { ...base, id: 'npc-2a', status: 'operational' } },
      { kind: 'unit' as const, id: 'npc-2b', data: { ...base, id: 'npc-2b', status: 'destroyed' } },
    ]);
    f.store.invalidate();
    // Deposito 10 carri + 20 del reparto vivo; i 20 del reparto distrutto non sono
    // più arsenale della polity (come per il percorso del giocatore).
    expect(f.service.nationalUnits('NPC2')).toEqual({ carri_3: 30, fucili: 500 });
  });

  it('attrito su uno store freddo: i reparti seminati non si perdono (una sola authority)', () => {
    const f = fixture({ polityId: 'COLD' });
    f.service.saveArsenal('NPCX', { carri_3: 100 });
    // Reparto NPC persistito **prima** di qualunque lettura materializzante: lo
    // store è ancora freddo (nessun `snapshot()` precedente).
    repos.operationalObjectRepository.upsertMany(f.gameId, [{
      kind: 'unit' as const, id: 'npc-x-1', data: {
        id: 'npc-x-1', polityId: 'NPCX', armyId: 'npc-x-army', name: '1ª Brigata', personnel: 1_000,
        equipment: { fucili: 500, carri_3: 50 }, monthlyNeeds: { fuel: 0, weapons: 0, food: 0 },
        readiness: 1, status: 'operational', regionId: 'bih-sarajevo', regionName: 'Sarajevo',
        updatedDate: '2000-01-01', legacyDerived: true, order: 'garrison', frontId: null,
      },
    }]);
    // Prima lettura = attrito: il set su cui scrive deve essere quello dello
    // store (che semina il paese), non la lettura grezza di prima del seed.
    const lost = f.service.applyArsenalAttrition('NPCX', 0.2);
    expect(lost).toBe(130); // 20 carri dal deposito + 10 carri e 100 fucili dal reparto
    const persisted = f.store.persistedUnits();
    // I reparti del giocatore, seminati durante l'attrito, restano.
    const player = persisted.filter((unit: any) => String(unit.polityId) === 'COLD');
    expect(player).toHaveLength(22);
    expect(player.reduce((sum: number, unit: any) => sum + unit.personnel, 0)).toBe(44_000);
    // L'aggregato della guarnigione non è azzerato: è la somma dei reparti.
    const garrison = f.savedArmies.find((army: any) => String(army.id) === 'COLD-garrison');
    expect(garrison.formations).toBe(22);
    expect(garrison.personnel).toBe(44_000);
  });

  it('attrito: vale per tutte le polity — anche i reparti NPC tengono equipaggiamento', () => {
    const f = fixture({ polityId: 'PLY' });
    f.store.snapshot();
    f.service.saveArsenal('NPC1', { carri_3: 100 });
    repos.operationalObjectRepository.upsertMany(f.gameId, [{
      kind: 'unit', id: 'npc-1', data: {
        id: 'npc-1', polityId: 'NPC1', armyId: 'npc-army-1', name: '1ª Brigata', personnel: 1_000,
        equipment: { fucili: 500, carri_3: 50 }, monthlyNeeds: { fuel: 0, weapons: 0, food: 0 },
        readiness: 1, status: 'operational', regionId: 'bih-sarajevo', regionName: 'Sarajevo',
        updatedDate: '2000-01-01', legacyDerived: true, order: 'garrison', frontId: null,
      },
    }]);
    f.store.invalidate();
    const playerBefore = bagOf(f.store.persistedUnits().filter((unit: any) => unit.polityId === 'PLY'));
    const lost = f.service.applyArsenalAttrition('NPC1', 0.2);
    expect(lost).toBe(130); // 20 carri dal deposito + 10 carri e 100 fucili dal reparto
    const npc = f.store.persistedUnits().find((unit: any) => unit.id === 'npc-1');
    expect(npc.equipment.carri_3).toBe(40);
    expect(npc.equipment.fucili).toBe(400);
    expect(f.service.depotUnits('NPC1').carri_3).toBe(80);
    // I reparti del giocatore non sono stati toccati.
    expect(bagOf(f.store.persistedUnits().filter((unit: any) => unit.polityId === 'PLY'))).toEqual(playerBefore);
    // Arsenale nazionale NPC = deposito + assegnato (non solo il deposito).
    expect(f.service.nationalUnits('NPC1')).toEqual({ carri_3: 120, fucili: 400 });
  });
});
