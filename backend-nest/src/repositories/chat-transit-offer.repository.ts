/**
 * P3 blocco B1 — Giornale SQLite delle offerte di consultazione sui transiti.
 * ========================================================================
 * Una riga di `chat_transit_offers` è l'unica fonte di **termini e consenso**
 * di un'offerta. Il registro degli impegni (`game_commitments`) resta l'unica
 * autorità sull'impegno firmato: qui si conserva soltanto la prova
 * (`commitment_id`), non una copia del suo stato.
 *
 * Invarianti:
 *  - **scope server**: partita, ramo corrente, chat bilaterale,
 *    giocatore, controparte, turno, data e revisione sono verificati contro il
 *    database. Un ID di un altro gioco/chat o un ramo scartato non esistono.
 *    Una chat archiviata è **sola lettura**: la storia confermata e la prova
 *    restano leggibili, i comandi no.
 *  - **replay esatto**: stesso token e stesso payload restituiscono la stessa
 *    riga; lo stesso token con un payload diverso è `token_reuse`.
 *  - **CAS + freschezza**: ogni transizione richiede la versione letta e
 *    l'ancora corrente. Una richiesta arretrata non modifica nulla.
 *  - **termini tipizzati**: la conferma accetta solo i giorni esatti sostenuti
 *    dalla controparte. Nessuna coercizione, nessun arrotondamento.
 *  - **conferma atomica**: nella stessa transazione si appende un solo
 *    `Commitment` nuovo (prefisso `transit-consultation:`), si scrive la prova
 *    nella riga del giornale e si verifica che la riga d'impegno esista. Nessun
 *    supersede/expire globale, nessun effetto materiale.
 *  - **una sola intesa attiva per coppia**, valutata con la data canonica:
 *    un impegno con `deadline` già raggiunta non blocca una nuova intesa, ma
 *    non viene toccato (la sua chiusura resta al motore).
 *  - **snapshot B2**: si esportano solo le primitive di lettura tipizzate;
 *    nessuna pulizia o ripristino viene attivato qui.
 *
 * Nessuna rotta, nessun servizio, nessun provider, nessun effetto economico.
 */
import { randomUUID } from 'node:crypto';
import db from '../database';
import { canonicalParticipantKey } from '../core/chat/threads';
import { addDays, resolveStoredGameDate } from '../core/simulation/calendar';
import {
  isEngineOriginCommitmentId,
  TRANSIT_CONSULTATION_COMMITMENT_PREFIX,
  type Commitment,
} from '../core/simulation/Commitments';
import {
  respondToTransitOffer,
  transitConsultationRegistration,
  type TransitConsultationReply,
} from '../core/simulation/TransitConsultation';
import {
  canonicalTransitOfferPayload,
  normalizeTransitOfferContext,
  normalizeTransitOfferDays,
  normalizeTransitOfferId,
  normalizeTransitOfferPayload,
  normalizeTransitOfferScope,
  normalizeTransitOfferToken,
  normalizeTransitOfferVersion,
  TransitOfferConflictError,
  type TransitOffer,
  type TransitOfferConfirmInput,
  type TransitOfferDecisionResult,
  type TransitOfferEngineDecision,
  type TransitOfferProposeInput,
  type TransitOfferProposeResult,
  type TransitOfferRejectInput,
  type TransitOfferRestoreSnapshot,
  type TransitOfferScope,
  type TransitOfferStatus,
} from '../core/chat/TransitOffers';
import { commitmentRepository } from './commitment.repository';

/** Il registro degli impegni del gioco vive sul ramo `main` (convenzione esistente). */
export const TRANSIT_COMMITMENT_REGISTRY_BRANCH = 'main';

interface TransitOfferRow {
  id: string;
  game_id: string;
  branch_id: string;
  chat_id: string;
  player_polity_id: string;
  counterparty_polity_id: string;
  request_token: string;
  request_payload: string;
  requested_days: number | string;
  relationship: string;
  difficulty: string;
  engine_decision: string;
  supported_days: number | string | null;
  status: string;
  selected_days: number | string | null;
  version: number | string;
  anchor_turn: number | string;
  anchor_date: string;
  anchor_world_revision: number | string;
  commitment_id: string | null;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
}

