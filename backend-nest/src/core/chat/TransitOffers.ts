/**
 * P3 — Giornale delle offerte di consultazione sui transiti (forma pura)
 * ====================================================================
 * La trattativa non è una stringa nel thread: ha un'identità, termini
 * tipizzati, un consenso esplicito e una versione. Questo modulo descrive la
 * forma e i vincoli; **non** legge il database, non decide la controparte e non
 * registra impegni.
 *
 * Regole:
 *  - lo scope è quello del server: partita, ramo corrente, chat bilaterale,
 *    giocatore, controparte, turno, data di gioco e revisione. Un valore
 *    assente o non canonico non viene corretto;
 *  - `requestedDays` è esattamente `30 | 60 | 90`; nessuna coercizione;
 *  - `token` è opaco ma stabile: identifica un retry esatto, non un testo
 *    narrativo e non un ID;
 *  - i termini sostenuti dalla controparte non sono modificabili: la conferma
 *    può solo scegliere esattamente quelli;
 *  - `commitmentId` è la prova nel registro degli impegni, non lo stato
 *    dell'impegno (che resta nel registro stesso).
 */
import type { Commitment } from '../simulation/Commitments';
import {
  TRANSIT_DURATIONS,
  type TransitDuration,
} from '../simulation/TransitConsultation';

export const TRANSIT_OFFER_STATUSES = ['proposed', 'confirmed', 'rejected'] as const;
export type TransitOfferStatus = (typeof TRANSIT_OFFER_STATUSES)[number];

export type TransitOfferEngineDecision = 'accepted' | 'countered' | 'refused';

export const TRANSIT_OFFER_ID_MAX = 200;
export const TRANSIT_OFFER_TOKEN_MAX = 120;
export const TRANSIT_OFFER_CONTEXT_MAX = 40;

export interface TransitOfferScope {
  readonly gameId: string;
  readonly branchId: string;
  readonly chatId: string;
  readonly playerPolityId: string;
  readonly counterpartyPolityId: string;
  /** Turno, data e revisione dell'ultima transizione (o della proposta). */
  readonly turn: number;
  readonly date: string;
  readonly worldRevision: number;
}

/** Il payload esatto del client: una durata, nient'altro. */
export interface TransitOfferPayload {
  readonly requestedDays: TransitDuration;
}

export interface TransitOffer {
  readonly id: string;
  readonly scope: TransitOfferScope;
  /** Token di idempotenza: stesso token + stesso payload = stesso esito. */
  readonly token: string;
  readonly payload: TransitOfferPayload;
  readonly requestedDays: TransitDuration;
  readonly relationship: string;
  readonly difficulty: string;
  readonly engineDecision: TransitOfferEngineDecision;
  /** Termini sostenuti dalla controparte; `null` per un rifiuto. */
  readonly supportedDays: TransitDuration | null;
  readonly status: TransitOfferStatus;
  /** Termini scelti esplicitamente dal giocatore alla conferma. */
  readonly selectedDays: TransitDuration | null;
  readonly version: number;
  /** Prova nel registro degli impegni, `null` finché non si conferma. */
  readonly commitmentId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly decidedAt: string | null;
}

export interface TransitOfferProposeInput {
  readonly scope: TransitOfferScope;
  readonly token: string;
  readonly requestedDays: number;
}

export interface TransitOfferConfirmInput {
  readonly scope: TransitOfferScope;
  readonly id: string;
  readonly token: string;
  readonly version: number;
  readonly selectedDays: number;
}

export interface TransitOfferRejectInput {
  readonly scope: TransitOfferScope;
  readonly id: string;
  readonly token: string;
  readonly version: number;
}

export interface TransitOfferProposeResult {
  readonly offer: TransitOffer;
  readonly replayed: boolean;
}

export interface TransitOfferDecisionResult {
  readonly offer: TransitOffer;
  readonly replayed: boolean;
}

/**
 * Primitive per B2. Lo snapshot contiene **solo** offerte confermate con la
 * prova d'impegno reale; le proposte pendenti non vengono catturate (al
 * ripristino possono scadere o ripartire). Le regole di restore/legacy
 * appartengono al blocco successivo: qui si legge e si descrive, senza pulire
 * né riscrivere altre tabelle.
 */
export interface TransitOfferRestoreEntry {
  readonly offer: TransitOffer;
  readonly commitment: Commitment;
}

export interface TransitOfferRestoreSnapshot {
  readonly version: 1;
  readonly gameId: string;
  readonly branchId: string;
  readonly offers: readonly TransitOfferRestoreEntry[];
}

