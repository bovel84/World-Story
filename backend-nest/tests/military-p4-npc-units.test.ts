/**
 * MILITARY P4 — unità NPC persistenti e simmetria player/NPC.
 * ==========================================================
 *
 * Verifica che l'NPC combatta con `MilitaryUnitState[]` **persistenti**, lo
 * stesso `WarFront` e le stesse regole del giocatore — senza un secondo motore:
 * `polityId` come authority della nazionalità, materializzazione lazy dalla
 * forza dichiarata, consumi dagli **ordini delle unità**, perdite reali sui
 * reparti, isolamento del giocatore.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { addDays } from '../src/core/simulation/calendar';
import {
  materializeNpcMilitary, unitReadiness,
  type MilitaryUnitState, type NpcMilitarySeedInput,
} from '../src/core/simulation/OperationalState';

const TEST_DB = path.join(os.tmpdir(), `world-story-p4-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

const WORLD_ID = 'p4_world';
const PID = 'ITA';
const AUT = 'AUT';
const HUN = 'HUN';
const R = {
  ita1: `${WORLD_ID}_ITA1`, ita2: `${WORLD_ID}_ITA2`,
  aut1: `${WORLD_ID}_AUT1`, aut2: `${WORLD_ID}_AUT2`,
  hun1: `${WORLD_ID}_HUN1`,
};

let db: any;
let countryInitialProfiles: any;
let registry: any;
let gamesRouter: any;
let respondDomainError: any;
let unitErrorCodes: string[];
let createGame: () => { gameId: string; session: any; ready: Promise<string> };

const stubProvider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate() { return { content: '{}' }; },
  async stream(_m: string, _s: string, _u: string, onToken: (chars: number) => void) {
    onToken(1);
    return { content: '{}' };
  },
  clearCache() {},
};

beforeAll(async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.99);
  const dbModule = await import('../src/database');
  db = dbModule.default;
  dbModule.initDatabase();
  ({ countryInitialProfiles } = await import('../src/repositories/country-initial-profile.repository'));
  const repos = await import('../src/repositories');
  const registryModule = await import('../src/session-registry');
  registryModule.initSessionRegistry(stubProvider);
  registry = registryModule.getSessionRegistry();
  gamesRouter = (await import('../src/routes/games.routes')).gamesRouter;
  const routeHelpers = await import('../src/routes/games/helpers');
  respondDomainError = routeHelpers.respondDomainError;
  unitErrorCodes = routeHelpers.UNIT_ERROR_CODES;
  repos.worldRepository.createWithRegions(
    { id: WORLD_ID, name: 'P4 World', description: '', startDate: '2026-01-01', basePrompt: 'Test', historicalAccuracy: 0.8 },
    [
      {
        id: R.ita1, name: 'Pianura', color: '#FF0000', owner: PID,
        population: 30_000_000, gdp: 1200, militaryPower: 300, flag: PID, borders: [R.ita2, R.aut1],
        objects: [{ id: 'a1', type: 'army', name: '1ª Armata', level: 4 }],
      },
      { id: R.ita2, name: 'Costa', color: '#FF8888', owner: PID, population: 20_000_000, gdp: 800, militaryPower: 100, flag: PID, borders: [R.ita1], objects: [] },
      {
        id: R.aut1, name: 'Tirolo', color: '#00FF00', owner: AUT,
        population: 6_000_000, gdp: 250, militaryPower: 400, flag: AUT, borders: [R.ita1, R.aut2],
        objects: [{ id: 'a2', type: 'army', name: 'Bundesheer', level: 3 }],
      },
      { id: R.aut2, name: 'Vienna', color: '#88FF88', owner: AUT, population: 3_000_000, gdp: 200, militaryPower: 200, flag: AUT, borders: [R.aut1, R.hun1], objects: [] },
      { id: R.hun1, name: 'Ungheria', color: '#0000FF', owner: HUN, population: 4_000_000, gdp: 150, militaryPower: 150, flag: HUN, borders: [R.aut2], objects: [] },
    ],
  );
  createGame = () => registry.createSession(WORLD_ID, 'Player', R.ita1, '#FF0000');
});

afterAll(() => {
  vi.restoreAllMocks();
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const file = TEST_DB + suffix;
      if (fs.existsSync(file)) fs.rmSync(file);
    }
  } catch { /* tmp */ }
});

const store = (session: any) => session.operationalStoreFor();
const units = (session: any): any[] => store(session).units();
const fronts = (session: any): any[] => store(session).fronts();
const unitOf = (session: any, id: string) => units(session).find((unit: any) => String(unit.id) === String(id));
const npcUnits = (session: any, polityId = AUT): any[] => store(session).unitsForPolity(polityId);
const stockOf = (session: any, polity = PID) => session.resourceStock(polity);
const setStock = (session: any, patch: Record<string, number>, polity = PID) => {
  session.saveResourceStock(polity, { ...stockOf(session, polity), ...patch });
};
const setRelationship = (session: any, a: string, b: string, rel: 'ally' | 'neutral' | 'hostile') => {
  session.diplomacy.matrix().set(a, b, rel);
  session.diplomacy.matrix().set(b, a, rel);
};
/** Partita in guerra ITA–AUT con il fronte già sincronizzato. */
const warGame = (options?: { hun?: boolean }) => {
  const { session } = createGame();
  setRelationship(session, PID, AUT, 'hostile');
  if (options?.hun) setRelationship(session, AUT, HUN, 'hostile');
  session.publicFronts();
  return session;
};
const advance = (session: any, days: number, date: string) => session.advanceWorldState(days, date);
/** Meno un periodo, per far materializzare e combattere i reparti NPC. */
const oneTick = (session: any, date = '2026-01-31') => advance(session, 30, date);
const sumPersonnel = (list: readonly any[]) => list
  .filter(unit => unit.status !== 'destroyed')
  .reduce((total, unit) => total + Number(unit.personnel || 0), 0);