interface ChatRow {
  id: string;
  game_id: string;
  participants: string;
  participant_key: string;
  archived: number | string | null;
}

function fail(code: ConstructorParameters<typeof TransitOfferConflictError>[0], field?: string): never {
  throw new TransitOfferConflictError(code, field);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function storedDays(value: number | string | null, field: string): 30 | 60 | 90 | null {
  if (value === null) return null;
  const numeric = Number(value);
  try {
    return normalizeTransitOfferDays(numeric, field);
  } catch {
    return fail('corrupt_record', field);
  }
}

function storedStatus(value: string): TransitOfferStatus {
  if (value === 'proposed' || value === 'confirmed' || value === 'rejected') return value;
  return fail('corrupt_record', 'status');
}

function storedDecision(value: string): TransitOfferEngineDecision {
  if (value === 'accepted' || value === 'countered' || value === 'refused') return value;
  return fail('corrupt_record', 'engine_decision');
}

/**
 * Mappa difensiva di una riga. Una riga corrotta non deve diventare uno stato
 * leggibile: le letture la scartano, i comandi si fermano con `corrupt_record`.
 */
function rowToOffer(row: TransitOfferRow): TransitOffer {
  try {
    const payloadRecord = JSON.parse(row.request_payload);
    if (!isRecord(payloadRecord)) return fail('corrupt_record', 'request_payload');
    const { payload } = normalizeTransitOfferPayload({
      requestedDays: payloadRecord.requestedDays,
    });
    if (canonicalTransitOfferPayload(payload) !== row.request_payload) {
      return fail('corrupt_record', 'request_payload');
    }
    const requestedDays = storedDays(row.requested_days, 'requested_days');
    if (requestedDays !== payload.requestedDays) return fail('corrupt_record', 'requested_days');

    const scope = normalizeTransitOfferScope({
      gameId: row.game_id,
      branchId: row.branch_id,
      chatId: row.chat_id,
      playerPolityId: row.player_polity_id,
      counterpartyPolityId: row.counterparty_polity_id,
      turn: Number(row.anchor_turn),
      date: row.anchor_date,
      worldRevision: Number(row.anchor_world_revision),
    });
    const status = storedStatus(row.status);
    const engineDecision = storedDecision(row.engine_decision);
    const supportedDays = storedDays(row.supported_days, 'supported_days');
    const selectedDays = storedDays(row.selected_days, 'selected_days');
    const version = Number(row.version);
    if (!Number.isInteger(version) || version < 1) return fail('corrupt_record', 'version');
    if (engineDecision === 'refused' ? supportedDays !== null : supportedDays === null) {
      return fail('corrupt_record', 'supported_days');
    }
    if (status === 'confirmed') {
      if (!row.commitment_id || selectedDays === null || supportedDays === null
        || selectedDays !== supportedDays) {
        return fail('corrupt_record', 'commitment_id');
      }
    } else if (row.commitment_id !== null || selectedDays !== null) {
      return fail('corrupt_record', 'commitment_id');
    }
    if (typeof row.relationship !== 'string' || row.relationship.length === 0
      || typeof row.difficulty !== 'string' || row.difficulty.length === 0) {
      return fail('corrupt_record', 'context');
    }
    return {
      id: normalizeTransitOfferId(row.id),
      scope,
      token: normalizeTransitOfferToken(row.request_token),
      payload,
      requestedDays,
      relationship: row.relationship,
      difficulty: row.difficulty,
      engineDecision,
      supportedDays,
      status,
      selectedDays,
      version,
      commitmentId: row.commitment_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      decidedAt: row.decided_at,
    };
  } catch (error) {
    if (error instanceof TransitOfferConflictError && error.code === 'corrupt_record') throw error;
    return fail('corrupt_record');
  }
}

function tryRowToOffer(row: TransitOfferRow | undefined): TransitOffer | null {
  if (!row) return null;
  try {
    return rowToOffer(row);
  } catch {
    return null;
  }
}

function selectScopedRow(scope: TransitOfferScope, id: string): TransitOfferRow | undefined {
  return db.prepare(`
    SELECT * FROM chat_transit_offers
     WHERE id = ? AND game_id = ? AND branch_id = ? AND chat_id = ?
       AND player_polity_id = ? AND counterparty_polity_id = ?
  `).get(
    id, scope.gameId, scope.branchId, scope.chatId,
    scope.playerPolityId, scope.counterpartyPolityId,
  ) as TransitOfferRow | undefined;
}

function selectByToken(scope: TransitOfferScope, token: string): TransitOfferRow | undefined {
  return db.prepare(`
    SELECT * FROM chat_transit_offers
     WHERE game_id = ? AND branch_id = ? AND chat_id = ?
       AND player_polity_id = ? AND counterparty_polity_id = ?
       AND request_token = ?
  `).get(
    scope.gameId, scope.branchId, scope.chatId,
    scope.playerPolityId, scope.counterpartyPolityId, token,
  ) as TransitOfferRow | undefined;
}

function parseParticipants(raw: string): Array<{ id: string; role?: string }> {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => isRecord(item))
      .map(item => ({ id: String(item.id ?? ''), role: typeof item.role === 'string' ? item.role : undefined }))
      .filter(item => item.id.length > 0);
  } catch {
    return [];
  }
}

