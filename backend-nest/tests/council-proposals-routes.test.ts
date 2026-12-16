/**
 * Task 2 — Il registro del Consiglio sull'API reale e sul ripristino.
 *
 * Prove (SQLite temporaneo, nessun provider reale):
 *  - GET e POST usano la sessione CALDA, il ramo head e il mandato server-side;
 *  - il caso Tesoro produce sei campi server-side, con costo ed effetto `null`;
 *  - Approva non accoda; Firma accoda una sola riga e il retry identico è un
 *    replay dello stesso `actionId`, senza un secondo ordine;
 *  - un errore della coda o del journal riporta indietro registro, coda SQLite
 *    e lista ordini in RAM;
 *  - il ripristino nello stesso ramo archivia il vecchio registro DENTRO la
 *    transazione di persistenza: il vecchio ID non è più firmabile, un nuovo
 *    intento nasce con un ID nuovo; un nuovo ramo non vede lo scope precedente;
 *  - nessun effetto «eseguito» viene dedotto dall'assenza dell'ordine in coda.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http, { type Server } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIRECTORY = fs.mkdtempSync(path.join(os.tmpdir(), 'world-story-council-proposals-'));
const DB_PATH = path.join(DIRECTORY, 'test.sqlite');
process.env.OPEN_PAX_DB_PATH = DB_PATH;

const WORLD_ID = 'council-proposals-world';
const REGION_ID = `${WORLD_ID}-ITA`;

let db: any;
let registry: any;
let gameRepository: any;
let worldRepository: any;
let baseUrl: string;
let server: Server;
let providerCalls = 0;

const provider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate() {
    providerCalls += 1;
    return { content: '{}' };
  },
  async stream() { providerCalls += 1; return { content: '{}' }; },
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

async function freshGame(label: string) {
  const created = registry.createSession(WORLD_ID, label, REGION_ID, '#009246');
  gameRepository.ensureMainBranch(created.gameId);
  await created.ready.catch(() => {});
  providerCalls = 0;
  return created;
}

function anchorOf(gameId: string, session: any) {
  return {
    branchId: gameRepository.getHeadBranch(gameId),
    turn: session.getCurrentTurn(),
    worldRevision: gameRepository.getWorldRevision(gameId),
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

function signBody(context: any, version: number, over: Record<string, unknown> = {}) {
  return {
    seat: 'tesoro',
    branchId: context.branchId,
    turn: context.turn,
    worldRevision: context.worldRevision,
    version,
    ...over,
  };
}

function pendingCount() {
  return (db.prepare('SELECT COUNT(*) AS n FROM pending_actions').get() as { n: number }).n;
}

/** La coda è una tabella condivisa: nel test si conta la sola partita in esame. */
function gamePendingCount(gameId: string) {
  return (db.prepare('SELECT COUNT(*) AS n FROM pending_actions WHERE game_id = ?').get(gameId) as { n: number }).n;
}

function councilRow(id: string) {
  return db.prepare('SELECT * FROM council_proposals WHERE id = ?').get(id) as any;
}

/** La scheda di una sedia dalla rotta reale della memoria del Consiglio. */
async function councilCard(gameId: string, seat = 'tesoro') {
  const memory = await api('GET', `${gameId}/government/council-memory`);
  expect(memory.status).toBe(200);
  return memory.body.ministers.find((minister: any) => minister.seat === seat);
}

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  const repos = await import('../src/repositories');
  gameRepository = repos.gameRepository;
  worldRepository = repos.worldRepository;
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

