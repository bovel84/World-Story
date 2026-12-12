/**
 * P3 blocco B2a — snapshot e ripristino della consultazione sui transiti.
 * =====================================================================
 *
 * Il checkpoint di una partita **non-strict** deve riportare indietro anche la
 * consultazione firmata:
 *
 *  - il campo `transitConsultation` è **additivo e versionato** e contiene solo
 *    le righe confermate del giornale P3 con la **prova reale** nel registro
 *    degli impegni (le bozze pendenti non si conservano);
 *  - la cattura è di sola lettura e non scrive nulla; una riga corrotta o senza
 *    prova non viene certificata in uno snapshot;
 *  - il ripristino avviene in **una sola transazione canonica**, dopo la
 *    sostituzione delle chat e dopo la scelta del ramo di destinazione; le
 *    righe provate vengono riancorate al ramo ripristinato, il futuro
 *    abbandonato non lascia né giornale né impegni del motore;
 *  - uno snapshot manomesso viene **rifiutato prima** di ogni mutazione
 *    (termini, prova, ID, chat, parti, date);
 *  - un salvataggio **precedente al campo** resta compatibile: pulisce solo il
 *    namespace P3 e non tocca mai gli impegni legacy del modello.
 *
 * SQLite temporaneo, `GameSession` reale per cattura/salvataggio/rewind, nessun
 * provider LLM, nessuna rete, nessun DB live, nessuna rotta attivata.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonicalParticipantKey } from '../src/core/chat/threads';
import {
  isEngineOriginCommitmentId,
  TRANSIT_CONSULTATION_COMMITMENT_PREFIX,
  type Commitment,
} from '../src/core/simulation/Commitments';
import type { TransitOfferScope } from '../src/core/chat/TransitOffers';

const TEST_DB = path.join(
  os.tmpdir(),
  `world-story-transit-snapshot-${process.pid}-${Date.now()}-${randomUUID()}.db`,
);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

let db: any;
let repos: any;
let registry: any;
let offers: any;
let snapshotConfirmed: any;

const WORLD_ID = 'p3_transit_snapshot_world';
const REGION_ITA = `${WORLD_ID}_ITA`;
const REGION_FRA = `${WORLD_ID}_FRA`;
const PLAYER = 'ITA';
const COUNTERPARTY = 'FRA';
const SCHEMA = 'open_pax_transit_consultation';

interface Fixture {
  gameId: string;
  session: any;
  polityId: string;
  branchId: string;
  chatId: string;
  scope: TransitOfferScope;
}

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function insertChat(gameId: string, chatId: string, date: string): void {
  const participants = [
    { id: PLAYER, name: 'Italia', color: '#009246', role: 'player' },
    { id: COUNTERPARTY, name: 'Francia', color: '#0055a4', role: 'polity' },
  ];
  db.prepare(`
    INSERT INTO chats
      (id, game_id, polity_id, polity_name, polity_color, participants,
       participant_key, archived, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    chatId, gameId, COUNTERPARTY, 'Francia', '#0055a4', JSON.stringify(participants),
    canonicalParticipantKey(participants.map(item => item.id)), `${date}T00:00:00.000Z`,
  );
}

function insertLegacyCommitment(gameId: string, id = 'legacy-modello-1'): void {
  db.prepare(`
    INSERT INTO game_commitments
      (id, game_id, branch_id, commitment_key, commitment_id, type, actor, counterparty,
       description, importance, status, created_date, created_turn, deadline, source_event_id,
       note, updated_date, updated_turn)
    VALUES (?, ?, 'main', 'ITA|AUT|treaty|modello', ?, 'treaty', 'ITA', 'AUT',
            'Patto preesistente del modello', 3, 'active', '1951-01-01', 1, NULL, NULL,
            '', '1951-01-01', 1)
  `).run(`${id}@1`, gameId, id);
}

function currentScope(fixture: Fixture): TransitOfferScope {
  const game = repos.gameRepository.findById(fixture.gameId);
  return {
    gameId: fixture.gameId,
    branchId: repos.gameRepository.getHeadBranch(fixture.gameId) || fixture.branchId,
    chatId: fixture.chatId,
    playerPolityId: fixture.polityId,
    counterpartyPolityId: COUNTERPARTY,
    turn: Number(game.current_turn),
    date: String(game.current_date),
    worldRevision: Number(game.world_revision ?? 0),
  };
}

async function newFixture(label: string): Promise<Fixture> {
  const created = registry.createSession(WORLD_ID, 'Italia', REGION_ITA, '#009246');
  await created.ready;
  const gameId = created.gameId as string;
  const session = created.session as any;
  const polityId = created.region.polityId as string;
  const branchId = repos.gameRepository.getHeadBranch(gameId)
    || repos.gameRepository.ensureMainBranch(gameId);
  const game = repos.gameRepository.findById(gameId);
  const chatId = `chat-${label}-${randomUUID()}`;
  insertChat(gameId, chatId, String(game.current_date));
  const fixture: Fixture = {
    gameId, session, polityId, branchId, chatId,
    scope: {
      gameId, branchId, chatId,
      playerPolityId: polityId,
      counterpartyPolityId: COUNTERPARTY,
      turn: Number(game.current_turn),
      date: String(game.current_date),
      worldRevision: Number(game.world_revision ?? 0),
    },
  };
  return fixture;
}

function moveClock(fixture: Fixture, turn: number, date: string, revision: number): void {
  fixture.session.currentTurn = turn;
  fixture.session.currentDate = date;
  db.prepare('UPDATE games SET current_turn = ?, current_date = ?, world_revision = ? WHERE id = ?')
    .run(turn, date, revision, fixture.gameId);
  fixture.scope = currentScope(fixture);
}

/** Proposta e conferma reali, attraverso il giornale B1. */
function confirmOffer(fixture: Fixture, token: string, requestedDays = 30): any {
  const proposed = offers.propose({
    scope: fixture.scope, token, requestedDays,
  });
  return offers.confirm({
    scope: fixture.scope,
    id: proposed.offer.id,
    token,
    version: proposed.offer.version,
    selectedDays: 30,
  });
}

