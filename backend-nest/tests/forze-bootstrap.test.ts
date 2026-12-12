/**
 * P1 Forze — bootstrap credibile (Task F1)
 * =======================================
 * Il nuovo bootstrap **non-strict del giocatore** deve:
 *
 *  - dare profili di terra distinti (uomini, mezzi, prontezza) conservando i
 *    totali del profilo e la prontezza dichiarata come media ponderata;
 *  - collocare i reparti in province **proprie e plausibili** (capitale, sedi
 *    con alias italiano, popolazione), evitando la provincia sbagliata senza
 *    modificare lo scenario;
 *  - tenere gli **aerei** nel deposito esistente, senza copiarli né scartarli,
 *    e senza fittare a terra i missili strategici del catalogo;
 *  - lasciare intatti NPC, i mondi strict (i cui inventari authored possiedono
 *    già l'inizializzazione) e i salvataggi già materializzati. Un mondo
 *    `authored` in economia legacy non ha un inventario militare separato:
 *    passa dallo stesso bootstrap conservando conteggi e deposito.
 *
 * Il test usa un **SQLite temporaneo assoluto** (`OPEN_PAX_DB_PATH`) e riapre lo
 * store sullo stesso gioco: la persistenza è verificata sulle righe vere, non
 * su una cache in memoria.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { epochForDate, militaryManpower } from '../src/core/simulation/MilitaryDoctrine';
import {
  aggregateArmyFromUnits,
  materializeNpcMilitary,
  type MilitaryUnitState,
  type SeedRegion,
} from '../src/core/simulation/OperationalState';
import {
  bootstrapPlayerForces,
  isAirClassEquipment,
  isStrategicMissileEquipment,
  rankBootstrapRegions,
} from '../src/core/simulation/PlayerForcesBootstrap';

const TEST_DB = path.join(os.tmpdir(), `forze-bootstrap-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

const profiles = vi.hoisted(() => new Map<string, any>());
vi.mock('../src/repositories/country-initial-profile.repository', () => ({
  countryInitialProfiles: {
    get: (gameId: string, polityId: string) => profiles.get(`${gameId}:${polityId}`) ?? null,
    list: () => [],
  },
}));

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

/** Profilo Italia 2000-like: 10 formazioni, 230.000 attivi, mezzi e aerei. */
const ITALY_MILITARY = {
  activePersonnel: 230_000,
  reservePersonnel: 120_000,
  formations: 10,
  averageFormationSize: 23_000,
  readinessPct: 60,
  defenceBurdenPct: 1.09,
  trainingPct: 58,
  qualityPct: 57,
  logisticsPct: 52,
  equipmentProfile: {
    fucili: 172_500,
    apc: 800,
    carri_3: 200,
    artiglieria: 60,
    mlrs: 6,
    sam_corto: 10,
    // Aria: deve restare in deposito, non entrare nelle brigate di terra.
    caccia_3: 22,
    aew: 2,
    trasporto: 4,
    elicotteri: 6,
    // Missili strategici: il catalogo li distingue dall'artiglieria organica.
    missili_corto: 8,
    missili_medio: 2,
    cruise: 4,
  },
};

/**
 * Province italiane con i dati che il seed dichiara: capitale, popolazione e
 * nomi che gli alias di presentazione conoscono. `Acri` è il caso sbagliato
 * del report: sta nel paese ma non è una sede plausibile per dieci brigate.
 */
const ITALY_REGIONS: SeedRegion[] = [
  { id: 'ita-roma', name: 'Roma', population: 2_800_000, isCapital: true, militaryPower: 40 },
  { id: 'ita-milano', name: 'Milan', population: 1_300_000, militaryPower: 20 },
  { id: 'ita-napoli', name: 'Naples', population: 1_000_000, militaryPower: 15 },
  { id: 'ita-torino', name: 'Turin', population: 900_000, militaryPower: 18 },
  { id: 'ita-palermo', name: 'Palermo', population: 700_000, militaryPower: 8 },
  { id: 'ita-genova', name: 'Geona', population: 600_000, militaryPower: 12 },
  { id: 'ita-bologna', name: 'Bologna', population: 400_000, militaryPower: 9 },
  { id: 'ita-firenze', name: 'Florence', population: 380_000, militaryPower: 7 },
  { id: 'ita-venezia', name: 'Venice', population: 270_000, militaryPower: 6 },
  { id: 'ita-udine', name: 'Udin', population: 100_000, militaryPower: 5 },
  { id: 'ita-acri', name: 'Acri', population: 5_000, militaryPower: 4 },
].map(region => ({ ...region, country: 'ITA' }));

/**
 * Province **straniere** con gli stessi nomi di città italiane: il paese è un
 * codice del seed, non il nome. Una Roma francese non riceve l'alias italiano.
 */
