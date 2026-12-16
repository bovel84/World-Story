/**
 * Task D1 — La misura del Tesoro nella API reale.
 * ================================================
 *
 * Prove su SQLite temporaneo e `GameSession` reale (provider finto):
 *  - la richiesta esplicita `kind: 'debt_retirement'` produce i sei campi dai
 *    numeri del motore, con costo/effetto coerenti e prima data utile;
 *  - il protocollo precedente (kind omesso) resta la preparazione storica;
 *  - se la misura non è sostenibile o la partita è strict, nessuna scheda;
 *  - «Modifica» cambia solo l'importo al centesimo entro il preventivo corrente;
 *  - la firma accoda **e** registra l'atto nella stessa transazione: un errore
 *    non lascia né coda né effetto, in DB o in RAM;
 *  - il replay esatto non riregistra e non riquotizza;
 *  - dopo un TurnPipeline reale la GET espone la ricevuta provata (solo numeri
 *    e date persistiti), mentre un atto storico senza effetto resta `unknown`.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http, { type Server } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ResourceStock } from '../src/core/simulation/MaterialEconomy';

const DIRECTORY = fs.mkdtempSync(path.join(os.tmpdir(), 'world-story-council-retirement-'));
const DB_PATH = path.join(DIRECTORY, 'test.sqlite');
process.env.OPEN_PAX_DB_PATH = DB_PATH;

const WORLD_ID = 'council-retirement-world';
const REGION_ID = `${WORLD_ID}-ITA`;
const START_DATE = '2000-01-01';
const FIRST_CLOSE = '2000-01-31';

let db: any;
let repos: any;
let acts: any;
let registry: any;
let gameRepository: any;
let baseUrl: string;
let server: Server;
let providerCalls = 0;
let eventsPerJump = 1;
let outcomeForActionId: string | null = null;

interface Fixture {
  gameId: string;
  session: any;
  polityId: string;
  branchId: string;
}

/** Cassa 22,92 mld, titoli 1.249,14 mld: il preventivo è 1,00 mld. */
function goldenStock(over: Partial<ResourceStock> = {}): ResourceStock {
  return {
    money: 22.92,
    debts: [
      {
        id: 'debt-a', label: 'Titolo 10 anni', principal: 900, annualRatePct: 4.5,
        issuedDate: '1998-01-01', maturityDate: '2012-01-01', termYears: 10,
      },
      {
        id: 'debt-b', label: 'Titolo 15 anni', principal: 349.14, annualRatePct: 2,
        issuedDate: '1998-01-01', maturityDate: '2015-01-01', termYears: 15,
      },
    ],
    food: 100, clothing: 100, weapons: 100, fuel: 100, research: 0, technologies: [],
    ...over,
  };
}

const provider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate(mechanic: string) {
    providerCalls += 1;
    if (mechanic === 'converter') {
      return { content: JSON.stringify({ type: 'action', text: 'ordine convertito' }) };
    }
    return { content: JSON.stringify({ type: 'develop', description: '', priority: 1 }) };
  },
  async stream(mechanic: string, _system: string, _user: string, onToken: (n: number) => void) {
    providerCalls += 1;
    if (mechanic !== 'jump') throw new Error(`Unexpected streamed mechanic: ${mechanic}`);
    const events = eventsPerJump >= 2
      ? [
        { headline: 'Prima svolta', description: 'Primo evento del periodo.', date: '2000-01-15', mapChanges: [] },
        { headline: 'Seconda svolta', description: 'Secondo evento del periodo.', date: '2000-01-25', mapChanges: [] },
      ]
      : [
        { headline: 'Svolta del periodo', description: 'Evento del percorso ordinario.', date: '2000-01-15', mapChanges: [] },
      ];
    const content = JSON.stringify({
      events,
      narration: 'Fixture',
      worldChanges: { regionOwners: {}, regionColors: {} },
      voided: [],
      startChat: [],
      relationshipChanges: [],
      actionOutcomes: outcomeForActionId
        ? [{ actionId: outcomeForActionId, status: 'accepted', summary: 'Il Tesoro procede come firmato.' }]
        : [],
    });
    onToken(content.length);
    return { content };
  },
  clearCache() {},
};