describe('Proposte unificate — richiesta, lettura e firma', () => {
  it('una richiesta esplicita conclusa in chat entra nel registro; una domanda di stato no', async () => {
    const { gameId, session } = await freshGame('Richiesta Sanità');
    const reply = 'Propongo una misura mirata.\n```council_proposal\n' + JSON.stringify({
      title: 'Rafforzare il sostegno mirato', action: 'Aumentare la spesa per sanità e sostegno.',
      expectedEffect: 'Il sostegno potrebbe aumentare.', risk: 'La cassa potrebbe ridursi.', factKeys: ['stability'],
    }) + '\n```';
    const provider = vi.spyOn(session, 'getMinisterStream').mockResolvedValue(reply);
    async function ask(message: string) {
      const response = await fetch(`${baseUrl}/api/games/${gameId}/government/minister/sanita/stream`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message }),
      });
      return { status: response.status, text: await response.text(), id: response.headers.get('x-world-story-proposal-id') };
    }
    try {
      expect((await ask('Quante proposte abbiamo?')).id).toBeNull();
      const created = await ask('Fammi una proposta per la sanità.');
      if (created.status !== 200 || !created.id) throw new Error(created.text);
      expect(created.text).not.toContain('council_proposal');
      expect((await ask('Fammi una proposta per la sanità.')).id).toBe(created.id);
      const office = await api('GET', `${gameId}/government/council-proposals`);
      const seat = await api('GET', `${gameId}/government/council-proposals?seat=sanita`);
      expect(office.body.proposals.filter((p: any) => p.id === created.id)).toHaveLength(1);
      expect(seat.body.proposals).toContainEqual(expect.objectContaining({ id: created.id, seat: 'sanita', actionId: null }));
      expect(gamePendingCount(gameId)).toBe(0);
    } finally { provider.mockRestore(); }
  });
});

describe('GET /games/:id/government/council-proposals — lettura calda', () => {
  it('espone ramo, ancora e versione della coda, senza scrivere e senza provider', async () => {
    const { gameId, session } = await freshGame('Lettura calda');
    const changes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const before = changes();
    const context = await proposalContext(gameId);
    expect(changes()).toBe(before);

    expect(context).toMatchObject({
      seat: 'tesoro',
      branchId: gameRepository.getHeadBranch(gameId),
      turn: session.getCurrentTurn(),
      date: session.getCurrentDate(),
      worldRevision: gameRepository.getWorldRevision(gameId),
      queueVersion: session.getQueueVersion(),
      proposals: [],
    });
    expect(context.proposals).toEqual([]);
    expect(providerCalls).toBe(0);
  });

  it('rifiuta una sedia inesistente e una partita fredda senza ricostruirla', async () => {
    const { gameId } = await freshGame('Sedia inesistente');
    const invalid = await api('GET', `${gameId}/government/council-proposals?seat=re`);
    expect(invalid.status).toBe(400);
    expect(invalid.body).toMatchObject({ code: 'invalid_seat' });

    const office = await api('GET', `${gameId}/government/council-proposals`);
    expect(office.status).toBe(200);
    expect(office.body).toMatchObject({ pendingCount: expect.any(Number), proposals: expect.any(Array) });
    expect(office.body.assessments.map((entry: { seat: string }) => entry.seat))
      .toEqual(['tesoro', 'lavori', 'istruzione', 'sanita', 'esteri', 'interno', 'guerra']);

    const cold = await freshGame('Partita fredda');
    await cold.ready.catch(() => {});
    registry.removeSession(cold.gameId);
    const changes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const before = changes();
    const read = await api('GET', `${cold.gameId}/government/council-proposals?seat=tesoro`);
    expect(read.status).toBe(409);
    expect(read.body).toMatchObject({ code: 'session_cold', retryable: true });
    expect(changes()).toBe(before);
    expect(registry.peekLoaded(cold.gameId)).toBeNull();
  });
});