const FOREIGN_REGIONS: SeedRegion[] = [
  { id: 'fra-rome', name: 'Rome', country: 'FRA', population: 2_800_000, isCapital: true, militaryPower: 40 },
  { id: 'usa-florence', name: 'Florence', country: 'USA', population: 380_000, militaryPower: 7 },
];

const unit = (index: number, personnel: number): MilitaryUnitState => ({
  id: `ITA-army-unit-${String(index).padStart(3, '0')}`,
  polityId: 'ITA',
  armyId: 'ITA-army',
  name: `${index}ª Brigata`,
  personnel,
  establishmentPersonnel: personnel,
  equipment: {},
  monthlyNeeds: { fuel: 0, food: 0, weapons: 0 },
  readiness: 0,
  status: 'operational',
  regionId: null,
  regionName: null,
  updatedDate: '2000-01-01',
  legacyDerived: true,
  order: 'defend',
  frontId: null,
});

const unitsOf = (count = 10, total = 230_000) => {
  const per = Math.floor(total / count);
  const values = Array.from({ length: count }, (_, index) => per);
  values[count - 1] += total - per * count;
  return values.map((men, index) => unit(index + 1, men));
};

const bagOf = (units: readonly MilitaryUnitState[]): Record<string, number> => {
  const bag: Record<string, number> = {};
  for (const item of units) for (const [id, quantity] of Object.entries(item.equipment || {})) {
    bag[id] = (bag[id] ?? 0) + Number(quantity);
  }
  return bag;
};

const weightedReadiness = (units: readonly MilitaryUnitState[]): number => {
  const men = units.reduce((sum, item) => sum + item.personnel, 0);
  if (men <= 0) return 0;
  return units.reduce((sum, item) => sum + item.readiness * item.personnel, 0) / men;
};