async function api(method: 'GET' | 'POST', pathname: string, body?: unknown) {
  const response = await fetch(`${baseUrl}/api/games/${pathname}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) as any : null };
}

function setStock(fixture: Fixture, stock: ResourceStock): void {
  repos.resourceRepository.upsert(
    fixture.gameId, fixture.polityId, stock, fixture.session.getCurrentTurn(), fixture.session.getCurrentDate(),
  );
  fixture.session.nationState.invalidateResourceStock(fixture.polityId);
}

function stockOf(fixture: Fixture): ResourceStock {
  return repos.resourceRepository.get(fixture.gameId, fixture.polityId)!.stock;
}

async function freshGame(label: string, stock: ResourceStock = goldenStock()): Promise<Fixture> {
  eventsPerJump = 1;
  outcomeForActionId = null;
  const created = registry.createSession(WORLD_ID, label, REGION_ID, '#009246');
  gameRepository.ensureMainBranch(created.gameId);
  await created.ready.catch(() => {});
  const fixture: Fixture = {
    gameId: created.gameId,
    session: created.session,
    polityId: created.region.polityId,
    branchId: gameRepository.getHeadBranch(created.gameId),
  };
  setStock(fixture, stock);
  providerCalls = 0;
  return fixture;
}

function anchorOf(fixture: Fixture) {
  return {
    branchId: fixture.branchId,
    turn: fixture.session.getCurrentTurn(),
    worldRevision: gameRepository.getWorldRevision(fixture.gameId),
  };
}

async function proposalContext(gameId: string) {
  const read = await api('GET', `${gameId}/government/council-proposals?seat=tesoro`);
  expect(read.status).toBe(200);
  return read.body;
}

function createBody(context: any, over: Record<string, unknown> = {}) {
  return {
    seat: 'tesoro',
    branchId: context.branchId,
    turn: context.turn,
    worldRevision: context.worldRevision,
    queueVersion: context.queueVersion,
    ...over,
  };
}

function decisionBody(context: any, version: number, decision: string, over: Record<string, unknown> = {}) {
  return {
    seat: 'tesoro',
    branchId: context.branchId,
    turn: context.turn,
    worldRevision: context.worldRevision,
    version,
    decision,
    ...over,
  };
}

function signBody(context: any, version: number) {
  return {
    seat: 'tesoro',
    branchId: context.branchId,
    turn: context.turn,
    worldRevision: context.worldRevision,
    version,
  };
}

function gamePendingCount(gameId: string) {
  return (db.prepare('SELECT COUNT(*) AS n FROM pending_actions WHERE game_id = ?')
    .get(gameId) as { n: number }).n;
}

function councilCount(gameId: string) {
  return (db.prepare('SELECT COUNT(*) AS n FROM council_proposals WHERE game_id = ? AND archived_at IS NULL')
    .get(gameId) as { n: number }).n;
}

function councilRow(id: string) {
  return db.prepare('SELECT * FROM council_proposals WHERE id = ?').get(id) as any;
}

function effectsOf(gameId: string) {
  return db.prepare('SELECT * FROM council_treasury_effects WHERE game_id = ? ORDER BY action_id ASC')
    .all(gameId) as any[];
}

function totalChanges() {
  return (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
}

beforeAll(async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.42);
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  repos = await import('../src/repositories');
  const actsModule = await import('../src/repositories/council-treasury-act.repository');
  acts = { ...actsModule, ...actsModule.councilTreasuryActRepository };
  gameRepository = repos.gameRepository;
  repos.worldRepository.createWithRegions(
    {
      id: WORLD_ID, name: 'Italia 2000', description: 'Fixture', startDate: START_DATE,
      basePrompt: 'Fixture', historicalAccuracy: 0.8,
    },
    [{
      id: REGION_ID, name: 'Italia', color: '#009246', owner: 'ITA',
      population: 57_300_000, gdp: 1146, militaryPower: 90, flag: 'ITA',
      coastal: true, borders: [], objects: [],
    }],
  );
  const registryModule = await import('../src/session-registry');
  registryModule.initSessionRegistry(provider);
  registry = registryModule.getSessionRegistry();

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

describe('D1 — misura, creazione esplicita e protocollo precedente', () => {
  it('espone la misura solo da una scorta conosciuta, senza scrivere e senza provider', async () => {
    const fixture = await freshGame('Misura del Tesoro');
    const before = totalChanges();
    const context = await proposalContext(fixture.gameId);
    expect(totalChanges()).toBe(before);
    expect(providerCalls).toBe(0);

    expect(context).toMatchObject({
      seat: 'tesoro',
      polityId: fixture.polityId,
      branchId: fixture.branchId,
      strict: false,
      proposals: [],
      treasuryActs: [],
    });
    expect(context.measure).toMatchObject({
      kind: 'debt_retirement',
      amountMld: 1,
      maxAmountMld: 1,
      earliestDate: '2000-01-02',
      cashBeforeMld: 22.92,
      grossDebtBeforeMld: 1249.14,
    });
    expect(context.measure.explanation.split(/\s+/).filter(Boolean).length)
      .toBeLessThanOrEqual(80);
    expect(context.measure.explanation).toContain('1,00 mld');
    // Il criterio del SOLO tetto è un campo additivo del server: nessun saldo
    // previsto, così non descrive una simulazione diversa dall'importo scelto.
    expect(typeof context.measure.maxExplanation).toBe('string');
    expect(context.measure.maxExplanation).toContain('5%');
    expect(context.measure.maxExplanation).toContain('1%');
    expect(context.measure.maxExplanation).toContain('1,00 mld');
    expect(context.measure.maxExplanation).not.toContain('21,92');
    expect(context.measure.maxExplanation).not.toContain('1.248,14');
    expect(context.measure.maxExplanation).not.toContain('cassa scende');
    expect(context.measure.maxExplanation.split(/\s+/).filter(Boolean).length)
      .toBeLessThanOrEqual(80);
  });

  it('senza titoli o cassa non inventa una misura: `retirement_unavailable`, nessuna riga', async () => {
    const fixture = await freshGame('Nessuna misura', goldenStock({ money: 0, debts: [] }));
    const initial = councilCount(fixture.gameId);
    const context = await proposalContext(fixture.gameId);
    expect(context.measure).toBeNull();

    const refused = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context, { kind: 'debt_retirement' }));
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'retirement_unavailable' });
    expect(refused.body.error).toMatch(/misura|rimborso/i);
    expect(councilCount(fixture.gameId)).toBe(initial);
    expect(gamePendingCount(fixture.gameId)).toBe(0);
  });

  it('in strict la misura è rifiutata esplicitamente, senza creare una scheda', async () => {
    const fixture = await freshGame('Strict Tesoro');
    const initial = councilCount(fixture.gameId);
    db.prepare('UPDATE games SET economy_mode = ? WHERE id = ?').run('strict', fixture.gameId);
    const context = await proposalContext(fixture.gameId);
    expect(context.strict).toBe(true);
    expect(context.measure).toBeNull();

    const refused = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context, { kind: 'debt_retirement' }));
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'retirement_unavailable' });
    expect(councilCount(fixture.gameId)).toBe(initial);
  });

  it('crea sei campi misurati, deduplica e conserva il vecchio protocollo senza kind', async () => {
    const fixture = await freshGame('Creazione misurata');
    const initial = councilCount(fixture.gameId);
    const context = await proposalContext(fixture.gameId);

    const created = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context, { kind: 'debt_retirement' }));
    expect(created.status).toBe(200);
    expect(created.body.created).toBe(true);
    const proposal = created.body.proposal;
    expect(proposal.intentKey).toBe('tesoro rimborso nominale');
    expect(proposal).toMatchObject({
      seat: 'tesoro', status: 'proposed', version: 1, actionId: null,
      execution: { state: 'planned', actionId: null, amountMld: null, receipt: null },
    });
    expect(Object.keys(proposal.content).sort()).toEqual(
      ['action', 'cost', 'expectedEffect', 'problem', 'risk', 'title'].sort(),
    );
    expect(proposal.content.title.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(8);
    expect(proposal.content.action).toBe(acts.formatTreasuryRetirementActionText(1));
    expect(proposal.content.cost).toContain('1,00');
    // Il Problema cita UN debito lordo misurato, dalla STESSA istantanea
    // dell'effetto atteso: non un saldo previsto né un'altra cifra.
    expect(proposal.content.problem).toContain('1.249,14');
    expect(proposal.content.problem).not.toContain('1.248,14');
    expect(proposal.content.problem).not.toContain('22,92');
    expect(proposal.content.problem).not.toContain('21,92');
    expect(proposal.content.problem).not.toContain('1,00');
    expect(proposal.content.expectedEffect).toContain('1.249,14');
    expect(proposal.content.expectedEffect).toContain('1.248,14');
    expect(proposal.content.expectedEffect).toContain('-1,00');
    expect(proposal.content.expectedEffect).toContain('prima chiusura utile dal 2 gennaio 2000');
    expect(proposal.content.risk).toMatch(/netto/i);
    const words = Object.values(proposal.content)
      .filter((value): value is string => typeof value === 'string')
      .join(' ').split(/\s+/).filter(Boolean).length;
    expect(words).toBeLessThanOrEqual(120);
    expect(created.body.measure).toMatchObject({ kind: 'debt_retirement', amountMld: 1, maxAmountMld: 1 });
    expect(gamePendingCount(fixture.gameId)).toBe(0);
    expect(stockOf(fixture).money).toBe(22.92);

    const repeated = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context, { kind: 'debt_retirement' }));
    expect(repeated.status).toBe(200);
    expect(repeated.body.created).toBe(false);
    expect(repeated.body.proposal.id).toBe(proposal.id);
    expect(repeated.body.proposal.content).toEqual(proposal.content);

    // Il client storico non manda `kind`: resta la preparazione, con costo nullo.
    const legacy = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context));
    expect(legacy.status).toBe(200);
    expect(legacy.body.proposal.content.title).toContain('Preparare');
    expect(legacy.body.proposal.content.cost).toBeNull();
    expect(legacy.body.proposal.content.expectedEffect).toBeNull();
    expect(legacy.body.proposal.id).not.toBe(proposal.id);
    expect(councilCount(fixture.gameId)).toBe(initial + 1 + Number(legacy.body.created));
  });
});

describe('D1 — modifica dell’importo e approvazione', () => {
  it('cambia solo l’importo al centesimo entro il preventivo, senza accodare', async () => {
    const fixture = await freshGame('Modifica importo');
    const context = await proposalContext(fixture.gameId);
    const created = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context, { kind: 'debt_retirement' }));
    const proposalId = created.body.proposal.id;

    const modified = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 1, 'modify', { amountMld: 0.5 }));
    expect(modified.status).toBe(200);
    expect(modified.body.proposal).toMatchObject({ id: proposalId, status: 'proposed', version: 2 });
    expect(modified.body.proposal.content.action).toBe(acts.formatTreasuryRetirementActionText(0.5));
    // La modifica riparte dall'istantanea corrente: il Problema continua a
    // citare il debito lordo misurato (lo stesso da cui parte l'effetto).
    expect(modified.body.proposal.content.problem).toContain('1.249,14');
    expect(modified.body.proposal.content.problem).not.toContain('1.248,64');
    expect(modified.body.proposal.content.cost).toContain('0,50');
    expect(modified.body.proposal.content.expectedEffect).toContain('-0,50');
    expect(modified.body.proposal.content.expectedEffect).toContain('1.248,64');
    expect(gamePendingCount(fixture.gameId)).toBe(0);
    expect(fixture.session.getPendingActions()).toHaveLength(0);

    const above = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 2, 'modify', { amountMld: 1.01 }));
    expect(above.status).toBe(409);
    expect(above.body).toMatchObject({ code: 'amount_above_quote' });
    expect(councilRow(proposalId)).toMatchObject({ status: 'proposed', version: 2 });
    expect(JSON.parse(councilRow(proposalId).content_json).action)
      .toBe(acts.formatTreasuryRetirementActionText(0.5));

    const notCent = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 2, 'modify', { amountMld: 0.005 }));
    expect(notCent.status).toBe(400);
    expect(notCent.body).toMatchObject({ code: 'invalid_amount' });

    const text = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 2, 'modify', { actionText: 'Testo libero non ammesso' }));
    expect(text.status).toBe(400);
    expect(text.body).toMatchObject({ code: 'content_not_allowed' });

    const approved = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 2, 'approve'));
    expect(approved.status).toBe(200);
    expect(approved.body.proposal).toMatchObject({ id: proposalId, status: 'approved', version: 3 });
    expect(gamePendingCount(fixture.gameId)).toBe(0);
    expect(fixture.session.getPendingActions()).toHaveLength(0);
  });

  it('la modifica storica conserva il testo e rifiuta un importo fuori tipo', async () => {
    const fixture = await freshGame('Modifica storica');
    const context = await proposalContext(fixture.gameId);
    const created = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context));
    const proposalId = created.body.proposal.id;

    const amount = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 1, 'modify', { amountMld: 0.5 }));
    expect(amount.status).toBe(400);
    expect(amount.body).toMatchObject({ code: 'amount_not_allowed' });

    const modified = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 1, 'modify', { actionText: '  Riprogrammare   il rientro del debito  ' }));
    expect(modified.status).toBe(200);
    expect(modified.body.proposal.content.action).toBe('Riprogrammare il rientro del debito');
    expect(modified.body.proposal.content.cost).toBeNull();
    expect(modified.body.proposal.content.expectedEffect).toBeNull();
  });
});

describe('D1 — firma transazionale, replay e ricevuta', () => {
  it('se il preventivo è cambiato fra approvazione e firma, non firma né accoda', async () => {
    const fixture = await freshGame('Preventivo cambiato');
    const context = await proposalContext(fixture.gameId);
    const created = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context, { kind: 'debt_retirement' }));
    const proposalId = created.body.proposal.id;
    await api('POST', `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 1, 'approve'));

    // Il preventivo corrente scende a 0,50: l'importo approvato (1,00) non è più coperto.
    setStock(fixture, goldenStock({ money: 10 }));
    const refused = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/sign`,
      signBody(context, 2));
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'amount_above_quote' });
    expect(councilRow(proposalId)).toMatchObject({ status: 'approved', version: 2, action_id: null });
    expect(gamePendingCount(fixture.gameId)).toBe(0);
    expect(fixture.session.getPendingActions()).toHaveLength(0);
    expect(effectsOf(fixture.gameId)).toHaveLength(0);

    // Con la copertura ripristinata la stessa firma riesce una volta sola.
    setStock(fixture, goldenStock());
    const signed = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/sign`,
      signBody(context, 2));
    expect(signed.status).toBe(200);
    expect(signed.body.replayed).toBe(false);
    expect(signed.body.proposal).toMatchObject({
      id: proposalId, status: 'signed', version: 3, actionId: signed.body.actionId,
      execution: { state: 'queued', amountMld: 1, receipt: null },
    });
    expect(gamePendingCount(fixture.gameId)).toBe(1);
    const effect = effectsOf(fixture.gameId)[0];
    expect(effect).toMatchObject({
      action_id: signed.body.actionId,
      branch_id: fixture.branchId,
      polity_id: fixture.polityId,
      amount_cents: 100,
      signed_date: START_DATE,
      status: 'pending',
      applied_date: null,
      receipt_json: null,
    });
  }, 60_000);

  it('un errore nel registro della firma annulla coda, journal ed effetto', async () => {
    const fixture = await freshGame('Rollback della registrazione');
    const context = await proposalContext(fixture.gameId);
    const created = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context, { kind: 'debt_retirement' }));
    const proposalId = created.body.proposal.id;
    await api('POST', `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 1, 'approve'));

    db.exec(`
      CREATE TRIGGER council_treasury_insert_failure
      BEFORE INSERT ON council_treasury_effects
      BEGIN
        SELECT RAISE(ABORT, 'council_treasury_insert_test_failure');
      END;
    `);
    try {
      const failed = await api('POST',
        `${fixture.gameId}/government/council-proposals/${proposalId}/sign`,
        signBody(context, 2));
      expect(failed.status).toBe(500);
      expect(failed.body.error).toMatch(/firma/i);
      expect(councilRow(proposalId)).toMatchObject({ status: 'approved', version: 2, action_id: null });
      expect(gamePendingCount(fixture.gameId)).toBe(0);
      expect(fixture.session.getPendingActions()).toHaveLength(0);
      expect(effectsOf(fixture.gameId)).toHaveLength(0);
    } finally {
      db.exec('DROP TRIGGER IF EXISTS council_treasury_insert_failure');
    }

    // Senza guasto la stessa firma riesce, con un solo ordine e un solo effetto.
    const retried = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/sign`,
      signBody(context, 2));
    expect(retried.status).toBe(200);
    expect(gamePendingCount(fixture.gameId)).toBe(1);
    expect(fixture.session.getPendingActions()).toHaveLength(1);
    expect(effectsOf(fixture.gameId)).toHaveLength(1);
  }, 60_000);

  it('il replay esatto non riregistra né riquotizza dopo un cambiamento di scorta', async () => {
    const fixture = await freshGame('Replay senza ricontrollo');
    const context = await proposalContext(fixture.gameId);
    const created = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context, { kind: 'debt_retirement' }));
    const proposalId = created.body.proposal.id;
    await api('POST', `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 1, 'approve'));
    const signed = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/sign`,
      signBody(context, 2));
    expect(signed.status).toBe(200);
    const actionId = signed.body.actionId;

    // Il tempo è passato e la scorta non è più misurabile: un retry identico
    // non deve richiedere un nuovo preventivo né registrare un secondo atto.
    const progressed = acts.settle({
      gameId: fixture.gameId,
      branchId: fixture.branchId,
      polityId: fixture.polityId,
      actionId,
      endDate: FIRST_CLOSE,
      turn: 2,
    });
    expect(progressed).toMatchObject({ ok: true, replayed: false });
    const receiptBefore = effectsOf(fixture.gameId)[0].receipt_json;
    expect(receiptBefore).not.toBeNull();
    setStock(fixture, goldenStock({ money: 0, debts: [] }));

    const replay = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/sign`,
      signBody(context, 2));
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ replayed: true, actionId });
    expect(replay.body.proposal.execution).toMatchObject({
      state: 'applied', actionId, amountMld: 1,
    });
    expect(effectsOf(fixture.gameId)).toHaveLength(1);
    expect(effectsOf(fixture.gameId)[0].receipt_json).toBe(receiptBefore);
    expect(gamePendingCount(fixture.gameId)).toBe(1);
  }, 60_000);

  it('dopo il TurnPipeline reale la GET espone la ricevuta provata', async () => {
    const fixture = await freshGame('Ricevuta dal turno');
    const context = await proposalContext(fixture.gameId);
    const created = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context, { kind: 'debt_retirement' }));
    const proposalId = created.body.proposal.id;
    await api('POST', `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 1, 'approve'));
    const signed = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/sign`,
      signBody(context, 2));
    expect(signed.status).toBe(200);
    const actionId = signed.body.actionId;

    const processed = await fixture.session.processAllPendingActions(30);
    expect(Array.isArray(processed)).toBe(true);
    const order = (processed as any[]).find(item => item.id === actionId);
    expect(order.status).toBe('completed');
    expect(order.result.settlement).toBeUndefined();

    const effect = effectsOf(fixture.gameId)[0];
    expect(effect).toMatchObject({ status: 'applied', applied_date: FIRST_CLOSE });
    const receipt = JSON.parse(effect.receipt_json);
    expect(receipt).toMatchObject({
      actionId,
      polityId: fixture.polityId,
      signedDate: START_DATE,
      appliedDate: FIRST_CLOSE,
      amountMld: 1,
      grossDebtAfterMld: 1248.14,
    });

    const after = await proposalContext(fixture.gameId);
    expect(after.treasuryActs).toHaveLength(1);
    expect(after.treasuryActs[0]).toMatchObject({
      state: 'applied',
      actionId,
      amountMld: 1,
      signedDate: START_DATE,
      appliedDate: FIRST_CLOSE,
    });
    const projected = after.treasuryActs[0].receipt!;
    expect(projected).toMatchObject({
      actionId,
      amountMld: 1,
      grossDebtBeforeMld: 1249.14,
      grossDebtAfterMld: 1248.14,
      netDebtBeforeMld: receipt.netDebtBeforeMld,
      netDebtAfterMld: receipt.netDebtBeforeMld,
    });
    // I saldi di cassa sono quelli realmente misurati alla chiusura, non 22,92:
    // l'avanzamento ordinario del periodo li ha già mossi. La prova è la stessa
    // della ricevuta persistita e la cassa finale è quella della scorta.
    expect(projected.cashBeforeMld).toBe(receipt.cashBeforeMld);
    expect(projected.cashAfterMld).toBe(receipt.cashAfterMld);
    expect(projected.cashAfterMld).toBe(stockOf(fixture).money);
    expect(projected.cashBeforeMld - projected.cashAfterMld).toBeCloseTo(1, 9);
    expect(after.proposals[0]).toMatchObject({
      id: proposalId,
      status: 'signed',
      actionId,
      queueState: null,
      execution: {
        state: 'applied',
        actionId,
        amountMld: 1,
        signedDate: START_DATE,
        appliedDate: FIRST_CLOSE,
      },
    });
    expect(after.proposals[0].execution.receipt.retired[0].label).toBe('Titolo 10 anni');

    // Un turno successivo non produce una seconda ricevuta né un secondo addebito.
    await fixture.session.processAllPendingActions(30);
    expect(effectsOf(fixture.gameId)).toHaveLength(1);
    expect(effectsOf(fixture.gameId)[0].receipt_json).toBe(effect.receipt_json);
  }, 60_000);

  it('un rifiuto economico reale si legge come `skipped`, senza ricevuta inventata', async () => {
    const fixture = await freshGame('Rifiuto dal turno');
    const context = await proposalContext(fixture.gameId);
    const created = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context, { kind: 'debt_retirement' }));
    const proposalId = created.body.proposal.id;
    await api('POST', `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 1, 'approve'));
    const signed = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/sign`,
      signBody(context, 2));
    expect(signed.status).toBe(200);

    // Dopo la firma i titoli eleggibili spariscono: il motore puro rifiuta e
    // l'atto diventa terminale senza muovere cassa né conservare una ricevuta.
    setStock(fixture, goldenStock({ debts: [] }));
    await fixture.session.processAllPendingActions(30);

    const after = await proposalContext(fixture.gameId);
    expect(after.treasuryActs).toHaveLength(1);
    expect(after.treasuryActs[0]).toMatchObject({
      state: 'skipped',
      actionId: signed.body.actionId,
      amountMld: 1,
      signedDate: START_DATE,
      appliedDate: null,
      receipt: null,
    });
    expect(after.proposals[0].execution).toMatchObject({
      state: 'skipped',
      actionId: signed.body.actionId,
      appliedDate: null,
      receipt: null,
    });
    expect(effectsOf(fixture.gameId)[0]).toMatchObject({
      status: 'skipped', applied_date: null, receipt_json: null,
    });
  }, 60_000);

  it('una firma storica senza effetto tipizzato resta `unknown`, non un falso eseguito', async () => {
    const fixture = await freshGame('Storico senza ricevuta');
    const context = await proposalContext(fixture.gameId);
    const created = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context));
    const proposalId = created.body.proposal.id;
    await api('POST', `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 1, 'approve'));
    const signed = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/sign`,
      signBody(context, 2));
    expect(signed.status).toBe(200);
    expect(effectsOf(fixture.gameId)).toHaveLength(0);

    const after = await proposalContext(fixture.gameId);
    expect(after.treasuryActs).toEqual([]);
    expect(after.proposals[0]).toMatchObject({
      id: proposalId,
      status: 'signed',
      actionId: signed.body.actionId,
      execution: {
        state: 'unknown',
        actionId: signed.body.actionId,
        amountMld: null,
        signedDate: null,
        appliedDate: null,
        receipt: null,
      },
    });
  }, 60_000);
});

describe('D1 — la misura resta leggibile dopo la firma', () => {
  it('se la scorta non è più misurabile, la GET mostra la storia firmata ma non una nuova scheda', async () => {
    const fixture = await freshGame('Storia leggibile');
    const context = await proposalContext(fixture.gameId);
    const created = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context, { kind: 'debt_retirement' }));
    const proposalId = created.body.proposal.id;
    await api('POST', `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 1, 'approve'));
    const signed = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/sign`,
      signBody(context, 2));
    expect(signed.status).toBe(200);

    setStock(fixture, goldenStock({ money: 0, debts: [] }));
    const after = await proposalContext(fixture.gameId);
    expect(after.measure).toBeNull();
    const retirement = after.proposals.filter((p: any) => p.intentKey === 'tesoro rimborso nominale');
    expect(retirement).toHaveLength(1);
    expect(retirement[0]).toMatchObject({
      id: proposalId, status: 'signed', actionId: signed.body.actionId,
    });

    const initial = councilCount(fixture.gameId);
    const refused = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(after, { kind: 'debt_retirement' }));
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'retirement_unavailable' });
    // La storia firmata non viene riscritta né archiviata dal rifiuto.
    expect(councilRow(proposalId)).toMatchObject({ status: 'signed', archived_at: null });
    expect(councilCount(fixture.gameId)).toBe(initial);
  });
});

describe('D1 review — prove incoerenti, precedenze e confini', () => {
  it('una ricevuta applicata ma incoerente non si mostra come prova verificata', async () => {
    const fixture = await freshGame('Ricevuta incoerente');
    const context = await proposalContext(fixture.gameId);
    const created = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context, { kind: 'debt_retirement' }));
    const proposalId = created.body.proposal.id;
    await api('POST', `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 1, 'approve'));
    const signed = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/sign`,
      signBody(context, 2));
    expect(signed.status).toBe(200);
    expect(acts.settle({
      gameId: fixture.gameId,
      branchId: fixture.branchId,
      polityId: fixture.polityId,
      actionId: signed.body.actionId,
      endDate: FIRST_CLOSE,
      turn: 2,
    })).toMatchObject({ ok: true, replayed: false });

    // La forma è intatta ma la cassa non racconta più l'importo: la ricevuta
    // conservata non è una prova verificata e non va mostrata.
    const receipt = JSON.parse(effectsOf(fixture.gameId)[0].receipt_json);
    receipt.cashAfterMld += 1;
    db.prepare('UPDATE council_treasury_effects SET receipt_json = ? WHERE game_id = ? AND action_id = ?')
      .run(JSON.stringify(receipt), fixture.gameId, signed.body.actionId);

    const after = await proposalContext(fixture.gameId);
    expect(after.treasuryActs).toHaveLength(1);
    expect(after.treasuryActs[0]).toMatchObject({ state: 'applied', receipt: null });
    expect(after.proposals[0].execution).toMatchObject({ state: 'applied', receipt: null });
  }, 60_000);

  it('una modifica su una proposta archiviata resta `archived`, prima del payload', async () => {
    const fixture = await freshGame('Precedenza archivio');
    const context = await proposalContext(fixture.gameId);
    const created = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context, { kind: 'debt_retirement' }));
    const proposalId = created.body.proposal.id;
    const { councilProposalRepository } = await import('../src/repositories/council-proposal.repository');
    const initial = councilCount(fixture.gameId);
    expect(initial).toBeGreaterThan(0);
    expect(councilProposalRepository.archiveScope(fixture.gameId, fixture.branchId)).toBe(initial);

    // L'importo non è un centesimo: prima del tipo viene la verità dello stato.
    const refused = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 1, 'modify', { amountMld: 0.005 }));
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'archived' });
    expect(councilRow(proposalId)).toMatchObject({ version: 1, archived_at: expect.any(String) });
  }, 60_000);

  it('in strict la prima firma tipizzata è rifiutata, il replay esatto no', async () => {
    const fixture = await freshGame('Strict alla firma');
    const context = await proposalContext(fixture.gameId);
    const created = await api('POST', `${fixture.gameId}/government/council-proposals`,
      createBody(context, { kind: 'debt_retirement' }));
    const proposalId = created.body.proposal.id;
    await api('POST', `${fixture.gameId}/government/council-proposals/${proposalId}/decision`,
      decisionBody(context, 1, 'approve'));

    db.prepare('UPDATE games SET economy_mode = ? WHERE id = ?').run('strict', fixture.gameId);
    const refused = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/sign`,
      signBody(context, 2));
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'retirement_unavailable' });
    expect(councilRow(proposalId)).toMatchObject({ status: 'approved', version: 2, action_id: null });
    expect(gamePendingCount(fixture.gameId)).toBe(0);
    expect(effectsOf(fixture.gameId)).toHaveLength(0);

    // La stessa firma riesce una volta in legacy e resta un replay esatto anche
    // se la partita torna strict: la prova già registrata non si rinnega.
    db.prepare('UPDATE games SET economy_mode = ? WHERE id = ?').run('legacy', fixture.gameId);
    const signed = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/sign`,
      signBody(context, 2));
    expect(signed.status).toBe(200);
    expect(signed.body.replayed).toBe(false);
    db.prepare('UPDATE games SET economy_mode = ? WHERE id = ?').run('strict', fixture.gameId);
    const replay = await api('POST',
      `${fixture.gameId}/government/council-proposals/${proposalId}/sign`,
      signBody(context, 2));
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ replayed: true, actionId: signed.body.actionId });
    expect(effectsOf(fixture.gameId)).toHaveLength(1);
  }, 60_000);

  it('una sedia diversa dal Tesoro non paga il preventivo del Tesoro', async () => {
    const fixture = await freshGame('Altre sedie');
    const read = await api('GET', `${fixture.gameId}/government/council-proposals?seat=esteri`);
    expect(read.status).toBe(200);
    expect(read.body.seat).toBe('esteri');
    expect(read.body.measure).toBeNull();

    // Il Tesoro, nella stessa partita, continua a misurarla.
    expect((await proposalContext(fixture.gameId)).measure).not.toBeNull();
  }, 60_000);

  it('una data fuori dal calendario rende la misura indisponibile, non un errore', async () => {
    const fixture = await freshGame('Data fuori calendario');
    (fixture.session as any).state.currentDate = '9999-12-31';
    const read = await api('GET', `${fixture.gameId}/government/council-proposals?seat=tesoro`);
    expect(read.status).toBe(200);
    expect(read.body.date).toBe('9999-12-31');
    expect(read.body.measure).toBeNull();

    const invalid = await freshGame('Data non valida');
    (invalid.session as any).state.currentDate = '2000-13-01';
    const readInvalid = await api('GET', `${invalid.gameId}/government/council-proposals?seat=tesoro`);
    expect(readInvalid.status).toBe(200);
    expect(readInvalid.body.measure).toBeNull();
  }, 60_000);

  it('gli atti del Tesoro si leggono in ordine cronologico, non per ID', async () => {
    const fixture = await freshGame('Ordine cronologico');
    const insert = db.prepare(`
      INSERT INTO council_treasury_effects (
        game_id, action_id, branch_id, polity_id, intent_key, amount_cents,
        signed_date, status, applied_date, receipt_json, created_at, updated_at,
        adopted_from_snapshot
      ) VALUES (?, ?, ?, ?, ?, 100, ?, 'pending', NULL, NULL, ?, ?, 0)
    `);
    const now = new Date().toISOString();
    // ID invertiti rispetto alle date: il vecchio deve venire prima.
    insert.run(fixture.gameId, 'zzz-vecchio', fixture.branchId, fixture.polityId,
      acts.TESORO_RETIREMENT_INTENT_NORMALIZED, '2000-01-02', now, now);
    insert.run(fixture.gameId, 'aaa-nuovo', fixture.branchId, fixture.polityId,
      acts.TESORO_RETIREMENT_INTENT_NORMALIZED, '2000-01-05', now, now);

    const after = await proposalContext(fixture.gameId);
    expect(after.treasuryActs.map((act: any) => act.actionId))
      .toEqual(['zzz-vecchio', 'aaa-nuovo']);
  }, 60_000);
});
