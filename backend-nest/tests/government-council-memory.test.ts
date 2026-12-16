/**
 * Task 1 — GET /games/:id/government/council-memory sul database reale.
 *
 * Prova l'innesto, non solo il modello puro:
 *  - la risposta legge il ramo head e il mandato derivato server-side;
 *  - memoria di un altro ramo o di un altro mandato non filtra;
 *  - data, turno, revisione e atti firmati sono quelli dello snapshot canonico;
 *  - una vecchia partita senza memoria produce sette schede vuote «in attesa»;
 *  - la GET non scrive nulla e non chiama il provider.
 *
 * Il database è sempre un file temporaneo: mai quello di produzione.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http, { type Server } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const DIRECTORY = fs.mkdtempSync(path.join(os.tmpdir(), 'world-story-council-memory-'));
const DB_PATH = path.join(DIRECTORY, 'test.sqlite');
process.env.OPEN_PAX_DB_PATH = DB_PATH;

const WORLD_ID = 'council-memory-world';
const REGION_ID = `${WORLD_ID}-ITA`;
// Mondo davvero storico: serve alla scorta rimasta dalla semina moderna (cassa
// e debito 2024), che una lettura non deve spacciare per un fatto dell'epoca.
const HISTORICAL_WORLD_ID = 'council-memory-historical-world';
const HISTORICAL_REGION_ID = `${HISTORICAL_WORLD_ID}-SUN`;

let db: any;
let registry: any;
let gameRepository: any;
let worldRepository: any;
let resourceRepository: any;
let ministerMemoryRepository: any;
let mandateFor: typeof import('../src/core/government/MinisterMemory')['mandateFor'];
let session: any;
let gameId: string;
let mainBranch: string;
let otherBranch: string;
let baseUrl: string;
let server: Server;
let providerCalls = 0;

const provider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate(_mechanic?: string, _system?: string, prompt?: string) {
    providerCalls += 1;
    // Bootstrap lento: la finestra `initializing` resta osservabile senza
    // aspettare il profilo. Solo il prompt del profilo paga l'attesa.
    if (typeof prompt === 'string' && prompt.includes('"fallback"')) {
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    return { content: '{}' };
  },
  async stream() { providerCalls += 1; return { content: '{}' }; },
  clearCache() {},
};

function record(over: Record<string, unknown> = {}) {
  return {
    id: 'r1',
    kind: 'queued-decision',
    state: 'queued',
    summary: 'Una decisione registrata',
    refs: { gameDate: '1951-02-01', turn: 2 },
    ...over,
  };
}

async function get(game: string) {
  const response = await fetch(`${baseUrl}/api/games/${game}/government/council-memory`);
  return { status: response.status, body: await response.json() as any };
}

beforeAll(async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.42);
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  const repos = await import('../src/repositories');
  gameRepository = repos.gameRepository;
  worldRepository = repos.worldRepository;
  resourceRepository = repos.resourceRepository;
  ministerMemoryRepository = repos.ministerMemoryRepository;
  ({ mandateFor } = await import('../src/core/government/MinisterMemory'));
  const registryModule = await import('../src/session-registry');
  registryModule.initSessionRegistry(provider);
  registry = registryModule.getSessionRegistry();

  repos.worldRepository.createWithRegions(
    {
      id: WORLD_ID, name: 'Italia 2000', description: 'Fixture', startDate: '2000-01-01',
      basePrompt: 'Fixture', historicalAccuracy: 0.8,
    },
    [{
      id: REGION_ID, name: 'Italia', color: '#009246', owner: 'ITA',
      population: 57_300_000, gdp: 1146, militaryPower: 90, flag: 'ITA',
      coastal: true, borders: [], objects: [],
    }],
  );

  repos.worldRepository.createWithRegions(
    {
      id: HISTORICAL_WORLD_ID, name: 'Mondo 1951', description: 'Fixture storica', startDate: '1951-01-01',
      basePrompt: 'Fixture', historicalAccuracy: 0.8,
    },
    [{
      id: HISTORICAL_REGION_ID, name: 'Unione', color: '#8a2f2f', owner: 'SUN',
      population: 180_000_000, gdp: 400, militaryPower: 80, flag: 'SUN',
      coastal: false, borders: [], objects: [],
    }],
  );

  const created = registry.createSession(WORLD_ID, 'Presidente', REGION_ID, '#009246');
  gameId = created.gameId;
  session = created.session;
  mainBranch = gameRepository.ensureMainBranch(gameId);
  // Il ramo alternativo nasce PRIMA di scrivere la memoria del principale:
  // così i record dei due rami restano distinti e nessun fork li confonde.
  otherBranch = gameRepository.createBranch({
    id: randomUUID(), gameId, name: 'alternativo', parentBranchId: mainBranch,
  }).id;

  session.queueAction('Costruire una scuola a Torino');

  const government = session.getGovernment();
  const polityId = session.getPlayer()?.polityId;
  const mandate = mandateFor('tesoro', government, polityId);

  // Solo il ramo abbandonato: la GET sul ramo head non deve vederlo.
  ministerMemoryRepository.upsertRecords(
    { gameId, branchId: mainBranch, seat: 'tesoro', mandate },
    [record({ id: 'main-only', summary: 'Solo il ramo principale', refs: { gameDate: '1951-01-01', turn: 1 } })],
  );
  // Ramo head, mandato corrente: discussa e poi accodata, con riferimento all'atto.
  ministerMemoryRepository.upsertRecords(
    { gameId, branchId: otherBranch, seat: 'tesoro', mandate },
    [
      record({
        id: 'tesoro-discussa', kind: 'proposal-discussed', state: 'discussed',
        summary: 'Programma di edilizia scolastica', refs: { gameDate: '1951-01-15', turn: 1 },
      }),
      record({
        id: 'tesoro-accodata', kind: 'queued-decision', state: 'queued',
        summary: 'Scuola di Torino accodata',
        refs: { gameDate: '1951-02-01', turn: 2, actId: 'act-scuola', orderId: 'order-scuola' },
      }),
    ],
  );
  // Stessa sedia, altro mandato: non deve comparire.
  ministerMemoryRepository.upsertRecords(
    { gameId, branchId: otherBranch, seat: 'tesoro', mandate: `${mandate}:altro` },
    [record({ id: 'altro-mandato', summary: 'Non deve comparire', refs: { gameDate: '1951-02-02', turn: 2 } })],
  );
  // Altre sedie, per provare che la scheda è per sedia.
  ministerMemoryRepository.upsertRecords(
    { gameId, branchId: otherBranch, seat: 'guerra', mandate: mandateFor('guerra', government, polityId) },
    [record({
      id: 'guerra-respinta', kind: 'proposal-rejected', state: 'rejected',
      summary: 'Ridurre il bilancio militare', reason: 'Il Presidente ha respinto la proposta',
      refs: { gameDate: '1951-03-01', turn: 3 },
    })],
  );
  // Testo tecnico legacy: deve restare nel database ma non nella risposta.
  ministerMemoryRepository.upsertRecords(
    { gameId, branchId: otherBranch, seat: 'interno', mandate: mandateFor('interno', government, polityId) },
    [record({
      id: 'interno-tecnico', kind: 'proposal-discussed', state: 'discussed',
      summary: '{"provider":"ollama","raw":"SEGRETO"}', refs: { gameDate: '1951-04-01', turn: 4 },
    })],
  );

  const routes = await import('../src/routes/games.routes');
  const app = express();
  app.use(express.json());
  app.use('/api/games', routes.gamesRouter);
  server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  vi.restoreAllMocks();
  server?.closeAllConnections();
  if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  try { db?.close(); } catch { /* tmp */ }
  fs.rmSync(DIRECTORY, { recursive: true, force: true });
});