describe('Forze F1 — profili di terra distinti e totali conservati', () => {
  it('uomini, mezzi e prontezza sono distinti; i totali e la media ponderata tornano', () => {
    const depot = { ...ITALY_MILITARY.equipmentProfile };
    const result = bootstrapPlayerForces({
      units: unitsOf(),
      epoch: 'moderno',
      depot,
      regions: ITALY_REGIONS,
      readinessTarget: 0.6,
      date: '2000-01-01',
      scope: 'player',
    });
    expect(result.units).toHaveLength(10);
    // Uomini: totale esatto del profilo, profili non tutti uguali.
    expect(result.units.reduce((sum, item) => sum + item.personnel, 0)).toBe(230_000);
    expect(new Set(result.units.map(item => item.personnel)).size).toBeGreaterThan(1);
    // Organico autorizzato: stesso totale, distribuzione diversa (staffing vario).
    expect(result.units.reduce((sum, item) => sum + (item.establishmentPersonnel ?? 0), 0)).toBe(230_000);
    expect(new Set(result.units.map(item => (item.personnel / (item.establishmentPersonnel || 1)).toFixed(3))).size)
      .toBeGreaterThan(1);
    // Mezzi di terra: profili diversi, conservazione per ogni voce.
    expect(new Set(result.units.map(item => JSON.stringify(item.equipment))).size).toBeGreaterThan(1);
    const assigned = bagOf(result.units);
    for (const [id, quantity] of Object.entries(ITALY_MILITARY.equipmentProfile)) {
      expect((assigned[id] ?? 0) + (result.depot[id] ?? 0)).toBe(quantity);
    }
    // Prontezza: profili diversi, media ponderata sul target dichiarato.
    expect(new Set(result.units.map(item => item.readiness.toFixed(3))).size).toBeGreaterThan(1);
    expect(weightedReadiness(result.units)).toBeCloseTo(0.6, 3);
    // Ogni reparto è in una provincia propria, con una sede plausibile.
    const regionIds = new Set(ITALY_REGIONS.map(region => region.id));
    expect(result.units.every(item => regionIds.has(String(item.regionId)))).toBe(true);
    expect(result.units.some(item => item.regionId === 'ita-roma')).toBe(true);
    expect(result.units.some(item => item.regionId === 'ita-torino')).toBe(true);
    expect(result.units.some(item => item.regionId === 'ita-firenze')).toBe(true);
    expect(result.units.some(item => item.regionId === 'ita-udine')).toBe(true);
    expect(result.units.some(item => item.regionId === 'ita-acri')).toBe(false);
  });

  it('ricalcola lo stato sulla dichiarazione dell’armata, non sulla fotografia senza fucili', () => {
    const units = unitsOf().map(item => ({ ...item, status: 'forming' as const }));
    const declaredStatusById = Object.fromEntries(units.map(item => [item.id, 'operational' as const]));
    const result = bootstrapPlayerForces({
      units,
      epoch: 'moderno',
      depot: { ...ITALY_MILITARY.equipmentProfile },
      regions: ITALY_REGIONS,
      readinessTarget: 0.6,
      declaredStatusById,
      date: '2000-01-01',
      scope: 'player',
    });
    // I fucili sono arrivati: il reparto non resta «in formazione» per la
    // fotografia scattata prima dell'assegnazione.
    expect(result.units.every(item => item.status === 'operational')).toBe(true);
    expect(weightedReadiness(result.units)).toBeCloseTo(0.6, 3);

    const declaredForming = bootstrapPlayerForces({
      units,
      epoch: 'moderno',
      depot: { ...ITALY_MILITARY.equipmentProfile },
      regions: ITALY_REGIONS,
      readinessTarget: 0.6,
      declaredStatusById: Object.fromEntries(units.map(item => [item.id, 'forming' as const])),
      date: '2000-01-01',
      scope: 'player',
    });
    // Un'armata dichiarata in formazione resta in formazione: non la si inventa operativa.
    expect(declaredForming.units.every(item => item.status === 'forming')).toBe(true);
  });

  it('aerei nel deposito, missili strategici non fittati a terra, nessun pezzo copiato o scartato', () => {
    const depot = { ...ITALY_MILITARY.equipmentProfile };
    const result = bootstrapPlayerForces({
      units: unitsOf(),
      epoch: 'moderno',
      depot,
      regions: ITALY_REGIONS,
      readinessTarget: 0.6,
      date: '2000-01-01',
      scope: 'player',
    });
    const assigned = bagOf(result.units);
    for (const id of ['caccia_3', 'aew', 'trasporto', 'elicotteri']) {
      expect(isAirClassEquipment(id)).toBe(true);
      expect(assigned[id] ?? 0).toBe(0);
      expect(result.depot[id]).toBe(ITALY_MILITARY.equipmentProfile[id as keyof typeof ITALY_MILITARY.equipmentProfile]);
    }
    for (const id of ['missili_corto', 'missili_medio', 'cruise']) {
      expect(isStrategicMissileEquipment(id)).toBe(true);
      expect(assigned[id] ?? 0).toBe(0);
      expect(result.depot[id]).toBe(ITALY_MILITARY.equipmentProfile[id as keyof typeof ITALY_MILITARY.equipmentProfile]);
    }
    // L'artiglieria (MLRS compreso) resta dotazione organica: non è un missile strategico.
    expect(assigned.mlrs).toBeGreaterThan(0);
    expect(assigned.artiglieria).toBeGreaterThan(0);
  });

  it('scenario senza capacità aerea: nessun errore e nessuna scheda inventata', () => {
    const result = bootstrapPlayerForces({
      units: unitsOf(4, 8_000),
      epoch: 'moderno',
      depot: { fucili: 6_000, apc: 24, artiglieria: 4 },
      regions: ITALY_REGIONS.slice(0, 4),
      readinessTarget: 0.55,
      date: '2000-01-01',
      scope: 'player',
    });
    expect(result.units).toHaveLength(4);
    expect(bagOf(result.units).caccia_3 ?? 0).toBe(0);
    expect(result.units.every(item => Boolean(item.regionId))).toBe(true);
  });

  it('deterministico: due chiamate producono gli stessi reparti e lo stesso deposito', () => {
    const input = {
      units: unitsOf(),
      epoch: 'moderno' as const,
      depot: { ...ITALY_MILITARY.equipmentProfile },
      regions: ITALY_REGIONS,
      readinessTarget: 0.6,
      date: '2000-01-01',
      scope: 'player' as const,
    };
    const first = bootstrapPlayerForces(input);
    const second = bootstrapPlayerForces(input);
    expect(JSON.stringify(second.units)).toBe(JSON.stringify(first.units));
    expect(second.depot).toEqual(first.depot);
  });
});

