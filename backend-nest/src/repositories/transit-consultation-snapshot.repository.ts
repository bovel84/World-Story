/**
 * P3 blocco B2a — Snapshot e ripristino della consultazione sui transiti.
 * =====================================================================
 *
 * La tabella `chat_transit_offers` e le prove del registro
 * (`game_commitments` con prefisso `transit-consultation:`) sono stato del
 * ramo. Senza un campo nel `SaveData`, un rewind o un restore lasciavano in
 * vita la consultazione del futuro accanto a un mondo riportato indietro.
 *
 * Regole del contratto (V1, opzionale nel `SaveData`):
 *
 *  - **cattura** = sola lettura, dalla primitiva esportata da B1
 *    (`snapshotConfirmedTransitOffersForRestore`). Contiene **solo** le righe
 *    confermate con la prova reale nel registro: le bozze pendenti non si
 *    conservano. La cattura passa dallo **stesso preflight** del ripristino:
 *    una riga che il ripristino rifiuterebbe non viene scritta affatto, e il
 *    campo resta assente (percorso legacy).
 *  - **chat archiviata**: archiviare una trattativa non annulla l'intesa già
 *    firmata. Una chat archiviata ma ancora bilaterale e coerente con il
 *    checkpoint conserva la sua prova; il ripristino la ricrea com'era
 *    (archiviata). Nessuna scrittura è possibile su una chat archiviata: la
 *    sola lettura della storia confermata resta disponibile.
 *  - **contratto additivo**: `undefined` = salvataggio precedente a questo
 *    campo. In quel caso il ripristino non inventa prove: **pulisce solo il
 *    namespace P3** (giornale e impegni del motore) e non tocca mai gli impegni
 *    legacy del modello. `offers: []` è invece un fatto: il checkpoint non
 *    aveva consultazioni.
 *  - **preflight prima di ogni mutazione**: schema, versione, partita, ramo,
 *    ID, termini (30/60/90, selezionati = sostenuti), date civili, ancora,
 *    chat e parti del checkpoint, prova (tipo, attori, sorgente, scadenza,
 *    versione del registro). La prova non può venire dal futuro: data e turno
 *    di aggiornamento non superano mai il checkpoint. Uno snapshot manomesso è
 *    `transit_consultation_snapshot_invalid`.
 *  - **ripristino in una sola transazione canonica**, dopo la sostituzione
 *    delle chat e dopo aver scelto il ramo di destinazione: il namespace P3
 *    della partita viene sostituito dal checkpoint e le righe provate vengono
 *    **riancorate al ramo di destinazione** (anche quello appena creato). Gli
 *    impegni del motore del futuro abbandonato non tornano; nessun impegno del
 *    modello viene letto o riscritto.
 *  - **nessuna attivazione**: qui non esistono rotte, servizi o effetti
 *    materiali. Il giornale resta l'unica fonte di termini/consenso e il
 *    registro resta l'unica autorità dell'impegno.
 */
import db from '../database';
import { addDays } from '../core/simulation/calendar';
import {
  isEngineOriginCommitmentId,
  TRANSIT_CONSULTATION_COMMITMENT_PREFIX,
  type Commitment,
} from '../core/simulation/Commitments';
import {
  canonicalTransitOfferPayload,
  normalizeTransitOfferDays,
  normalizeTransitOfferId,
  normalizeTransitOfferPayload,
  normalizeTransitOfferScope,
  normalizeTransitOfferToken,
  normalizeTransitOfferVersion,
  type TransitOffer,
  type TransitOfferRestoreEntry,
  type TransitOfferScope,
} from '../core/chat/TransitOffers';
import type { GameChatSnapshot } from './chat.repository';
import {
  snapshotConfirmedTransitOffersForRestore,
  TRANSIT_COMMITMENT_REGISTRY_BRANCH,
} from './chat-transit-offer.repository';
import { commitmentRepository } from './commitment.repository';

export const TRANSIT_CONSULTATION_SNAPSHOT_SCHEMA = 'open_pax_transit_consultation';
export const TRANSIT_CONSULTATION_SNAPSHOT_VERSION = 1;