function proposeOffer(fixture: Fixture, token: string, requestedDays = 30): any {
  return offers.propose({ scope: fixture.scope, token, requestedDays });
}

function readSave(saveId: string): { data: any; hash: string } {
  const row = db.prepare('SELECT data, content_hash FROM saves WHERE id = ?').get(saveId) as any;
  return { data: JSON.parse(row.data), hash: row.content_hash };
}

function captureCheckpoint(session: any): { data: any; hash: string } {
  return readSave(session.save(`cp-${randomUUID()}`).saveId);
}

function offerRows(gameId: string): any[] {
  return db.prepare('SELECT * FROM chat_transit_offers WHERE game_id = ? ORDER BY rowid').all(gameId) as any[];
}

function engineCommitmentRows(gameId: string): any[] {
  // Lo stesso matcher stretto del motore: un ID del modello che inizia col
  // prefisso non è una prova della consultazione.
  return allCommitmentRows(gameId)
    .filter(row => isEngineOriginCommitmentId(row.commitment_id));
}

function allCommitmentRows(gameId: string): any[] {
  return db.prepare('SELECT * FROM game_commitments WHERE game_id = ? ORDER BY rowid').all(gameId) as any[];
}

function chatIds(gameId: string): string[] {
  return (db.prepare('SELECT id FROM chats WHERE game_id = ? ORDER BY id').all(gameId) as any[])
    .map(row => row.id);
}

function gameClock(gameId: string): { turn: number; date: string } {
  // `current_date` va quotato: è anche una keyword SQLite (CURRENT_DATE).
  const row = db.prepare('SELECT current_turn, "current_date" AS game_date FROM games WHERE id = ?')
    .get(gameId) as any;
  return { turn: Number(row.current_turn), date: String(row.game_date) };
}

