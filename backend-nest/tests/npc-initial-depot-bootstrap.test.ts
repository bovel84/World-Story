/**
 * Task 3 (blocker review) — il deposito iniziale degli NPC **stimati** nasce
 * nel bootstrap, non dalla prima lettura di `game_arsenals`.
 * ============================================================
 *
 * `WarFrontService` legge il deposito **persistito** senza seed: se la riga non
 * esiste, i pezzi non si inventano. Prima del fix la riga nasceva solo come
 * effetto collaterale di `MilitaryService.arsenalUnits()`: un fronte poteva
 * materializzare reparti NPC senza pezzi e una lettura incidentale (Dossier,
 * prompt) poteva cambiare l'esito. Qui si verifica la realtà:
 *  - dopo `ready` la riga dell'NPC stimato esiste già, con i pezzi del profilo
 *    stimato, e nessuna lettura successiva la cambia;
 *  - chi non è stato stimato non riceve un deposito inventato;
 *  - una riga già persistita (vuota o consumata) non viene mai riempita;
 *  - un profilo legacy `historical+map` **senza sezione** non apre il percorso
 *    stimato (la vecchia helper lo considerava una stima), e una data d'inizio
 *    diversa non è una stima di questa partita.
 *
 * Solo fixture **sintetiche**: nessun provider reale, nessun DB live.
 */
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HISTORICAL_BASELINE_SYSTEM } from '../src/core/government/HistoricalBaseline';
import { NPC_ESTIMATE_SYSTEM } from '../src/game/NpcInitialEstimateService';
import {
  countryMilitaryReadinessIsEstimate, countryProfileSections,
  type CountryInitialProfile,
} from '../src/core/simulation/CountryInitialProfile';
import { equipmentById } from '../src/core/simulation/MilitaryIndustry';