/**
 * Verifica lo scope contro lo stato server. `relationship` e `difficulty` sono
 * derivati qui, mai dal client: la controparte non può conferirsi autorità.
 */
function verifyScope(
  input: TransitOfferScope,
  options: { forWrite?: boolean } = {},
): {
  scope: TransitOfferScope;
  relationship: string;
  difficulty: string;
} {
  const scope = normalizeTransitOfferScope(input);
  const game = db.prepare(`
    SELECT g.current_turn, g.current_date, g.world_revision, g.head_branch_id,
           g.difficulty, w.start_date, g.status, g.economy_mode
      FROM games g
      JOIN worlds w ON w.id = g.world_id
     WHERE g.id = ?
  `).get(scope.gameId) as {
    current_turn: number | null;
    current_date: string | null;
    world_revision: number | null;
    head_branch_id: string | null;
    difficulty: string | null;
    start_date: string | null;
    status: string | null;
    economy_mode: string | null;
  } | undefined;
  if (!game) return fail('invalid_scope', 'gameId');

  // Il giornale è attivo solo nelle partite giocabili in modalità legacy. In
  // strict il percorso economico è un altro e una partita conclusa non accetta
  // nuovi comandi. Le LETTURE restano possibili: la storia confermata di una
  // partita chiusa si consulta, le sue prove reali restano leggibili.
  if (options.forWrite) {
    if ((game.economy_mode ?? 'legacy') === 'strict') return fail('strict_world', 'economyMode');
    if (game.status === 'finished') return fail('game_finished', 'status');
  }

  const headBranch = game.head_branch_id || 'main';
  if (scope.branchId !== headBranch) return fail('stale_anchor', 'branchId');

  const currentTurn = Number(game.current_turn ?? 1);
  const currentDate = resolveStoredGameDate(game.current_date, game.start_date, currentTurn);
  const currentRevision = Number(game.world_revision ?? 0);
  if (scope.turn !== currentTurn) return fail('stale_anchor', 'turn');
  if (scope.date !== currentDate) return fail('stale_anchor', 'date');
  if (scope.worldRevision !== currentRevision) return fail('stale_anchor', 'worldRevision');

  const player = db.prepare(`
    SELECT polity_id FROM players WHERE game_id = ? ORDER BY rowid ASC LIMIT 1
  `).get(scope.gameId) as { polity_id: string | null } | undefined;
  if (!player || player.polity_id !== scope.playerPolityId) {
    return fail('invalid_scope', 'playerPolityId');
  }

  const chat = db.prepare(`
    SELECT id, game_id, participants, participant_key, archived
      FROM chats WHERE id = ? AND game_id = ?
  `).get(scope.chatId, scope.gameId) as ChatRow | undefined;
  if (!chat) return fail('not_found', 'chatId');
  // L'archivio chiude i comandi, non la storia: una chat archiviata non
  // accetta scritture ma la sua consultazione confermata resta leggibile.
  if (options.forWrite && Number(chat.archived) === 1) return fail('invalid_scope', 'chatId');

  const participants = parseParticipants(chat.participants);
  const participantIds = participants.map(item => item.id);
  const playerEntry = participants.find(item => item.id === scope.playerPolityId);
  const counterpartyEntry = participants.find(item => item.id === scope.counterpartyPolityId);
  if (participants.length !== 2 || new Set(participantIds).size !== 2
    || !playerEntry || !counterpartyEntry
    || playerEntry.role !== 'player' || counterpartyEntry.role !== 'polity'
    || chat.participant_key !== canonicalParticipantKey(participantIds)) {
    return fail('invalid_scope', 'chatId');
  }

  const relationship = db.prepare(`
    SELECT relationship FROM game_relationships
     WHERE game_id = ?
       AND ((from_polity_id = ? AND to_polity_id = ?)
         OR (from_polity_id = ? AND to_polity_id = ?))
     ORDER BY CASE WHEN from_polity_id = ? THEN 0 ELSE 1 END
     LIMIT 1
  `).get(
    scope.gameId,
    scope.playerPolityId, scope.counterpartyPolityId,
    scope.counterpartyPolityId, scope.playerPolityId,
    scope.counterpartyPolityId,
  ) as { relationship: string } | undefined;

  return {
    scope,
    relationship: relationship?.relationship ?? 'neutral',
    difficulty: game.difficulty || 'normal',
  };
}