beforeAll(async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.42);
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  repos = await import('../src/repositories');
  offers = repos.chatTransitOfferRepository;
  snapshotConfirmed = repos.snapshotConfirmedTransitOffersForRestore;
  const registryModule = await import('../src/session-registry');
  registryModule.initSessionRegistry({
    consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
    async generate() { return { content: '{}' }; },
    async stream() { return { content: '{}' }; },
    clearCache() {},
  } as any);
  registry = registryModule.getSessionRegistry();
  repos.worldRepository.createWithRegions(
    {
      id: WORLD_ID, name: 'P3 Transit Snapshot', description: '', startDate: '1951-01-01',
      basePrompt: 'Test', historicalAccuracy: 0.8,
    },
    [
      {
        id: REGION_ITA, name: 'Italia', color: '#009246', owner: 'ITA',
        population: 59_000_000, gdp: 2300, militaryPower: 110, flag: 'ITA', coastal: true,
        borders: [], objects: [],
      },
      {
        id: REGION_FRA, name: 'Francia', color: '#0055a4', owner: 'FRA',
        population: 42_000_000, gdp: 2200, militaryPower: 120, flag: 'FRA', coastal: true,
        borders: [], objects: [],
      },
    ],
  );
});

afterAll(() => {
  vi.restoreAllMocks();
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TEST_DB + suffix, { force: true });
  } catch { /* tmp */ }
});