const ID_MAX = 200;
const TEXT_MAX = 1_000;
const GAME_DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Una riga ripristinabile: la riga del giornale e la sua prova nel registro. */
export type TransitConsultationSnapshotOffer = TransitOfferRestoreEntry;

/** Fotografia V1 del namespace P3 al checkpoint. */
export interface TransitConsultationSnapshot {
  readonly schema: typeof TRANSIT_CONSULTATION_SNAPSHOT_SCHEMA;
  readonly version: typeof TRANSIT_CONSULTATION_SNAPSHOT_VERSION;
  readonly gameId: string;
  readonly branchId: string;
  readonly offers: readonly TransitConsultationSnapshotOffer[];
}

/**
 * Contesto del checkpoint: il giocatore, le chat che il ripristino
 * reinserirà, il turno e la data di arrivo. Servono a provare che la riga
 * appartiene davvero a questo salvataggio e non al futuro.
 */
export interface TransitConsultationRestoreContext {
  readonly gameId: string;
  readonly playerPolityId: string | null;
  readonly chats: readonly GameChatSnapshot[] | undefined;
  readonly turn: number;
  readonly date: string;
}

/**
 * Piano già validato. `snapshot: null` = salvataggio precedente al campo:
 * nessuna prova da ripristinare, ma il namespace P3 va comunque svuotato.
 */
export interface TransitConsultationRestorePlan {
  readonly snapshot: TransitConsultationSnapshot | null;
}

/** Rifiuto client-safe di uno snapshot P3 non ripristinabile. */
export class TransitConsultationSnapshotError extends Error {
  readonly code = 'transit_consultation_snapshot_invalid';
  constructor(readonly detail: string) {
    super(`transit_consultation_snapshot_invalid: ${detail}`);
    this.name = 'TransitConsultationSnapshotError';
  }
}

function invalid(detail: string): never {
  throw new TransitConsultationSnapshotError(detail);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, field: string, max = ID_MAX): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max
    || value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value)) {
    invalid(`${field} non valido`);
  }
  return value;
}

function noteText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length > TEXT_MAX || /[\u0000-\u001f\u007f]/.test(value)) {
    invalid(`${field} non valido`);
  }
  return value;
}

function canonicalDate(value: unknown, field: string): string {
  if (typeof value !== 'string' || !GAME_DATE.test(value)) invalid(`${field} non è una data`);
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) {
    invalid(`${field} non è un giorno del calendario`);
  }
  return value;
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== 'string' || !TIMESTAMP.test(value)) invalid(`${field} non è un istante`);
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) {
    invalid(`${field} non è un istante canonico`);
  }
  return value;
}

function integer(value: unknown, field: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    invalid(`${field} non valido`);
  }
  return value;
}

function normalized<T>(run: () => T, field: string): T {
  try {
    return run();
  } catch {
    return invalid(`${field} non valido`);
  }
}

function days(value: unknown, field: string): 30 | 60 | 90 {
  return normalized(() => normalizeTransitOfferDays(value, field), field);
}

/** Il payload canonico è esattamente `{ requestedDays }`: nessun campo in più. */
function canonicalPayload(value: unknown, requestedDays: 30 | 60 | 90): { requestedDays: 30 | 60 | 90 } {
  if (!isRecord(value)) invalid('payload non riconosciuto');
  const normalizedPayload = normalized(
    () => normalizeTransitOfferPayload({ requestedDays: value.requestedDays }),
    'payload',
  );
  if (normalizedPayload.payload.requestedDays !== requestedDays
    || canonicalTransitOfferPayload(normalizedPayload.payload) !== JSON.stringify(value)) {
    invalid('payload non canonico');
  }
  return normalizedPayload.payload;
}

function participantIds(chat: GameChatSnapshot): {
  ids: string[];
  player: string | null;
  counterparty: string | null;
} {
  const participants = chat.chat.participants;
  return {
    ids: participants.map(item => item.id),
    player: participants.find(item => item.role === 'player')?.id ?? null,
    counterparty: participants.find(item => item.role === 'polity')?.id ?? null,
  };
}