function isTokenCollision(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('UNIQUE constraint failed: chat_transit_offers');
}

function latestCommitment(gameId: string, commitmentId: string): Commitment | null {
  return commitmentRepository
    .list(gameId, { branchId: TRANSIT_COMMITMENT_REGISTRY_BRANCH })
    .find(commitment => commitment.id === commitmentId) ?? null;
}

/**
 * La prova deve descrivere **questa** offerta: stesso ID d'impegno, stesse
 * parti, stesso evento sorgente, stessa scadenza canonica e stessa àncora di
 * creazione. Il registro può averla chiusa per scadenza, ma non riscritta o
 * sostituita; una prova persa o di un'altra offerta non diventa mai «in
 * vigore» in lettura.
 */
function commitmentProofMatches(commitment: Commitment, offer: TransitOffer): boolean {
  if (!offer.commitmentId || commitment.id !== offer.commitmentId) return false;
  if (!isEngineOriginCommitmentId(commitment.id)) return false;
  if (commitment.type !== 'trade-agreement') return false;
  if (commitment.actor !== offer.scope.playerPolityId) return false;
  if (commitment.counterparty !== offer.scope.counterpartyPolityId) return false;
  if (commitment.sourceEventId !== offer.id) return false;
  if (commitment.createdDate !== offer.scope.date) return false;
  if (commitment.createdTurn !== offer.scope.turn) return false;
  if (commitment.status !== 'active' && commitment.status !== 'expired') return false;
  if (offer.selectedDays === null) return false;
  return commitment.deadline === addDays(offer.scope.date, offer.selectedDays);
}

function samePair(commitment: Commitment, scope: TransitOfferScope): boolean {
  return (commitment.actor === scope.playerPolityId
      && commitment.counterparty === scope.counterpartyPolityId)
    || (commitment.actor === scope.counterpartyPolityId
      && commitment.counterparty === scope.playerPolityId);
}

/**
 * Una sola intesa attiva per coppia, con la data canonica della scadenza. Un
 * impegno del motore con `deadline` già raggiunta è chiuso dal punto di vista
 * del calendario: non blocca la nuova intesa e non viene modificato qui.
 */
function activeAgreementForPair(scope: TransitOfferScope): Commitment | null {
  const commitments = commitmentRepository.list(scope.gameId, {
    branchId: TRANSIT_COMMITMENT_REGISTRY_BRANCH,
  });
  return commitments.find(commitment => commitment.status === 'active'
    && isEngineOriginCommitmentId(commitment.id)
    && samePair(commitment, scope)
    && (commitment.deadline === null || commitment.deadline > scope.date)) ?? null;
}