const TEST_DB = path.join(os.tmpdir(), `world-story-npc-depot-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

const WORLD = 'npc-depot-world';
const PLAYER = 'AAA';
const NEIGHBOUR = 'BBB';
const HOSTILE = 'CCC';
/** Polity della mappa senza filone, confine né rapporto: non è un candidato. */
const REMOTE = 'DDD';
/** Pezzi organici che la stima aggiunge al profilo deterministico. */
const NPC_ARTIGLIERIA = 7;

const historyResponse = { content: JSON.stringify({ entries: [{
  date: '1995-12-14',
  text: 'Fixture sintetica: dopo gli accordi la ricostruzione delle istituzioni rimase la questione centrale.',
  confidence: 'high',
}] }) };

/** Stima NPC: parte dalla base deterministica e sostituisce la sola sezione
 * militare, con un equipaggiamento riconoscibile (artiglieria) per poter
 * distinguere il deposito seminato dal profilo deterministico. */
const npcReply = (prompt: string) => {
  const { requested } = JSON.parse(prompt) as {
    requested: Array<{ polityId: string; baselineMilitary: Record<string, unknown> }>;
  };
  return { content: JSON.stringify({ estimates: requested.map(item => {
    const activePersonnel = Number(item.baselineMilitary.activePersonnel) || 0;
    const formations = Number(item.baselineMilitary.formations) || 0;
    return {
      polityId: item.polityId,
      military: {
        ...item.baselineMilitary,
        formations,
        activePersonnel,
        averageFormationSize: formations > 0 ? activePersonnel / formations : 0,
        readinessPct: 66,
        equipmentProfile: { fucili: Math.max(1, Math.round(activePersonnel)), artiglieria: NPC_ARTIGLIERIA },
      },
    };
  }) }) };
};

/** Profilo del giocatore su polity sintetica: popolazione dalla mappa, sola
 * economia con debito stimato, resto dal fallback deterministico. */
const playerSection = (prompt: string) => {
  const parsed = JSON.parse(prompt) as { section: string; fallback: any; anchors?: { mapPopulation?: number } };
  if (parsed.section === 'economy') return { content: JSON.stringify({ economy: { ...parsed.fallback, debtRatioPct: 40 } }) };
  if (parsed.section === 'national-state') return { content: JSON.stringify({
    population: parsed.anchors?.mapPopulation,
    society: parsed.fallback.society,
    infrastructure: parsed.fallback.infrastructure,
  }) };
  return { content: JSON.stringify(parsed.fallback) };
};

const provider = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  clearCache() {},
  async generate(_mechanic: string, system: string, prompt: string) {
    if (system === HISTORICAL_BASELINE_SYSTEM) return historyResponse;
    if (system === NPC_ESTIMATE_SYSTEM) return npcReply(prompt);
    return playerSection(prompt);
  },
};

let db: any;
let registry: any;
let worldRepository: any;
let gameRepository: any;
let relationshipRepository: any;
let countryInitialProfiles: any;
let arsenalRepository: any;
let GameSession: any;

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  ({ worldRepository } = await import('../src/repositories/world.repository'));
  ({ gameRepository } = await import('../src/repositories/game.repository'));
  ({ relationshipRepository } = await import('../src/repositories/relationship.repository'));
  ({ countryInitialProfiles } = await import('../src/repositories/country-initial-profile.repository'));
  ({ arsenalRepository } = await import('../src/repositories/arsenal.repository'));
  worldRepository.createWithRegions({ id: WORLD, name: 'Fixture NPC depot', startDate: '1995-01-01' }, [
    { id: 'dep-home', name: 'Home', color: '#111111', owner: PLAYER, population: 2_000_000, gdp: 20, militaryPower: 20, objects: [], flag: PLAYER, borders: ['dep-north'] },
    { id: 'dep-north', name: 'North', color: '#222222', owner: NEIGHBOUR, population: 4_000_000, gdp: 30, militaryPower: 30, objects: [], flag: NEIGHBOUR, borders: ['dep-home'] },
    { id: 'dep-east', name: 'East', color: '#333333', owner: HOSTILE, population: 3_000_000, gdp: 25, militaryPower: 25, objects: [], flag: HOSTILE },
    { id: 'dep-far', name: 'Far', color: '#444444', owner: REMOTE, population: 5_000_000, gdp: 40, militaryPower: 20, objects: [], flag: REMOTE },
  ]);
  // Ostile nel MONDO (baseline): entra nella selezione NPC insieme al vicino.
  relationshipRepository.initForWorld(WORLD, [{ from: PLAYER, to: HOSTILE, type: 'hostile' }]);
  // Cache delle stime fredda: il test deve provare il bootstrap, non un riuso.
  db.prepare('DELETE FROM game_npc_initial_estimates').run();
  const { initSessionRegistry } = await import('../src/session-registry');
  registry = initSessionRegistry(provider as never);
  ({ GameSession } = await import('../src/game-session'));
});

afterAll(() => {
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TEST_DB + suffix, { force: true });
  } catch { /* tmp */ }
});

/** Riga dell'arsenale, o `null`: la sola esistenza è il fatto sotto test. */
const arsenalRow = (gameId: string, polityId: string): Record<string, number> | null => {
  const row = db.prepare('SELECT units FROM game_arsenals WHERE game_id=? AND polity_id=?')
    .get(gameId, polityId) as { units: string } | undefined;
  return row ? JSON.parse(row.units) : null;
};

/** Lo stesso seed/validazione di `MilitaryService.arsenalUnits`: pezzi del
 * profilo persistito che esistono nel catalogo e sono positivi. */
const expectedDepot = (profile: CountryInitialProfile): Record<string, number> => Object.fromEntries(
  Object.entries(profile.military.equipmentProfile)
    .filter(([id, quantity]) => Boolean(equipmentById(id))
      && Number.isFinite(Number(quantity)) && Number(quantity) > 0)
    .map(([id, quantity]) => [id, Math.round(Number(quantity))]),
);

const writeProfile = (gameId: string, profile: CountryInitialProfile): void => {
  db.prepare('UPDATE game_country_initial_profiles SET profile_json=? WHERE game_id=? AND polity_id=?')
    .run(JSON.stringify(profile), gameId, profile.polityId);
};

/** Partita in guerra AAA–BBB con il fronte già aperto. */
const warSession = () => {
  const { session } = registry.createSession(WORLD, 'Presidente', 'dep-home', '#112233');
  session.diplomacy.matrix().set(PLAYER, NEIGHBOUR, 'hostile');
  session.diplomacy.matrix().set(NEIGHBOUR, PLAYER, 'hostile');
  session.publicFronts();
  return session;
};

/** Deposito persistito **prima** della materializzazione, cache RAM scartata:
 * il fronte deve leggere questa riga, non seminarne una sua. */
const seedDepot = (session: any, units: Record<string, number>): void => {
  arsenalRepository.upsert(session.id, NEIGHBOUR, units, session.currentTurn, session.currentDate);
  (session as any).military.invalidateArsenalCache();
};

const npcUnits = (session: any): any[] => (session as any).operationalStoreFor().unitsForPolity(NEIGHBOUR);

describe('Task 3 — deposito iniziale degli NPC stimati', () => {
  it('persists the estimated NPC depot during bootstrap, before any read', async () => {
    const created = registry.createSession(WORLD, 'Presidente', 'dep-home', '#112233', undefined, true);
    await created.ready;
    const { session, gameId } = created;

    // PRIMA interrogazione della partita: la riga non può nascere da qui.
    const estimated = countryInitialProfiles.get(gameId, NEIGHBOUR)!;
    expect(estimated.provenance.sections?.['military-resources']?.source).toBe('llm-estimate');
    expect(estimated.startDate).toBe('1995-01-01');
    const expected = expectedDepot(estimated);
    expect(Object.keys(expected).length).toBeGreaterThan(0);
    expect(expected.artiglieria).toBe(NPC_ARTIGLIERIA);
    expect(arsenalRow(gameId, NEIGHBOUR)).toEqual(expected);

    // L'altro candidato stimato (ostile) ha la sua riga.
    expect(countryInitialProfiles.get(gameId, HOSTILE)?.provenance.sections?.['military-resources']?.source)
      .toBe('llm-estimate');
    expect(arsenalRow(gameId, HOSTILE)).toEqual(expectedDepot(countryInitialProfiles.get(gameId, HOSTILE)!));

    // Chi non è stato stimato non riceve un deposito inventato.
    expect(countryInitialProfiles.get(gameId, REMOTE)?.provenance.sections?.['military-resources']?.source)
      .toBe('fallback-deterministico');
    expect(arsenalRow(gameId, REMOTE)).toBeNull();

    // Nessuna lettura incidentale cambia la riga dopo il bootstrap.
    session.getNationalAccounts();
    session.getArsenal();
    expect(arsenalRow(gameId, NEIGHBOUR)).toEqual(expected);
  });

  it('never refills a depot that is already persisted, empty or used', async () => {
    const gameId = 'npc-depot-preserved';
    gameRepository.create({ id: gameId, worldId: WORLD, currentTurn: 1, maxTurns: 100, status: 'playing' });
    // Deposito già consumato (5 fucili rimasti) e deposito già svuotato.
    arsenalRepository.upsert(gameId, HOSTILE, { fucili: 5 }, 0, null);
    arsenalRepository.upsert(gameId, NEIGHBOUR, {}, 0, null);

    const session = new GameSession(gameId, WORLD, provider as never);
    await session.initialize('dep-home', 'Presidente', '#112233', undefined, true, { profileDeadlineAt: Date.now() + 60_000 });

    // Le stime sono state accettate: la semina è stata tentata su entrambi.
    expect(countryInitialProfiles.get(gameId, NEIGHBOUR)?.provenance.sections?.['military-resources']?.source)
      .toBe('llm-estimate');
    expect(countryInitialProfiles.get(gameId, HOSTILE)?.provenance.sections?.['military-resources']?.source)
      .toBe('llm-estimate');
    // Il DB resta l'authority: nessun riempimento retroattivo.
    expect(arsenalRow(gameId, NEIGHBOUR)).toEqual({});
    expect(arsenalRow(gameId, HOSTILE)).toEqual({ fucili: 5 });
  });

  it('an old sectionless historical+map profile does not open the estimated seed', async () => {
    const session = warSession();
    const base = countryInitialProfiles.get(session.id, NEIGHBOUR)!;
    // Profilo legacy: nessuna provenienza per sezione e nessuna nota, fonte
    // complessiva `historical+map` — la vecchia helper lo chiamava «stima».
    const legacy: CountryInitialProfile = {
      ...base,
      provenance: { ...base.provenance, source: 'historical+map', sections: undefined, notes: [] },
    };
    expect(countryMilitaryReadinessIsEstimate(legacy)).toBe(true);
    expect(countryProfileSections(legacy)['military-resources']).toBeUndefined();
    writeProfile(session.id, legacy);
    seedDepot(session, { fucili: 5_000, artiglieria: 10 });

    session.warFronts.ensureNpcUnits(30);
    const list = npcUnits(session);
    expect(list.length).toBeGreaterThan(0);
    // Percorso legacy: nessuna ancora di prontezza, nessun pezzo organico
    // assegnato d'ufficio, nomi senza qualificatore di manovra.
    expect(list.every(unit => unit.readinessAnchor === undefined)).toBe(true);
    expect(list.every(unit => unit.readinessAnchorDate === undefined)).toBe(true);
    expect(list.every(unit => unit.equipment.artiglieria === undefined)).toBe(true);
    expect(list.every(unit => /^\d+ª Brigata$/.test(String(unit.name)))).toBe(true);
    // I pezzi organici restano nel deposito: nulla è stato inventato.
    expect(arsenalRow(session.id, NEIGHBOUR)?.artiglieria).toBe(10);
  });

  it('rejects a stale start date even with an explicitly estimated military section', async () => {
    const session = warSession();
    const base = countryInitialProfiles.get(session.id, NEIGHBOUR)!;
    const stale: CountryInitialProfile = {
      ...base,
      startDate: '1980-01-01',
      provenance: {
        ...base.provenance,
        sections: {
          ...(base.provenance.sections ?? {}),
          'military-resources': { source: 'llm-estimate', fallbackFields: [], repairedFields: [] },
        },
      },
    };
    writeProfile(session.id, stale);
    seedDepot(session, { fucili: 5_000, artiglieria: 10 });

    session.warFronts.ensureNpcUnits(30);
    const list = npcUnits(session);
    expect(list.length).toBeGreaterThan(0);
    // La data d'inizio non è quella del mondo: il profilo non appartiene a
    // questa partita e non apre il seed stimato.
    expect(list.every(unit => unit.readinessAnchor === undefined)).toBe(true);
    expect(list.every(unit => unit.equipment.artiglieria === undefined)).toBe(true);
    expect(arsenalRow(session.id, NEIGHBOUR)?.artiglieria).toBe(10);
  });
});