export type TransitOfferErrorCode =
  | 'invalid_scope'
  | 'invalid_token'
  | 'invalid_payload'
  | 'invalid_id'
  | 'invalid_version'
  | 'not_found'
  | 'stale_version'
  | 'stale_anchor'
  | 'invalid_transition'
  | 'token_reuse'
  | 'invalid_terms'
  | 'active_agreement_exists'
  | 'already_decided'
  | 'strict_world'
  | 'game_finished'
  | 'commitment_failed'
  | 'corrupt_record';

export class TransitOfferConflictError extends Error {
  constructor(
    readonly code: TransitOfferErrorCode,
    readonly field?: string,
  ) {
    super(`transit_offer_${code}`);
    this.name = 'TransitOfferConflictError';
  }
}

const fail = (code: TransitOfferErrorCode, field?: string): never => {
  throw new TransitOfferConflictError(code, field);
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stableId(value: unknown, field: string, code: TransitOfferErrorCode): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > TRANSIT_OFFER_ID_MAX
    || value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value)) {
    return fail(code, field);
  }
  return value;
}

/** Data civile gregoriana reale, non una stringa che «sembra» una data. */
function canonicalDate(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return fail('invalid_scope', field);
  }
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) {
    return fail('invalid_scope', field);
  }
  return value;
}

export function normalizeTransitOfferScope(scope: TransitOfferScope): TransitOfferScope {
  if (!isRecord(scope)) return fail('invalid_scope');
  const gameId = stableId(scope.gameId, 'gameId', 'invalid_scope');
  const branchId = stableId(scope.branchId, 'branchId', 'invalid_scope');
  const chatId = stableId(scope.chatId, 'chatId', 'invalid_scope');
  const playerPolityId = stableId(scope.playerPolityId, 'playerPolityId', 'invalid_scope');
  const counterpartyPolityId = stableId(
    scope.counterpartyPolityId, 'counterpartyPolityId', 'invalid_scope',
  );
  if (playerPolityId === counterpartyPolityId) return fail('invalid_scope', 'counterpartyPolityId');
  if (typeof scope.turn !== 'number' || !Number.isInteger(scope.turn) || scope.turn < 1) {
    return fail('invalid_scope', 'turn');
  }
  if (typeof scope.worldRevision !== 'number'
    || !Number.isInteger(scope.worldRevision) || scope.worldRevision < 0) {
    return fail('invalid_scope', 'worldRevision');
  }
  return {
    gameId,
    branchId,
    chatId,
    playerPolityId,
    counterpartyPolityId,
    turn: scope.turn,
    date: canonicalDate(scope.date, 'date'),
    worldRevision: scope.worldRevision,
  };
}

/**
 * Token opaco e stabile. Non si trimma e non si normalizza: un token diverso
 * per un byte è un'altra richiesta, mai lo stesso retry.
 */
export function normalizeTransitOfferToken(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > TRANSIT_OFFER_TOKEN_MAX
    || value.trim() !== value || !/^[A-Za-z0-9._:-]+$/.test(value)) {
    return fail('invalid_token');
  }
  return value;
}

export function normalizeTransitOfferId(value: unknown): string {
  return stableId(value, 'id', 'invalid_id');
}

export function normalizeTransitOfferVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    return fail('invalid_version');
  }
  return value;
}

/** Durata stretta: stesso insieme canonico del dominio A. */
export function normalizeTransitOfferDays(value: unknown, field = 'requestedDays'): TransitDuration {
  if (typeof value !== 'number' || !Number.isInteger(value)
    || !(TRANSIT_DURATIONS as readonly number[]).includes(value)) {
    return fail('invalid_payload', field);
  }
  return value as TransitDuration;
}

/** Il payload canonico è confrontato come stringa: stesso testo, stesso retry. */
export function canonicalTransitOfferPayload(payload: TransitOfferPayload): string {
  return JSON.stringify({ requestedDays: payload.requestedDays });
}

export function normalizeTransitOfferPayload(input: { requestedDays: unknown }): {
  payload: TransitOfferPayload;
  json: string;
} {
  const payload: TransitOfferPayload = {
    requestedDays: normalizeTransitOfferDays(input?.requestedDays),
  };
  return { payload, json: canonicalTransitOfferPayload(payload) };
}

/**
 * Contesto derivato dal server (relazione e difficoltà). Non è un payload del
 * client: serve solo a conservare con quali dati il motore ha risposto.
 */
export function normalizeTransitOfferContext(input: {
  relationship?: unknown;
  difficulty?: unknown;
}): { relationship: string; difficulty: string } {
  const token = (value: unknown, fallback: string, field: string): string => {
    if (value === null || value === undefined) return fallback;
    if (typeof value !== 'string' || value.length === 0
      || value.length > TRANSIT_OFFER_CONTEXT_MAX || value.trim() !== value) {
      return fail('invalid_scope', field);
    }
    return value;
  };
  return {
    relationship: token(input?.relationship, 'neutral', 'relationship'),
    difficulty: token(input?.difficulty, 'normal', 'difficulty'),
  };
}