function replyFromRow(row: TransitOfferRow): TransitConsultationReply {
  const requested = storedDays(row.requested_days, 'requested_days');
  if (requested === null) return fail('corrupt_record', 'requested_days');
  const decision = storedDecision(row.engine_decision);
  const supported = storedDays(row.supported_days, 'supported_days');
  let recomputed: TransitConsultationReply;
  try {
    recomputed = respondToTransitOffer({
      requestedDays: requested,
      relationship: row.relationship,
      difficulty: row.difficulty,
    });
  } catch {
    return fail('corrupt_record', 'requested_days');
  }
  // La replica si ricalcola dal contesto conservato: una colonna manomessa
  // (decisione o termini sostenuti) non diventa mai un consenso valido.
  if (recomputed.decision !== decision
    || (recomputed.supportedTerms?.durationDays ?? null) !== supported) {
    return fail('corrupt_record', 'engine_decision');
  }
  return recomputed;
}

/** Ricalcola la replica salvata per una lettura: `null` se non è più coerente. */
export function recomputeTransitOfferReply(offer: TransitOffer): TransitConsultationReply | null {
  try {
    const reply = respondToTransitOffer({
      requestedDays: offer.requestedDays,
      relationship: offer.relationship,
      difficulty: offer.difficulty,
    });
    if (reply.decision !== offer.engineDecision) return null;
    if ((reply.supportedTerms?.durationDays ?? null) !== offer.supportedDays) return null;
    return reply;
  } catch {
    return null;
  }
}

/** Prova reale nel registro, o `null`: la lettura non inventa uno stato. */
export function transitOfferCommitmentProof(offer: TransitOffer): Commitment | null {
  if (!offer.commitmentId) return null;
  const proof = latestCommitment(offer.scope.gameId, offer.commitmentId);
  return proof && commitmentProofMatches(proof, offer) ? proof : null;
}

/**
 * Prove reali per un LOTTO di offerte, con una sola lettura del registro per
 * gioco. La corrispondenza resta quella di `commitmentProofMatches`: la mappa
 * non presta la prova di un'offerta a un'altra. La chiave è l'id dell'offerta,
 * così la proiezione condivisa non deve rileggere il registro offerta per
 * offerta (niente N+1).
 */
export function transitOfferCommitmentProofs(
  offers: readonly TransitOffer[],
): Map<string, Commitment> {
  const proofs = new Map<string, Commitment>();
  const wanted = new Map<string, Set<string>>();
  for (const offer of offers) {
    if (offer.status !== 'confirmed' || !offer.commitmentId) continue;
    const ids = wanted.get(offer.scope.gameId) ?? new Set<string>();
    ids.add(offer.commitmentId);
    wanted.set(offer.scope.gameId, ids);
  }
  if (wanted.size === 0) return proofs;

  const registry = new Map<string, Commitment>();
  for (const [gameId, ids] of wanted) {
    for (const commitment of commitmentRepository.list(gameId, {
      branchId: TRANSIT_COMMITMENT_REGISTRY_BRANCH,
    })) {
      if (ids.has(commitment.id)) registry.set(`${gameId}:${commitment.id}`, commitment);
    }
  }
  for (const offer of offers) {
    if (offer.status !== 'confirmed' || !offer.commitmentId) continue;
    const proof = registry.get(`${offer.scope.gameId}:${offer.commitmentId}`);
    if (proof && commitmentProofMatches(proof, offer)) proofs.set(offer.id, proof);
  }
  return proofs;
}