describe('POST /games/:id/government/council-proposals — preparazione Tesoro', () => {
  it('crea una scheda di sei campi, deduplica lo stesso intento e non riscrive il testo', async () => {
    const { gameId } = await freshGame('Creazione Tesoro');
    const context = await proposalContext(gameId);

    const created = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    expect(created.status).toBe(200);
    expect(created.body.created).toBe(true);
    const proposal = created.body.proposal;
    expect(proposal).toMatchObject({
      seat: 'tesoro',
      status: 'proposed',
      version: 1,
      actionId: null,
      queueState: null,
      outcome: 'non_verificato',
    });
    expect(proposal.anchor).toEqual({
      turn: context.turn, date: context.date, worldRevision: context.worldRevision,
    });
    expect(Object.keys(proposal.content).sort()).toEqual(
      ['action', 'cost', 'expectedEffect', 'problem', 'risk', 'title'].sort(),
    );
    expect(proposal.content.cost).toBeNull();
    expect(proposal.content.expectedEffect).toBeNull();
    expect(proposal.content.title.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(8);
    for (const value of Object.values(proposal.content)) {
      if (typeof value !== 'string') continue;
      expect(value.length).toBeLessThanOrEqual(1200);
    }
    expect(providerCalls).toBe(0);

    const repeated = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    expect(repeated.status).toBe(200);
    expect(repeated.body.created).toBe(false);
    expect(repeated.body.proposal.id).toBe(proposal.id);
    expect(repeated.body.proposal.version).toBe(1);
    expect(repeated.body.proposal.content).toEqual(proposal.content);
    expect(repeated.body.proposal.anchor).toEqual(proposal.anchor);

    // Un intento già registrato con ancora precedente conserva stato e testo:
    // il create non è una modifica e non riscrive il passato.
    db.prepare(`
      UPDATE council_proposals SET anchor_turn = 0, anchor_date = '1999-12-31', version = 2, status = 'approved'
       WHERE id = ?
    `).run(proposal.id);
    const earlier = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    expect(earlier.status).toBe(200);
    expect(earlier.body.created).toBe(false);
    expect(earlier.body.proposal).toMatchObject({ id: proposal.id, status: 'approved', version: 2 });
    expect(earlier.body.proposal.content).toEqual(proposal.content);
    expect(earlier.body.proposal.anchor).toMatchObject({ turn: 0, date: '1999-12-31' });
  });

  it('rifiuta ancora, coda e sedia non supportate senza scrivere il registro', async () => {
    const { gameId } = await freshGame('Fence della generazione');
    const context = await proposalContext(gameId);
    const count = () => (db.prepare('SELECT COUNT(*) AS n FROM council_proposals').get() as { n: number }).n;
    const before = count();

    for (const over of [
      { branchId: 'altro-ramo' },
      { turn: context.turn + 1 },
      { worldRevision: context.worldRevision + 1 },
    ]) {
      const stale = await api('POST', `${gameId}/government/council-proposals`, createBody(context, over));
      expect(stale.status).toBe(409);
      expect(stale.body).toMatchObject({ code: 'council_proposal_stale_context' });
    }

    const queue = await api('POST', `${gameId}/government/council-proposals`, createBody(context, {
      queueVersion: context.queueVersion + 1,
    }));
    expect(queue.status).toBe(409);
    expect(queue.body).toMatchObject({ code: 'council_proposal_stale_queue' });

    const seat = await api('POST', `${gameId}/government/council-proposals`, createBody(context, {
      seat: 'guerra',
    }));
    expect(seat.status).toBe(409);
    expect(seat.body).toMatchObject({ code: 'council_proposal_seat_unsupported' });

    expect(count()).toBe(before);
  });

  it('un fatto mancante del Tesoro produce uno stato esplicito, nessuna proposta', async () => {
    const { gameId, session } = await freshGame('Fatti mancanti');
    const context = await proposalContext(gameId);
    const count = () => (db.prepare('SELECT COUNT(*) AS n FROM council_proposals WHERE game_id = ?').get(gameId) as { n: number }).n;
    const before = count();
    const spy = vi.spyOn(session, 'getCouncilProposalContext').mockReturnValue({
      ...session.getCouncilProposalContext('tesoro'),
      metrics: { debtRatioPct: null, monthlyBalanceUsdBillions: 1, treasuryUsdBillions: 1 },
    });
    try {
      const missing = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
      expect(missing.status).toBe(409);
      expect(missing.body).toMatchObject({ code: 'council_proposal_facts_unavailable' });
      expect(missing.body.error).toMatch(/non sono misurati/i);
      expect(count()).toBe(before);
    } finally {
      spy.mockRestore();
    }
  });

  it('un corpo malformato e una partita inesistente non toccano il registro', async () => {
    const { gameId } = await freshGame('Corpo malformato');
    const context = await proposalContext(gameId);
    const malformed = await api('POST', `${gameId}/government/council-proposals`, { seat: 'tesoro' });
    expect(malformed.status).toBe(400);
    expect(malformed.body).toMatchObject({ code: 'invalid_body' });

    const missingGame = await api('POST', 'assente/government/council-proposals', createBody(context, {
      queueVersion: 0,
    }));
    expect(missingGame.status).toBe(404);
    expect(missingGame.body.error).toMatch(/non trovata/i);
  });
});

describe('decisione, firma e coda ordinaria', () => {
  it('approva senza accodare, firma una volta e ripete lo stesso ID senza un secondo ordine', async () => {
    const { gameId, session } = await freshGame('Firma del Tesoro');
    const context = await proposalContext(gameId);
    const created = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    const proposalId = created.body.proposal.id;

    const approved = await api('POST', `${gameId}/government/council-proposals/${proposalId}/decision`, decisionBody(context, 1, 'approve'));
    expect(approved.status).toBe(200);
    expect(approved.body.proposal).toMatchObject({ id: proposalId, status: 'approved', version: 2, changedBy: 'presidente' });
    expect(pendingCount()).toBe(0);
    expect(session.getPendingActions()).toHaveLength(0);

    // Retry identico dell'approvazione: nessuna scrittura, versione invariata.
    const approvedAgain = await api('POST', `${gameId}/government/council-proposals/${proposalId}/decision`, decisionBody(context, 1, 'approve'));
    expect(approvedAgain.status).toBe(200);
    expect(approvedAgain.body.proposal).toMatchObject({ id: proposalId, status: 'approved', version: 2 });

    // Una richiesta arretrata sul comando di firma è un conflitto, non una coda.
    const staleSign = await api('POST', `${gameId}/government/council-proposals/${proposalId}/sign`, signBody(context, 2, {
      worldRevision: context.worldRevision + 1,
    }));
    expect(staleSign.status).toBe(409);
    expect(staleSign.body).toMatchObject({ code: 'council_proposal_stale_context' });
    expect(session.getPendingActions()).toHaveLength(0);

    const signed = await api('POST', `${gameId}/government/council-proposals/${proposalId}/sign`, signBody(context, 2));
    expect(signed.status).toBe(200);
    expect(signed.body.replayed).toBe(false);
    const actionId = signed.body.actionId;
    expect(typeof actionId).toBe('string');
    expect(signed.body.proposal).toMatchObject({
      id: proposalId, status: 'signed', version: 3, actionId, queueState: 'pending', outcome: 'in_coda',
    });
    const queue = session.getPendingActions();
    expect(queue).toHaveLength(1);
    expect(queue[0].id).toBe(actionId);
    expect(queue[0].text).toBe(signed.body.proposal.content.action);
    expect(pendingCount()).toBe(1);

    // Retry esatto: versione PRE-firma e anchor esatto della firma.
    const replay = await api('POST', `${gameId}/government/council-proposals/${proposalId}/sign`, signBody(context, 2));
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ replayed: true, actionId });
    expect(replay.body.proposal).toMatchObject({ id: proposalId, status: 'signed', version: 3, actionId });
    expect(session.getPendingActions()).toHaveLength(1);
    expect(pendingCount()).toBe(1);

    const currentVersion = await api('POST', `${gameId}/government/council-proposals/${proposalId}/sign`, signBody(context, 3));
    expect(currentVersion.status).toBe(409);
    expect(currentVersion.body).toMatchObject({ code: 'already_signed' });

    // L'ordine non è più in coda: nessun «eseguito» inventato.
    expect(session.removePendingAction(actionId)).toBe(true);
    const after = await proposalContext(gameId);
    expect(after.proposals[0]).toMatchObject({
      id: proposalId, actionId, status: 'signed', queueState: null, outcome: 'non_verificato',
    });
  });

  it('la modifica cambia solo il testo dell’azione, mai fatti o effetti', async () => {
    const { gameId, session } = await freshGame('Modifica canone');
    const context = await proposalContext(gameId);
    const created = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    const original = created.body.proposal;

    const modified = await api('POST', `${gameId}/government/council-proposals/${original.id}/decision`, decisionBody(context, 1, 'modify', {
      actionText: '  Riprogrammare   il rientro\n del debito con il Tesoro  ',
      // Campi che il client NON può imporre: vengono ignorati, non fusi.
      cost: '0 miliardi',
      expectedEffect: 'debito azzerato',
      title: 'Titolo imposto',
      problem: 'Fatto inventato',
      risk: 'Nessuno',
    }));
    expect(modified.status).toBe(200);
    expect(modified.body.proposal).toMatchObject({ id: original.id, status: 'proposed', version: 2 });
    expect(modified.body.proposal.content).toEqual({
      title: original.content.title,
      problem: original.content.problem,
      action: 'Riprogrammare il rientro del debito con il Tesoro',
      cost: null,
      expectedEffect: null,
      risk: original.content.risk,
    });
    expect(pendingCount()).toBe(0);
    expect(session.getPendingActions()).toHaveLength(0);

    const withTextOnApprove = await api('POST', `${gameId}/government/council-proposals/${original.id}/decision`, decisionBody(context, 2, 'approve', {
      actionText: 'Testo non ammesso qui',
    }));
    expect(withTextOnApprove.status).toBe(400);
    expect(withTextOnApprove.body).toMatchObject({ code: 'content_not_allowed' });
  });

  it('una proposta respinta conserva identità e motivo e non può essere firmata', async () => {
    const { gameId, session } = await freshGame('Rifiuto del Consiglio');
    const context = await proposalContext(gameId);
    const created = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    const proposalId = created.body.proposal.id;

    const rejected = await api('POST', `${gameId}/government/council-proposals/${proposalId}/decision`, decisionBody(context, 1, 'reject'));
    expect(rejected.status).toBe(200);
    expect(rejected.body.proposal).toMatchObject({
      id: proposalId, status: 'rejected', version: 2, changedBy: 'presidente',
      changedDate: context.date,
    });
    const listed = await proposalContext(gameId);
    expect(listed.proposals).toHaveLength(1);
    expect(listed.proposals[0]).toMatchObject({
      id: proposalId, status: 'rejected', version: 2, content: rejected.body.proposal.content,
    });

    const blocked = await api('POST', `${gameId}/government/council-proposals/${proposalId}/sign`, signBody(context, 2));
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({ code: 'invalid_transition' });
    expect(pendingCount()).toBe(0);
    expect(session.getPendingActions()).toHaveLength(0);

    const stale = await api('POST', `${gameId}/government/council-proposals/${proposalId}/sign`, signBody(context, 1));
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'stale_version' });
  });

  it('GET e scheda del Consiglio leggono lo stesso stato per lo stesso ID', async () => {
    const { gameId } = await freshGame('Stessa autorità');
    const context = await proposalContext(gameId);
    const created = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    await api('POST', `${gameId}/government/council-proposals/${created.body.proposal.id}/decision`, decisionBody(context, 1, 'approve'));

    const listed = await proposalContext(gameId);
    const memory = await api('GET', `${gameId}/government/council-memory`);
    expect(memory.status).toBe(200);
    const tesoro = memory.body.ministers.find((minister: any) => minister.seat === 'tesoro');
    expect(tesoro.proposals).toEqual(listed.proposals);
    expect(tesoro.proposals[0]).toMatchObject({
      id: created.body.proposal.id, status: 'approved', version: 2,
    });
  });
});

