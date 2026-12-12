/**
 * P3 blocco B1 — Giornale delle offerte di consultazione sui transiti.
 *
 * La tabella additiva `chat_transit_offers` è l'unica fonte di termini e
 * consenso di un'offerta. Qui si verificano, con SQLite temporaneo e nessuna
 * rotta/servizio attivo:
 *  - scope server verificato (partita, ramo corrente, chat bilaterale aperta,
 *    giocatore/controparte, turno/data/revisione);
 *  - `propose` con replay esatto token+payload, deduplica e rifiuto del riuso;
 *  - `confirm`/`reject` con versione (CAS) e ancora fresca, un solo impegno
 *    atomico nel registro principale, una sola intesa attiva per coppia;
 *  - nessun supersede/expire globale e nessun effetto materiale;
 *  - rollback reale: un errore non certifica l'offerta né permette un replay
 *    di un esito mai avvenuto;
 *  - primitive tipizzate per lo snapshot B2: solo righe confermate con la prova
 *    d'impegno reale, mai le bozze.
 *
 * Il registro degli impegni resta l'autorità: il giornale conserva i termini e
 * la ricevuta (`commitmentId`), non duplica lo stato dell'impegno.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  applyCommitmentProposals,
  isEngineOriginCommitmentId,
  TRANSIT_CONSULTATION_COMMITMENT_PREFIX,
  type Commitment,
  type CommitmentProposal,
} from '../src/core/simulation/Commitments';
import { addDays } from '../src/core/simulation/calendar';
import { canonicalParticipantKey } from '../src/core/chat/threads';
import { TransitOfferConflictError, type TransitOfferScope } from '../src/core/chat/TransitOffers';
import type { chatTransitOfferRepository as ChatTransitOfferRepository } from '../src/repositories/chat-transit-offer.repository';
import type { snapshotConfirmedTransitOffersForRestore as SnapshotConfirmedTransitOffers } from '../src/repositories/chat-transit-offer.repository';

const databasePath = path.join(
  os.tmpdir(),
  `transit-offer-journal-${process.pid}-${Date.now()}-${randomUUID()}.db`,
);
process.env.OPEN_PAX_DB_PATH = databasePath;

let db: any;
let offers: typeof ChatTransitOfferRepository;
let snapshotConfirmed: typeof SnapshotConfirmedTransitOffers;

const PLAYER = 'ITA';
const COUNTERPARTY = 'FRA';
const TURN = 4;
const DATE = '1951-02-01';
const REVISION = 11;

interface Seeded {
  gameId: string;
  branchId: string;
  chatId: string;
  scope: TransitOfferScope;
}

interface SeedOptions {
  gameId?: string;
  branchId?: string;
  chatId?: string;
  turn?: number;
  date?: string;
  revision?: number;
  difficulty?: string;
  economyMode?: 'legacy' | 'strict';
  status?: 'playing' | 'finished';
  relationship?: string | null;
  playerPolityId?: string;
  counterpartyPolityId?: string;
  groupChat?: boolean;
  archived?: boolean;
}

function seedGame(options: SeedOptions = {}): Seeded {
  const gameId = options.gameId ?? `game-${randomUUID()}`;
  const branchId = options.branchId ?? `branch-${randomUUID()}`;
  const chatId = options.chatId ?? `chat-${randomUUID()}`;
  const turn = options.turn ?? TURN;
  const date = options.date ?? DATE;
  const revision = options.revision ?? REVISION;
  const player = options.playerPolityId ?? PLAYER;
  const counterparty = options.counterpartyPolityId ?? COUNTERPARTY;

  db.prepare('INSERT INTO worlds (id, name, start_date) VALUES (?, ?, ?)')
    .run(`world-${gameId}`, 'Mondo transiti', '1951-01-01');
  db.prepare(`
    INSERT INTO games
      (id, world_id, current_turn, current_date, world_revision, head_branch_id, difficulty,
       economy_mode, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    gameId, `world-${gameId}`, turn, date, revision, branchId, options.difficulty ?? 'normal',
    options.economyMode ?? 'legacy', options.status ?? 'playing',
  );
  db.prepare(`
    INSERT INTO players (id, game_id, name, region_id, color, polity_id)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(`player-${gameId}`, gameId, 'Giocatore', 'region-1', '#667eea', player);

  const participants = [
    { id: player, name: 'Italia', color: '#009246', role: 'player' },
    { id: counterparty, name: 'Francia', color: '#0055a4', role: 'polity' },
    ...(options.groupChat
      ? [{ id: 'GBR', name: 'Regno Unito', color: '#012169', role: 'polity' }]
      : []),
  ];
  db.prepare(`
    INSERT INTO chats
      (id, game_id, polity_id, polity_name, polity_color, participants,
       participant_key, archived, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    chatId, gameId, counterparty, 'Francia', '#0055a4', JSON.stringify(participants),
    canonicalParticipantKey(participants.map(item => item.id)), options.archived ? 1 : 0,
    `${date}T00:00:00.000Z`,
  );

  if (options.relationship !== null) {
    db.prepare(`
      INSERT INTO game_relationships (game_id, from_polity_id, to_polity_id, relationship)
      VALUES (?, ?, ?, ?)
    `).run(gameId, counterparty, player, options.relationship ?? 'neutral');
  }

  return {
    gameId,
    branchId,
    chatId,
    scope: {
      gameId, branchId, chatId,
      playerPolityId: player,
      counterpartyPolityId: counterparty,
      turn, date, worldRevision: revision,
    },
  };
}

function moveClock(seeded: Seeded, input: { turn?: number; date?: string; revision?: number }): TransitOfferScope {
  const turn = input.turn ?? seeded.scope.turn;
  const date = input.date ?? seeded.scope.date;
  const revision = input.revision ?? seeded.scope.worldRevision;
  db.prepare(`
    UPDATE games SET current_turn = ?, current_date = ?, world_revision = ?
     WHERE id = ?
  `).run(turn, date, revision, seeded.gameId);
  return { ...seeded.scope, turn, date, worldRevision: revision };
}

function propose(seeded: Seeded, overrides: Partial<Parameters<typeof ChatTransitOfferRepository.propose>[0]> = {}) {
  return offers.propose({
    scope: seeded.scope,
    token: 'token-1',
    requestedDays: 60,
    ...overrides,
  } as any);
}

function confirm(
  seeded: Seeded,
  id: string,
  version: number,
  overrides: Partial<Parameters<typeof ChatTransitOfferRepository.confirm>[0]> = {},
) {
  return offers.confirm({
    scope: seeded.scope,
    id,
    token: 'token-1',
    version,
    selectedDays: 30,
    ...overrides,
  } as any);
}

function reject(
  seeded: Seeded,
  id: string,
  version: number,
  overrides: Partial<Parameters<typeof ChatTransitOfferRepository.reject>[0]> = {},
) {
  return offers.reject({
    scope: seeded.scope,
    id,
    token: 'token-1',
    version,
    ...overrides,
  } as any);
}

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error: any) {
    if (error?.name === 'TransitOfferConflictError' && typeof error.code === 'string') {
      return error.code;
    }
    throw error;
  }
  throw new Error('era attesa una TransitOfferConflictError');
}

function offerRows(gameId: string): any[] {
  return db.prepare('SELECT * FROM chat_transit_offers WHERE game_id = ? ORDER BY rowid').all(gameId) as any[];
}

function commitmentRows(gameId: string): any[] {
  return db.prepare('SELECT * FROM game_commitments WHERE game_id = ? ORDER BY rowid').all(gameId) as any[];
}

function insertLegacyCommitment(gameId: string, overrides: Record<string, unknown> = {}): void {
  db.prepare(`
    INSERT INTO game_commitments
      (id, game_id, branch_id, commitment_key, commitment_id, type, actor, counterparty,
       description, importance, status, created_date, created_turn, deadline, source_event_id,
       note, updated_date, updated_turn)
    VALUES (?, ?, 'main', ?, ?, 'treaty', 'ITA', 'AUT', 'Patto preesistente', 3, 'active',
            '1950-12-01', 1, NULL, NULL, '', '1950-12-01', 1)
  `).run(
    overrides.id ?? `legacy-${randomUUID()}`,
    gameId,
    overrides.commitmentKey ?? 'ITA|AUT|treaty|patto',
    overrides.commitmentId ?? `legacy-${randomUUID()}`,
  );
}

const ENGINE_UUID = '2f8c1e4a-9b7d-4c3e-8a1f-6d5b2c9e7a10';

const activeCommitment = (over: Partial<Commitment> = {}): Commitment => ({
  id: 'ITA|FRA|trade-agreement|consultazione',
  type: 'trade-agreement',
  actor: 'ITA',
  counterparty: 'FRA',
  description: 'Consultazione sui transiti commerciali',
  createdDate: '1951-01-01',
  createdTurn: 1,
  status: 'active',
  deadline: '1951-03-01',
  sourceEventId: 'offer-1',
  importance: 2,
  updatedDate: '1951-01-01',
  updatedTurn: 1,
  note: '',
  ...over,
});

const proposal = (over: Partial<CommitmentProposal> = {}): CommitmentProposal => ({
  type: 'trade-agreement',
  actor: 'ITA',
  counterparty: 'FRA',
  description: 'Nuovo accordo commerciale',
  importance: 2,
  ...over,
});

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  ({ chatTransitOfferRepository: offers } = await import('../src/repositories/chat-transit-offer.repository'));
  ({ snapshotConfirmedTransitOffersForRestore: snapshotConfirmed } =
    await import('../src/repositories/chat-transit-offer.repository'));
});

beforeEach(() => {
  db.prepare('DELETE FROM game_commitments').run();
  db.prepare('DELETE FROM chat_transit_offers').run();
  db.prepare('DELETE FROM pending_actions').run();
  db.prepare('DELETE FROM chat_messages').run();
  db.prepare('DELETE FROM chats').run();
  db.prepare('DELETE FROM game_relationships').run();
  db.prepare('DELETE FROM players').run();
  db.prepare('DELETE FROM games').run();
  db.prepare('DELETE FROM worlds').run();
});

afterAll(() => {
  db?.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(databasePath + suffix, { force: true });
});

describe('P3-B1 — propose: termini, replay esatto e deduplica', () => {
  it('registra la replica del motore, non una decisione del client', () => {
    const seeded = seedGame({ relationship: 'ally' });
    const result = propose(seeded, { requestedDays: 60 });

    expect(result.replayed).toBe(false);
    expect(result.offer.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(result.offer.scope).toEqual(seeded.scope);
    expect(result.offer.requestedDays).toBe(60);
    expect(result.offer.supportedDays).toBe(60);
    expect(result.offer.engineDecision).toBe('accepted');
    expect(result.offer.status).toBe('proposed');
    expect(result.offer.version).toBe(1);
    expect(result.offer.commitmentId).toBeNull();
    expect(result.offer.payload).toEqual({ requestedDays: 60 });

    const rows = offerRows(seeded.gameId);
    expect(rows).toHaveLength(1);
    expect(rows[0].relationship).toBe('ally');
    expect(rows[0].difficulty).toBe('normal');
  });

  it('un replay identico di token+payload restituisce la stessa offerta senza scrivere', () => {
    const seeded = seedGame();
    const first = propose(seeded, { requestedDays: 30 });
    const second = propose(seeded, { requestedDays: 30 });

    expect(second.replayed).toBe(true);
    expect(second.offer.id).toBe(first.offer.id);
    expect(second.offer.version).toBe(1);
    expect(offerRows(seeded.gameId)).toHaveLength(1);
  });

  it('lo stesso token con un payload diverso è un riuso, non un secondo retry', () => {
    const seeded = seedGame();
    propose(seeded, { requestedDays: 30 });

    expect(codeOf(() => propose(seeded, { requestedDays: 60 }))).toBe('token_reuse');
    expect(offerRows(seeded.gameId)).toHaveLength(1);
  });

  it('un payload fuori dalle durate canoniche non viene arrotondato', () => {
    const seeded = seedGame();
    expect(codeOf(() => propose(seeded, { requestedDays: 45 }))).toBe('invalid_payload');
    expect(offerRows(seeded.gameId)).toEqual([]);
  });

  it('un replay con ancora diversa è stantio, non un esito certificato', () => {
    const seeded = seedGame();
    propose(seeded, { requestedDays: 30 });
    const fresh = moveClock(seeded, { revision: REVISION + 1 });

    expect(codeOf(() => offers.propose({
      scope: fresh, token: 'token-1', requestedDays: 30,
    }))).toBe('stale_anchor');
    expect(offerRows(seeded.gameId)).toHaveLength(1);
  });

  it('la controparte ostile rifiuta e non sostiene termini confermabili', () => {
    const seeded = seedGame({ relationship: 'hostile' });
    const result = propose(seeded, { requestedDays: 30 });

    expect(result.offer.engineDecision).toBe('refused');
    expect(result.offer.supportedDays).toBeNull();
    expect(codeOf(() => confirm(seeded, result.offer.id, 1))).toBe('invalid_transition');
    expect(commitmentRows(seeded.gameId)).toEqual([]);
  });
});

describe('P3-B1 — scope server verificato', () => {
  it('non legge né scrive da una chat di gruppo, chiusa o di un altro gioco', () => {
    const group = seedGame({ groupChat: true });
    expect(codeOf(() => propose(group))).toBe('invalid_scope');

    const closed = seedGame({ archived: true });
    expect(codeOf(() => propose(closed))).toBe('invalid_scope');

    const seeded = seedGame();
    const other = seedGame();
    expect(codeOf(() => offers.propose({
      ...seeded,
      scope: { ...seeded.scope, chatId: other.chatId },
      token: 'scope-token',
      requestedDays: 30,
    } as any))).toBe('not_found');
  });

  it('rifiuta ramo, turno, data, revisione, giocatore o controparte non correnti', () => {
    const seeded = seedGame();
    const wrongBranch = { ...seeded.scope, branchId: 'altro-ramo' };
    expect(codeOf(() => offers.propose({
      scope: wrongBranch, token: 't-branch', requestedDays: 30,
    }))).toBe('stale_anchor');

    const wrongTurn = { ...seeded.scope, turn: seeded.scope.turn + 1 };
    expect(codeOf(() => offers.propose({
      scope: wrongTurn, token: 't-turn', requestedDays: 30,
    }))).toBe('stale_anchor');

    const wrongDate = { ...seeded.scope, date: '1951-02-02' };
    expect(codeOf(() => offers.propose({
      scope: wrongDate, token: 't-date', requestedDays: 30,
    }))).toBe('stale_anchor');

    const wrongRevision = { ...seeded.scope, worldRevision: seeded.scope.worldRevision + 1 };
    expect(codeOf(() => offers.propose({
      scope: wrongRevision, token: 't-revision', requestedDays: 30,
    }))).toBe('stale_anchor');

    const wrongPlayer = { ...seeded.scope, playerPolityId: 'AUT' };
    expect(codeOf(() => offers.propose({
      scope: wrongPlayer, token: 't-player', requestedDays: 30,
    }))).toBe('invalid_scope');

    const wrongCounterparty = { ...seeded.scope, counterpartyPolityId: 'AUT' };
    expect(codeOf(() => offers.propose({
      scope: wrongCounterparty, token: 't-counterparty', requestedDays: 30,
    }))).toBe('invalid_scope');
  });

  it('le letture sono limitate e isolate per chat/partita', () => {
    const seeded = seedGame();
    for (let index = 0; index < 5; index++) {
      offers.propose({ scope: seeded.scope, token: `bounded-${index}`, requestedDays: 30 });
    }
    const other = seedGame();
    offers.propose({ scope: other.scope, token: 'other-token', requestedDays: 30 });

    const bounded = offers.listForChat(seeded.scope, 2);
    expect(bounded).toHaveLength(2);
    expect(bounded.every(item => item.scope.chatId === seeded.chatId)).toBe(true);
    expect(offers.listForChat(seeded.scope, 999)).toHaveLength(5);
    expect(offers.listForChat(other.scope, 999)).toHaveLength(1);
  });

  it('una replica salvata e manomessa non conferma termini che il motore non ha sostenuto', () => {
    const seeded = seedGame({ relationship: 'neutral', difficulty: 'normal' });
    const proposed = propose(seeded, { requestedDays: 30 });

    db.prepare(`
      UPDATE chat_transit_offers
         SET engine_decision = 'accepted', supported_days = 90
       WHERE id = ?
    `).run(proposed.offer.id);

    expect(codeOf(() => confirm(seeded, proposed.offer.id, 1, { selectedDays: 90 })))
      .toBe('corrupt_record');
    expect(commitmentRows(seeded.gameId)).toEqual([]);
    expect(offerRows(seeded.gameId)[0].status).toBe('proposed');
  });

  it('una partita strict o conclusa rifiuta le scritture ma conserva la storia confermata', () => {
    const strict = seedGame({ economyMode: 'strict' });
    expect(codeOf(() => propose(strict))).toBe('strict_world');
    expect(() => offers.propose({ scope: strict.scope, token: 'strict-token', requestedDays: 30 }))
      .toThrow(TransitOfferConflictError);
    db.prepare("UPDATE games SET economy_mode = 'legacy' WHERE id = ?").run(strict.gameId);
    const strictHistory = propose(strict, { requestedDays: 30 });
    db.prepare("UPDATE games SET economy_mode = 'strict' WHERE id = ?").run(strict.gameId);
    expect(offers.listForChat(strict.scope, 20).map(item => item.id)).toEqual([strictHistory.offer.id]);
    expect(offers.findById(strict.scope, strictHistory.offer.id)?.id).toBe(strictHistory.offer.id);

    const finished = seedGame();
    const proposed = propose(finished, { requestedDays: 30 });
    const confirmed = confirm(finished, proposed.offer.id, 1, { selectedDays: 30 });
    db.prepare("UPDATE games SET status = 'finished' WHERE id = ?").run(finished.gameId);

    // La storia confermata resta leggibile, con la prova reale.
    expect(offers.listForChat(finished.scope, 20).map(item => item.id)).toEqual([proposed.offer.id]);
    expect(offers.findById(finished.scope, proposed.offer.id)?.commitmentId)
      .toBe(confirmed.offer.commitmentId);
    expect(() => propose(finished, { token: 'finished-new', requestedDays: 30 }))
      .toThrow(TransitOfferConflictError);
    expect(codeOf(() => confirm(finished, proposed.offer.id, 1, { selectedDays: 30 })))
      .toBe('game_finished');
    expect(codeOf(() => reject(finished, proposed.offer.id, 1))).toBe('game_finished');
  });
});

describe('P3-B1 — confirm: CAS, impegno atomico e una sola intesa per coppia', () => {
  it('conferma i termini esatti e appende un solo impegno nel registro principale', () => {
    const seeded = seedGame();
    insertLegacyCommitment(seeded.gameId, { id: 'legacy-head' });
    insertLegacyCommitment(seeded.gameId, { id: 'legacy-tail' });
    db.prepare(`
      INSERT INTO game_resource_stocks (game_id, polity_id, stock, updated_turn, updated_date, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(seeded.gameId, PLAYER, '{"money":22.92,"food":100}', TURN, DATE, 'now');
    db.prepare(`
      INSERT INTO pending_actions (id, game_id, text, created_at, status, delivery_status, execution_status)
      VALUES (?, ?, ?, ?, 'pending', 'queued', 'not_started')
    `).run(`queue-${seeded.gameId}`, seeded.gameId, 'Ordine preesistente', `${DATE}T00:00:00.000Z`);

    const stockBefore = db.prepare('SELECT * FROM game_resource_stocks WHERE game_id = ?').get(seeded.gameId);
    const queueBefore = db.prepare('SELECT * FROM pending_actions WHERE game_id = ?').get(seeded.gameId);
    const legacyBefore = commitmentRows(seeded.gameId);
    const proposed = propose(seeded, { requestedDays: 30 });
    const result = confirm(seeded, proposed.offer.id, 1, { selectedDays: 30 });

    expect(result.replayed).toBe(false);
    expect(result.offer.status).toBe('confirmed');
    expect(result.offer.version).toBe(2);
    expect(result.offer.selectedDays).toBe(30);
    expect(result.offer.commitmentId).toMatch(
      new RegExp(`^${TRANSIT_CONSULTATION_COMMITMENT_PREFIX}[0-9a-f-]{36}$`, 'i'),
    );
    expect(result.offer.decidedAt).toBeTruthy();

    const rows = commitmentRows(seeded.gameId);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual(legacyBefore[0]);
    expect(rows[1]).toEqual(legacyBefore[1]);
    const created = rows[2];
    expect(created.branch_id).toBe('main');
    expect(created.commitment_id).toBe(result.offer.commitmentId);
    expect(created.type).toBe('trade-agreement');
    expect(created.actor).toBe(PLAYER);
    expect(created.counterparty).toBe(COUNTERPARTY);
    expect(created.status).toBe('active');
    expect(created.source_event_id).toBe(proposed.offer.id);
    expect(created.deadline).toBe(addDays(DATE, 30));
    expect(created.importance).toBe(2);
    expect(isEngineOriginCommitmentId(created.commitment_id)).toBe(true);

    // Lo stato letto è quello della riga reale del giornale, con la prova.
    const readBack = offers.findById(seeded.scope, proposed.offer.id);
    expect(readBack?.status).toBe('confirmed');
    expect(readBack?.commitmentId).toBe(result.offer.commitmentId);

    // Nessun effetto materiale, nessun ordine in coda e nessuna riga
    // preesistente toccata.
    expect(db.prepare('SELECT * FROM game_resource_stocks WHERE game_id = ?').get(seeded.gameId))
      .toEqual(stockBefore);
    expect(db.prepare('SELECT * FROM pending_actions WHERE game_id = ?').get(seeded.gameId))
      .toEqual(queueBefore);
    expect(rows[0]).toEqual(legacyBefore[0]);
    expect(rows[1]).toEqual(legacyBefore[1]);

    // Un retry esatto non crea un secondo impegno.
    const replay = confirm(seeded, proposed.offer.id, 1, { selectedDays: 30 });
    expect(replay.replayed).toBe(true);
    expect(replay.offer.commitmentId).toBe(result.offer.commitmentId);
    expect(replay.offer.version).toBe(2);
    expect(commitmentRows(seeded.gameId)).toHaveLength(3);
  });

  it('la controfferta si conferma solo per i termini sostenuti', () => {
    const seeded = seedGame({ relationship: 'ally', difficulty: 'hard' });
    const proposed = propose(seeded, { requestedDays: 90 });
    expect(proposed.offer.engineDecision).toBe('countered');
    expect(proposed.offer.supportedDays).toBe(60);

    expect(codeOf(() => confirm(seeded, proposed.offer.id, 1, { selectedDays: 30 })))
      .toBe('invalid_terms');
    expect(commitmentRows(seeded.gameId)).toEqual([]);

    const confirmed = confirm(seeded, proposed.offer.id, 1, { selectedDays: 60 });
    expect(confirmed.offer.status).toBe('confirmed');
    expect(commitmentRows(seeded.gameId)).toHaveLength(1);
  });

  it('versione stantia e ancora avanzata non certificano nulla', () => {
    const seeded = seedGame();
    const proposed = propose(seeded, { requestedDays: 30 });

    expect(codeOf(() => confirm(seeded, proposed.offer.id, 2, { selectedDays: 30 })))
      .toBe('stale_version');
    expect(offerRows(seeded.gameId)[0].status).toBe('proposed');

    const fresh = moveClock(seeded, { revision: REVISION + 1 });
    expect(codeOf(() => offers.confirm({
      scope: fresh, id: proposed.offer.id, token: 'token-1', version: 1, selectedDays: 30,
    }))).toBe('stale_anchor');
    expect(offerRows(seeded.gameId)[0].status).toBe('proposed');
    expect(commitmentRows(seeded.gameId)).toEqual([]);
  });

  it('una sola intesa attiva per coppia, usando la data canonica della scadenza', () => {
    const seeded = seedGame();
    const first = propose(seeded, { requestedDays: 30 });
    const firstConfirmed = confirm(seeded, first.offer.id, 1, { selectedDays: 30 });

    const second = propose(seeded, { token: 'token-2', requestedDays: 30 });
    expect(codeOf(() => offers.confirm({
      scope: seeded.scope, id: second.offer.id, token: 'token-2', version: 1, selectedDays: 30,
    }))).toBe('active_agreement_exists');
    expect(commitmentRows(seeded.gameId)).toHaveLength(1);
    expect(offerRows(seeded.gameId).find(row => row.id === second.offer.id).status).toBe('proposed');

    // Il vecchio impegno resta com'è (nessun expire/supersede globale); dopo
    // la scadenza canonica una nuova intesa è possibile.
    const afterExpiry = moveClock(seeded, {
      turn: TURN + 1,
      date: addDays(DATE, 31),
      revision: REVISION + 1,
    });
    const third = offers.propose({
      scope: afterExpiry, token: 'token-3', requestedDays: 30,
    });
    const confirmed = offers.confirm({
      scope: afterExpiry, id: third.offer.id, token: 'token-3', version: 1, selectedDays: 30,
    });
    expect(confirmed.offer.status).toBe('confirmed');
    expect(commitmentRows(seeded.gameId)).toHaveLength(2);
    const old = commitmentRows(seeded.gameId)
      .find(row => row.commitment_id === firstConfirmed.offer.commitmentId);
    expect(old.status).toBe('active');
  });
});

describe('P3-B1 — reject e fallimenti transazionali', () => {
  it('rifiuta senza impegno, in modo idempotente', () => {
    const seeded = seedGame();
    const proposed = propose(seeded, { requestedDays: 30 });

    const rejected = reject(seeded, proposed.offer.id, 1);
    expect(rejected.offer.status).toBe('rejected');
    expect(rejected.offer.commitmentId).toBeNull();
    expect(rejected.offer.version).toBe(2);
    expect(commitmentRows(seeded.gameId)).toEqual([]);

    const replay = reject(seeded, proposed.offer.id, 1);
    expect(replay.replayed).toBe(true);
    expect(replay.offer.version).toBe(2);
    expect(codeOf(() => confirm(seeded, proposed.offer.id, 1, { selectedDays: 30 })))
      .toBe('already_decided');
  });

  it('un errore nel registro annulla conferma e ricevuta: il retry esatto poi riesce', () => {
    const seeded = seedGame();
    const proposed = propose(seeded, { requestedDays: 30 });

    db.exec(`
      CREATE TRIGGER fail_transit_commitment
      BEFORE INSERT ON game_commitments
      WHEN NEW.commitment_id LIKE '${TRANSIT_CONSULTATION_COMMITMENT_PREFIX}%'
      BEGIN
        SELECT RAISE(ABORT, 'forced transit confirmation failure');
      END
    `);
    expect(codeOf(() => confirm(seeded, proposed.offer.id, 1, { selectedDays: 30 })))
      .toBe('commitment_failed');
    expect(offerRows(seeded.gameId)[0].status).toBe('proposed');
    expect(offerRows(seeded.gameId)[0].commitment_id).toBeNull();
    expect(offerRows(seeded.gameId)[0].version).toBe(1);
    expect(commitmentRows(seeded.gameId)).toEqual([]);

    db.exec('DROP TRIGGER fail_transit_commitment');
    const retried = confirm(seeded, proposed.offer.id, 1, { selectedDays: 30 });
    expect(retried.offer.status).toBe('confirmed');
    expect(commitmentRows(seeded.gameId)).toHaveLength(1);
  });

  it('un errore dopo l’inserimento del registro annulla davvero la prova e la ricevuta', () => {
    const seeded = seedGame();
    const proposed = propose(seeded, { requestedDays: 30 });

    db.exec(`
      CREATE TRIGGER fail_transit_journal_update
      BEFORE UPDATE ON chat_transit_offers
      WHEN NEW.status = 'confirmed'
      BEGIN
        SELECT RAISE(ABORT, 'forced transit journal failure');
      END
    `);
    expect(codeOf(() => confirm(seeded, proposed.offer.id, 1, { selectedDays: 30 })))
      .toBe('commitment_failed');
    expect(commitmentRows(seeded.gameId)).toEqual([]);
    expect(offerRows(seeded.gameId)[0].status).toBe('proposed');
    expect(offerRows(seeded.gameId)[0].version).toBe(1);
    expect(offerRows(seeded.gameId)[0].commitment_id).toBeNull();

    db.exec('DROP TRIGGER fail_transit_journal_update');
    const retried = confirm(seeded, proposed.offer.id, 1, { selectedDays: 30 });
    expect(retried.offer.status).toBe('confirmed');
    expect(commitmentRows(seeded.gameId)).toHaveLength(1);
  });

  it('un ID del modello che inizia col prefisso non acquisisce il namespace del motore', () => {
    const forged = `transit-consultation:not-a-uuid`;
    expect(isEngineOriginCommitmentId(forged)).toBe(false);
    expect(isEngineOriginCommitmentId(`${TRANSIT_CONSULTATION_COMMITMENT_PREFIX}engine-1`)).toBe(false);

    const minted = applyCommitmentProposals([], [
      proposal({
        actor: `${TRANSIT_CONSULTATION_COMMITMENT_PREFIX}not-a-uuid`,
        counterparty: 'FRA',
        description: 'Proposta ordinaria del modello',
      }),
    ], { date: '1951-02-01', turn: 4 });
    expect(minted.created).toHaveLength(1);
    expect(minted.created[0].id.startsWith(TRANSIT_CONSULTATION_COMMITMENT_PREFIX)).toBe(true);
    expect(isEngineOriginCommitmentId(minted.created[0].id)).toBe(false);

    // La riga classica del modello resta aggiornabile: solo il namespace
    // esatto (prefisso + UUID) è protetto dal motore.
    const updated = applyCommitmentProposals(minted.commitments, [
      { type: 'promise', actor: minted.created[0].actor, counterparty: 'FRA', description: '', id: minted.created[0].id, status: 'broken' },
    ], { date: '1951-02-02', turn: 5 });
    expect(updated.updated.map(item => item.status)).toEqual(['broken']);
  });
});

describe('P3-B1 — snapshot B2 e guardia del registro', () => {
  it('cattura solo le righe confermate con la prova d’impegno reale', () => {
    const seeded = seedGame();
    const confirmedOffer = propose(seeded, { requestedDays: 30 });
    confirm(seeded, confirmedOffer.offer.id, 1, { selectedDays: 30 });
    propose(seeded, { token: 'pending-token', requestedDays: 30 });
    const rejectedOffer = propose(seeded, { token: 'rejected-token', requestedDays: 30 });
    reject(seeded, rejectedOffer.offer.id, 1, { token: 'rejected-token' });

    const snapshot = snapshotConfirmed(seeded.gameId);
    expect(snapshot.version).toBe(1);
    expect(snapshot.branchId).toBe(seeded.branchId);
    expect(snapshot.offers).toHaveLength(1);
    const confirmedId = confirmedOffer.offer.id;
    const proofId = db.prepare('SELECT commitment_id FROM chat_transit_offers WHERE id = ?')
      .get(confirmedId).commitment_id;
    expect(snapshot.offers[0].offer.id).toBe(confirmedId);
    expect(snapshot.offers[0].commitment.id).toBe(proofId);
    expect(snapshot.offers[0].commitment.sourceEventId).toBe(confirmedId);

    // Senza la prova reale nel registro, la riga confermata non entra nello
    // snapshot: B2 non deve poter certificare un impegno che non esiste.
    db.prepare('DELETE FROM game_commitments WHERE game_id = ?').run(seeded.gameId);
    expect(snapshotConfirmed(seeded.gameId).offers).toEqual([]);
    expect(offerRows(seeded.gameId)).toHaveLength(3);
  });

  it('il modello non aggiorna né sostituisce un impegno nato dal motore', () => {
    const engine = activeCommitment({
      id: `${TRANSIT_CONSULTATION_COMMITMENT_PREFIX}${ENGINE_UUID}`,
      deadline: '1951-06-01',
    });
    const head: Commitment = activeCommitment({ id: 'legacy-head', actor: 'ITA', counterparty: 'AUT', description: 'Testa' });
    const tail: Commitment = activeCommitment({ id: 'legacy-tail', actor: 'ITA', counterparty: 'GRE', description: 'Coda' });

    const explicit = applyCommitmentProposals([head, engine, tail], [
      { type: 'promise', actor: 'ITA', counterparty: 'FRA', description: '', id: engine.id, status: 'broken' },
      { type: 'promise', actor: 'ITA', counterparty: 'FRA', description: '', id: engine.id, status: 'expired', note: 'Nota del modello' },
      proposal(),
    ], { date: '1951-02-01', turn: 4 });

    const stillEngine = explicit.commitments.find(item => item.id === engine.id)!;
    expect(stillEngine.status).toBe('active');
    expect(stillEngine).toEqual(engine);
    expect(explicit.commitments.find(item => item.id === head.id)).toEqual(head);
    expect(explicit.commitments.find(item => item.id === tail.id)).toEqual(tail);
    expect(explicit.created.map(item => item.id)).toHaveLength(1);

    // Una proposta con la stessa chiave non rianima la riga del motore.
    const sameKey = applyCommitmentProposals([engine], [
      proposal({ description: engine.description }),
    ], { date: '1951-02-01', turn: 4 });
    expect(sameKey.created).toEqual([]);
    expect(sameKey.updated).toEqual([]);
    expect(sameKey.commitments).toEqual([engine]);

    // La sola scadenza canonica può chiudere una riga del motore.
    const expired = applyCommitmentProposals([engine], [], { date: '1951-07-01', turn: 8 });
    expect(expired.updated.map(item => item.status)).toEqual(['expired']);
    expect(expired.commitments[0].status).toBe('expired');
  });
});