describe('P3-B2a — cattura del checkpoint', () => {
  it('certifica solo la riga confermata con prova e non scrive nulla', async () => {
    const fixture = await newFixture('capture');
    confirmOffer(fixture, 'capture-ok', 30);
    proposeOffer(fixture, 'capture-pending', 30);

    const changesBefore = Number(db.prepare('SELECT total_changes() AS n').get().n);
    const first = fixture.session.captureCheckpointData();
    const second = fixture.session.captureCheckpointData();
    expect(Number(db.prepare('SELECT total_changes() AS n').get().n)).toBe(changesBefore);
    expect(first.transitConsultation).toEqual(second.transitConsultation);

    const snapshot = first.transitConsultation;
    expect(snapshot).toMatchObject({
      schema: SCHEMA,
      version: 1,
      gameId: fixture.gameId,
      branchId: fixture.branchId,
    });
    expect(snapshot.offers).toHaveLength(1);
    expect(snapshot.offers[0].offer).toMatchObject({
      status: 'confirmed',
      requestedDays: 30,
      supportedDays: 30,
      selectedDays: 30,
      version: 2,
    });
    expect(snapshot.offers[0].commitment).toMatchObject({
      type: 'trade-agreement',
      actor: PLAYER,
      counterparty: COUNTERPARTY,
      status: 'active',
    });
    expect(snapshot.offers[0].commitment.id.startsWith(TRANSIT_CONSULTATION_COMMITMENT_PREFIX)).toBe(true);
    expect(snapshot.offers[0].commitment.sourceEventId).toBe(snapshot.offers[0].offer.id);

    // La bozza pendente non si conserva in uno snapshot.
    const pending = offerRows(fixture.gameId).filter(row => row.status === 'proposed');
    expect(pending).toHaveLength(1);
    expect(snapshot.offers.map((entry: any) => entry.offer.id)).not.toContain(pending[0].id);
  });

  it('una riga confermata senza prova reale non viene certificata', async () => {
    const fixture = await newFixture('capture-noproof');
    confirmOffer(fixture, 'noproof', 30);
    db.prepare('DELETE FROM game_commitments WHERE game_id = ?').run(fixture.gameId);

    const snapshot = fixture.session.captureCheckpointData().transitConsultation;
    expect(snapshot.offers).toEqual([]);
    expect(offerRows(fixture.gameId)).toHaveLength(1);
  });

  it('una riga corrotta resta fuori dal campo, senza rompere il salvataggio', async () => {
    const fixture = await newFixture('capture-corrupt');
    confirmOffer(fixture, 'corrupt', 30);
    db.prepare("UPDATE chat_transit_offers SET relationship = '' WHERE game_id = ?").run(fixture.gameId);

    const snapshot = fixture.session.captureCheckpointData().transitConsultation;
    expect(snapshot).toMatchObject({ schema: SCHEMA, version: 1 });
    expect(snapshot.offers).toEqual([]);
  });

  it('conserva la conferma di una chat archiviata: la prova non sparisce con l’archivio', async () => {
    const fixture = await newFixture('archived');
    const confirmed = confirmOffer(fixture, 'archived-1', 30);
    // Percorso reale: la nuova trattativa con la stessa nazione archivia la
    // precedente, ma l'intesa firmata resta nel giornale e nel registro.
    fixture.session.archiveChat(fixture.chatId);
    expect(db.prepare('SELECT archived FROM chats WHERE id = ?').get(fixture.chatId).archived)
      .toBe(1);
    // Dopo la scadenza della prima intesa (giorno + 31) si può firmare la
    // seconda in una chat attiva: il checkpoint contiene **entrambe**.
    const nextDate = new Date(Date.parse(`${fixture.scope.date}T00:00:00Z`)
      + 31 * 86_400_000).toISOString().slice(0, 10);
    moveClock(fixture, fixture.scope.turn + 1, nextDate, fixture.scope.worldRevision + 1);
    const activeChatId = `chat-archived-active-${randomUUID()}`;
    insertChat(fixture.gameId, activeChatId, fixture.scope.date);
    const activeScope = { ...fixture.scope, chatId: activeChatId };
    const activeProposed = offers.propose({
      scope: activeScope, token: 'archived-active', requestedDays: 30,
    });
    const activeConfirmed = offers.confirm({
      scope: activeScope, id: activeProposed.offer.id, token: 'archived-active',
      version: activeProposed.offer.version, selectedDays: 30,
    });

    const saved = captureCheckpoint(fixture.session);
    const snapshot = saved.data.transitConsultation;
    expect(snapshot).toBeDefined();
    expect(snapshot.offers).toHaveLength(2);
    expect(snapshot.offers.map((entry: any) => entry.offer.id).sort())
      .toEqual([confirmed.offer.id, activeConfirmed.offer.id].sort());
    expect(saved.data.chats.find((item: any) => item.chat.id === fixture.chatId).chat.archived)
      .toBe(true);

    // Futuro scartato, poi ripristino: entrambe le prove tornano, e la chat
    // archiviata resta archiviata come nel checkpoint.
    moveClock(fixture, fixture.scope.turn + 3, '1951-04-04', fixture.scope.worldRevision + 4);
    const futureChatId = `chat-archived-future-${randomUUID()}`;
    insertChat(fixture.gameId, futureChatId, fixture.scope.date);
    offers.propose({
      scope: { ...fixture.scope, chatId: futureChatId },
      token: 'archived-future', requestedDays: 30,
    });
    expect(engineCommitmentRows(fixture.gameId)).toHaveLength(2);
    expect(offerRows(fixture.gameId)).toHaveLength(3);

    fixture.session.loadFromSave(clone(saved.data), saved.hash);

    const rows = offerRows(fixture.gameId);
    expect(rows).toHaveLength(2);
    expect(rows.map(row => row.id).sort())
      .toEqual([confirmed.offer.id, activeConfirmed.offer.id].sort());
    expect(rows.every(row => row.status === 'confirmed')).toBe(true);
    expect(engineCommitmentRows(fixture.gameId)).toHaveLength(2);
    expect(db.prepare('SELECT archived FROM chats WHERE id = ?').get(fixture.chatId).archived)
      .toBe(1);
    expect(fixture.session.captureCheckpointData().transitConsultation)
      .toEqual(saved.data.transitConsultation);
  });

  it('non scrive un campo che il ripristino rifiuterebbe', async () => {
    const fixture = await newFixture('capture-preflight');
    confirmOffer(fixture, 'preflight-capture', 30);
    // La chat viva non è più bilaterale: la prova non appartiene più a questo
    // checkpoint, quindi il campo resta assente invece di essere scritto male.
    db.prepare('UPDATE chats SET participants = ? WHERE id = ?').run(
      JSON.stringify([
        { id: PLAYER, name: 'Italia', color: '#009246', role: 'player' },
        { id: COUNTERPARTY, name: 'Francia', color: '#0055a4', role: 'polity' },
        { id: 'GBR', name: 'Regno Unito', color: '#012169', role: 'polity' },
      ]),
      fixture.chatId,
    );
    const captured = fixture.session.captureCheckpointData();
    expect(captured.transitConsultation).toBeUndefined();
    // Nessuna scrittura: la riga confermata resta nel giornale vivo.
    expect(offerRows(fixture.gameId)).toHaveLength(1);
  });
});