/**
 * Prova d'impegno: stesso ID, tipo, parti, sorgente e scadenza canonica. Il
 * registro può averla chiusa per scadenza, ma non riscritta o sostituita.
 * `updatedDate`/`updatedTurn` sono la **versione** della prova nel registro
 * (`<commitmentId>@<turno>`): non possono essere successive al checkpoint,
 * altrimenti il salvataggio riporterebbe indietro un fatto che ancora non
 * esisteva.
 */
function verifiedCommitment(
  value: unknown,
  offer: TransitOffer,
  context: TransitConsultationRestoreContext,
): Commitment {
  if (!isRecord(value)) invalid('prova d’impegno mancante');
  const id = text(value.id, 'commitment.id');
  if (!isEngineOriginCommitmentId(id)) invalid('commitment.id non appartiene al motore');
  if (id !== offer.commitmentId) invalid('commitment.id non corrisponde alla ricevuta');
  if (value.type !== 'trade-agreement') invalid('commitment.type non è una consultazione');
  if (value.actor !== offer.scope.playerPolityId) invalid('commitment.actor non corrisponde al giocatore');
  if (value.counterparty !== offer.scope.counterpartyPolityId) {
    invalid('commitment.counterparty non corrisponde alla controparte');
  }
  if (value.sourceEventId !== offer.id) invalid('commitment.sourceEventId non corrisponde all’offerta');
  const status = value.status;
  if (status !== 'active' && status !== 'expired') invalid('commitment.status non ripristinabile');
  const createdDate = canonicalDate(value.createdDate, 'commitment.createdDate');
  const createdTurn = integer(value.createdTurn, 'commitment.createdTurn', 1);
  if (createdDate !== offer.scope.date || createdTurn !== offer.scope.turn) {
    invalid('commitment.createdDate/createdTurn non corrispondono all’offerta');
  }
  const updatedDate = canonicalDate(value.updatedDate, 'commitment.updatedDate');
  const updatedTurn = integer(value.updatedTurn, 'commitment.updatedTurn', createdTurn);
  if (updatedDate < createdDate) invalid('commitment.updatedDate precede la creazione');
  // La versione della prova non viene dal futuro: date e turno restano entro
  // il checkpoint. Senza questo limite uno snapshot manomesso farebbe
  // proiettare come già avvenuta una chiusura che il registro non ha ancora.
  if (updatedDate > context.date) invalid('commitment.updatedDate successiva al checkpoint');
  if (updatedTurn > context.turn) invalid('commitment.updatedTurn successivo al checkpoint');
  const deadline = canonicalDate(value.deadline, 'commitment.deadline');
  if (offer.selectedDays === null) invalid('offerta confermata senza termini selezionati');
  if (deadline !== addDays(offer.scope.date, offer.selectedDays)) {
    invalid('commitment.deadline non è la scadenza canonica dell’offerta');
  }
  const importance = integer(value.importance, 'commitment.importance', 1, 3);
  const description = text(value.description, 'commitment.description', TEXT_MAX);
  const note = noteText(value.note, 'commitment.note');
  return {
    id,
    type: 'trade-agreement',
    actor: offer.scope.playerPolityId,
    counterparty: offer.scope.counterpartyPolityId,
    description,
    createdDate,
    createdTurn,
    status,
    deadline,
    sourceEventId: offer.id,
    importance,
    updatedDate,
    updatedTurn,
    note,
  };
}

/**
 * Verifica che l'offerta appartenga a una chat bilaterale **del checkpoint**,
 * con il giocatore e la controparte dichiarati. Una chat del futuro o un ramo
 * diverso non sono una prova.
 */