describe('scheda del Consiglio — la proposta di prima classe è la posizione corrente', () => {
  it('proposta → approvata → firmata: la scheda segue il journal e non inventa esecuzione', async () => {
    const { gameId, session } = await freshGame('Posizione dal registro');
    // Nessun ricordo legacy: prima della proposta la sedia è davvero in attesa.
    expect(await councilCard(gameId)).toMatchObject({
      waiting: true, memoryCount: 0, position: null, lastProposal: null, proposals: [],
    });

    const context = await proposalContext(gameId);
    const created = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    const proposalId = created.body.proposal.id;

    // La propria proposta è la propria posizione: non è più «in attesa».
    const proposed = await councilCard(gameId);
    expect(proposed.waiting).toBe(false);
    expect(proposed.memoryCount).toBe(0);
    expect(proposed.position).toMatchObject({
      proposalId,
      proposalStatus: 'proposed',
      // L'autore della proposta è il ministro stesso, non il lettore.
      actor: 'tesoro',
      state: 'discussed',
      summary: created.body.proposal.content.title,
      date: context.date,
      turn: context.turn,
    });
    expect(proposed.proposals.map((proposal: any) => proposal.id)).toEqual([proposalId]);

    const approved = await api('POST', `${gameId}/government/council-proposals/${proposalId}/decision`, decisionBody(context, 1, 'approve'));
    expect(approved.status).toBe(200);
    const afterApprove = await councilCard(gameId);
    expect(afterApprove.position).toMatchObject({
      proposalId, proposalStatus: 'approved', actor: 'presidente', state: 'discussed',
    });
    // Accettata ≠ accodata: nessuna riga in coda e nessuna posizione «in coda».
    expect(afterApprove.position.state).not.toBe('queued');
    expect(gamePendingCount(gameId)).toBe(0);

    const signed = await api('POST', `${gameId}/government/council-proposals/${proposalId}/sign`, signBody(context, 2));
    expect(signed.status).toBe(200);
    const afterSign = await councilCard(gameId);
    expect(afterSign.position).toMatchObject({
      proposalId, proposalStatus: 'signed', actor: 'presidente', state: 'queued',
    });
    // Stesso ID e stesso stato del journal esposto nella scheda.
    expect(afterSign.position.proposalStatus).toBe(afterSign.proposals[0].status);
    expect(afterSign.position.summary).toBe(afterSign.proposals[0].content.title);
    // Firmata ≠ eseguita, anche con la riga in coda.
    expect(afterSign.position.state).not.toBe('executed');
    expect(afterSign.position.state).not.toBe('verified');

    // L'ordine viene consumato: manca la coda, non una firma né un'esecuzione.
    expect(session.removePendingAction(signed.body.actionId)).toBe(true);
    const withoutQueue = await councilCard(gameId);
    expect(withoutQueue.position).toMatchObject({
      proposalId, proposalStatus: 'signed', state: 'queued', actor: 'presidente',
    });
    expect(withoutQueue.position.state).not.toBe('executed');
    expect(withoutQueue.proposals[0]).toMatchObject({
      id: proposalId, actionId: signed.body.actionId, queueState: null, outcome: 'non_verificato',
    });
  });

  it('dopo un ricaricamento tardivo la posizione resta quella del journal, senza copie vecchie', async () => {
    const { gameId } = await freshGame('Ricaricamento tardivo');
    const context = await proposalContext(gameId);
    const created = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    const proposalId = created.body.proposal.id;
    await api('POST', `${gameId}/government/council-proposals/${proposalId}/decision`, decisionBody(context, 1, 'approve'));
    const signed = await api('POST', `${gameId}/government/council-proposals/${proposalId}/sign`, signBody(context, 2));
    expect(signed.status).toBe(200);

    // Ricaricamento vero: la sessione calda viene rimossa e ricostruita dal
    // database (nessun ripristino, nessun archivio del registro).
    registry.removeSession(gameId);
    expect(registry.getSession(gameId)).toBeTruthy();

    const reloaded = await councilCard(gameId);
    expect(reloaded.proposals?.map((proposal: any) => proposal.id)).toEqual([proposalId]);
    expect(reloaded.waiting).toBe(false);
    expect(reloaded.position).toMatchObject({
      proposalId, proposalStatus: 'signed', actor: 'presidente', state: 'queued',
    });
    expect(reloaded.position.state).not.toBe('executed');

    // Il test non lascia righe in coda: la tabella è condivisa con gli altri test.
    expect(registry.getSession(gameId).removePendingAction(signed.body.actionId)).toBe(true);
    expect(gamePendingCount(gameId)).toBe(0);
  });

  it('il rifiuto è del Presidente: non diventa una posizione contraria del ministro', async () => {
    const { gameId, session } = await freshGame('Rifiuto dal registro');
    const context = await proposalContext(gameId);
    const created = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    const proposalId = created.body.proposal.id;

    const rejected = await api('POST', `${gameId}/government/council-proposals/${proposalId}/decision`, decisionBody(context, 1, 'reject'));
    expect(rejected.status).toBe(200);
    const card = await councilCard(gameId);
    expect(card.position).toMatchObject({
      proposalId,
      proposalStatus: 'rejected',
      state: 'rejected',
      // L'attore canonico della transizione: il Presidente.
      actor: rejected.body.proposal.changedBy,
      summary: rejected.body.proposal.content.title,
    });
    expect(card.position.actor).toBe('presidente');
    // Il rifiuto del Presidente non prova un rifiuto del ministro.
    expect(card.refusal).toBeNull();
    expect(card.position.state).not.toBe('queued');
    expect(gamePendingCount(gameId)).toBe(0);
    expect(session.getPendingActions()).toHaveLength(0);
  });
});