describe('GET /games/:id/government/council-memory — lettura reale', () => {
  it('usa il ramo head, il mandato server-side e lo snapshot canonico', async () => {
    const canonical = session.getVerifiedWorldSnapshot();
    const revision = gameRepository.getWorldRevision(gameId);
    const result = await get(gameId);

    expect(result.status).toBe(200);
    expect(result.body.state.gameId).toBe(gameId);
    expect(result.body.state.branchId).toBe(otherBranch);
    expect(result.body.state.branchId).toBe(canonical.branchId);
    expect(result.body.state.worldRevision).toBe(revision);
    expect(result.body.state.date).toBe(canonical.date);
    expect(result.body.state.turn).toBe(canonical.turn);
    expect(result.body.state.polity).toEqual({ id: canonical.polityId, name: canonical.polityName });
    expect(result.body.state.signedActs.map((act: any) => act.id))
      .toEqual(canonical.recent.signedActs.map(act => act.id));
    expect(result.body.state.signedActs[0]).toMatchObject({
      text: 'Costruire una scuola a Torino', status: 'signed_pending_execution',
    });

    const population = canonical.facts.population.rawValue as number;
    const gdp = canonical.facts.nominalGdpUsdBillions.rawValue as number;
    expect(result.body.state.metrics.population).toBe(population);
    expect(result.body.state.metrics.nominalGdpUsdBillions).toBe(gdp);
    expect(result.body.state.metrics.gdpPerCapitaUsd).toBe(Math.round(gdp * 1_000_000_000 / population));
    expect(result.body.state.metrics.debtRatioPct).toBe(canonical.facts.debtRatioPct.rawValue);
    expect(result.body.state.metrics.monthlyBalanceUsdBillions).toBe(canonical.facts.monthlyBalance.rawValue);
    expect(result.body.state.metrics.treasuryUsdBillions).toBe(canonical.facts.treasury.rawValue);
    // Nessuna sostituzione: la tensione sociale non è il rischio di rivolta.
    expect(result.body.state.metrics.revoltRisk).toBeNull();
    // La coesione è la misura esatta già calcolata dal governo in carica.
    const government = session.getGovernment();
    expect(result.body.state.metrics.governmentCohesion).toBe(government.cohesion);
    expect(Number.isFinite(result.body.state.metrics.governmentCohesion)).toBe(true);
    expect(result.body.state.metrics.governmentCohesion).toBeGreaterThanOrEqual(0);
    expect(result.body.state.metrics.governmentCohesion).toBeLessThanOrEqual(100);
    expect(result.body.state.recentEvents.length).toBeLessThanOrEqual(3);
  });

  it('non fa filtrare memoria di un altro ramo o di un altro mandato', async () => {
    const result = await get(gameId);
    const rendered = JSON.stringify(result.body);
    expect(rendered).not.toContain('main-only');
    expect(rendered).not.toContain('Solo il ramo principale');
    expect(rendered).not.toContain('altro-mandato');
    expect(rendered).not.toContain('Non deve comparire');
    // Il testo tecnico resta nel database ma non entra nella scheda.
    expect(rendered).not.toContain('SEGRETO');
    expect(rendered).not.toContain('ollama');

    const tesoro = result.body.ministers.find((minister: any) => minister.seat === 'tesoro');
    expect(tesoro.memoryCount).toBe(2);
    expect(tesoro.position).toMatchObject({ state: 'queued', summary: 'Scuola di Torino accodata' });
    expect(tesoro.lastProposal).toMatchObject({
      id: 'tesoro-accodata', kind: 'queued-decision', state: 'queued', historical: true,
    });
    expect(tesoro.lastProposal.refs).toMatchObject({ actId: 'act-scuola', orderId: 'order-scuola' });

    const guerra = result.body.ministers.find((minister: any) => minister.seat === 'guerra');
    expect(guerra.lastProposal).toMatchObject({ id: 'guerra-respinta', state: 'rejected' });
    // Respinta la PROPOSTA dal Presidente: non è una posizione «contraria» del ministro.
    expect(guerra.refusal).toBeNull();

    const interno = result.body.ministers.find((minister: any) => minister.seat === 'interno');
    expect(interno.memoryCount).toBe(1);
    // La posizione può venire dal giornale del ramo corrente; mai da memoria o
    // proposte di un altro ramo o mandato (marcatori controllati sopra).
    expect(interno.position?.summary ?? '').not.toContain('Non deve comparire');

    expect(result.body.ministers).toHaveLength(7);
    expect(result.body.ministers.map((minister: any) => minister.seat))
      .toEqual(['tesoro', 'lavori', 'istruzione', 'sanita', 'esteri', 'interno', 'guerra']);
  });

  it('una vecchia partita senza memoria non inventa ricordi e dichiara ogni sedia', async () => {
    const created = registry.createSession(WORLD_ID, 'Vecchio salvataggio', REGION_ID, '#884422');
    gameRepository.ensureMainBranch(created.gameId);
    const result = await get(created.gameId);
    expect(result.status).toBe(200);
    expect(result.body.ministers).toHaveLength(7);
    for (const minister of result.body.ministers) {
      expect(minister.memoryCount).toBe(0);
      expect(minister.promise).toBeNull();
      expect(minister.refusal).toBeNull();
      // Una sedia propone solo con una prova del motore; altrimenti resta in
      // attesa. Mai una scheda senza evidenza.
      expect(minister.waiting).toBe(minister.proposals.length === 0);
    }
  });

  it('non scrive nulla e non chiama il provider', async () => {
    const changes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const before = {
      changes: changes(),
      revision: gameRepository.getWorldRevision(gameId),
      memory: (db.prepare('SELECT COUNT(*) AS n FROM minister_memory').get() as { n: number }).n,
      pending: (db.prepare('SELECT COUNT(*) AS n FROM pending_actions').get() as { n: number }).n,
      providerCalls,
    };
    const result = await get(gameId);
    expect(result.status).toBe(200);
    expect({
      changes: changes(),
      revision: gameRepository.getWorldRevision(gameId),
      memory: (db.prepare('SELECT COUNT(*) AS n FROM minister_memory').get() as { n: number }).n,
      pending: (db.prepare('SELECT COUNT(*) AS n FROM pending_actions').get() as { n: number }).n,
      providerCalls,
    }).toEqual(before);
  });

  it('una partita ancora in inizializzazione risponde 425 senza ricostruire', async () => {
    const created = registry.createSession(
      WORLD_ID, 'Inizializzazione', REGION_ID, '#654321', undefined, true,
    );
    const result = await get(created.gameId);
    expect(result.status).toBe(425);
    expect(result.body).toMatchObject({ bootstrap_status: 'initializing' });
    expect(result.body.error).toMatch(/inizializzazione/i);
    expect(registry.peekLoaded(created.gameId)).toBeNull();
    // Chiude la finestra osservata: nessun bootstrap pendente nel resto del file.
    await created.ready.catch(() => {});
  });

  it('un bootstrap fallito risponde 409 in italiano, senza ricostruire', async () => {
    const failedId = 'council-memory-bootstrap-failed';
    gameRepository.create({
      id: failedId, worldId: WORLD_ID, currentTurn: 1, maxTurns: 100, status: 'playing',
    });
    gameRepository.setBootstrapState(
      failedId, 'failed', 'Inizializzazione del profilo nazionale non riuscita.',
    );
    const result = await get(failedId);
    expect(result.status).toBe(409);
    expect(result.body).toEqual({
      error: 'Inizializzazione del profilo nazionale non riuscita.',
      bootstrap_status: 'failed',
    });
    expect(registry.peekLoaded(failedId)).toBeNull();
  });

  it('una sessione fredda non viene ricostruita: 409, nessuna scrittura SQLite', async () => {
    const created = registry.createSession(WORLD_ID, 'Sessione fredda', REGION_ID, '#224466');
    const coldId = created.gameId;
    // La semina iniziale è asincrona: si attende che sia finita, poi si misura.
    await created.ready.catch(() => {});
    registry.removeSession(coldId);
    expect(registry.peekLoaded(coldId)).toBeNull();

    const changes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    // `findById` non è una lettura pura: idrata le regioni del mondo e può
    // scrivere oggetti geografici alla prima apertura. La rotta fredda non
    // deve nemmeno chiederlo.
    const findGame = vi.spyOn(gameRepository, 'findById');
    const findWorld = vi.spyOn(worldRepository, 'findById');
    const before = changes();
    try {
      const result = await get(coldId);
      expect(result.status).toBe(409);
      expect(result.body).toMatchObject({ code: 'session_cold', retryable: true });
      expect(result.body.error).toMatch(/non ancora caricata/i);
      // La GET non ricostruisce la sessione e non scrive: il client apre la
      // partita con GET /games/:id, che è il percorso che la riscalda.
      expect(changes()).toBe(before);
      expect(findGame).not.toHaveBeenCalled();
      expect(findWorld).not.toHaveBeenCalled();
      expect(registry.peekLoaded(coldId)).toBeNull();
    } finally {
      findGame.mockRestore();
      findWorld.mockRestore();
    }
  });

  it('una scorta mancante non viene seminata da una lettura: nessuna riga, nessuna scrittura', async () => {
    const created = registry.createSession(WORLD_ID, 'Scorta mancante', REGION_ID, '#2f5d8a');
    const id = created.gameId;
    await created.ready.catch(() => {});
    const polityId = created.session.getPlayer()?.polityId;
    // Si toglie la riga **e** la cache già nota: così la GET incontra davvero
    // il percorso «scorta assente», quello che in scrittura la riseminerebbe,
    // invece di un fixture che nasconde il problema restituendo la cache.
    (created.session as any).nationState.invalidateResourceStock(polityId);
    db.prepare('DELETE FROM game_resource_stocks WHERE game_id = ? AND polity_id = ?').run(id, polityId);

    const changes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const snapshot = vi.spyOn(created.session, 'getVerifiedWorldSnapshot');
    const upsert = vi.spyOn(resourceRepository, 'upsert');
    const before = changes();
    try {
      const result = await get(id);
      expect(result.status).toBe(200);
      // Nessuno dei due percorsi vecchi: né lo snapshot caldo che semina
      // (`resourceStock`), né un upsert diretto.
      expect(snapshot).not.toHaveBeenCalled();
      expect(upsert).not.toHaveBeenCalled();
      expect(changes()).toBe(before);
      const rows = db.prepare('SELECT COUNT(*) AS n FROM game_resource_stocks WHERE game_id = ?')
        .get(id) as { n: number };
      expect(rows.n).toBe(0);
      // Il fatto manca: la metrica è `null`, non uno zero inventato.
      expect(result.body.state.metrics.treasuryUsdBillions).toBeNull();
      expect(result.body.state.metrics.debtRatioPct).toBeNull();
    } finally {
      snapshot.mockRestore();
      upsert.mockRestore();
    }
  });

  it('una scorta storica valida si legge proiettata ma resta nel database: riga intatta, nessun salvataggio', async () => {
    const created = registry.createSession(WORLD_ID, 'Scorta sporca', REGION_ID, '#6b4f1d');
    const id = created.gameId;
    await created.ready.catch(() => {});
    const polityId = created.session.getPlayer()?.polityId;
    // Titolo ereditato con data 1951 in un mondo che parte nel 2000: la
    // bonifica d'epoca di `peekResourceStock` lo riscriverebbe. La lettura del
    // Consiglio lo **proietta** (data sulla scala del mondo) ma non lo salva.
    const dirty = {
      money: 40, food: 1, clothing: 0, weapons: 0, fuel: 0, research: 0,
      debts: [{
        id: 'debt-inherited-old', label: 'Debito ereditato 10 anni', principal: 10,
        annualRatePct: 3.5, issuedDate: '1951-01-01', maturityDate: '1961-01-01', termYears: 10,
      }],
      technologies: [],
    };
    (created.session as any).nationState.invalidateResourceStock(polityId);
    db.prepare('UPDATE game_resource_stocks SET stock = ? WHERE game_id = ? AND polity_id = ?')
      .run(JSON.stringify(dirty), id, polityId);

    const changes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const snapshot = vi.spyOn(created.session, 'getVerifiedWorldSnapshot');
    const upsert = vi.spyOn(resourceRepository, 'upsert');
    const before = changes();
    try {
      const result = await get(id);
      expect(result.status).toBe(200);
      expect(snapshot).not.toHaveBeenCalled();
      expect(upsert).not.toHaveBeenCalled();
      expect(changes()).toBe(before);
      // La riga è intatta: nessuna bonifica persistita da una lettura.
      const row = db.prepare('SELECT stock FROM game_resource_stocks WHERE game_id = ? AND polity_id = ?')
        .get(id, polityId) as { stock: string };
      expect(JSON.parse(row.stock).debts[0].issuedDate).toBe('1951-01-01');
      // La tesoreria è comunque quella conosciuta: nessuna risemina.
      expect(result.body.state.metrics.treasuryUsdBillions).toBe(40);
      // La proiezione non è nemmeno messa in cache: la prossima lettura
      // riparte dalla riga persistita.
      expect((created.session as any).nationState.peekStockCached(polityId)).toBeNull();
    } finally {
      snapshot.mockRestore();
      upsert.mockRestore();
    }
  });

  it('una semina moderna in un salvataggio storico non diventa un fatto verificato', async () => {
    const created = registry.createSession(HISTORICAL_WORLD_ID, 'Scorta 2024', HISTORICAL_REGION_ID, '#8a2f2f');
    const id = created.gameId;
    await created.ready.catch(() => {});
    const polityId = created.session.getPlayer()?.polityId;
    // Partita precedente alla tabella dei profili iniziali: nessuna riga
    // profilo. La scorta rimasta è quindi una semina **moderna** (cassa e
    // debito su scala 2024) in un mondo del 1951: i percorsi di scrittura la
    // riseminerebbero dai dati dell'epoca, una lettura non può.
    db.prepare('DELETE FROM game_country_initial_profiles WHERE game_id = ?').run(id);
    (created.session as any).initialProfileCache = undefined;
    (created.session as any).nationState.invalidateResourceStock(polityId);
    const legacy = {
      money: 1200, food: 90, clothing: 20, weapons: 3, fuel: 2, research: 0,
      debts: [{
        id: 'debt-inherited-2024', label: 'Debito ereditato 10 anni', principal: 2500,
        annualRatePct: 4.2, issuedDate: '2024-01-01', maturityDate: '2034-01-01', termYears: 10,
      }],
      technologies: [],
    };
    db.prepare('UPDATE game_resource_stocks SET stock = ? WHERE game_id = ? AND polity_id = ?')
      .run(JSON.stringify(legacy), id, polityId);

    const changes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const snapshot = vi.spyOn(created.session, 'getVerifiedWorldSnapshot');
    const upsert = vi.spyOn(resourceRepository, 'upsert');
    const before = changes();
    try {
      const result = await get(id);
      expect(result.status).toBe(200);
      expect(snapshot).not.toHaveBeenCalled();
      expect(upsert).not.toHaveBeenCalled();
      expect(changes()).toBe(before);
      // Cassa e debito della riga 2024 non sono fatti verificati del 1951:
      // meglio l'assenza che un numero inventato.
      expect(result.body.state.metrics.treasuryUsdBillions).toBeNull();
      expect(result.body.state.metrics.debtRatioPct).toBeNull();
      const row = db.prepare('SELECT stock FROM game_resource_stocks WHERE game_id = ? AND polity_id = ?')
        .get(id, polityId) as { stock: string };
      expect(JSON.parse(row.stock).money).toBe(1200);
      expect(JSON.parse(row.stock).debts).toHaveLength(1);
      // La riga è leggibile: il fatto manca per **classificazione d'epoca**, non
      // per un errore di lettura. La stessa riga, letta in scrittura, sarebbe
      // riseminata dai dati del 1951.
      expect((created.session as any).nationState.peekResourceStock(polityId, { repair: false })).toBeNull();
      expect((created.session as any).nationState.peekStockCached(polityId)).toBeNull();
    } finally {
      snapshot.mockRestore();
      upsert.mockRestore();
    }
  });

  it('una partita inesistente risponde in italiano, senza materializzare il mondo', async () => {
    const findGame = vi.spyOn(gameRepository, 'findById');
    const findWorld = vi.spyOn(worldRepository, 'findById');
    try {
      const result = await get('partita-inesistente');
      expect(result.status).toBe(404);
      expect(result.body).toEqual({ error: 'Partita non trovata' });
      expect(findGame).not.toHaveBeenCalled();
      expect(findWorld).not.toHaveBeenCalled();
    } finally {
      findGame.mockRestore();
      findWorld.mockRestore();
    }
  });
});