function verifiedChat(
  scope: TransitOfferScope,
  context: TransitConsultationRestoreContext,
  snapshotBranchId: string,
): void {
  if (context.chats === undefined) invalid('checkpoint senza chat: nessuna prova per l’offerta');
  const chat = context.chats.find(item => item.chat.id === scope.chatId);
  if (!chat) invalid('chat dell’offerta assente nel checkpoint');
  if (chat.chat.gameId !== context.gameId) invalid('chat dell’offerta di un’altra partita');
  // Archiviare la trattativa non annulla l'intesa firmata: la chat resta nel
  // checkpoint (con il suo flag `archived`) e la prova sopravvive al
  // salvataggio. Restano invece obbligatorie le parti e il giocatore.
  const { ids, player, counterparty } = participantIds(chat);
  if (ids.length !== 2 || new Set(ids).size !== 2) invalid('chat dell’offerta non bilaterale');
  if (player !== scope.playerPolityId || counterparty !== scope.counterpartyPolityId) {
    invalid('parti dell’offerta non corrispondono alla chat');
  }
  if (context.playerPolityId === null || player !== context.playerPolityId) {
    invalid('giocatore dell’offerta non corrisponde al checkpoint');
  }
  if (scope.branchId !== snapshotBranchId) invalid('ramo dell’offerta diverso dallo snapshot');
}

function verifiedOffer(
  value: unknown,
  context: TransitConsultationRestoreContext,
  snapshotBranchId: string,
): TransitOfferRestoreEntry {
  if (!isRecord(value)) invalid('riga dell’offerta non riconosciuta');
  if (!isRecord(value.offer)) invalid('offerta non riconosciuta');
  const raw = value.offer as Record<string, unknown>;

  const scope = normalized(() => normalizeTransitOfferScope(raw.scope as TransitOfferScope), 'scope');
  const id = normalized(() => normalizeTransitOfferId(raw.id), 'offerta.id');
  const token = normalized(() => normalizeTransitOfferToken(raw.token), 'offerta.token');
  const version = normalized(() => normalizeTransitOfferVersion(raw.version), 'offerta.version');
  const requestedDays = days(raw.requestedDays, 'requestedDays');
  const payload = canonicalPayload(raw.payload, requestedDays);
  if (raw.status !== 'confirmed') invalid('solo le offerte confermate entrano nello snapshot');
  // Il giornale arriva a `confirmed` solo da una proposta (versione 1) con una
  // sola transizione di conferma: la versione salvata è esattamente 2.
  if (version !== 2) invalid('offerta confermata con versione inattesa');
  const decision = raw.engineDecision;
  if (decision !== 'accepted' && decision !== 'countered') {
    invalid('engine_decision non confermabile');
  }
  if (raw.supportedDays === null || raw.supportedDays === undefined) {
    invalid('offerta confermata senza termini sostenuti');
  }
  const supportedDays = days(raw.supportedDays, 'supportedDays');
  if (raw.selectedDays === null || raw.selectedDays === undefined) {
    invalid('offerta confermata senza termini selezionati');
  }
  const selectedDays = days(raw.selectedDays, 'selectedDays');
  if (selectedDays !== supportedDays) invalid('termini selezionati diversi da quelli sostenuti');
  // Termini coerenti con la replica del motore: un'accettazione sostiene la
  // durata richiesta, una controfferta ne sostiene una più breve. Una riga che
  // contraddice la propria decisione non è una prova.
  if (decision === 'accepted' && supportedDays !== requestedDays) {
    invalid('accettazione con termini diversi dalla richiesta');
  }
  if (decision === 'countered' && supportedDays >= requestedDays) {
    invalid('controfferta senza riduzione dei termini');
  }
  const relationship = text(raw.relationship, 'offerta.relationship', 40);
  const difficulty = text(raw.difficulty, 'offerta.difficulty', 40);
  const commitmentId = text(raw.commitmentId, 'offerta.commitmentId');
  if (!isEngineOriginCommitmentId(commitmentId)) invalid('offerta.commitmentId non appartiene al motore');
  if (scope.turn > context.turn) invalid('offerta dal futuro rispetto al checkpoint');
  if (scope.date > context.date) invalid('offerta successiva alla data del checkpoint');
  const createdAt = timestamp(raw.createdAt, 'offerta.createdAt');
  const updatedAt = timestamp(raw.updatedAt, 'offerta.updatedAt');
  const decidedAt = timestamp(raw.decidedAt, 'offerta.decidedAt');
  if (updatedAt < createdAt || decidedAt < createdAt) invalid('istanti dell’offerta incoerenti');

  verifiedChat(scope, context, snapshotBranchId);

  const offer: TransitOffer = {
    id,
    scope,
    token,
    payload,
    requestedDays,
    relationship,
    difficulty,
    engineDecision: decision,
    supportedDays,
    selectedDays,
    status: 'confirmed',
    version,
    commitmentId,
    createdAt,
    updatedAt,
    decidedAt,
  };
  const commitment = verifiedCommitment(value.commitment, offer, context);
  return { offer, commitment };
}