describe('P3-B2a — ripristino reale', () => {
  it('riporta giornale e prova del checkpoint e scarta il futuro', async () => {
    const fixture = await newFixture('restore');
    insertLegacyCommitment(fixture.gameId);
    const confirmed = confirmOffer(fixture, 'restore-1', 30);
    proposeOffer(fixture, 'restore-pending', 30);
    const saved = captureCheckpoint(fixture.session);
    const checkpointOffer = saved.data.transitConsultation.offers[0];
    const checkpointCommitment = checkpointOffer.commitment;
    expect(checkpointOffer.offer.id).toBe(confirmed.offer.id);

    // Futuro scartato: un'altra intesa confermata e una bozza in più.
    moveClock(fixture, fixture.scope.turn + 5, '1951-06-01', fixture.scope.worldRevision + 9);
    const futureOffer = confirmOffer(fixture, 'restore-future', 30);
    proposeOffer(fixture, 'restore-future-pending', 30);
    expect(offerRows(fixture.gameId)).toHaveLength(4);
    expect(engineCommitmentRows(fixture.gameId)).toHaveLength(2);

    const restored = fixture.session.loadFromSave(clone(saved.data), saved.hash);
    expect(restored.branchId).toBe(fixture.branchId);

    // Giornale esatto del checkpoint: una sola riga confermata, riancorata.
    const rows = offerRows(fixture.gameId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: confirmed.offer.id,
      branch_id: restored.branchId,
      status: 'confirmed',
      selected_days: 30,
      version: 2,
      commitment_id: checkpointCommitment.id,
      anchor_turn: checkpointOffer.offer.scope.turn,
      anchor_date: checkpointOffer.offer.scope.date,
    });
    expect(rows[0].id).not.toBe(futureOffer.offer.id);

    // Registro: una sola prova del motore, identica al checkpoint, più il
    // patto legacy del modello che non appartiene a P3 e non va toccato.
    const engine = engineCommitmentRows(fixture.gameId);
    expect(engine).toHaveLength(1);
    expect(engine[0]).toMatchObject({
      commitment_id: checkpointCommitment.id,
      branch_id: 'main',
      status: 'active',
      deadline: checkpointCommitment.deadline,
      created_date: checkpointCommitment.createdDate,
      created_turn: checkpointCommitment.createdTurn,
    });
    expect(allCommitmentRows(fixture.gameId).map(row => row.commitment_id))
      .toContain('legacy-modello-1');

    // La primitiva esportata vede la prova ripristinata sul ramo corrente.
    const snapshot = snapshotConfirmed(fixture.gameId);
    expect(snapshot.offers).toHaveLength(1);
    expect(snapshot.offers[0].offer.id).toBe(confirmed.offer.id);
    expect(snapshot.offers[0].commitment.id).toBe(checkpointCommitment.id);

    // Lo stato dopo il ripristino è **esattamente** quello dello snapshot.
    expect(fixture.session.captureCheckpointData().transitConsultation)
      .toEqual(saved.data.transitConsultation);
    expect(gameClock(fixture.gameId)).toEqual({
      turn: saved.data.currentTurn, date: saved.data.currentDate,
    });
    // Lo stato P3 dopo il ripristino è esattamente quello dello snapshot: una
    // seconda cattura riproduce il campo, senza derive né righe residue.
    expect(fixture.session.captureCheckpointData().transitConsultation)
      .toEqual(saved.data.transitConsultation);
  });

  it('un impegno del modello col solo prefisso non appartiene al motore e sopravvive al ripristino', async () => {
    const fixture = await newFixture('legacy-prefix');
    // Prefisso ma non UUID: il modello può aver scritto un ID così. Il
    // ripristino non deve cancellarlo con un LIKE.
    const legacyId = `${TRANSIT_CONSULTATION_COMMITMENT_PREFIX}consultazione-legacy`;
    insertLegacyCommitment(fixture.gameId, legacyId);
    confirmOffer(fixture, 'legacy-prefix-1', 30);
    const saved = captureCheckpoint(fixture.session);
    expect(saved.data.transitConsultation.offers).toHaveLength(1);
    const checkpointCommitmentId = saved.data.transitConsultation.offers[0].commitment.id;

    // Futuro scartato: una seconda intesa del motore che non deve tornare.
    moveClock(fixture, fixture.scope.turn + 2, '1951-03-03', fixture.scope.worldRevision + 3);
    confirmOffer(fixture, 'legacy-prefix-future', 30);
    const futureCommitmentIds = engineCommitmentRows(fixture.gameId)
      .map(row => row.commitment_id)
      .filter(id => id !== checkpointCommitmentId);
    expect(futureCommitmentIds).toHaveLength(1);
    expect(allCommitmentRows(fixture.gameId).map(row => row.commitment_id)).toContain(legacyId);

    fixture.session.loadFromSave(clone(saved.data), saved.hash);

    const ids = allCommitmentRows(fixture.gameId).map(row => row.commitment_id);
    expect(ids).toContain(legacyId);
    expect(ids).toContain(checkpointCommitmentId);
    expect(ids).not.toContain(futureCommitmentIds[0]);
    expect(engineCommitmentRows(fixture.gameId)).toHaveLength(1);
  });

  it('un salvataggio precedente al campo pulisce solo il namespace P3', async () => {
    const fixture = await newFixture('legacy');
    insertLegacyCommitment(fixture.gameId, 'legacy-modello-2');
    const confirmed = confirmOffer(fixture, 'legacy-p3', 30);
    const saved = captureCheckpoint(fixture.session);
    const legacy = clone(saved.data);
    delete legacy.transitConsultation;
    expect(confirmed.offer.status).toBe('confirmed');

    // Futuro: un'altra intesa del motore, poi il ripristino di un vecchio save.
    moveClock(fixture, fixture.scope.turn + 4, '1951-05-01', fixture.scope.worldRevision + 7);
    confirmOffer(fixture, 'legacy-future', 30);
    expect(engineCommitmentRows(fixture.gameId)).toHaveLength(2);

    expect(() => fixture.session.loadFromSave(legacy, null)).not.toThrow();
    expect(offerRows(fixture.gameId)).toEqual([]);
    expect(engineCommitmentRows(fixture.gameId)).toEqual([]);
    expect(allCommitmentRows(fixture.gameId).map(row => row.commitment_id))
      .toEqual(['legacy-modello-2']);
  });

  it('riancora le righe provate al ramo nuovo, mai al ramo abbandonato', async () => {
    const fixture = await newFixture('branch');
    const confirmed = confirmOffer(fixture, 'branch-1', 30);
    const saved = captureCheckpoint(fixture.session);
    moveClock(fixture, fixture.scope.turn + 3, '1951-04-01', fixture.scope.worldRevision + 5);
    confirmOffer(fixture, 'branch-future', 30);

    const restored = fixture.session.loadFromSave(
      clone(saved.data), saved.hash, { newBranch: { name: 'ramo-b2a' } },
    );
    expect(restored.branchId).toBeTruthy();
    expect(restored.branchId).not.toBe(fixture.branchId);
    expect(repos.gameRepository.getHeadBranch(fixture.gameId)).toBe(restored.branchId);

    const rows = offerRows(fixture.gameId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: confirmed.offer.id, branch_id: restored.branchId });
    expect(engineCommitmentRows(fixture.gameId)).toHaveLength(1);

    // Lo snapshot del ramo nuovo legge la prova riancorata.
    const snapshot = snapshotConfirmed(fixture.gameId);
    expect(snapshot.branchId).toBe(restored.branchId);
    expect(snapshot.offers).toHaveLength(1);
    expect(snapshot.offers[0].offer.scope.branchId).toBe(restored.branchId);

    // Anche la lettura di dominio funziona con lo scope del ramo ripristinato.
    const scope = currentScope(fixture);
    expect(offers.findById(scope, confirmed.offer.id)).toMatchObject({
      id: confirmed.offer.id, status: 'confirmed',
    });
  });

  it('un errore nella transazione annulla giornale, registro, chat e stato', async () => {
    const fixture = await newFixture('rollback');
    confirmOffer(fixture, 'rollback-1', 30);
    const saved = captureCheckpoint(fixture.session);
    moveClock(fixture, fixture.scope.turn + 6, '1951-07-01', fixture.scope.worldRevision + 11);
    confirmOffer(fixture, 'rollback-future', 30);

    const futureRows = clone(offerRows(fixture.gameId));
    const futureCommitments = clone(engineCommitmentRows(fixture.gameId));
    const futureChats = chatIds(fixture.gameId);
    const futureClock = gameClock(fixture.gameId);
    const futureTurn = fixture.session.currentTurn;

    db.exec(`
      CREATE TRIGGER p3_b2a_fail_restore BEFORE INSERT ON chat_transit_offers
      BEGIN SELECT RAISE(ABORT, 'p3_b2a_restore_boom'); END
    `);
    try {
      expect(() => fixture.session.loadFromSave(clone(saved.data), saved.hash))
        .toThrow(/p3_b2a_restore_boom/);
    } finally {
      db.exec('DROP TRIGGER p3_b2a_fail_restore');
    }

    expect(clone(offerRows(fixture.gameId))).toEqual(futureRows);
    expect(clone(engineCommitmentRows(fixture.gameId))).toEqual(futureCommitments);
    expect(chatIds(fixture.gameId)).toEqual(futureChats);
    expect(gameClock(fixture.gameId)).toEqual(futureClock);
    expect(fixture.session.currentTurn).toBe(futureTurn);

    // Il rollback non lascia il trigger: lo stesso restore ora riesce e riporta
    // esattamente il checkpoint.
    fixture.session.loadFromSave(clone(saved.data), saved.hash);
    expect(offerRows(fixture.gameId)).toHaveLength(1);
    expect(engineCommitmentRows(fixture.gameId)).toHaveLength(1);
  });

  it('il rewind riusa la stessa cattura e riporta indietro la consultazione', async () => {
    const fixture = await newFixture('rewind');
    confirmOffer(fixture, 'rewind-1', 30);
    const checkpoint = clone(offerRows(fixture.gameId));
    fixture.session.saveRewindSnapshot();

    moveClock(fixture, fixture.scope.turn + 2, '1951-03-01', fixture.scope.worldRevision + 3);
    confirmOffer(fixture, 'rewind-future', 30);
    expect(engineCommitmentRows(fixture.gameId)).toHaveLength(2);

    expect(fixture.session.rewind()).not.toBeNull();
    expect(clone(offerRows(fixture.gameId))).toEqual(checkpoint);
    expect(engineCommitmentRows(fixture.gameId)).toHaveLength(1);
    expect(fixture.session.currentTurn).toBe(1);
  });
});