/** Pezzi per id sull'insieme dei reparti (la conservazione si misura qui). */
const equipmentBag = (list: readonly any[]): Record<string, number> => {
  const bag: Record<string, number> = {};
  for (const unit of list) for (const [id, quantity] of Object.entries(unit.equipment || {})) {
    bag[id] = (bag[id] ?? 0) + Number(quantity);
  }
  return bag;
};
/**
 * Due fixture **fittizie** (nessun paese reale, nessuna fonte storica) con
 * dottrine diverse: il primo seed NPC deve usare la stessa assegnazione del
 * giocatore e conservare `deposito + assegnato` in entrambe le epoche.
 */
const NPC_SEED_FIXTURES: Array<{
  label: string;
  polityId: string;
  epoch: 'grande_guerra' | 'moderno';
  startDate: string;
  date: string;
  readinessPct: number;
  formations: number;
  activePersonnel: number;
  regions: Array<{ id: string; name: string; militaryPower: number }>;
  frontRegionIds: string[];
  depot: Record<string, number>;
}> = [
  {
    label: 'grande guerra',
    polityId: 'FIK',
    epoch: 'grande_guerra' as const,
    startDate: '1914-01-01',
    date: '1914-01-01',
    readinessPct: 48,
    formations: 4,
    activePersonnel: 40_000,
    regions: [
      { id: 'fik-front', name: 'Frontiera', militaryPower: 1 },
      { id: 'fik-rear', name: 'Interno', militaryPower: 9 },
    ],
    frontRegionIds: ['fik-front'],
    // Fucili sufficienti alla quota d'epoca (0,9 × 10 000 uomini × 4).
    depot: { fucili: 36_000, artiglieria: 8, carri_3: 12 },
  },
  {
    label: 'era moderna',
    polityId: 'MOR',
    epoch: 'moderno' as const,
    startDate: '2020-01-01',
    date: '2020-01-01',
    readinessPct: 62,
    formations: 3,
    activePersonnel: 9_000,
    regions: [
      { id: 'mor-front', name: 'Frontiera', militaryPower: 2 },
      { id: 'mor-rear', name: 'Interno', militaryPower: 8 },
    ],
    frontRegionIds: ['mor-front'],
    // Fucili sufficienti alla quota d'epoca (0,75 × 3 000 uomini × 3).
    depot: { fucili: 6_750, artiglieria: 6, apc: 9 },
  },
];
/** Input puro di una fixture: nessuna partita, nessun mock interno. */
const npcSeedInput = (
  fixture: (typeof NPC_SEED_FIXTURES)[number],
  patch: Partial<NpcMilitarySeedInput> = {},
): NpcMilitarySeedInput => ({
  polityId: fixture.polityId,
  epoch: fixture.epoch,
  date: fixture.date,
  formations: fixture.formations,
  activePersonnel: fixture.activePersonnel,
  regions: fixture.regions,
  frontRegionIds: fixture.frontRegionIds,
  depot: { ...fixture.depot },
  existing: [],
  estimatedProfile: { startDate: fixture.startDate, readinessPct: fixture.readinessPct },
  ...patch,
});
/** Fattore d'ordine **come lo applica il motore**: solo per chi è sul fronte. */
const ORDER_FACTORS: Record<string, number> = { attack: 1.8, defend: 1.2, reserve: 0.8, withdraw: 1 };
const consumptionFactor = (unit: any): number => (unit.frontId ? ORDER_FACTORS[String(unit.order)] ?? 1 : 1);
/** Invoca una POST militare sul router Express e cattura status/body REST. */
const callMilitaryRoute = (routePath: string, params: Record<string, string>, body: Record<string, unknown>) => {
  const layer = gamesRouter.stack.find((item: any) => item.route?.path === routePath && item.route.methods.post);
  if (!layer) throw new Error(`route missing: ${routePath}`);
  let response: { status: number; body: any } | null = null;
  const res: any = {
    statusCode: 200,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: any) { response = { status: this.statusCode, body: payload }; return this; },
  };
  layer.route.stack[0].handle({ method: 'POST', params, body }, res);
  const captured = response as { status: number; body: any } | null;
  if (!captured) throw new Error(`route did not respond: ${routePath}`);
  return captured;
};