/**
 * Converte un campo serializzato in piano di ripristino, rifiutando tutto ciò
 * che non è una prova completa. `undefined` è il salvataggio precedente al
 * campo: nessuna prova, solo pulizia del namespace.
 */
export function planTransitConsultationRestore(
  field: unknown,
  context: TransitConsultationRestoreContext,
): TransitConsultationRestorePlan {
  if (field === undefined) return { snapshot: null };
  if (!isRecord(field)) invalid('snapshot non riconosciuto');
  if (field.schema !== TRANSIT_CONSULTATION_SNAPSHOT_SCHEMA) invalid('schema non riconosciuto');
  if (field.version !== TRANSIT_CONSULTATION_SNAPSHOT_VERSION) invalid('versione non supportata');
  if (field.gameId !== context.gameId) invalid('snapshot di un’altra partita');
  const gameId = text(field.gameId, 'gameId');
  const branchId = text(field.branchId, 'branchId');
  if (!Array.isArray(field.offers)) invalid('offerte non riconosciute');

  const offerIds = new Set<string>();
  const commitmentIds = new Set<string>();
  const offers = field.offers.map(entry => {
    const verified = verifiedOffer(entry, context, branchId);
    if (offerIds.has(verified.offer.id)) invalid('offerta duplicata nello snapshot');
    if (commitmentIds.has(verified.commitment.id)) invalid('prova duplicata nello snapshot');
    offerIds.add(verified.offer.id);
    commitmentIds.add(verified.commitment.id);
    return verified;
  });

  return {
    snapshot: {
      schema: TRANSIT_CONSULTATION_SNAPSHOT_SCHEMA,
      version: TRANSIT_CONSULTATION_SNAPSHOT_VERSION,
      gameId,
      branchId,
      offers,
    },
  };
}

/**
 * Cattura di sola lettura per `captureCheckpointData`. Usa la primitiva
 * esportata da B1 (solo righe confermate con prova) e la valida con lo stesso
 * preflight del ripristino. Se il risultato non sarebbe ripristinabile, il
 * campo resta **assente**: meglio un salvataggio legacy che uno snapshot che
 * il ripristino rifiuterebbe.
 */
export function captureTransitConsultationSnapshot(
  gameId: string,
  branchId: string,
  context: TransitConsultationRestoreContext,
): TransitConsultationSnapshot | undefined {
  try {
    if (typeof gameId !== 'string' || !gameId.trim()) return undefined;
    if (typeof branchId !== 'string' || !branchId.trim()) return undefined;
    const primitive = snapshotConfirmedTransitOffersForRestore(gameId);
    if (primitive.branchId !== branchId) return undefined;
    const snapshot: TransitConsultationSnapshot = {
      schema: TRANSIT_CONSULTATION_SNAPSHOT_SCHEMA,
      version: TRANSIT_CONSULTATION_SNAPSHOT_VERSION,
      gameId,
      branchId,
      offers: primitive.offers,
    };
    // Stesso preflight del ripristino: nessuna riga che il restore rifiuterebbe.
    // Si serializza il risultato normalizzato, non la lettura grezza.
    return planTransitConsultationRestore(snapshot, context).snapshot ?? undefined;
  } catch {
    return undefined;
  }
}