describe('Forze F1 — priorità delle sedi dal seed verificato', () => {
  it('capitale, alias italiano conosciuto, popolazione: Acri resta fuori dalle prime dieci', () => {
    const ranked = rankBootstrapRegions(ITALY_REGIONS);
    expect(ranked[0].id).toBe('ita-roma');
    const topTen = ranked.slice(0, 10).map(region => region.id);
    expect(topTen).toContain('ita-torino');
    expect(topTen).toContain('ita-genova');
    expect(topTen).toContain('ita-firenze');
    expect(topTen).toContain('ita-udine');
    expect(topTen).not.toContain('ita-acri');
    // La popolazione resta il criterio dopo capitale e alias.
    expect(ranked.findIndex(region => region.id === 'ita-milano'))
      .toBeLessThan(ranked.findIndex(region => region.id === 'ita-palermo'));
  });

  it('il paese è un codice/ISO: una Rome straniera non riceve alias italiani', () => {
    // Stessa popolazione della Rome italiana: senza il codice paese, l'alias
    // globale la farebbe salire come se fosse italiana. Con `country: 'FRA'`
    // resta neutra e l'Italia vince il pareggio per alias.
    const mixed = [...FOREIGN_REGIONS, ...ITALY_REGIONS];
    const ranked = rankBootstrapRegions(mixed, 'ITA');
    expect(ranked.findIndex(region => region.id === 'ita-roma'))
      .toBeLessThan(ranked.findIndex(region => region.id === 'fra-rome'));
    expect(ranked.findIndex(region => region.id === 'ita-firenze'))
      .toBeLessThan(ranked.findIndex(region => region.id === 'usa-florence'));
    // Paese neutro: nessun alias straniero viene applicato.
    const neutral = rankBootstrapRegions([...FOREIGN_REGIONS, ...ITALY_REGIONS], 'FRA');
    expect(neutral.findIndex(region => region.id === 'fra-rome'))
      .toBeLessThan(neutral.findIndex(region => region.id === 'ita-roma'));
  });

  it('la popolazione precede l’alias; l’alias decide solo il pareggio di fatti mancanti', () => {
    const regions: SeedRegion[] = [
      { id: 'ita-piccola', name: 'Roma', country: 'ITA', population: 10_000 },
      { id: 'ita-grande', name: 'Acri', country: 'ITA', population: 900_000 },
      { id: 'ita-pari-a', name: 'Borgo', country: 'ITA', population: 0 },
      // Nome **italiano** canonico: il pareggio è deciso dall'alias anche nella
      // forma che non è una chiave inglese (`Torino`, non `Turin`).
      { id: 'ita-pari-b', name: 'Torino', country: 'ITA', population: 0 },
      { id: 'ita-capitale-mancante', name: 'Sconosciuta', country: 'ITA', isCapital: true },
    ];
    const ranked = rankBootstrapRegions(regions, 'ITA');
    expect(ranked[0].id).toBe('ita-capitale-mancante');
    expect(ranked.findIndex(region => region.id === 'ita-grande'))
      .toBeLessThan(ranked.findIndex(region => region.id === 'ita-piccola'));
    expect(ranked.findIndex(region => region.id === 'ita-pari-b'))
      .toBeLessThan(ranked.findIndex(region => region.id === 'ita-pari-a'));
  });
});

describe('Forze F1 — armate mappate e guarnigione sintetica', () => {
  it('conserva la provincia canonica e distribuisce solo i reparti senza sede', () => {
    const mapped = unitsOf(2, 20_000).map((item, index) => ({
      ...item,
      id: `mapped-${index}`,
      armyId: 'mapped-army',
      regionId: 'ita-firenze',
      regionName: 'Florence',
    }));
    const foreign = unitsOf(1, 5_000).map(item => ({
      ...item,
      id: 'foreign-unit',
      armyId: 'mapped-army',
      // Provincia mappata ma **fuori** dalle province proprie verificate.
      regionId: 'fra-rome',
      regionName: 'Rome',
    }));
    const synthetic = unitsOf(4, 40_000).map((item, index) => ({
      ...item,
      id: `synthetic-${index}`,
      armyId: 'garrison',
      regionId: null,
      regionName: null,
    }));
    const result = bootstrapPlayerForces({
      units: [...mapped, ...foreign, ...synthetic],
      epoch: 'moderno',
      depot: { ...ITALY_MILITARY.equipmentProfile },
      regions: ITALY_REGIONS,
      countryId: 'ITA',
      date: '2000-01-01',
      scope: 'player',
    });
    const byId = new Map(result.units.map(item => [item.id, item]));
    // L'armata mappata non viene spostata: i suoi reparti restano dove sono
    // disegnati sulla mappa.
    expect(byId.get('mapped-0')?.regionId).toBe('ita-firenze');
    expect(byId.get('mapped-1')?.regionId).toBe('ita-firenze');
    // Una sede mappata che non è una provincia controllata non è una garanzia.
    expect(byId.get('foreign-unit')?.regionId).not.toBe('fra-rome');
    expect(ITALY_REGIONS.some(region => region.id === byId.get('foreign-unit')?.regionId)).toBe(true);
    // La guarnigione sintetica (senza sede) riceve province proprie e verificate.
    for (const item of synthetic) {
      const unit = byId.get(item.id)!;
      expect(ITALY_REGIONS.some(region => region.id === unit.regionId)).toBe(true);
    }
  });

  it('l’aggregato dell’armata sintetica segue la maggioranza verificata dei figli', () => {
    const synthetic = unitsOf(4, 40_000).map((item, index) => ({
      ...item,
      id: `majority-${index}`,
      armyId: 'garrison',
    }));
    const result = bootstrapPlayerForces({
      units: synthetic,
      epoch: 'moderno',
      depot: { ...ITALY_MILITARY.equipmentProfile },
      regions: ITALY_REGIONS,
      countryId: 'ITA',
      date: '2000-01-01',
      scope: 'player',
    });
    const counts = new Map<string, number>();
    for (const item of result.units) counts.set(String(item.regionId), (counts.get(String(item.regionId)) ?? 0) + 1);
    const expected = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
    const aggregate = aggregateArmyFromUnits({
      id: 'garrison', name: 'Reparti di guarnigione', regionId: null, regionName: null,
      formations: 4, personnel: 40_000, equipment: {}, monthlyNeeds: { fuel: 0, weapons: 0, food: 0 },
      status: 'operational', objectId: null, createdDate: '2000-01-01', legacyDerived: true,
    }, result.units);
    expect(aggregate.regionId).toBe(expected);
    expect(aggregate.regionName).toBe(result.units.find(item => item.regionId === expected)?.regionName);
  });
});

