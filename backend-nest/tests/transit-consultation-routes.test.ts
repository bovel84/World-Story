/**
 * P3 blocco B2b — API reale della consultazione sui transiti.
 *
 * Prove su Express + SQLite temporaneo, sessione calda e chat bilaterale reale:
 *  - GET caldo, in sola lettura, con ancora server, ultima offerta e storia
 *    limitata; nessun provider, nessuna scrittura di personaggio/mondo;
 *  - POST propone con durata tipizzata e token, replica esatta, controfferta,
 *    rifiuto e conferma dell'esatta versione;
 *  - la replica salvata si ricalcola e la prova d'impegno è quella reale del
 *    registro, oppure `unknown`: nessuno stato generico inventato;
 *  - ancoraggio stantio proiettato come «scaduta», scadenza dalla `deadline`
 *    della prova;
 *  - guardie di scrittura: chat archiviata/gruppo, gioco strict, partita
 *    conclusa, sessione fredda e run attivo (in corso o in pausa);
 *  - l'ancora attesa, quando inviata, è quella della GET e una richiesta
 *    arretrata non crea una bozza.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http, { type Server } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonicalParticipantKey } from '../src/core/chat/threads';
import { addDays } from '../src/core/simulation/calendar';

const DIRECTORY = fs.mkdtempSync(path.join(os.tmpdir(), 'world-story-transit-routes-'));
const DB_PATH = path.join(DIRECTORY, 'test.sqlite');
process.env.OPEN_PAX_DB_PATH = DB_PATH;

const WORLD_ID = 'transit-routes-world';
const REGION_ITA = `${WORLD_ID}-ITA`;
const REGION_FRA = `${WORLD_ID}-FRA`;
const PLAYER = 'ITA';
const COUNTERPARTY = 'FRA';

let db: any;
let registry: any;
let gameRepository: any;
let commitmentRepository: any;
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

interface Fixture {
  gameId: string;
  session: any;
  chatId: string;
}

function insertChat(fixture: Pick<Fixture, 'gameId'>, options: {
  archived?: boolean;
  group?: boolean;
  players?: string[];
  rolesSwapped?: boolean;
} = {}): string {
  const chatId = randomUUID();
  const players = options.players ?? (
    options.group ? [PLAYER, COUNTERPARTY, 'GBR'] : [PLAYER, COUNTERPARTY]
  );
  const participants = players.map((id, index) => {
    const isPlayer = options.rolesSwapped ? index === 1 : index === 0;
    return {
      id,
      name: id === PLAYER ? 'Italia' : id === COUNTERPARTY ? 'Francia' : 'Regno Unito',
      color: id === PLAYER ? '#009246' : id === COUNTERPARTY ? '#0055a4' : '#012169',
      role: isPlayer ? 'player' : 'polity',
    };
  });
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO chats
      (id, game_id, polity_id, polity_name, polity_color, participants,
       participant_key, archived, archived_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    chatId, fixture.gameId, COUNTERPARTY, 'Francia', '#0055a4', JSON.stringify(participants),
    canonicalParticipantKey(players), options.archived ? 1 : 0,
    options.archived ? now : null, now,
  );
  return chatId;
}

function relationship(gameId: string, value: string): void {
  db.prepare(`
    INSERT OR REPLACE INTO game_relationships (game_id, from_polity_id, to_polity_id, relationship)
    VALUES (?, ?, ?, ?)
  `).run(gameId, COUNTERPARTY, PLAYER, value);
}

async function freshGame(label: string, options: {
  relationship?: string;
  archived?: boolean;
  group?: boolean;
  withChat?: boolean;
} = {}): Promise<Fixture> {
  const created = registry.createSession(WORLD_ID, label, REGION_ITA, '#009246');
  gameRepository.ensureMainBranch(created.gameId);
  await created.ready.catch(() => {});
  providerCalls = 0;
  relationship(created.gameId, options.relationship ?? 'neutral');
  const fixture = {
    gameId: created.gameId,
    session: created.session,
    chatId: '',
  };
  if (options.withChat !== false) {
    fixture.chatId = insertChat(fixture, {
      archived: options.archived,
      group: options.group,
    });
  }
  return fixture;
}

function anchorOf(fixture: Fixture) {
  return {
    branchId: gameRepository.getHeadBranch(fixture.gameId),
    turn: fixture.session.getCurrentTurn(),
    worldRevision: gameRepository.getWorldRevision(fixture.gameId),
  };
}

function readBody(fixture: Fixture, limit?: number) {
  return {
    ...anchorOf(fixture),
    ...(limit === undefined ? {} : { limit }),
  };
}

function moveClock(fixture: Fixture, days: number): void {
  const turn = fixture.session.getCurrentTurn() + 1;
  const date = new Date(Date.parse(`${fixture.session.getCurrentDate()}T00:00:00Z`)
    + days * 86_400_000).toISOString().slice(0, 10);
  const revision = gameRepository.getWorldRevision(fixture.gameId) + 1;
  fixture.session.state.currentTurn = turn;
  fixture.session.state.currentDate = date;
  db.prepare(`
    UPDATE games SET current_turn = ?, current_date = ?, world_revision = ? WHERE id = ?
  `).run(turn, date, revision, fixture.gameId);
}

function consultationPath(fixture: Fixture, suffix = ''): string {
  return `${fixture.gameId}/chats/${fixture.chatId}/consultation${suffix}`;
}

async function read(fixture: Fixture, limit?: number) {
  const query = limit === undefined ? '' : `?limit=${limit}`;
  return api('GET', `${consultationPath(fixture)}${query}`);
}

async function propose(
  fixture: Fixture,
  body: Record<string, unknown> = {},
) {
  return api('POST', consultationPath(fixture), {
    token: 'token-1',
    requestedDays: 30,
    ...body,
  });
}

async function decide(
  fixture: Fixture,
  offerId: string,
  action: 'confirm' | 'reject',
  body: Record<string, unknown> = {},
) {
  return api('POST', consultationPath(fixture, `/${offerId}/${action}`), {
    token: 'token-1',
    version: 1,
    ...(action === 'confirm' ? { selectedDays: 30 } : {}),
    ...body,
  });
}

function offerRows(gameId: string): any[] {
  return db.prepare('SELECT * FROM chat_transit_offers WHERE game_id = ? ORDER BY rowid')
    .all(gameId) as any[];
}

function commitmentRows(gameId: string): any[] {
  return db.prepare('SELECT * FROM game_commitments WHERE game_id = ? ORDER BY rowid')
    .all(gameId) as any[];
}

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  const repos = await import('../src/repositories');
  gameRepository = repos.gameRepository;
  commitmentRepository = repos.commitmentRepository;
  repos.worldRepository.createWithRegions(
    {
      id: WORLD_ID, name: 'P3 Transiti API', description: 'Fixture', startDate: '1951-01-01',
      basePrompt: 'Fixture', historicalAccuracy: 0.8,
    },
    [
      {
        id: REGION_ITA, name: 'Italia', color: '#009246', owner: PLAYER,
        population: 57_300_000, gdp: 1146, militaryPower: 90, flag: PLAYER,
        coastal: true, borders: [], objects: [],
      },
      {
        id: REGION_FRA, name: 'Francia', color: '#0055a4', owner: COUNTERPARTY,
        population: 42_000_000, gdp: 1100, militaryPower: 95, flag: COUNTERPARTY,
        coastal: true, borders: [], objects: [],
      },
    ],
  );
  const registryModule = await import('../src/session-registry');
  registryModule.initSessionRegistry(provider);
  registry = registryModule.getSessionRegistry();

  const { chatsRouter } = await import('../src/routes/chats.routes');
  const app = express();
  app.use(express.json());
  app.use('/api/games', chatsRouter);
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

describe('GET /game/chats/:chatId/consultation — lettura calda e sola lettura', () => {
  it('espone ancora, chat bilaterale e nessuna offerta senza scrivere né chiamare il provider', async () => {
    const fixture = await freshGame('Lettura calda');
    const changes = () => Number(db.prepare('SELECT total_changes() AS n').get().n);
    const before = changes();

    const response = await read(fixture);

    expect(response.status).toBe(200);
    expect(response.body.chat).toEqual({
      id: fixture.chatId,
      counterpartyPolityId: COUNTERPARTY,
      counterpartyName: 'Francia',
    });
    expect(response.body.playerPolityId).toBe(PLAYER);
    expect(response.body.anchor).toEqual({
      ...anchorOf(fixture),
      date: fixture.session.getCurrentDate(),
    });
    expect(response.body.latest).toBeNull();
    expect(response.body.history).toEqual([]);
    expect(response.body.historyLimit).toBe(20);
    expect(response.body.canWrite).toBe(true);
    expect(response.body.writeBlockedReason).toBeNull();
    expect(response.body.materialEffect).toBe(false);
    expect(changes()).toBe(before);
    expect(providerCalls).toBe(0);
  });
});

describe('POST /consultation — proposta, controfferta, conferma e replay', () => {
  it('proietta la controfferta, conferma i termini esatti e legge la prova reale', async () => {
    const fixture = await freshGame('Controfferta');
    const anchor = anchorOf(fixture);
    const deadline = addDays(fixture.session.getCurrentDate(), 30);
    db.prepare(`
      INSERT OR REPLACE INTO game_resource_stocks
        (game_id, polity_id, stock, updated_turn, updated_date, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(fixture.gameId, PLAYER, '{"money":10}', fixture.session.getCurrentTurn(),
      fixture.session.getCurrentDate(), 'now');
    db.prepare(`
      INSERT INTO pending_actions (id, game_id, text, created_at, status, delivery_status, execution_status)
      VALUES (?, ?, ?, ?, 'pending', 'queued', 'not_started')
    `).run(`queue-${fixture.gameId}`, fixture.gameId, 'Ordine', 'now');
    const stockBefore = db.prepare('SELECT * FROM game_resource_stocks WHERE game_id = ?').get(fixture.gameId);
    const queueBefore = db.prepare('SELECT * FROM pending_actions WHERE game_id = ?').get(fixture.gameId);

    const proposed = await propose(fixture, { requestedDays: 90, anchor });
    expect(proposed.status).toBe(200);
    expect(proposed.body.replayed).toBe(false);
    expect(proposed.body.offer).toMatchObject({
      state: 'countered',
      stateLabel: 'controfferta',
      status: 'proposed',
      version: 1,
      requestedDays: 90,
      supportedDays: 30,
      selectedDays: null,
      engineDecision: 'countered',
      stale: false,
      commitment: null,
      commitmentId: null,
      anchor: { ...anchor, date: fixture.session.getCurrentDate() },
    });
    expect(proposed.body.offer.reply).toMatchObject({
      decision: 'countered',
      requestedDays: 90,
      supportedDays: 30,
    });
    expect(offerRows(fixture.gameId)).toHaveLength(1);

    const replay = await propose(fixture, { requestedDays: 90, anchor });
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.offer.id).toBe(proposed.body.offer.id);
    expect(offerRows(fixture.gameId)).toHaveLength(1);

    const firstRead = await read(fixture);
    expect(firstRead.status).toBe(200);
    expect(firstRead.body.latest.id).toBe(proposed.body.offer.id);
    expect(firstRead.body.history).toEqual([]);

    const wrongTerms = await decide(fixture, proposed.body.offer.id, 'confirm', {
      selectedDays: 60, anchor,
    });
    expect(wrongTerms.status).toBe(400);
    expect(wrongTerms.body.code).toBe('invalid_terms');
    expect(commitmentRows(fixture.gameId)).toEqual([]);

    const confirmed = await decide(fixture, proposed.body.offer.id, 'confirm', {
      selectedDays: 30, anchor,
    });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.replayed).toBe(false);
    expect(confirmed.body.offer).toMatchObject({
      state: 'confirmed',
      stateLabel: 'confermata',
      status: 'confirmed',
      version: 2,
      selectedDays: 30,
      commitmentId: expect.stringMatching(/^transit-consultation:[0-9a-f-]{36}$/i),
      commitment: {
        deadline,
        status: 'in vigore',
        materialEffect: false,
      },
    });
    expect(confirmed.body.offer.commitment.id).toBe(confirmed.body.offer.commitmentId);

    const confirmReplay = await decide(fixture, proposed.body.offer.id, 'confirm', {
      selectedDays: 30, anchor,
    });
    expect(confirmReplay.status).toBe(200);
    expect(confirmReplay.body.replayed).toBe(true);
    expect(confirmReplay.body.offer.commitmentId).toBe(confirmed.body.offer.commitmentId);
    expect(commitmentRows(fixture.gameId)).toHaveLength(1);

    const after = await read(fixture);
    expect(after.body.latest.state).toBe('confirmed');
    expect(after.body.latest.commitment.status).toBe('in vigore');
    expect(after.body.latest.reply.decision).toBe('countered');

    // Nessun effetto materiale: cassa e coda sono intatte.
    expect(db.prepare('SELECT * FROM game_resource_stocks WHERE game_id = ?').get(fixture.gameId))
      .toEqual(stockBefore);
    expect(db.prepare('SELECT * FROM pending_actions WHERE game_id = ?').get(fixture.gameId))
      .toEqual(queueBefore);

    // La scadenza si legge dalla deadline della prova, non da uno stato
    // generico dedotto: il registro può restare `active` fino al tick.
    moveClock(fixture, 31);
    const expired = await read(fixture);
    expect(expired.body.latest.state).toBe('confirmed');
    expect(expired.body.latest.commitment.status).toBe('scaduta');
    expect(expired.body.latest.commitment.deadline).toBe(deadline);
  });

  it('ignora attori e risultati inviati dal client: decide solo il server', async () => {
    const fixture = await freshGame('Attori dal client');
    const proposed = await propose(fixture, {
      requestedDays: 30,
      anchor: anchorOf(fixture),
      counterpartyPolityId: 'GBR',
      playerPolityId: 'AUT',
      engineDecision: 'accepted',
      supportedDays: 90,
      commitmentId: 'transit-consultation:00000000-0000-4000-8000-000000000000',
    });

    expect(proposed.status).toBe(200);
    expect(proposed.body.offer.engineDecision).toBe('accepted');
    expect(proposed.body.offer.supportedDays).toBe(30);
    expect(proposed.body.offer.requestedDays).toBe(30);
    expect(proposed.body.offer.selectedDays).toBeNull();
    expect(proposed.body.offer.commitmentId).toBeNull();
    expect(offerRows(fixture.gameId)[0].counterparty_polity_id).toBe(COUNTERPARTY);
    expect(offerRows(fixture.gameId)[0].player_polity_id).toBe(PLAYER);
  });

  it('mostra «unknown» quando la prova confermata non è più nel registro, mai uno stato generico', async () => {
    const fixture = await freshGame('Prova mancante');
    const anchor = anchorOf(fixture);
    const proposed = await propose(fixture, { requestedDays: 30, anchor });
    const confirmed = await decide(fixture, proposed.body.offer.id, 'confirm', {
      selectedDays: 30, anchor,
    });
    expect(confirmed.body.offer.commitment).toMatchObject({ status: 'in vigore' });

    db.prepare('DELETE FROM game_commitments WHERE game_id = ?').run(fixture.gameId);
    const after = await read(fixture);
    expect(after.body.latest.state).toBe('confirmed');
    expect(after.body.latest.commitment).toBe('unknown');
    expect(after.body.latest.commitmentId).toBe(confirmed.body.offer.commitmentId);
  });

  it('rifiuta la conferma quando la controparte è ostile', async () => {
    const fixture = await freshGame('Ostile', { relationship: 'hostile' });
    const proposed = await propose(fixture, { requestedDays: 30, anchor: anchorOf(fixture) });

    expect(proposed.status).toBe(200);
    expect(proposed.body.offer).toMatchObject({
      state: 'refused',
      stateLabel: 'rifiutata',
      engineDecision: 'refused',
      supportedDays: null,
      commitment: null,
    });

    const confirmed = await decide(fixture, proposed.body.offer.id, 'confirm', {
      selectedDays: 30, anchor: anchorOf(fixture),
    });
    expect(confirmed.status).toBe(409);
    expect(confirmed.body.code).toBe('invalid_transition');
    expect(commitmentRows(fixture.gameId)).toEqual([]);
  });

  it('chiude con «Rifiuta» in modo idempotente e senza impegno', async () => {
    const fixture = await freshGame('Rifiuto del giocatore');
    const anchor = anchorOf(fixture);
    const proposed = await propose(fixture, { requestedDays: 30, anchor });
    expect(proposed.body.offer.state).toBe('offered');

    const rejected = await decide(fixture, proposed.body.offer.id, 'reject', { anchor });
    expect(rejected.status).toBe(200);
    expect(rejected.body.offer).toMatchObject({
      state: 'rejected',
      stateLabel: 'chiusa',
      status: 'rejected',
      version: 2,
      commitment: null,
    });

    const replay = await decide(fixture, proposed.body.offer.id, 'reject', { anchor });
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.offer.version).toBe(2);
    expect(commitmentRows(fixture.gameId)).toEqual([]);

    const confirmed = await decide(fixture, proposed.body.offer.id, 'confirm', {
      selectedDays: 30, anchor,
    });
    expect(confirmed.status).toBe(409);
    expect(confirmed.body.code).toBe('already_decided');
  });
});

describe('riapertura e token di decisione', () => {
  it('espone decisionToken nella GET e conferma dopo una riapertura senza stato locale', async () => {
    const fixture = await freshGame('Token dopo riapertura');
    const proposed = await propose(fixture, { requestedDays: 30, anchor: anchorOf(fixture) });
    expect(proposed.status).toBe(200);
    expect(proposed.body.offer).toMatchObject({
      state: 'offered', status: 'proposed', version: 1, decisionToken: 'token-1',
    });

    // Riapertura del client: nessuno stato locale, solo la GET calda. Il token
    // è quello originale d'idempotenza, esposto allo scope già verificato.
    const reopened = await read(fixture);
    expect(reopened.status).toBe(200);
    expect(reopened.body.canWrite).toBe(true);
    const card = reopened.body.latest;
    expect(card).toMatchObject({
      id: proposed.body.offer.id,
      state: 'offered',
      version: 1,
      supportedDays: 30,
      decisionToken: 'token-1',
    });

    const confirmed = await decide(fixture, card.id, 'confirm', {
      token: card.decisionToken,
      version: card.version,
      selectedDays: card.supportedDays,
      anchor: anchorOf(fixture),
    });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.replayed).toBe(false);
    expect(confirmed.body.offer.state).toBe('confirmed');
    expect(confirmed.body.offer.decisionToken).toBeNull();

    const after = await read(fixture);
    expect(after.body.latest.state).toBe('confirmed');
    expect(after.body.latest.decisionToken).toBeNull();
    expect(commitmentRows(fixture.gameId)).toHaveLength(1);
  });

  it('rifiuta dalla riapertura con il token della GET, senza seconde righe', async () => {
    const fixture = await freshGame('Rifiuto dopo riapertura');
    const proposed = await propose(fixture, { requestedDays: 30, anchor: anchorOf(fixture) });
    const reopened = await read(fixture);
    expect(reopened.body.latest.decisionToken).toBe('token-1');

    const rejected = await decide(fixture, reopened.body.latest.id, 'reject', {
      token: reopened.body.latest.decisionToken,
      version: reopened.body.latest.version,
      anchor: anchorOf(fixture),
    });
    expect(rejected.status).toBe(200);
    expect(rejected.body.offer).toMatchObject({ state: 'rejected', version: 2, decisionToken: null });
    expect(offerRows(fixture.gameId)).toHaveLength(1);
    expect(commitmentRows(fixture.gameId)).toEqual([]);

    const after = await read(fixture);
    expect(after.body.latest.decisionToken).toBeNull();
  });

  it('legge la storia confermata di una chat archiviata senza scrivere né esporre token', async () => {
    const fixture = await freshGame('Archiviata con prova');
    const anchor = anchorOf(fixture);
    const proposed = await propose(fixture, { requestedDays: 30, anchor });
    const confirmed = await decide(fixture, proposed.body.offer.id, 'confirm', {
      selectedDays: 30, anchor,
    });
    expect(confirmed.status).toBe(200);
    const deadline = addDays(fixture.session.getCurrentDate(), 30);

    fixture.session.archiveChat(fixture.chatId);

    const changes = () => Number(db.prepare('SELECT total_changes() AS n').get().n);
    const before = changes();
    const archivedRead = await read(fixture);
    expect(archivedRead.status).toBe(200);
    expect(archivedRead.body.canWrite).toBe(false);
    expect(archivedRead.body.writeBlockedReason).toBe('chat_archived');
    expect(archivedRead.body.latest).toMatchObject({
      id: confirmed.body.offer.id,
      state: 'confirmed',
      stateLabel: 'confermata',
      commitment: { deadline, status: 'in vigore', materialEffect: false },
      decisionToken: null,
    });
    expect(changes()).toBe(before);
    expect(providerCalls).toBe(0);

    // Nessuna scrittura, nemmeno per una decisione: la chat archiviata è
    // chiusa e il server rifiuta prima di toccare il giornale.
    const blockedConfirm = await decide(fixture, confirmed.body.offer.id, 'confirm', {
      selectedDays: 30, anchor,
    });
    expect(blockedConfirm.status).toBe(409);
    expect(blockedConfirm.body.code).toBe('chat_archived');
    expect(offerRows(fixture.gameId)).toHaveLength(1);
    expect(commitmentRows(fixture.gameId)).toHaveLength(1);
  });

  it('in una chat archiviata una bozza resta leggibile ma non decidibile', async () => {
    const fixture = await freshGame('Archiviata con bozza');
    const proposed = await propose(fixture, { requestedDays: 30, anchor: anchorOf(fixture) });
    expect(proposed.body.offer.decisionToken).toBe('token-1');
    fixture.session.archiveChat(fixture.chatId);

    const reopened = await read(fixture);
    expect(reopened.status).toBe(200);
    expect(reopened.body.canWrite).toBe(false);
    expect(reopened.body.writeBlockedReason).toBe('chat_archived');
    expect(reopened.body.latest.id).toBe(proposed.body.offer.id);
    expect(reopened.body.latest.decisionToken).toBeNull();

    const rejected = await decide(fixture, proposed.body.offer.id, 'reject', {
      anchor: anchorOf(fixture),
    });
    expect(rejected.status).toBe(409);
    expect(rejected.body.code).toBe('chat_archived');
    expect(offerRows(fixture.gameId)).toHaveLength(1);
    expect(offerRows(fixture.gameId)[0].status).toBe('proposed');
  });

  it('non espone token per un’offerta scaduta o in un mondo senza scritture', async () => {
    const staleFixture = await freshGame('Token scaduto');
    const staleProposal = await propose(staleFixture, {
      requestedDays: 30, anchor: anchorOf(staleFixture),
    });
    expect(staleProposal.body.offer.decisionToken).toBe('token-1');
    moveClock(staleFixture, 1);
    const staleRead = await read(staleFixture);
    expect(staleRead.body.latest).toMatchObject({ state: 'stale', decisionToken: null });

    const strict = await freshGame('Token strict');
    const strictProposal = await propose(strict, { requestedDays: 30, anchor: anchorOf(strict) });
    expect(strictProposal.body.offer.decisionToken).toBe('token-1');
    db.prepare("UPDATE games SET economy_mode = 'strict' WHERE id = ?").run(strict.gameId);
    const strictRead = await read(strict);
    expect(strictRead.body.canWrite).toBe(false);
    expect(strictRead.body.latest).toMatchObject({ state: 'offered', decisionToken: null });
  });
  it('non proietta come in vigore una prova che non corrisponde più all’offerta', async () => {
    const fixture = await freshGame('Prova incoerente');
    const anchor = anchorOf(fixture);
    const proposed = await propose(fixture, { requestedDays: 30, anchor });
    const confirmed = await decide(fixture, proposed.body.offer.id, 'confirm', {
      selectedDays: 30, anchor,
    });
    expect(confirmed.body.offer.commitment).toMatchObject({ status: 'in vigore' });

    // La riga del registro esiste ma non è più quella nata con l'offerta: la
    // lettura non la dichiara «in vigore» e un replay non fabbrica un esito.
    db.prepare('UPDATE game_commitments SET created_turn = 999 WHERE game_id = ?')
      .run(fixture.gameId);
    const after = await read(fixture);
    expect(after.body.latest.state).toBe('confirmed');
    expect(after.body.latest.commitment).toBe('unknown');

    const replay = await decide(fixture, confirmed.body.offer.id, 'confirm', {
      selectedDays: 30, anchor,
    });
    expect(replay.status).toBe(500);
    expect(replay.body.code).toBe('corrupt_record');
    expect(commitmentRows(fixture.gameId)).toHaveLength(1);
  });

  it('espone solo il token dell’offerta nello scope della chat richiesta', async () => {
    const fixture = await freshGame('Token per chat');
    await propose(fixture, { requestedDays: 30, anchor: anchorOf(fixture) });
    const otherChatId = insertChat(fixture);
    const other = await api('POST', `${fixture.gameId}/chats/${otherChatId}/consultation`, {
      token: 'token-altra-chat', requestedDays: 30, anchor: anchorOf(fixture),
    });
    expect(other.status).toBe(200);
    expect(other.body.offer.decisionToken).toBe('token-altra-chat');

    const firstRead = await read(fixture);
    expect(firstRead.body.latest.decisionToken).toBe('token-1');
    expect(JSON.stringify(firstRead.body)).not.toContain('token-altra-chat');
  });
});

describe('ancoraggio, limiti e guardie di scrittura', () => {
  it('proietta una bozza arretrata come scaduta e non crea richieste stantie', async () => {
    const fixture = await freshGame('Ancora arretrata');
    const oldAnchor = anchorOf(fixture);
    const proposed = await propose(fixture, { requestedDays: 30, anchor: oldAnchor });
    expect(proposed.status).toBe(200);

    moveClock(fixture, 1);
    const stale = await read(fixture);
    expect(stale.body.latest).toMatchObject({
      state: 'stale',
      stateLabel: 'scaduta',
      stale: true,
      engineDecision: 'accepted',
    });

    const refusedStaleCreate = await propose(fixture, {
      token: 'stale-token', requestedDays: 30, anchor: oldAnchor,
    });
    expect(refusedStaleCreate.status).toBe(409);
    expect(refusedStaleCreate.body.code).toBe('stale_anchor');
    expect(offerRows(fixture.gameId)).toHaveLength(1);

    const noExpectedAnchor = await propose(fixture, {
      token: 'stale-token', requestedDays: 30,
    });
    expect(noExpectedAnchor.status).toBe(200);
    expect(noExpectedAnchor.body.offer.stale).toBe(false);
  });

  it('limita la storia e sceglie l’ultima offerta in modo deterministico', async () => {
    const fixture = await freshGame('Storia limitata');
    const anchor = anchorOf(fixture);
    for (let index = 0; index < 4; index++) {
      const response = await propose(fixture, {
        token: `history-${index}`, requestedDays: 30, anchor,
      });
      expect(response.status).toBe(200);
    }

    const response = await read(fixture, 3);
    expect(response.status).toBe(200);
    expect(response.body.historyLimit).toBe(3);
    expect(response.body.latest.id).toBe(offerRows(fixture.gameId).at(-1).id);
    expect(response.body.history).toHaveLength(2);
    expect(new Set([response.body.latest.id, ...response.body.history.map((item: any) => item.id)]).size)
      .toBe(3);

    const clamped = await read(fixture, 999);
    expect(clamped.body.historyLimit).toBe(50);
  });

  it('legge il registro una volta per proiezione, non una volta per offerta', async () => {
    const fixture = await freshGame('Registro una lettura');
    const anchor = anchorOf(fixture);
    // Tre conferme reali: ogni proiezione confermata porta la sua prova.
    for (let index = 0; index < 3; index++) {
      const token = `registry-${index}`;
      const proposed = await propose(fixture, { token, requestedDays: 30, anchor });
      expect(proposed.status).toBe(200);
      const confirmed = await decide(fixture, proposed.body.offer.id, 'confirm', {
        token, selectedDays: 30, anchor,
      });
      expect(confirmed.status).toBe(200);
      // Chiude l'intesa precedente per permettere la successiva.
      db.prepare("UPDATE game_commitments SET status = 'expired' WHERE game_id = ?")
        .run(fixture.gameId);
    }

    const spy = vi.spyOn(commitmentRepository, 'list');
    try {
      const response = await read(fixture, 10);
      expect(response.status).toBe(200);
      const projected = [response.body.latest, ...response.body.history];
      expect(projected).toHaveLength(3);
      // La prova reale non si perde nella lettura condivisa.
      for (const view of projected) {
        expect(view.state).toBe('confirmed');
        expect(view.commitment).not.toBe('unknown');
        expect(view.commitment.id).toBe(view.commitmentId);
      }
      expect(spy.mock.calls.filter(([gameId]: any[]) => gameId === fixture.gameId))
        .toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('legge una chat già archiviata in sola lettura e rifiuta chat di gruppo, di un altro gioco o non bilaterale', async () => {
    const archived = await freshGame('Archiviata', { archived: true });
    const archivedRead = await read(archived);
    expect(archivedRead.status).toBe(200);
    expect(archivedRead.body.canWrite).toBe(false);
    expect(archivedRead.body.writeBlockedReason).toBe('chat_archived');
    expect(archivedRead.body.latest).toBeNull();
    expect((await propose(archived, { anchor: anchorOf(archived) })).body.code)
      .toBe('chat_archived');

    const group = await freshGame('Gruppo', { group: true });
    const groupRead = await read(group);
    expect(groupRead.status).toBe(409);
    expect(groupRead.body.code).toBe('chat_not_bilateral');

    const owner = await freshGame('Proprietaria');
    const other = await freshGame('Altra partita');
    const foreign = await api('GET', `${owner.gameId}/chats/${other.chatId}/consultation`);
    expect(foreign.status).toBe(404);

    const swapped = await freshGame('Ruoli invertiti', { withChat: false });
    swapped.chatId = insertChat(swapped, { rolesSwapped: true });
    const invalid = await read(swapped);
    expect(invalid.status).toBe(409);
    expect(invalid.body.code).toBe('chat_not_bilateral');
  });

  it('blocca le scritture in strict e a partita conclusa, ma lascia leggere la storia', async () => {
    const strict = await freshGame('Strict');
    db.prepare("UPDATE games SET economy_mode = 'strict' WHERE id = ?").run(strict.gameId);
    const strictRead = await read(strict);
    expect(strictRead.status).toBe(200);
    expect(strictRead.body.canWrite).toBe(false);
    expect(strictRead.body.writeBlockedReason).toBe('strict_world');
    const strictWrite = await propose(strict, { anchor: anchorOf(strict) });
    expect(strictWrite.status).toBe(409);
    expect(strictWrite.body.code).toBe('strict_world');

    const finished = await freshGame('Conclusa');
    const anchor = anchorOf(finished);
    const proposed = await propose(finished, { requestedDays: 30, anchor });
    const confirmed = await decide(finished, proposed.body.offer.id, 'confirm', {
      selectedDays: 30, anchor,
    });
    expect(confirmed.status).toBe(200);
    db.prepare("UPDATE games SET status = 'finished' WHERE id = ?").run(finished.gameId);

    const finishedRead = await read(finished);
    expect(finishedRead.status).toBe(200);
    expect(finishedRead.body.latest.id).toBe(proposed.body.offer.id);
    expect(finishedRead.body.latest.commitment.status).toBe('in vigore');
    expect(finishedRead.body.canWrite).toBe(false);
    expect(finishedRead.body.writeBlockedReason).toBe('game_finished');

    const finishedWrite = await propose(finished, {
      token: 'finished-token', requestedDays: 30, anchor,
    });
    expect(finishedWrite.status).toBe(409);
    expect(finishedWrite.body.code).toBe('game_finished');
  });

  it('risponde 409 con sessione fredda e con un run attivo o in pausa', async () => {
    const cold = await freshGame('Fredda');
    const coldAnchor = anchorOf(cold);
    registry.removeSession(cold.gameId);
    const coldRead = await read(cold);
    expect(coldRead.status).toBe(409);
    expect(coldRead.body.code).toBe('session_cold');
    expect(coldRead.body.retryable).toBe(true);
    const coldWrite = await propose(cold, { anchor: coldAnchor });
    expect(coldWrite.status).toBe(409);
    expect(coldWrite.body.code).toBe('session_cold');

    const paused = await freshGame('In pausa');
    const pausedAnchor = anchorOf(paused);
    paused.session.state.pausedRun = {
      runId: 'run-paused',
      remainingEvents: [],
      destination: 'x',
      incomplete: false,
      currentEventId: null,
      checkpointId: null,
      revision: 1,
    };
    const pausedRead = await read(paused);
    expect(pausedRead.status).toBe(200);
    expect(pausedRead.body.canWrite).toBe(false);
    expect(pausedRead.body.writeBlockedReason).toBe('simulation_in_progress');
    const pausedWrite = await propose(paused, { anchor: pausedAnchor });
    expect(pausedWrite.status).toBe(409);
    expect(pausedWrite.body.code).toBe('simulation_in_progress');
    paused.session.state.pausedRun = null;

    const running = await freshGame('In corso');
    const runningAnchor = anchorOf(running);
    running.session.coordinator.processing = true;
    const runningWrite = await propose(running, { anchor: runningAnchor });
    expect(runningWrite.status).toBe(409);
    expect(runningWrite.body.code).toBe('simulation_in_progress');
    running.session.coordinator.processing = false;
  });
});