/** Colonne del giornale, nell'ordine dell'INSERT. */
const OFFER_COLUMNS = `
  id, game_id, branch_id, chat_id, player_polity_id, counterparty_polity_id,
  request_token, request_payload, requested_days, relationship, difficulty,
  engine_decision, supported_days, status, selected_days, version,
  anchor_turn, anchor_date, anchor_world_revision, commitment_id,
  created_at, updated_at, decided_at
`;

/**
 * Sostituisce il namespace P3 della partita con il piano del checkpoint. Deve
 * girare **dentro** la transazione canonica del restore, dopo le chat e dopo la
 * scelta del ramo. Solo righe provate vengono inserite, tutte sul ramo di
 * destinazione; gli impegni del motore del futuro abbandonato vengono rimossi.
 * Nessun impegno non-P3 viene letto, cancellato o riscritto.
 */
export function restoreTransitConsultationSnapshot(input: {
  readonly gameId: string;
  readonly targetBranchId: string;
  readonly snapshot: TransitConsultationSnapshot | null;
}): { offers: number; commitments: number } {
  const gameId = text(input.gameId, 'gameId');
  const targetBranchId = text(input.targetBranchId, 'targetBranchId');
  const snapshot = input.snapshot;

  // Difesa del confine: uno snapshot di un'altra partita non deve svuotare
  // questo namespace e poi fallire. Il rifiuto precede ogni DELETE.
  if (snapshot && snapshot.gameId !== gameId) invalid('snapshot di un’altra partita');

  db.prepare('DELETE FROM chat_transit_offers WHERE game_id = ?').run(gameId);
  // Il namespace P3 sono le prove del motore, non ogni ID che inizia col
  // prefisso: il modello può aver scritto un `transit-consultation:<testo>`
  // che non è un UUID del motore e che il ripristino non deve mai toccare.
  // La ricerca è limitata a partita e prefisso; la cancellazione avviene solo
  // per le righe che il matcher stretto riconosce.
  const candidates = db.prepare(`
    SELECT id, commitment_id FROM game_commitments
     WHERE game_id = ? AND commitment_id LIKE ?
  `).all(gameId, `${TRANSIT_CONSULTATION_COMMITMENT_PREFIX}%`) as Array<{
    id: string;
    commitment_id: string;
  }>;
  const removeCommitment = db.prepare(
    'DELETE FROM game_commitments WHERE game_id = ? AND id = ?',
  );
  for (const row of candidates) {
    if (isEngineOriginCommitmentId(row.commitment_id)) removeCommitment.run(gameId, row.id);
  }

  if (!snapshot) return { offers: 0, commitments: 0 };

  const insert = db.prepare(`
    INSERT INTO chat_transit_offers (${OFFER_COLUMNS})
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const { offer } of snapshot.offers) {
    insert.run(
      offer.id, gameId, targetBranchId, offer.scope.chatId,
      offer.scope.playerPolityId, offer.scope.counterpartyPolityId,
      offer.token, canonicalTransitOfferPayload(offer.payload), offer.requestedDays,
      offer.relationship, offer.difficulty, offer.engineDecision, offer.supportedDays,
      offer.selectedDays, offer.version,
      offer.scope.turn, offer.scope.date, offer.scope.worldRevision,
      offer.commitmentId, offer.createdAt, offer.updatedAt, offer.decidedAt,
    );
  }

  const commitments = commitmentRepository.appendMany(
    gameId,
    snapshot.offers.map(entry => entry.commitment),
    { branchId: TRANSIT_COMMITMENT_REGISTRY_BRANCH },
  );
  if (commitments !== snapshot.offers.length) {
    throw new Error('transit_consultation_restore_incomplete: prova non ripristinata');
  }

  const rows = db.prepare(`
    SELECT COUNT(*) AS n FROM chat_transit_offers WHERE game_id = ? AND branch_id = ?
  `).get(gameId, targetBranchId) as { n: number | string };
  if (Number(rows.n) !== snapshot.offers.length) {
    throw new Error('transit_consultation_restore_incomplete: giornale non ripristinato');
  }
  return { offers: Number(rows.n), commitments };
}