describe('Forze F1 — guardie d’epoca e fabbisogni proporzionali', () => {
  it('un’epoca che non dichiara il gruppo lo lascia in deposito', () => {
    const result = bootstrapPlayerForces({
      units: unitsOf(2, 4_000),
      epoch: 'pre_industriale',
      depot: { fucili: 10_000, artiglieria: 8, sam_corto: 4, caccia_3: 2 },
      regions: ITALY_REGIONS,
      countryId: 'ITA',
      date: '1800-01-01',
      scope: 'player',
    });
    const assigned = bagOf(result.units);
    // L'artiglieria è un gruppo organico solo se l'epoca lo dichiara.
    expect(assigned.artiglieria ?? 0).toBe(0);
    expect(result.depot.artiglieria).toBe(8);
    expect(assigned.sam_corto ?? 0).toBe(0);
    expect(result.depot.sam_corto).toBe(4);
    expect(assigned.caccia_3 ?? 0).toBe(0);
    expect(result.depot.caccia_3).toBe(2);
    expect(assigned.fucili).toBeGreaterThan(0);
  });

  it('i fabbisogni mensili seguono gli uomini e conservano il totale', () => {
    const input = unitsOf(4, 4_000).map((item, index) => ({
      ...item,
      monthlyNeeds: { fuel: 1.25 * (index + 1), weapons: 2.5 + index, food: 0.125 * (index + 1) },
    }));
    const totals = {
      fuel: Math.round(input.reduce((sum, item) => sum + item.monthlyNeeds.fuel, 0) * 1000) / 1000,
      weapons: Math.round(input.reduce((sum, item) => sum + item.monthlyNeeds.weapons, 0) * 1000) / 1000,
      food: Math.round(input.reduce((sum, item) => sum + item.monthlyNeeds.food, 0) * 1000) / 1000,
    };
    const result = bootstrapPlayerForces({
      units: input,
      epoch: 'moderno',
      depot: { fucili: 10_000 },
      regions: ITALY_REGIONS,
      countryId: 'ITA',
      date: '2000-01-01',
      scope: 'player',
    });
    const menTotal = result.units.reduce((sum, item) => sum + item.personnel, 0);
    for (const key of ['fuel', 'weapons', 'food'] as const) {
      const sum = Math.round(result.units.reduce((total, item) => total + item.monthlyNeeds[key], 0) * 1000) / 1000;
      expect(sum).toBe(totals[key]);
      for (const item of result.units) {
        const expected = Math.round(totals[key] * item.personnel / menTotal * 1000) / 1000;
        // Il riparto conserva il totale **esatto** e resta alla precisione
        // pubblicata dal motore (nessuna quota spostata di una milliunità).
        expect(item.monthlyNeeds[key]).toBeCloseTo(expected, 3);
      }
    }
  });
});