export const chatTransitOfferRepository = {
  /**
   * Propone una consultazione. La replica della controparte è del motore
   * (`respondToTransitOffer`), non del client. Un replay esatto non scrive.
   */
  propose: (input: TransitOfferProposeInput): TransitOfferProposeResult => {
    const run = db.transaction((): TransitOfferProposeResult => {
      const context = verifyScope(input?.scope, { forWrite: true });
      const scope = context.scope;
      const token = normalizeTransitOfferToken(input?.token);
      const { payload, json } = normalizeTransitOfferPayload({
        requestedDays: input?.requestedDays,
      });

      const existing = selectByToken(scope, token);
      if (existing) {
        if (existing.request_payload !== json) return fail('token_reuse', 'request_payload');
        if (Number(existing.anchor_turn) !== scope.turn
          || existing.anchor_date !== scope.date
          || Number(existing.anchor_world_revision) !== scope.worldRevision) {
          return fail('stale_anchor');
        }
        return { offer: rowToOffer(existing), replayed: true };
      }

      const derived = normalizeTransitOfferContext({
        relationship: context.relationship,
        difficulty: context.difficulty,
      });
      let reply: ReturnType<typeof respondToTransitOffer>;
      try {
        reply = respondToTransitOffer({
          requestedDays: payload.requestedDays,
          relationship: derived.relationship,
          difficulty: derived.difficulty,
        });
      } catch {
        return fail('invalid_payload', 'requestedDays');
      }

      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO chat_transit_offers
          (id, game_id, branch_id, chat_id, player_polity_id, counterparty_polity_id,
           request_token, request_payload, requested_days, relationship, difficulty,
           engine_decision, supported_days, status, selected_days, version,
           anchor_turn, anchor_date, anchor_world_revision, commitment_id,
           created_at, updated_at, decided_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', NULL, 1, ?, ?, ?, NULL, ?, ?, NULL)
      `).run(
        id, scope.gameId, scope.branchId, scope.chatId,
        scope.playerPolityId, scope.counterpartyPolityId,
        token, json, payload.requestedDays, derived.relationship, derived.difficulty,
        reply.decision, reply.supportedTerms?.durationDays ?? null,
        scope.turn, scope.date, scope.worldRevision, now, now,
      );

      const row = selectScopedRow(scope, id);
      if (!row) return fail('corrupt_record');
      return { offer: rowToOffer(row), replayed: false };
    });

    try {
      return run.immediate();
    } catch (error) {
      if (error instanceof TransitOfferConflictError) throw error;
      if (isTokenCollision(error)) return fail('token_reuse');
      throw error;
    }
  },

  /**
   * Conferma esplicitamente i termini sostenuti. In una sola transazione:
   * appende un `Commitment` nuovo nel registro `main`, scrive `commitment_id`
   * nel giornale e verifica la prova reale. Un errore annulla entrambe.
   */
  confirm: (input: TransitOfferConfirmInput): TransitOfferDecisionResult => {
    const run = db.transaction((): TransitOfferDecisionResult => {
      const context = verifyScope(input?.scope, { forWrite: true });
      const scope = context.scope;
      const id = normalizeTransitOfferId(input?.id);
      const token = normalizeTransitOfferToken(input?.token);
      const version = normalizeTransitOfferVersion(input?.version);
      const selectedDays = normalizeTransitOfferDays(input?.selectedDays, 'selectedDays');
      const row = selectScopedRow(scope, id);
      if (!row) return fail('not_found');
      if (row.request_token !== token) return fail('token_reuse', 'token');

      const status = storedStatus(row.status);
      if (status === 'confirmed') {
        if (Number(row.version) !== version + 1) return fail('stale_version');
        if (Number(row.anchor_turn) !== scope.turn
          || row.anchor_date !== scope.date
          || Number(row.anchor_world_revision) !== scope.worldRevision) {
          return fail('stale_anchor');
        }
        if (storedDays(row.selected_days, 'selected_days') !== selectedDays) {
          return fail('already_decided', 'selectedDays');
        }
        const offer = rowToOffer(row);
        const proof = offer.commitmentId ? latestCommitment(scope.gameId, offer.commitmentId) : null;
        if (!proof || !commitmentProofMatches(proof, offer)) return fail('corrupt_record', 'commitmentId');
        return { offer, replayed: true };
      }
      if (status === 'rejected') return fail('already_decided');
      if (Number(row.version) !== version) return fail('stale_version');
      if (Number(row.anchor_turn) !== scope.turn
        || row.anchor_date !== scope.date
        || Number(row.anchor_world_revision) !== scope.worldRevision) {
        return fail('stale_anchor');
      }

      const decision = storedDecision(row.engine_decision);
      const supportedDays = storedDays(row.supported_days, 'supported_days');
      if (decision === 'refused' || supportedDays === null) return fail('invalid_transition');
      if (supportedDays !== selectedDays) return fail('invalid_terms', 'selectedDays');
      if (activeAgreementForPair(scope)) return fail('active_agreement_exists');

      const reply = replyFromRow(row);
      const registration = transitConsultationRegistration({
        scope: {
          chatId: row.chat_id,
          offerId: row.id,
          playerPolityId: row.player_polity_id,
          counterpartyPolityId: row.counterparty_polity_id,
          turn: scope.turn,
          date: scope.date,
        },
        reply,
        outcome: decision,
        selectedDays,
      });
      if (!registration.registered) return fail('invalid_terms', 'selectedDays');

      const commitmentId = `${TRANSIT_CONSULTATION_COMMITMENT_PREFIX}${randomUUID()}`;
      const commitment: Commitment = {
        id: commitmentId,
        type: registration.commitment.type,
        actor: registration.commitment.actor,
        counterparty: registration.commitment.counterparty ?? null,
        description: registration.commitment.description,
        createdDate: scope.date,
        createdTurn: scope.turn,
        status: 'active',
        deadline: registration.commitment.deadline ?? null,
        sourceEventId: registration.commitment.sourceEventId ?? row.id,
        importance: registration.commitment.importance ?? 2,
        updatedDate: scope.date,
        updatedTurn: scope.turn,
        note: '',
      };
      const written = commitmentRepository.appendMany(
        scope.gameId,
        [commitment],
        { branchId: TRANSIT_COMMITMENT_REGISTRY_BRANCH },
      );
      if (written !== 1) return fail('commitment_failed');

      const now = new Date().toISOString();
      const updated = db.prepare(`
        UPDATE chat_transit_offers
           SET status = 'confirmed', selected_days = ?, commitment_id = ?,
               version = version + 1,
               anchor_turn = ?, anchor_date = ?, anchor_world_revision = ?,
               updated_at = ?, decided_at = ?
         WHERE id = ? AND version = ? AND status = 'proposed' AND request_token = ?
      `).run(
        selectedDays, commitmentId,
        scope.turn, scope.date, scope.worldRevision,
        now, now,
        id, version, token,
      );
      if (Number(updated.changes) !== 1) return fail('stale_version');

      const confirmed = selectScopedRow(scope, id);
      if (!confirmed) return fail('corrupt_record');
      const offer = rowToOffer(confirmed);
      const proof = latestCommitment(scope.gameId, commitmentId);
      if (!proof || !commitmentProofMatches(proof, offer)) return fail('corrupt_record', 'commitmentId');
      return { offer, replayed: false };
    });

    try {
      return run.immediate();
    } catch (error) {
      if (error instanceof TransitOfferConflictError) throw error;
      throw new TransitOfferConflictError('commitment_failed');
    }
  },

  /**
   * Rifiuta esplicitamente: chiude l'offerta senza impegno. Stessa disciplina
   * di versione/ancora; un retry esatto restituisce la riga già chiusa.
   */
  reject: (input: TransitOfferRejectInput): TransitOfferDecisionResult => {
    const run = db.transaction((): TransitOfferDecisionResult => {
      const context = verifyScope(input?.scope, { forWrite: true });
      const scope = context.scope;
      const id = normalizeTransitOfferId(input?.id);
      const token = normalizeTransitOfferToken(input?.token);
      const version = normalizeTransitOfferVersion(input?.version);
      const row = selectScopedRow(scope, id);
      if (!row) return fail('not_found');
      if (row.request_token !== token) return fail('token_reuse', 'token');

      const status = storedStatus(row.status);
      if (status === 'rejected') {
        if (Number(row.version) !== version + 1) return fail('stale_version');
        if (Number(row.anchor_turn) !== scope.turn
          || row.anchor_date !== scope.date
          || Number(row.anchor_world_revision) !== scope.worldRevision) {
          return fail('stale_anchor');
        }
        return { offer: rowToOffer(row), replayed: true };
      }
      if (status === 'confirmed') return fail('already_decided');
      if (Number(row.version) !== version) return fail('stale_version');
      if (Number(row.anchor_turn) !== scope.turn
        || row.anchor_date !== scope.date
        || Number(row.anchor_world_revision) !== scope.worldRevision) {
        return fail('stale_anchor');
      }

      const now = new Date().toISOString();
      const updated = db.prepare(`
        UPDATE chat_transit_offers
           SET status = 'rejected', version = version + 1,
               anchor_turn = ?, anchor_date = ?, anchor_world_revision = ?,
               updated_at = ?, decided_at = ?
         WHERE id = ? AND version = ? AND status = 'proposed' AND request_token = ?
      `).run(
        scope.turn, scope.date, scope.worldRevision, now, now,
        id, version, token,
      );
      if (Number(updated.changes) !== 1) return fail('stale_version');
      const rejected = selectScopedRow(scope, id);
      if (!rejected) return fail('corrupt_record');
      return { offer: rowToOffer(rejected), replayed: false };
    });

    try {
      return run.immediate();
    } catch (error) {
      if (error instanceof TransitOfferConflictError) throw error;
      throw new TransitOfferConflictError('corrupt_record');
    }
  },

  /** Lettura per identità, sotto lo scope verificato. Non riattiva nulla. */
  findById: (scope: TransitOfferScope, id: string): TransitOffer | null => {
    const verified = verifyScope(scope).scope;
    const offerId = normalizeTransitOfferId(id);
    return tryRowToOffer(selectScopedRow(verified, offerId));
  },

  /** Lettura della chat, limitata (1..50). Le righe corrotte vengono scartate. */
  listForChat: (scope: TransitOfferScope, limit = 20): TransitOffer[] => {
    const verified = verifyScope(scope).scope;
    const bounded = Number.isFinite(limit) ? Math.max(1, Math.min(50, Math.trunc(limit))) : 20;
    const rows = db.prepare(`
      SELECT * FROM chat_transit_offers
       WHERE game_id = ? AND branch_id = ? AND chat_id = ?
         AND player_polity_id = ? AND counterparty_polity_id = ?
       ORDER BY anchor_turn DESC, anchor_date DESC, rowid DESC
       LIMIT ?
    `).all(
      verified.gameId, verified.branchId, verified.chatId,
      verified.playerPolityId, verified.counterpartyPolityId, bounded,
    ) as TransitOfferRow[];
    return rows.flatMap(row => {
      const offer = tryRowToOffer(row);
      return offer ? [offer] : [];
    });
  },
};

/**
 * Primitive per B2: cattura **solo** le righe confermate del ramo corrente con
 * la prova d'impegno reale nel registro `main`. Le proposte pendenti restano
 * fuori (al ripristino possono scadere o ripartire); le righe senza prova non
 * vengono certificate. Nessuna pulizia, nessun ripristino: quelle regole
 * appartengono al blocco successivo.
 */
export function snapshotConfirmedTransitOffersForRestore(gameId: string): TransitOfferRestoreSnapshot {
  const id = typeof gameId === 'string' ? gameId.trim() : '';
  if (!id) throw new TransitOfferConflictError('invalid_scope', 'gameId');
  const game = db.prepare('SELECT head_branch_id FROM games WHERE id = ?').get(id) as
    { head_branch_id: string | null } | undefined;
  if (!game) throw new TransitOfferConflictError('invalid_scope', 'gameId');
  const branchId = game.head_branch_id || 'main';
  const rows = db.prepare(`
    SELECT * FROM chat_transit_offers
     WHERE game_id = ? AND branch_id = ? AND status = 'confirmed'
     ORDER BY anchor_turn ASC, anchor_date ASC, rowid ASC
  `).all(id, branchId) as TransitOfferRow[];
  const commitments = commitmentRepository.list(id, {
    branchId: TRANSIT_COMMITMENT_REGISTRY_BRANCH,
  });
  const offers = rows.flatMap(row => {
    const offer = tryRowToOffer(row);
    if (!offer || !offer.commitmentId) return [];
    const commitment = commitments.find(item => item.id === offer.commitmentId);
    if (!commitment || !commitmentProofMatches(commitment, offer)) return [];
    return [{ offer, commitment }];
  });
  return { version: 1, gameId: id, branchId, offers };
}