describe('firma fallita — rollback di registro, coda SQLite e RAM', () => {
  it('se il journal non può scrivere, la coda appena aggiunta torna indietro ovunque', async () => {
    const { gameId, session } = await freshGame('Rollback del journal');
    const context = await proposalContext(gameId);
    const created = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    const proposalId = created.body.proposal.id;
    await api('POST', `${gameId}/government/council-proposals/${proposalId}/decision`, decisionBody(context, 1, 'approve'));

    const before = {
      pending: pendingCount(),
      queue: session.getPendingActions().length,
      queueVersion: session.getQueueVersion(),
    };
    db.exec(`
      CREATE TRIGGER council_sign_failure
      BEFORE UPDATE OF status ON council_proposals
      WHEN NEW.status = 'signed'
      BEGIN
        SELECT RAISE(ABORT, 'council_sign_test_failure');
      END;
    `);
    try {
      const failed = await api('POST', `${gameId}/government/council-proposals/${proposalId}/sign`, signBody(context, 2));
      expect(failed.status).toBe(500);
      expect(failed.body.error).toMatch(/firma/i);
      expect(pendingCount()).toBe(before.pending);
      expect(session.getPendingActions()).toHaveLength(before.queue);
      expect(session.getQueueVersion()).toBe(before.queueVersion);
      expect(councilRow(proposalId)).toMatchObject({ status: 'approved', version: 2, action_id: null });
    } finally {
      db.exec('DROP TRIGGER IF EXISTS council_sign_failure');
    }

    // Dopo il guasto la firma pulita riesce, con un solo ordine.
    const retried = await api('POST', `${gameId}/government/council-proposals/${proposalId}/sign`, signBody(context, 2));
    expect(retried.status).toBe(200);
    expect(retried.body.replayed).toBe(false);
    expect(session.getPendingActions()).toHaveLength(1);
    expect(pendingCount()).toBe(1);
  });

  it('se la coda lancia, il registro resta approvato e la RAM non cambia', async () => {
    const { gameId, session } = await freshGame('Rollback della coda');
    const context = await proposalContext(gameId);
    const created = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    const proposalId = created.body.proposal.id;
    await api('POST', `${gameId}/government/council-proposals/${proposalId}/decision`, decisionBody(context, 1, 'approve'));

    const before = { pending: pendingCount(), queue: session.getPendingActions().length, queueVersion: session.getQueueVersion() };
    const spy = vi.spyOn(session, 'queueAction').mockImplementationOnce(() => {
      throw new Error('coda di prova non disponibile');
    });
    try {
      const failed = await api('POST', `${gameId}/government/council-proposals/${proposalId}/sign`, signBody(context, 2));
      expect(failed.status).toBe(500);
      expect(councilRow(proposalId)).toMatchObject({ status: 'approved', version: 2, action_id: null });
      expect(pendingCount()).toBe(before.pending);
      expect(session.getPendingActions()).toHaveLength(before.queue);
      expect(session.getQueueVersion()).toBe(before.queueVersion);
    } finally {
      spy.mockRestore();
    }

    const retried = await api('POST', `${gameId}/government/council-proposals/${proposalId}/sign`, signBody(context, 2));
    expect(retried.status).toBe(200);
    expect(session.getPendingActions()).toHaveLength(1);
  });
});