/** Fixture del bootstrap reale: store + servizio con deposito condiviso. */
function fixture(input: {
  gameId?: string;
  scope?: 'player' | 'legacy' | null;
  strict?: boolean;
  depot?: Record<string, number>;
  /** Province possedute: il default è l'Italia con capitale e alias. */
  regions?: SeedRegion[];
  /** Provincia con i fatti di seed (paese/ISO, capitale) per il solo bootstrap. */
  bootstrapRegions?: SeedRegion[];
  /** Armate mappate sulla mappa (con provincia canonica). */
  armies?: any[];
  /** Reparti dichiarati dal conto nazionale (default: profilo). */
  formations?: number;
  /** Simula un caricamento dello stato delle forze che **fallisce**. */
  operationalThrows?: boolean;
}) {
  const gameId = input.gameId ?? `forze-bootstrap-${++sequence}`;
  const polityId = 'ITA';
  const startDate = '2000-01-01';
  const formations = input.formations ?? ITALY_MILITARY.formations;
  const profile = {
    startDate,
    military: { ...ITALY_MILITARY, formations },
    provenance: {
      source: 'llm-estimate', generatedAt: `${startDate}T00:00:00.000Z`, confidence: 'low', notes: [],
      sections: {
        economy: { source: 'llm-estimate', fallbackFields: [], repairedFields: [] },
        'national-state': { source: 'llm-estimate', fallbackFields: [], repairedFields: [] },
        'military-resources': { source: 'llm-estimate', fallbackFields: [], repairedFields: [] },
      },
    },
  };
  profiles.set(`${gameId}:${polityId}`, profile);
  const account = {
    population: 59_000_000, forces: formations, mobilized: 0,
    factories: 2, ports: 0, universities: 1,
  };
  const ownedRegions = input.regions ?? ITALY_REGIONS;
  const stock = { money: 100, food: 100, clothing: 100, weapons: 100, fuel: 100, research: 0, technologies: [] };
  let depot = { ...(input.depot ?? ITALY_MILITARY.equipmentProfile) };
  const savedArmies: any[] = [];
  let store: any;
  const context = {
    gameId, currentTurn: () => 0, currentDate: () => startDate, worldStartDate: () => startDate,
    playerPolityId: () => polityId, isStrictGame: () => Boolean(input.strict),
    accounts: () => ({ [polityId]: account }), initialAccounts: () => ({ [polityId]: account }),
    resourceStock: () => stock, saveResourceStock: () => {}, adoptResourceStock: () => {}, invalidateResourceStock: () => {},
    operationalObjects: () => {
      if (input.operationalThrows) throw new Error('db non disponibile');
      return store;
    },
  };
  const service = new MilitaryService(context);
  const inputs = {
    gameId, playerPolityId: context.playerPolityId, currentDate: context.currentDate,
    epoch: () => epochForDate(startDate),
    depotUnits: () => depot,
    saveDepotUnits: (units: Record<string, number>) => { depot = { ...units }; },
    factories: () => 2, ports: () => 0, universities: () => 1,
    regions: () => ownedRegions,
    ...(input.bootstrapRegions ? { bootstrapRegions: () => input.bootstrapRegions! } : {}),
    isStrictGame: () => Boolean(input.strict),
    armyObjects: () => input.armies ?? [],
    totalFormations: () => account.forces,
    manpower: () => militaryManpower({
      population: account.population, formations: account.forces, mobilizedFormations: 0, epoch: 'moderno',
    }),
    endowment: () => ({}), projects: () => [], stock: () => stock,
    saveArmies: (armies: any[]) => { savedArmies.splice(0, savedArmies.length, ...armies); },
    ...(input.scope === null ? {} : { playerBootstrapScope: () => input.scope ?? 'legacy' }),
  };
  store = new OperationalStateStore(inputs);
  return {
    gameId, polityId, profile, service, store, savedArmies,
    depot: () => depot,
    reload: () => {
      const nextContext = { ...context, operationalObjects: () => nextStore };
      const nextService = new MilitaryService(nextContext);
      const nextStore = new OperationalStateStore({
        ...inputs,
        depotUnits: () => depot,
        saveDepotUnits: (units: Record<string, number>) => { depot = { ...units }; },
      });
      return { service: nextService, store: nextStore };
    },
  };
}

describe('Forze F1 — capitale verificata dal seed', () => {
  it('regionFacts marca la capitale della mappa, non un nome qualsiasi', () => {
    const worldId = `capitals-${++sequence}`;
    const region = (code: string, name: string, population: number) => ({
      id: `${worldId}-${code}`, name, owner: 'ITA', flag: 'ITA',
      population, gdp: 10, militaryPower: 10, borders: [], objects: [], color: '#000',
    });
    // Rome è `is_capital: true` nella mappa Pax; Acri no. La lettura è pura:
    // non deve riscrivere le regioni né dedurre la capitale dal nome.
    repos.worldRepository.createWithRegions(
      { id: worldId, name: 'Capitali', startDate: '2000-01-01', templateId: 'millennium_dawn' },
      [region('pax-736', 'Rome', 2_800_000), region('pax-1444', 'Acri', 5_000)],
    );
    const facts = repos.worldRepository.regionFacts(worldId);
    expect(facts.find(fact => fact.id.endsWith('pax-736'))?.isCapital).toBe(true);
    expect(facts.find(fact => fact.id.endsWith('pax-1444'))?.isCapital).toBe(false);
  });
});