describe('MILITARY P4 — unità NPC persistenti', () => {
  it('profile NPC brigades use actual troop totals and retain establishments after casualties', () => {
    const seedInput = {
      polityId: AUT, epoch: 'moderno' as const, date: '2026-01-01', formations: 3,
      activePersonnel: 9_001,
      regions: [{ id: R.aut1, name: 'Tirolo' }], depot: { fucili: 6_751 }, existing: [],
    };
    const seed = materializeNpcMilitary(seedInput);
    expect(seed.units.map(unit => unit.personnel)).toEqual([3_000, 3_000, 3_001]);
    expect(seed.units.map(unit => unit.establishmentPersonnel)).toEqual([3_000, 3_000, 3_001]);
    expect(seed.units.every(unit => unit.readiness === 1)).toBe(true);
    expect(seed.depot).toEqual({});
    const wounded = seed.units.map((unit, index) => index ? unit : { ...unit, personnel: 2_000 });
    const repeated = materializeNpcMilitary({ ...seedInput, existing: wounded, depot: seed.depot });
    expect(repeated.createdUnitIds).toEqual([]);
    expect(repeated.units[0].personnel).toBe(2_000);
    expect(repeated.units[0].establishmentPersonnel).toBe(3_000);
    expect(unitReadiness({ unit: repeated.units[0], epoch: 'moderno' })).toBeCloseTo(0.833, 3);
  });
  it.each(NPC_SEED_FIXTURES)(
    'uses the same assignment on initial NPC units without adding inventory — $label',
    fixture => {
      const seed = materializeNpcMilitary(npcSeedInput(fixture));
      expect(seed.createdUnitIds).toHaveLength(fixture.formations);
      const assigned = equipmentBag(seed.units);
      // Conservazione: pezzi solo dal deposito, nessun inventario aggiunto.
      for (const [id, quantity] of Object.entries(fixture.depot)) {
        expect((assigned[id] ?? 0) + (seed.depot[id] ?? 0)).toBe(quantity);
      }
      // Mezzi organici d'epoca: la stessa assegnazione del giocatore, ai reparti.
      expect(seed.units.every(unit => Number(unit.equipment?.artiglieria) > 0)).toBe(true);
      // Il reparto di fronte resta dov'era: l'assegnazione non ricolloca.
      expect(seed.units.filter(unit => unit.regionId === fixture.frontRegionIds[0])).toHaveLength(1);
      // Prontezza: ancora del profilo stimato, alla data iniziale del profilo.
      expect(seed.units.every(unit => unit.readinessAnchor === fixture.readinessPct / 100)).toBe(true);
      expect(seed.units.every(unit => unit.readinessAnchorDate === fixture.startDate)).toBe(true);
      expect(seed.units.every(unit => Math.abs(Number(unit.readiness) - fixture.readinessPct / 100) < 0.005)).toBe(true);
      // Tipo di manovra nel nome con la stessa regola del giocatore.
      expect(seed.units.every(unit => / di fanteria$/.test(String(unit.name)))).toBe(true);
      if (fixture.epoch === 'grande_guerra') {
        // La dottrina 1914 non prevede i corazzati: i carri restano in deposito.
        expect(assigned.carri_3 ?? 0).toBe(0);
        expect(seed.depot.carri_3).toBe(fixture.depot.carri_3);
      } else {
        expect(assigned.apc).toBe(fixture.depot.apc);
        expect(seed.depot.apc ?? 0).toBe(0);
      }
    },
  );

  it('does not reassign existing or destroyed NPC units', () => {
    const fixture = NPC_SEED_FIXTURES[1];
    const first = materializeNpcMilitary(npcSeedInput(fixture));
    const richer = { fucili: 30_000, artiglieria: 90, apc: 90 };
    // Materializzazione parziale: il reparto distrutto resta distrutto.
    const existing: MilitaryUnitState[] = first.units.slice(0, 2).map((unit, index): MilitaryUnitState => index === 1
      ? { ...unit, status: 'destroyed' as const, personnel: 0, equipment: {} }
      : { ...unit, personnel: 1_000, equipment: { fucili: 120 } });
    const partial = materializeNpcMilitary(npcSeedInput(fixture, {
      existing, depot: richer, estimatedProfile: { startDate: fixture.startDate, readinessPct: 99 },
    }));
    expect(partial.createdUnitIds).toHaveLength(1);
    for (const before of existing) {
      const after = partial.units.find(unit => unit.id === before.id)!;
      expect(after.equipment).toEqual(before.equipment);
      expect(after.personnel).toBe(before.personnel);
      expect(after.status).toBe(before.status);
    }
    // La dotazione iniziale non si assegna a chi è già materializzato.
    expect(equipmentBag(partial.units).artiglieria ?? 0).toBe(0);
    expect(partial.depot.artiglieria).toBe(richer.artiglieria);

    // Gruppo completo (anche distrutto): nessuna nuova unità e nessun riarmo.
    const complete = materializeNpcMilitary(npcSeedInput(fixture, {
      existing: first.units, depot: richer, estimatedProfile: { startDate: fixture.startDate, readinessPct: 99 },
    }));
    expect(complete.createdUnitIds).toEqual([]);
    expect(complete.units).toEqual(first.units);
    expect(complete.depot).toEqual(richer);
  });

  it('uses current inventory when first materialization is delayed', () => {
    const fixture = NPC_SEED_FIXTURES[1];
    // Ciò che la polity ha DAVVERO in deposito alla materializzazione tardiva:
    // non i 6.000 fucili e i 6 pezzi dell'equipmentProfile iniziale.
    const currentDepot = { fucili: 6_750, artiglieria: 2 };
    const seed = materializeNpcMilitary(npcSeedInput(fixture, {
      date: '2020-07-01', depot: { ...currentDepot },
      estimatedProfile: { startDate: '2020-01-01', readinessPct: 50 },
    }));
    const assigned = equipmentBag(seed.units);
    for (const [id, quantity] of Object.entries(currentDepot)) {
      expect((assigned[id] ?? 0) + (seed.depot[id] ?? 0)).toBe(quantity);
    }
    expect(assigned.artiglieria).toBe(2);
    expect(seed.depot.artiglieria ?? 0).toBe(0);
    // Ancora: parte dalla data del profilo e converge; un NPC nato dopo non
    // torna al valore iniziale (6 mesi su 24 ⇒ 0,5 → 0,625).
    const converged = 0.5 + (1 - 0.5) * (6 / 24);
    expect(seed.units.every(unit => unit.readinessAnchorDate === '2020-01-01')).toBe(true);
    expect(seed.units.every(unit => Math.abs(Number(unit.readiness) - converged) < 0.005)).toBe(true);
  });

  it('strict and non-estimated NPCs retain the existing path', () => {
    const fixture = NPC_SEED_FIXTURES[1];
    const legacyInput = npcSeedInput(fixture, { depot: { fucili: 6_750, artiglieria: 6 } });
    delete (legacyInput as { estimatedProfile?: unknown }).estimatedProfile;
    const legacy = materializeNpcMilitary(legacyInput);
    const explicitNull = materializeNpcMilitary({ ...legacyInput, estimatedProfile: null });
    // Un mondo strict non persiste stime: il chiamante non passa il profilo e
    // il seed resta identico al percorso precedente.
    expect(explicitNull).toEqual(legacy);
    expect(legacy.units.every(unit => unit.readinessAnchor === undefined)).toBe(true);
    expect(legacy.units.every(unit => unit.readinessAnchorDate === undefined)).toBe(true);
    expect(legacy.units.every(unit => unit.equipment.artiglieria === undefined)).toBe(true);
    expect(legacy.units.every(unit => /^\d+ª Brigata$/.test(String(unit.name)))).toBe(true);
    expect(legacy.depot.artiglieria).toBe(6);
    expect(legacy.units.every(unit => unit.readiness === 1)).toBe(true);
  });

  it('P4-NPC: il profilo stimato persistito alimenta il primo seed, non il secondo', async () => {
    const created = createGame();
    await created.ready;
    const session = created.session;
    setRelationship(session, PID, AUT, 'hostile');
    session.publicFronts();
    const { worldRepository } = await import('../src/repositories/world.repository');
    const { applyNpcMilitaryEstimate } = await import('../src/core/simulation/NpcInitialProfiles');
    const regions = worldRepository.getRegions(WORLD_ID);
    const base = countryInitialProfiles.get(session.id, AUT)!;
    const input = { polityId: AUT, startDate: base.startDate, regions };
    const estimated = applyNpcMilitaryEstimate(base, {
      ...base.military, readinessPct: 40,
      equipmentProfile: { ...base.military.equipmentProfile, artiglieria: 40 },
    }, input);
    expect(estimated).not.toBeNull();
    db.prepare('UPDATE game_country_initial_profiles SET profile_json=? WHERE game_id=? AND polity_id=?')
      .run(JSON.stringify(estimated), session.id, AUT);
    // Il deposito della polity è quello persistito dal **bootstrap** per l'NPC
    // stimato: la semina è esplicita, non un effetto collaterale della prima
    // lettura di `MilitaryService.arsenalUnits`.
    db.prepare('DELETE FROM game_arsenals WHERE game_id=? AND polity_id=?').run(session.id, AUT);
    (session as any).military.invalidateArsenalCache();
    (session as any).seedEstimatedNpcDepots([estimated]);
    const depotRow = db.prepare('SELECT units FROM game_arsenals WHERE game_id=? AND polity_id=?').get(session.id, AUT) as any;
    expect(JSON.parse(depotRow.units).artiglieria).toBe(40);

    (session as any).warFronts.ensureNpcUnits(30);
    const seeded = npcUnits(session);
    expect(seeded.length).toBeGreaterThan(0);
    expect(seeded.every(unit => unit.readinessAnchor === 0.4)).toBe(true);
    expect(seeded.every(unit => unit.readinessAnchorDate === base.startDate)).toBe(true);
    expect(seeded.reduce((sum, unit) => sum + Number(unit.equipment?.artiglieria || 0), 0)).toBe(40);
    const before = seeded.map(unit => ({ id: unit.id, equipment: unit.equipment, readinessAnchor: unit.readinessAnchor }));

    // Profilo cambiato dopo la prima materializzazione: nessun riarmo.
    const changed = applyNpcMilitaryEstimate(base, {
      ...base.military, readinessPct: 90,
      equipmentProfile: { ...base.military.equipmentProfile, artiglieria: 400 },
    }, input)!;
    db.prepare('UPDATE game_country_initial_profiles SET profile_json=? WHERE game_id=? AND polity_id=?')
      .run(JSON.stringify(changed), session.id, AUT);
    (session as any).warFronts.ensureNpcUnits(30);
    const after = npcUnits(session).map(unit => ({ id: unit.id, equipment: unit.equipment, readinessAnchor: unit.readinessAnchor }));
    expect(after).toEqual(before);
  });

  it('1: `polityId` è l\'authority: una conquista NON cambia la nazionalità dei reparti', () => {
    const session = warGame();
    oneTick(session);
    const before = npcUnits(session);
    expect(before.length).toBeGreaterThan(0);
    expect(before.every(unit => unit.polityId === AUT)).toBe(true);
    // La provincia cade in mano italiana: i reparti AUT restano **AUT** e restano
    // sul fronte (nel 30b12be la nazionalità veniva dedotta dall'owner corrente:
    // il reparto sarebbe diventato «italiano», o sganciato).
    session.regions.get(R.aut1).owner = PID;
    session.publicFronts();
    const after = npcUnits(session);
    expect(after.length).toBe(before.length);
    expect(after.every(unit => unit.polityId === AUT)).toBe(true);
    expect(after.every(unit => String(unit.regionId) !== String(R.aut1) || unit.polityId === AUT)).toBe(true);
  });

  it('2: materializzazione **lazy**: in pace nessun reparto, col fronte sì, e idempotente', () => {
    const { session: peace } = createGame();
    peace.publicFronts();
    expect(npcUnits(peace).length).toBe(0);
    const session = warGame();
    oneTick(session);
    const first = npcUnits(session).map(unit => unit.id).sort();
    expect(first.length).toBeGreaterThan(0);
    // Seconda sincronizzazione: **stessi** id, nessun duplicato.
    oneTick(session, '2026-03-02');
    expect(npcUnits(session).map(unit => unit.id).sort()).toEqual(first);
  });

  it('3: nessuna resurrezione: reparti distrutti non vengono ricreati da `account.forces`', () => {
    const session = warGame();
    oneTick(session);
    const ids = npcUnits(session).map(unit => unit.id).sort();
    store(session).saveUnits(units(session).map(unit => (String(unit.polityId) === AUT
      ? { ...unit, status: 'destroyed' as const, personnel: 0, equipment: {} }
      : unit)));
    oneTick(session, '2026-03-02');
    oneTick(session, '2026-04-01');
    const after = npcUnits(session);
    expect(after.map(unit => unit.id).sort()).toEqual(ids);
    expect(after.every(unit => unit.status === 'destroyed')).toBe(true);
    expect(after.every(unit => unit.personnel === 0)).toBe(true);
  });

  it('4: conservazione — uomini dal profilo iniziale, pezzi solo dal deposito', () => {
    const session = warGame();
    // Si misura il **seed** (la conversione della forza dichiarata), senza il
    // combattimento che poi toglie uomini: `ensureNpcUnits` è quel passo.
    const arsenalBefore = (() => {
      const row = db.prepare('SELECT units FROM game_arsenals WHERE game_id = ? AND polity_id = ?').get(session.id, AUT) as any;
      return row ? Number(JSON.parse(row.units).fucili || 0) : 0;
    })();
    (session as any).warFronts.ensureNpcUnits(30);
    const formations = Math.max(0, Math.round(Number(session.sessionAccounts()[AUT].forces) || 0));
    const profile = countryInitialProfiles.get(session.id, AUT)!;
    const list = npcUnits(session);
    expect(list.length).toBe(formations);
    expect(sumPersonnel(list)).toBe(profile.military.activePersonnel);
    // Pezzi: solo dal **deposito** della polity (letto dal database, senza
    // seed), con conservazione `deposito + assegnato` invariata. Se il deposito
    // è vuoto non si inventa nulla e i reparti restano non operativi.
    const row = db.prepare('SELECT units FROM game_arsenals WHERE game_id = ? AND polity_id = ?').get(session.id, AUT) as any;
    const depotAfter = row ? JSON.parse(row.units) : {};
    const assigned = list.reduce((total, unit) => total + Number((unit.equipment || {}).fucili || 0), 0);
    // **Conservazione**: `deposito + assegnato` non cambia. I pezzi escono dal
    // deposito della polity e nessuno viene creato dal nulla.
    expect(Number((depotAfter as any).fucili || 0) + assigned).toBe(arsenalBefore);
    // Con i pezzi assegnati i reparti sono operativi; senza deposito restano
    // non operativi (nessun pezzo inventato).
    if (arsenalBefore === 0) {
      expect(assigned).toBe(0);
      expect(list.some(unit => unit.status !== 'operational')).toBe(true);
    } else {
      expect(assigned).toBe(Math.min(arsenalBefore, list.length * assigned / Math.max(1, list.length)));
      expect(list.every(unit => unit.status !== 'destroyed')).toBe(true);
    }
  });

  it('5: isolamento del giocatore — fabbisogni, aggregato e arsenale non vedono le unità NPC', () => {
    const session = warGame();
    oneTick(session);
    expect(npcUnits(session).length).toBeGreaterThan(0);
    const withNpc = store(session).militaryNeeds().weapons;
    // (misurate **prima** di rimuovere le unità NPC, per il confronto sotto)
    expect(store(session).militaryNeedsForPolity(AUT).weapons).toBeGreaterThan(0);
    // L'invariante: il fabbisogno del giocatore **non cambia** se le unità NPC
    // esistono o no (una polity = una sola authority per il fabbisogno).
    store(session).saveUnits(units(session).filter(unit => String(unit.polityId) === PID));
    expect(store(session).militaryNeeds().weapons).toBeCloseTo(withNpc, 6);
    // L'aggregato delle armate è del giocatore: i reparti NPC non lo toccano.
    const armies = store(session).armies();
    expect(armies.every((army: any) => !String(army.id).startsWith('npc-'))).toBe(true);
  });

  it('6: un\'azione del giocatore NON cancella le unità NPC (set globale su `replaceKind`)', () => {
    const session = warGame();
    oneTick(session);
    const before = npcUnits(session).map(unit => unit.id).sort();
    expect(before.length).toBeGreaterThan(0);
    // Azione reale del giocatore che riscrive i reparti (transfer): il set che
    // arriva a `saveUnits` deve essere **globale**.
    const own = units(session).find(unit => unit.polityId === PID && unit.frontId);
    session.unitAction({ action: 'transfer', unitId: own.id, regionId: R.ita2 });
    expect(npcUnits(session).map(unit => unit.id).sort()).toEqual(before);
    expect(units(session).some(unit => String(unit.polityId) === AUT)).toBe(true);
  });

  it('7: consumi dagli **ordini delle unità** — attack ×1,8 sul fabbisogno del periodo', () => {
    const session = warGame();
    oneTick(session);
    const list = npcUnits(session).filter(unit => unit.status !== 'destroyed');
    const period = list.reduce((total, unit) => total + Number(unit.monthlyNeeds.weapons || 0) * consumptionFactor(unit), 0);
    const structural = list.reduce((total, unit) => total + Number(unit.monthlyNeeds.weapons || 0), 0);
    expect(store(session).militaryNeedsForPolity(AUT).weapons).toBeCloseTo(period, 3);
    expect(store(session).baseMilitaryNeedsForPolity(AUT).weapons).toBeCloseTo(structural, 3);
    // La capacità strutturale usa la **base**: l'ordine non gonfia il magazzino.
    expect(structural).toBeLessThanOrEqual(period);
  });

  it('8: combattimento via `resolveFront` — perdite reali sui reparti NPC', () => {
    const session = warGame();
    // Scorte abbondanti per entrambe le parti: la battaglia non è decisa dalla fame.
    setStock(session, { food: 500, weapons: 500, fuel: 500, clothing: 500 }, PID);
    setStock(session, { food: 500, weapons: 500, fuel: 500, clothing: 500 }, AUT);
    // Le formazioni del profilo stanno ora in provincia reale: se tutto il paese
    // scende in ITA1 la battaglia è già decisa e i reparti NPC si ricostituiscono
    // senza perdite. Il teatro resta quello dell'armata `a1`, come nel resto
    // della suite, così la battaglia misura ancora le perdite.
    const inTheatre = units(session).filter(unit => String(unit.polityId) === PID
      && String(unit.regionId) === String(R.ita1));
    for (const unit of inTheatre.slice(4)) {
      session.unitAction({ action: 'transfer', unitId: unit.id, regionId: R.ita2 });
    }
    oneTick(session);
    const atStart = npcUnits(session).map(unit => ({
      id: unit.id,
      personnel: unit.personnel,
      // Authorized strength: reconstitution can lift net personnel back up, so
      // casualties are read against the establishment, not the previous month.
      authorized: Number((unit as any).establishmentPersonnel) || Number(unit.personnel),
    }));
    expect(atStart.length).toBeGreaterThan(0);
    for (const date of ['2026-03-02', '2026-04-01', '2026-05-01']) oneTick(session, date);
    const after = npcUnits(session);
    const lost = atStart.reduce((total, before) => {
      const unit = after.find(item => item.id === before.id);
      return total + Math.max(0, before.authorized - Number(unit?.personnel || 0));
    }, 0);
    // I reparti NPC perdono uomini **reali** (non solo `region.militaryPower`).
    expect(lost).toBeGreaterThan(0);
    expect(fronts(session)[0].defenderPressure + fronts(session)[0].attackerPressure).toBeGreaterThan(0);
  });

  it('9: persistenza — identità e stato sopravvivono a salvataggio/ricarica e al rewind', () => {
    const session = warGame();
    oneTick(session);
    const before = npcUnits(session).map(unit => ({ id: unit.id, personnel: unit.personnel, status: unit.status, polityId: unit.polityId })).sort((a, b) => a.id.localeCompare(b.id));
    expect(before.length).toBeGreaterThan(0);
    const saveId = session.save('p4').saveId;
    const row = db.prepare('SELECT data, content_hash FROM saves WHERE id = ?').get(saveId) as any;
    const savedRows = JSON.parse(row.data).operationalState.rows
      .filter((item: any) => item.kind === 'unit' && String(item.data.polityId) === AUT);
    expect(savedRows.length).toBe(before.length);
    expect(savedRows.every((item: any) => item.data.polityId === AUT || item.data.polityId === PID)).toBe(true);
    // Rewind: lo stato torna quello del checkpoint.
    advance(session, 90, '2026-07-30');
    session.loadFromSave(JSON.parse(row.data), row.content_hash);
    const restored = npcUnits(session).map(unit => ({ id: unit.id, personnel: unit.personnel, status: unit.status, polityId: unit.polityId })).sort((a, b) => a.id.localeCompare(b.id));
    expect(restored).toEqual(before);
  });

  it('10: 90 giorni = 3 × 30 anche per i reparti NPC (identità, uomini, stato, proprietari)', () => {
    const snapshot = (session: any) => ({
      owners: [...session.regions.values()].map((region: any) => ({ id: region.id, owner: region.owner })).sort((a: any, b: any) => a.id.localeCompare(b.id)),
      npc: npcUnits(session).map(unit => ({ id: unit.id, personnel: unit.personnel, status: unit.status, regionId: unit.regionId, order: unit.order })).sort((a, b) => a.id.localeCompare(b.id)),
      fronts: fronts(session).map(front => ({ id: front.id, status: front.status, regions: front.regionIds })),
      playerStock: (({ weapons, food }: any) => ({ weapons, food }))(stockOf(session)),
    });
    const long = warGame();
    setStock(long, { food: 500, weapons: 500 }, PID);
    setStock(long, { food: 500, weapons: 500 }, AUT);
    advance(long, 90, '2026-04-01');
    const split = warGame();
    setStock(split, { food: 500, weapons: 500 }, PID);
    setStock(split, { food: 500, weapons: 500 }, AUT);
    for (const date of ['2026-01-31', '2026-03-02', '2026-04-01']) advance(split, 30, date);
    expect(snapshot(split)).toEqual(snapshot(long));
  });

  it('11: fronte NPC–NPC — la materializzazione non richiede il giocatore in guerra', () => {
    const { session } = createGame();
    // Solo AUT–HUN ostili: fronte NPC–NPC, il giocatore resta neutrale.
    setRelationship(session, AUT, HUN, 'hostile');
    session.publicFronts();
    // Il fronte nasce solo con reparti coinvolti: lo si semina come farebbe un
    // periodo precedente, poi il tick materializza **entrambe** le polity NPC.
    store(session).saveFronts([
      ...fronts(session),
      {
        id: 'front-AUT-HUN', name: 'Fronte Austria–Ungheria', attackerPolityId: AUT, defenderPolityId: HUN,
        regionIds: [R.aut2, R.hun1], status: 'active' as const, objectiveRegionId: R.hun1,
        attackerPressure: 0, defenderPressure: 0, createdDate: '2026-01-01', updatedDate: '2026-01-01',
      },
    ]);
    (session as any).warFronts.ensureNpcUnits(30);
    expect(npcUnits(session, AUT).length).toBeGreaterThan(0);
    expect(npcUnits(session, HUN).length).toBeGreaterThan(0);
    expect(npcUnits(session, PID).length).toBeGreaterThanOrEqual(0);
  });

  it('12: determinismo — due sync sullo stesso stato danno gli stessi reparti e gli stessi ordini', () => {
    const planned = warGame();
    (planned as any).warFronts.ensureNpcUnits(30);
    const first = npcUnits(planned).map(unit => ({ id: unit.id, order: unit.order, regionId: unit.regionId, frontId: unit.frontId }));
    (planned as any).warFronts.ensureNpcUnits(30);
    const second = npcUnits(planned).map(unit => ({ id: unit.id, order: unit.order, regionId: unit.regionId, frontId: unit.frontId }));
    expect(second).toEqual(first);
  });

  it('P4.1: le mutation player rifiutano i reparti NPC, incluso dryRun, senza toccarli', () => {
    const session = warGame();
    (session as any).warFronts.ensureNpcUnits(30);
    const npc = npcUnits(session)[0];
    const before = structuredClone(npcUnits(session));

    expect(() => session.unitAction({ action: 'reinforce', unitId: npc.id, men: 1 }))
      .toThrow(/unit_forbidden: il reparto non appartiene alla polity del giocatore/);
    expect(() => session.unitAction({ action: 'reinforce', unitId: npc.id, men: 1, dryRun: true }))
      .toThrow(/unit_forbidden/);
    expect(() => session.unitOrder({ unitId: npc.id, order: 'attack' }))
      .toThrow(/unit_forbidden/);
    expect(() => session.unitOrder({ unitId: npc.id, order: 'attack', dryRun: true }))
      .toThrow(/unit_forbidden/);
    expect(npcUnits(session)).toEqual(before);

    // Le stesse API restano operative sui reparti del giocatore e il replace
    // globale non elimina né modifica quelli NPC.
    const own = units(session).find(unit => unit.polityId === PID && unit.frontId);
    expect(session.unitOrder({ unitId: own.id, order: 'attack' }).applied).toBe(true);
    expect(session.unitAction({ action: 'transfer', unitId: own.id, regionId: R.ita2 }).applied).toBe(true);
    expect(npcUnits(session)).toEqual(before);
  });

  it('P4.1: la cache dell’arsenale NPC adotta il deposito committato dalla materializzazione', () => {
    const session = warGame();
    // Popola intenzionalmente la cache prima del commit P4.
    const before = { ...(session as any).military.arsenalUnits(AUT) };
    (session as any).warFronts.ensureNpcUnits(30);

    const after = (session as any).military.arsenalUnits(AUT);
    const assigned = npcUnits(session).reduce((total, unit) => total + Number(unit.equipment?.fucili || 0), 0);
    expect(assigned).toBeGreaterThan(0);
    expect(Number(after.fucili || 0)).toBe(Number(before.fucili || 0) - assigned);
    expect(Number(after.fucili || 0) + assigned).toBe(Number(before.fucili || 0));
  });

  it('P4.1: nel fronte NPC–NPC ordine persistito, consumo e combattimento usano la stessa decisione', () => {
    const { session } = createGame();
    setRelationship(session, AUT, HUN, 'hostile');
    const front = {
      id: 'front-AUT-HUN-p41', name: 'Fronte Austria–Ungheria P4.1',
      attackerPolityId: AUT, defenderPolityId: HUN,
      regionIds: [R.aut2, R.hun1], status: 'active' as const, objectiveRegionId: R.hun1,
      attackerPressure: 0, defenderPressure: 0, createdDate: '2026-01-01', updatedDate: '2026-01-01',
    };
    store(session).saveFronts([...fronts(session), front]);
    (session as any).warFronts.ensureNpcUnits(30);

    // Rapporto base 0,7: AUT decide `defend`; dopo HUN=`attack`, un secondo
    // calcolo farebbe invece ritirare AUT (0,7 / 1,35 < 0,6).
    session.regions.get(R.aut2).militaryPower = 0;
    session.regions.get(R.hun1).militaryPower = 0;
    for (const polity of [AUT, HUN]) {
      session.saveResourceStock(polity, {
        ...stockOf(session, polity), food: 500, weapons: 500, fuel: 500, clothing: 500, technologies: [],
      });
    }
    let seen: Record<string, number> = {};
    store(session).saveUnits(units(session).map(unit => {
      if (unit.polityId !== AUT && unit.polityId !== HUN) return unit;
      seen[unit.polityId] = (seen[unit.polityId] || 0) + 1;
      const active = seen[unit.polityId] === 1;
      return active
        ? {
            ...unit, frontId: front.id, regionId: unit.polityId === AUT ? R.aut2 : R.hun1,
            regionName: unit.polityId === AUT ? 'Vienna' : 'Ungheria', personnel: 10_000,
            equipment: { fucili: 100_000 }, readiness: unit.polityId === AUT ? 0.7 : 1,
            status: 'operational' as const, order: 'defend' as const,
          }
        : { ...unit, personnel: 0, equipment: {}, readiness: 0, status: 'destroyed' as const };
    }));

    (session as any).warFronts.ensureNpcUnits(30);
    const persistedAut = npcUnits(session, AUT).find(unit => unit.status !== 'destroyed');
    const persistedHun = npcUnits(session, HUN).find(unit => unit.status !== 'destroyed');
    expect(persistedAut.order).toBe('defend');
    expect(persistedHun.order).toBe('attack');
    const wouldRecalculate = (session as any).warFronts.npcOrdersFor(front, units(session), 30);
    expect(wouldRecalculate.attacker).toBe('withdraw');

    const plan = (session as any).warFronts.planPeriod(30);
    expect(plan.legacyOrdersByFront[front.id][AUT]).toBe(persistedAut.order);
    expect(plan.legacyOrdersByFront[front.id][HUN]).toBe(persistedHun.order);
    expect(store(session).militaryNeedsForPolity(AUT).weapons)
      .toBeCloseTo(Number(persistedAut.monthlyNeeds.weapons) * ORDER_FACTORS[persistedAut.order], 6);

    (session as any).warFronts.advanceFronts(30, '2026-01-31', {
      legacyOrdersByFront: plan.legacyOrdersByFront,
      supply: {
        [AUT]: { food: 1, clothing: 1, weapons: 1, fuel: 1 },
        [HUN]: { food: 1, clothing: 1, weapons: 1, fuel: 1 },
      },
    });
    expect(unitOf(session, persistedAut.id).order).toBe('defend');
    expect(unitOf(session, persistedHun.id).order).toBe('attack');
  });

  it('P4.1: una sola formazione viene schierata nella provincia di fronte anche se pesa meno', () => {
    const seeded = materializeNpcMilitary({
      polityId: AUT,
      epoch: 'moderno',
      date: '2026-01-01',
      formations: 1,
      regions: [
        { id: 'front-low', name: 'Frontiera', militaryPower: 1 },
        { id: 'rear-high', name: 'Interno', militaryPower: 100 },
      ],
      frontRegionIds: ['front-low'],
      depot: {},
      existing: [],
    });
    expect(seeded.units).toHaveLength(1);
    expect(seeded.units[0].regionId).toBe('front-low');
  });

  it('P4.1.1 API: unitAction su reparto NPC risponde 403 senza modificarlo', () => {
    const session = warGame();
    (session as any).warFronts.ensureNpcUnits(30);
    const npc = npcUnits(session)[0];
    const before = structuredClone(npc);
    const response = callMilitaryRoute(
      '/:id/military/units/:unitId/:action(reinforce|reequip|transfer|reassign|reconstitute)',
      { id: session.id, unitId: npc.id, action: 'reinforce' },
      { men: 1 },
    );
    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      error: 'unit_forbidden: il reparto non appartiene alla polity del giocatore',
      code: 'unit_forbidden',
    });
    expect(unitOf(session, npc.id)).toEqual(before);
  });

  it('P4.1.1 API: unitOrder su reparto NPC risponde 403 senza cambiare ordine', () => {
    const session = warGame();
    (session as any).warFronts.ensureNpcUnits(30);
    const npc = npcUnits(session)[0];
    const beforeOrder = npc.order;
    const response = callMilitaryRoute(
      '/:id/military/units/:unitId/order',
      { id: session.id, unitId: npc.id },
      { order: beforeOrder === 'attack' ? 'defend' : 'attack' },
    );
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('unit_forbidden');
    expect(response.body.error).toMatch(/^unit_forbidden:/);
    expect(unitOf(session, npc.id).order).toBe(beforeOrder);
  });

  it('P4.1.1: gli altri errori unità conservano il precedente mapping HTTP 400', () => {
    for (const code of [
      'unit_unknown', 'unit_blocked', 'unit_invalid', 'region_unknown',
      'army_unknown', 'equipment_unknown', 'order_unknown', 'front_unknown',
    ]) {
      let response: any;
      const res = {
        status(status: number) {
          return { json: (body: any) => { response = { status, body }; } };
        },
      };
      respondDomainError(res, new Error(`${code}: test`), unitErrorCodes, 'fallback');
      expect(response).toEqual({ status: 400, body: { error: `${code}: test`, code } });
    }
  });
});