describe('P3-B2a — preflight prima di ogni scrittura', () => {
  it('uno snapshot di un’altra partita viene rifiutato prima di svuotare il namespace', async () => {
    const fixture = await newFixture('foreign');
    confirmOffer(fixture, 'foreign-1', 30);
    const rowsBefore = clone(offerRows(fixture.gameId));
    const commitmentsBefore = clone(allCommitmentRows(fixture.gameId));
    expect(rowsBefore).toHaveLength(1);
    expect(engineCommitmentRows(fixture.gameId)).toHaveLength(1);

    // Difesa del repository chiamato direttamente: il `gameId` dello snapshot
    // va verificato PRIMA della prima DELETE, altrimenti un payload di un'altra
    // partita svuoterebbe il namespace di questa e poi fallirebbe.
    expect(() => repos.restoreTransitConsultationSnapshot({
      gameId: fixture.gameId,
      targetBranchId: fixture.branchId,
      snapshot: {
        schema: SCHEMA,
        version: 1,
        gameId: 'altra-partita',
        branchId: fixture.branchId,
        offers: [],
      },
    })).toThrow(/transit_consultation_snapshot_invalid/);

    expect(clone(offerRows(fixture.gameId))).toEqual(rowsBefore);
    expect(clone(allCommitmentRows(fixture.gameId))).toEqual(commitmentsBefore);
  });

  it('rifiuta uno snapshot manomesso senza mutare nulla', async () => {
    const fixture = await newFixture('tamper');
    confirmOffer(fixture, 'tamper-1', 30);
    const saved = captureCheckpoint(fixture.session);

    moveClock(fixture, fixture.scope.turn + 4, '1951-05-05', fixture.scope.worldRevision + 6);
    confirmOffer(fixture, 'tamper-future', 30);
    const futureRows = clone(offerRows(fixture.gameId));
    const futureCommitments = clone(allCommitmentRows(fixture.gameId));
    const futureChats = chatIds(fixture.gameId);
    const futureClock = gameClock(fixture.gameId);

    const tampered = () => clone(saved.data);
    const cases: Array<[string, (data: any) => void]> = [
      ['schema', data => { data.transitConsultation.schema = 'altro'; }],
      ['versione', data => { data.transitConsultation.version = 2; }],
      ['partita', data => { data.transitConsultation.gameId = 'altra-partita'; }],
      ['ramo', data => { data.transitConsultation.branchId = ''; }],
      ['offerte', data => { data.transitConsultation.offers = 'no'; }],
      ['id offerta', data => { data.transitConsultation.offers[0].offer.id = ''; }],
      ['token', data => { data.transitConsultation.offers[0].offer.token = ' '; }],
      ['stato', data => { data.transitConsultation.offers[0].offer.status = 'proposed'; }],
      ['termini', data => { data.transitConsultation.offers[0].offer.selectedDays = 60; }],
      ['decisione', data => { data.transitConsultation.offers[0].offer.engineDecision = 'countered'; }],
      ['giorni', data => { data.transitConsultation.offers[0].offer.requestedDays = 45; }],
      ['versione riga', data => { data.transitConsultation.offers[0].offer.version = 0; }],
      ['data offerta', data => { data.transitConsultation.offers[0].offer.scope.date = '1951-02-30'; }],
      ['giocatore', data => { data.transitConsultation.offers[0].offer.scope.playerPolityId = 'AUT'; }],
      ['controparte', data => { data.transitConsultation.offers[0].offer.scope.counterpartyPolityId = 'ITA'; }],
      ['chat', data => { data.transitConsultation.offers[0].offer.scope.chatId = 'chat-inesistente'; }],
      ['prova', data => { data.transitConsultation.offers[0].offer.commitmentId = 'altra-prova'; }],
      ['prova id', data => { data.transitConsultation.offers[0].commitment.id = 'legacy-prova'; }],
      ['prova tipo', data => { data.transitConsultation.offers[0].commitment.type = 'treaty'; }],
      ['prova attore', data => { data.transitConsultation.offers[0].commitment.actor = 'FRA'; }],
      ['prova scadenza', data => { data.transitConsultation.offers[0].commitment.deadline = '1951-12-31'; }],
      ['prova sorgente', data => { data.transitConsultation.offers[0].commitment.sourceEventId = 'altro-evento'; }],
      ['prova importanza', data => { data.transitConsultation.offers[0].commitment.importance = 9; }],
      ['prova data', data => { data.transitConsultation.offers[0].commitment.createdDate = 'ieri'; }],
      ['prova versione futura', data => {
        data.transitConsultation.offers[0].commitment.updatedTurn = 99;
      }],
      ['prova data futura', data => {
        data.transitConsultation.offers[0].commitment.updatedDate = '1951-12-31';
      }],
      ['versione conferma inattesa', data => {
        data.transitConsultation.offers[0].offer.version = 3;
      }],
      ['ancora futura', data => { data.transitConsultation.offers[0].offer.scope.turn = 999; }],
      ['timestamp', data => { data.transitConsultation.offers[0].offer.createdAt = 'ieri'; }],
      ['duplicati', data => {
        data.transitConsultation.offers.push(clone(data.transitConsultation.offers[0]));
      }],
    ];

    for (const [label, tamper] of cases) {
      const data = tampered();
      tamper(data);
      expect(
        () => fixture.session.loadFromSave(data, null),
        `caso manomesso non rifiutato: ${label}`,
      ).toThrow(/transit_consultation_snapshot_invalid/);
      expect(clone(offerRows(fixture.gameId)), label).toEqual(futureRows);
      expect(clone(allCommitmentRows(fixture.gameId)), label).toEqual(futureCommitments);
      expect(chatIds(fixture.gameId), label).toEqual(futureChats);
      expect(gameClock(fixture.gameId), label).toEqual(futureClock);
    }
  });

  it('uno snapshot con offerte ma senza chat nel checkpoint viene rifiutato', async () => {
    const fixture = await newFixture('nochats');
    confirmOffer(fixture, 'nochats-1', 30);
    const saved = captureCheckpoint(fixture.session);
    const data = clone(saved.data);
    delete data.chats;
    expect(() => fixture.session.loadFromSave(data, null))
      .toThrow(/transit_consultation_snapshot_invalid/);
    expect(offerRows(fixture.gameId)).toHaveLength(1);
  });
});