describe('ripristino — archivio transazionale e isolamento del ramo', () => {
  it('lo stesso ramo archivia il vecchio ID: il retry ritardato non firma e il nuovo intento nasce nuovo', async () => {
    const { gameId, session } = await freshGame('Ripristino nello stesso ramo');
    session.queueAction('Ordine precedente al salvataggio');
    const saved = session.save('prima della proposta');
    const saveRow = db.prepare('SELECT data, content_hash FROM saves WHERE id = ?').get(saved.saveId) as any;
    const oldBranch = gameRepository.getHeadBranch(gameId);

    const context = await proposalContext(gameId);
    const created = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    const oldId = created.body.proposal.id;
    await api('POST', `${gameId}/government/council-proposals/${oldId}/decision`, decisionBody(context, 1, 'approve'));
    const staleQueueVersion = (await proposalContext(gameId)).queueVersion;

    session.loadFromSave(JSON.parse(saveRow.data), saveRow.content_hash);
    expect(gameRepository.getHeadBranch(gameId)).toBe(oldBranch);
    expect(councilRow(oldId)).toMatchObject({ status: 'approved', version: 2, action_id: null });
    expect(councilRow(oldId).archived_at).toBeTruthy();
    expect(session.getPendingActions().map((action: any) => action.text))
      .toContain('Ordine precedente al salvataggio');

    const restored = await proposalContext(gameId);
    expect(restored.proposals).toEqual([]);
    expect(restored.queueVersion).not.toBe(staleQueueVersion);

    // Una richiesta di generazione preparata prima del ripristino non entra nel
    // nuovo presente, anche se ramo/turno/revisione coincidono.
    const staleCreate = await api('POST', `${gameId}/government/council-proposals`, createBody(restored, {
      queueVersion: staleQueueVersion,
    }));
    expect(staleCreate.status).toBe(409);
    expect(staleCreate.body).toMatchObject({ code: 'council_proposal_stale_queue' });
    expect((await proposalContext(gameId)).proposals).toEqual([]);

    // Il vecchio ID non è più un bersaglio: né firma né decisione.
    const oldSign = await api('POST', `${gameId}/government/council-proposals/${oldId}/sign`, signBody(restored, 2));
    expect(oldSign.status).toBe(409);
    expect(oldSign.body).toMatchObject({ code: 'archived' });
    const oldDecision = await api('POST', `${gameId}/government/council-proposals/${oldId}/decision`, decisionBody(restored, 2, 'approve'));
    expect(oldDecision.status).toBe(409);
    expect(oldDecision.body).toMatchObject({ code: 'archived' });

    // Lo stesso intento rinasce con un ID NUOVO, non riusa la riga archiviata.
    const fresh = await api('POST', `${gameId}/government/council-proposals`, createBody(restored));
    expect(fresh.status).toBe(200);
    expect(fresh.body.created).toBe(true);
    expect(fresh.body.proposal.id).not.toBe(oldId);
    expect(fresh.body.proposal).toMatchObject({ status: 'proposed', version: 1 });
    const listed = await proposalContext(gameId);
    expect(listed.proposals.map((proposal: any) => proposal.id)).toEqual([fresh.body.proposal.id]);
    // La riga vecchia resta nel database, archiviata e invisibile.
    expect(councilRow(oldId).archived_at).toBeTruthy();
  });

  it('l’archivio partecipa alla transazione del ripristino: un errore non archivia nulla', async () => {
    const { gameId, session } = await freshGame('Atomicità dell’archivio');
    const saved = session.save('prima');
    const saveRow = db.prepare('SELECT data, content_hash FROM saves WHERE id = ?').get(saved.saveId) as any;
    const context = await proposalContext(gameId);
    const created = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    const proposalId = created.body.proposal.id;

    db.exec(`
      CREATE TRIGGER council_archive_failure
      BEFORE UPDATE OF archived_at ON council_proposals
      WHEN NEW.archived_at IS NOT NULL
      BEGIN
        SELECT RAISE(ABORT, 'council_archive_test_failure');
      END;
    `);
    try {
      expect(() => session.loadFromSave(JSON.parse(saveRow.data), saveRow.content_hash))
        .toThrow(/council_archive_test_failure/);
      expect(councilRow(proposalId).archived_at).toBeNull();
      const listed = await proposalContext(gameId);
      expect(listed.proposals.map((proposal: any) => proposal.id)).toEqual([proposalId]);
    } finally {
      db.exec('DROP TRIGGER IF EXISTS council_archive_failure');
    }
  });

  it('un nuovo ramo parte vuoto e non vede le proposte del ramo di partenza', async () => {
    const { gameId, session } = await freshGame('Nuovo ramo');
    const saved = session.save('prima del fork');
    const saveRow = db.prepare('SELECT data, content_hash FROM saves WHERE id = ?').get(saved.saveId) as any;
    const oldBranch = gameRepository.getHeadBranch(gameId);
    const context = await proposalContext(gameId);
    const created = await api('POST', `${gameId}/government/council-proposals`, createBody(context));
    const oldId = created.body.proposal.id;
    await api('POST', `${gameId}/government/council-proposals/${oldId}/decision`, decisionBody(context, 1, 'approve'));

    session.loadFromSave(JSON.parse(saveRow.data), saveRow.content_hash, { newBranch: { name: 'ramo nuovo' } });
    const newBranch = gameRepository.getHeadBranch(gameId);
    expect(newBranch).toBeTruthy();
    expect(newBranch).not.toBe(oldBranch);

    const branchRead = await proposalContext(gameId);
    expect(branchRead.branchId).toBe(newBranch);
    expect(branchRead.proposals).toEqual([]);
    const memory = await api('GET', `${gameId}/government/council-memory`);
    const tesoro = memory.body.ministers.find((minister: any) => minister.seat === 'tesoro');
    expect(tesoro.proposals).toEqual([]);

    // Il vecchio ID non esiste nello scope del nuovo ramo.
    const oldSign = await api('POST', `${gameId}/government/council-proposals/${oldId}/sign`, signBody(branchRead, 2));
    expect(oldSign.status).toBe(404);
    expect(oldSign.body).toMatchObject({ code: 'not_found' });
  });
});