describe('Forze F1 — bootstrap reale persistito su SQLite temporaneo', () => {
  it('scrive i profili nuovi, li conserva al reload e non riscrive lo stato già materializzato', () => {
    const f = fixture({ scope: 'player' });
    const first = f.store.snapshot();
    const rows = repos.operationalObjectRepository.list(f.gameId, 'unit');
    expect(rows).toHaveLength(10);
    expect(first.units).toHaveLength(10);
    // Gli aerei restano nel deposito condiviso, non sulle righe dei reparti.
    const assigned = bagOf(first.units);
    for (const id of ['caccia_3', 'aew', 'trasporto', 'elicotteri']) {
      expect(assigned[id] ?? 0).toBe(0);
      expect(f.depot()[id]).toBe(ITALY_MILITARY.equipmentProfile[id as keyof typeof ITALY_MILITARY.equipmentProfile]);
    }
    // La riga persistita è il profilo nuovo, non una copia uniforme.
    const persisted = rows.map((row: any) => row.data).sort((a: any, b: any) => String(a.id).localeCompare(String(b.id)));
    expect(new Set(persisted.map((item: any) => item.personnel)).size).toBeGreaterThan(1);
    expect(new Set(persisted.map((item: any) => item.readiness.toFixed(3))).size).toBeGreaterThan(1);
    const before = JSON.stringify(persisted);

    // Riapertura sullo stesso SQLite: i reparti sono già materializzati.
    const beforeDepot = { ...f.depot() };
    const reloaded = f.reload();
    const second = reloaded.store.snapshot();
    // Il marcatore del nuovo bootstrap vive nello stato persistito: dopo il
    // reload la guardia su aria/missili resta attiva.
    expect(reloaded.store.usesPlayerForcesBootstrap()).toBe(true);
    const rowsAfter = repos.operationalObjectRepository.list(f.gameId, 'unit');
    expect(rowsAfter).toHaveLength(10);
    const after = JSON.stringify(rowsAfter.map((row: any) => row.data).sort((a: any, b: any) => String(a.id).localeCompare(String(b.id))));
    expect(after).toBe(before);
    expect(JSON.stringify([...second.units].sort((a, b) => String(a.id).localeCompare(String(b.id)))))
      .toBe(JSON.stringify([...first.units].sort((a, b) => String(a.id).localeCompare(String(b.id)))));
    // Nessun secondo bootstrap: il deposito è rimasto com'era.
    expect(f.depot()).toEqual(beforeDepot);
  });

  it('armata mappata: la provincia canonica resta e la guarnigione si allinea alla maggioranza', () => {
    const f = fixture({
      scope: 'player',
      armies: [{
        id: 'ITA-army', name: '1ª Armata', regionId: 'ita-firenze', regionName: 'Florence',
        formations: 2, objectId: 'army-firenze',
      }],
    });
    const snapshot = f.store.snapshot();
    const mapped = snapshot.units.filter((unit: any) => String(unit.armyId) === 'army-firenze');
    expect(mapped).toHaveLength(2);
    // I figli dell'armata mappata restano nella **sua** provincia canonica.
    expect(mapped.every((unit: any) => unit.regionId === 'ita-firenze')).toBe(true);
    const mappedArmy = snapshot.armies.find((army: any) => String(army.objectId) === 'army-firenze');
    expect(mappedArmy?.regionId).toBe('ita-firenze');
    expect(mappedArmy?.regionName).toBe('Florence');
    // La guarnigione sintetica (senza sede mappata) è distribuita e il suo
    // aggregato segue la maggioranza verificata dei figli.
    const garrison = snapshot.armies.find((army: any) => !army.objectId);
    expect(garrison).toBeTruthy();
    const garrisonUnits = snapshot.units.filter((unit: any) => String(unit.armyId) === String(garrison.id));
    expect(garrisonUnits.length).toBeGreaterThan(0);
    expect(garrisonUnits.every((unit: any) => ITALY_REGIONS.some(region => region.id === unit.regionId))).toBe(true);
    const counts = new Map<string, number>();
    for (const unit of garrisonUnits) counts.set(String(unit.regionId), (counts.get(String(unit.regionId)) ?? 0) + 1);
    const majority = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
    expect(garrison.regionId).toBe(majority);
  });

  it('la nuova partita non consuma il deposito aereo, missilistico e navale nella creazione di terra', () => {
    const f = fixture({ scope: 'player' });
    f.store.snapshot();
    // L'arsenale del servizio legge la riga autorevole, non il deposito locale.
    // Il naviglio e i droni presenti **dopo** il seed restano nel deposito.
    const arsenal = { ...f.depot(), pattugliatori: 7, droni_ricognizione: 5 };
    repos.arsenalRepository.upsert(f.gameId, 'ITA', arsenal, 0, '2000-01-01');
    const preview = f.service.formationPreview({ formations: 1 });
    const ids = preview.plan.items.map((item: any) => item.equipmentId);
    for (const id of ['caccia_3', 'missili_corto', 'droni_ricognizione', 'pattugliatori']) {
      expect(ids).not.toContain(id);
    }
    expect(ids).toContain('fucili');
    expect(f.store.usesPlayerForcesBootstrap()).toBe(true);

    // Il vecchio percorso (legacy, scope assente) conserva la dottrina di sempre.
    const legacy = fixture({ scope: null });
    legacy.store.snapshot();
    const legacyArsenal = { ...legacy.depot(), pattugliatori: 7, droni_ricognizione: 5 };
    repos.arsenalRepository.upsert(legacy.gameId, 'ITA', legacyArsenal, 0, '2000-01-01');
    expect(legacy.store.usesPlayerForcesBootstrap()).toBe(false);
    const legacyIds = legacy.service.formationPreview({ formations: 1 }).plan.items.map((item: any) => item.equipmentId);
    for (const id of ['caccia_3', 'droni_ricognizione', 'pattugliatori']) {
      expect(legacyIds).toContain(id);
    }
  });

  it('senza lo scope esplicito resta il vecchio bootstrap: reparti uniformi e aerei a terra', () => {
    const f = fixture({ scope: null });
    const snapshot = f.store.snapshot();
    expect(snapshot.units).toHaveLength(10);
    expect(new Set(snapshot.units.map(unit => unit.personnel)).size).toBe(1);
    const assigned = bagOf(snapshot.units);
    // Vecchio percorso: l'aviazione del profilo è distribuita ai reparti.
    expect(assigned.caccia_3 ?? 0).toBeGreaterThan(0);
  });

  it('strict resta sul vecchio percorso anche se lo scope è dichiarato player', () => {
    const f = fixture({ scope: 'player', strict: true });
    const snapshot = f.store.snapshot();
    expect(snapshot.units).toHaveLength(10);
    expect(new Set(snapshot.units.map(unit => unit.personnel)).size).toBe(1);
    expect(bagOf(snapshot.units).caccia_3 ?? 0).toBe(0);
    // Nessun marcatore del nuovo bootstrap: il servizio non applica la sua guardia.
    expect(f.store.usesPlayerForcesBootstrap()).toBe(false);
  });

  it('NPC invariato: il seed NPC continua a usare il vecchio equipaggiamento', () => {
    const npc = materializeNpcMilitary({
      polityId: 'NPC',
      epoch: 'moderno',
      date: '2000-01-01',
      formations: 2,
      activePersonnel: 4_000,
      regions: [{ id: 'npc-roma', name: 'Roma', militaryPower: 10 }],
      depot: { fucili: 3_000, caccia_3: 4, missili_corto: 2 },
      existing: [],
      estimatedProfile: { startDate: '2000-01-01', readinessPct: 60 },
    });
    const assigned = bagOf(npc.units);
    // Il NPC non è toccato dal nuovo bootstrap del giocatore.
    expect(assigned.caccia_3).toBe(4);
    expect(assigned.missili_corto).toBe(2);
  });

  it('uno stato militare già materializzato resta l’inventario autorevole: nessun ri-bootstrap', () => {
    // La protezione vera per gli inventari authored è il fatto già contato:
    // righe di personale/reparti esistono, quindi `ensureSeeded` non riscrive.
    // Non serve indovinare la provenienza dal nome del preset.
    const f = fixture({ scope: 'player' });
    repos.operationalObjectRepository.upsert(f.gameId, 'personnel', 'ITA', {
      activePersonnel: 1_234,
      reservePersonnel: 0,
      mobilizedPersonnel: 0,
      trainedReserve: 0,
      shipCrew: 0,
      updatedDate: '2000-01-01',
      unitRegistryPolities: ['ITA'],
    });
    repos.operationalObjectRepository.upsert(f.gameId, 'unit', 'authored-unit', {
      ...unit(1, 5_000),
      id: 'authored-unit',
      armyId: 'authored-army',
    });
    const reopened = f.reload();
    const snapshot = reopened.store.snapshot();
    // Nessun marcatore inventato e nessuna distribuzione del profilo: gli
    // uomini e il reparto restano quelli scritti.
    expect(reopened.store.usesPlayerForcesBootstrap()).toBe(false);
    expect(snapshot.personnel.activePersonnel).toBe(1_234);
    expect(snapshot.units.find((item: any) => item.id === 'authored-unit')?.personnel).toBe(5_000);
  });

  it('se lo stato delle forze non si carica il piano di terra non ripiega sul legacy', () => {
    const f = fixture({ scope: 'player', operationalThrows: true });
    // Un caricamento fallito non è un salvataggio vecchio: fermarsi è meglio
    // che armare la terra con l'aviazione per errore. Il messaggio è pubblico
    // (italiano) e il codice è quello che la rotta sa tradurre.
    expect(() => f.service.formationPreview({ formations: 1 })).toThrow(/formation_blocked/);
    expect(() => f.service.formationPreview({ formations: 1 })).toThrow(/stato delle forze/i);
  });

  it('un marcatore non leggibile è un errore vero, non un salvataggio legacy', () => {
    const f = fixture({ scope: 'player' });
    f.store.snapshot();
    expect(f.store.usesPlayerForcesBootstrap()).toBe(true);
    f.store.invalidate();
    const list = vi.spyOn(repos.operationalObjectRepository, 'list').mockImplementation(() => {
      throw new Error('lettura fallita');
    });
    try {
      // La riga non è leggibile: non si risponde «false» (che sarebbe legacy).
      expect(() => f.store.usesPlayerForcesBootstrap()).toThrow(/non leggibile/i);
      expect(() => f.service.formationPreview({ formations: 1 })).toThrow(/formation_blocked/);
    } finally {
      list.mockRestore();
    }
  });
});
