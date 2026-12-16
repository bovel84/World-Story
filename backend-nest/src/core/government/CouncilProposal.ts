/**
 * WS-COUNCIL-REGISTRY — La proposta del Consiglio come fatto canonico.
 *
 * Perché esiste: una proposta breve non è una stringa in una chat. Ha un'
 * identità stabile, uno stato (`proposed` → `approved` → `signed`, oppure
 * `rejected`), una versione che impedisce a una richiesta ritardata di
 * riscrivere il presente e una chiave d'intento semantica che impedisce di
 * duplicare la stessa decisione al primo retry.
 *
 * Questo modulo è **puro**: tipi, normalizzazione e vincoli lessicali. Non
 * legge il database, non firma, non accoda, non stima cifre. Le uniche cifre
 * ammesse in `cost`/`expectedEffect` sono quelle che l'adapter server ha già
 * verificato; qui si controlla solo la forma, mai la verità economica.
 *
 * Regole:
 *  - sei campi, una sola riga ciascuno: titolo ≤8 parole, testo complessivo
 *    ≤120 parole; costo ed effetto atteso restano `null` se non misurati;
 *  - nessun carattere di controllo o di formato invisibile (C0/C1, Cf, Cs)
 *    entra nel testo: tab e a capo sono normalizzati, il resto è rifiutato;
 *  - `cost` ed `expectedEffect` sono **dichiarazioni esplicite**, distinte da
 *    qualsiasi effetto applicato dal motore (che non vive in questo tipo);
 *  - la chiave d'intento è normalizzata dal server (accenti, maiuscole e
 *    punteggiatura non contano), non è il titolo e non è mai il testo grezzo;
 *  - lo scope include partita, ramo (con un null privato per il legacy), sedia e
 *    mandato; un id fuori scope non esiste, non viene «corretto».
 */
import { CABINET_SEATS, type CabinetSeat } from './Cabinet';
import type { CouncilProposalReview } from './CouncilProposalReview';

/** Il titolo della scheda: otto parole sono già un titolo lungo. */
export const COUNCIL_PROPOSAL_TITLE_MAX_WORDS = 8;
/** Il testo complessivo dei sei campi: una scheda, non un discorso. */
export const COUNCIL_PROPOSAL_TEXT_MAX_WORDS = 120;
/** Limite tecnico per campo, per non conservare testo illimitato. */
export const COUNCIL_PROPOSAL_FIELD_MAX_CHARS = 1200;
/** La chiave semantica d'intento, dopo la normalizzazione server-side. */
export const COUNCIL_PROPOSAL_INTENT_KEY_MAX = 240;
/** Un attore è un'etichetta stabile, non una biografia. */
export const COUNCIL_PROPOSAL_ACTOR_MAX = 80;
/** Id di partita, ramo, proposta e ordine: tutti bounded. */
export const COUNCIL_PROPOSAL_ID_MAX = 200;
/** Il mandato è una chiave (`sedia@polity:governo`), non una frase. */
export const COUNCIL_PROPOSAL_MANDATE_MAX = 200;

export const COUNCIL_PROPOSAL_STATUSES = ['proposed', 'approved', 'rejected', 'signed'] as const;
export type CouncilProposalStatus = typeof COUNCIL_PROPOSAL_STATUSES[number];

export type CouncilProposalDecision = 'modify' | 'approve' | 'reject';

export const COUNCIL_PROPOSAL_CONTENT_FIELDS = [
  'title', 'problem', 'action', 'cost', 'expectedEffect', 'risk',
] as const;

export interface CouncilProposalScope {
  readonly gameId: string;
  /** `null` è il ramo legacy: la colonna usa una chiave privata, mai un ramo vero. */
  readonly branchId: string | null;
  readonly seat: CabinetSeat;
  readonly mandate: string;
}

/** Lo scope di ramo, per l'archivio e il ripristino. */
export interface CouncilProposalBranchScope {
  readonly gameId: string;
  readonly branchId: string | null;
}

/** Il tempo del mondo, non il tempo reale: turno, data di gioco, revisione. */
export interface CouncilProposalAnchor {
  readonly turn: number;
  readonly date: string;
  readonly worldRevision: number;
}

export interface CouncilProposalContent {
  readonly title: string;
  readonly problem: string;
  readonly action: string;
  /** `null` = non misurato. Non è zero e non è una stima mascherata. */
  readonly cost: string | null;
  /** `null` = non misurato. Distinto dall'effetto realmente applicato. */
  readonly expectedEffect: string | null;
  readonly risk: string;
}

export interface CouncilProposal {
  readonly id: string;
  readonly scope: CouncilProposalScope;
  /** Normalizzata dal server; è la chiave di deduplicazione dello scope. */
  readonly intentKey: string;
  readonly content: CouncilProposalContent;
  readonly status: CouncilProposalStatus;
  /** Versione ottimistica: ogni transizione la incrementa di uno. */
  readonly version: number;
  /** Anchor dell'ultima transizione (o della creazione). */
  readonly anchor: CouncilProposalAnchor;
  readonly createdBy: string;
  /** Data di GIOCO della creazione, mai un timestamp di sistema mostrato come data. */
  readonly createdDate: string;
  readonly changedBy: string;
  /** Data di GIOCO dell'ultima transizione. */
  readonly changedDate: string;
  /** L'ordine canonico creato dalla firma esplicita; `null` finché non si firma. */
  readonly actionId: string | null;
  readonly review?: CouncilProposalReview;
}

export interface CouncilProposalCreateInput {
  readonly scope: CouncilProposalScope;
  readonly anchor: CouncilProposalAnchor;
  readonly intentKey: string;
  readonly content: CouncilProposalContent;
  readonly review?: CouncilProposalReview;
  /** Attore server-side; default: la sedia che propone. */
  readonly actor?: string;
}

export interface CouncilProposalDecideInput {
  readonly scope: CouncilProposalScope;
  readonly id: string;
  readonly version: number;
  readonly anchor: CouncilProposalAnchor;
  readonly decision: CouncilProposalDecision;
  /** Solo per `modify`: il testo canonico già corretto dal server. */
  readonly content?: CouncilProposalContent | null;
  /** Attore server-side; default: la sedia per `modify`, il Presidente per approva/rifiuta. */
  readonly actor?: string;
}

export interface CouncilProposalSignInput {
  readonly scope: CouncilProposalScope;
  readonly id: string;
  readonly version: number;
  readonly anchor: CouncilProposalAnchor;
  /** Attore server-side; default: il Presidente. */
  readonly actor?: string;
}

export interface CouncilProposalCreateResult {
  readonly proposal: CouncilProposal;
  /** `false` quando la chiave d'intento esisteva già: la riga non è stata toccata. */
  readonly created: boolean;
}

export interface CouncilProposalSignResult {
  readonly proposal: CouncilProposal;
  readonly actionId: string;
  /** `true` per un retry identico: nessuna nuova callback, nessun nuovo ordine. */
  readonly replayed: boolean;
}

/** La callback sincrona che accoda l'ordine approvato, dentro la transazione. */
export type CouncilProposalEnqueue = (text: string) => { id: string };

export type CouncilProposalErrorCode =
  | 'invalid_scope'
  | 'invalid_anchor'
  | 'invalid_content'
  | 'invalid_intent_key'
  | 'invalid_id'
  | 'invalid_version'
  | 'invalid_actor'
  | 'invalid_decision'
  | 'not_found'
  | 'archived'
  | 'stale_version'
  | 'stale_anchor'
  | 'invalid_transition'
  | 'review_required'
  | 'already_signed'
  | 'duplicate_action'
  | 'content_not_allowed'
  | 'enqueue_failed'
  | 'corrupt_record';

/**
 * Rifiuto client-safe: solo un codice stabile, nessun dettaglio SQL o di
 * implementazione. L'adapter HTTP traduce il codice in una frase italiana.
 */
export class CouncilProposalConflictError extends Error {
  constructor(
    readonly code: CouncilProposalErrorCode,
    /** Campo lessicale che ha fallito, quando pertinente. */
    readonly field?: string,
  ) {
    super(`council_proposal_${code}`);
    this.name = 'CouncilProposalConflictError';
  }
}

const fail = (code: CouncilProposalErrorCode, field?: string): never => {
  throw new CouncilProposalConflictError(code, field);
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Tab, a capo e gli altri spazi di riga sono normalizzati, non nascosti. */
const ALLOWED_LINE_CONTROLS = new Set(['\t', '\n', '\u000B', '\f', '\r']);
const HIDDEN_TEXT_CHAR = /[\p{Cc}\p{Cf}\p{Cs}]/u;

/**
 * Un testo di proposta è visibile: niente C0/C1 arbitrari, niente caratteri di
 * formato (spazio a larghezza zero, override bidirezionali, BOM, soft hyphen).
 * Sono rifiutati, non «puliti» in silenzio: un client che li invia ha un bug o
 * sta tentando di mascherare il testo. Tab e a capo restano normali spazi.
 */
function assertPlainText(value: string, field: string): void {
  for (const char of value) {
    if (!HIDDEN_TEXT_CHAR.test(char)) continue;
    if (char.length === 1 && ALLOWED_LINE_CONTROLS.has(char)) continue;
    fail('invalid_content', field);
  }
}

/** Una sola riga: ogni sequenza di spazi, tabulazioni o a capo diventa uno spazio. */
export function normalizeCouncilProposalLine(value: string): string {
  return value.replace(/[\s\u0000-\u001F\u007F\u2028\u2029]+/g, ' ').trim();
}

export function councilProposalWordCount(content: CouncilProposalContent): number {
  let total = 0;
  for (const field of COUNCIL_PROPOSAL_CONTENT_FIELDS) {
    const value = content[field];
    if (!value) continue;
    total += value.split(/\s+/).filter(Boolean).length;
  }
  return total;
}

function contentField(
  raw: Record<string, unknown>,
  field: keyof CouncilProposalContent,
  required: boolean,
): string | null {
  const value = raw[field];
  if (value === undefined || value === null) {
    return required ? fail('invalid_content', field) : null;
  }
  if (typeof value !== 'string') return fail('invalid_content', field);
  assertPlainText(value, field);
  const text = normalizeCouncilProposalLine(value);
  if (!text) return required ? fail('invalid_content', field) : null;
  if (text.length > COUNCIL_PROPOSAL_FIELD_MAX_CHARS) return fail('invalid_content', field);
  return text;
}

/**
 * Normalizza e valida i sei campi. Non «aggiusta» un valore mancante: un
 * problema, un'azione o un rischio assenti sono un errore, non un testo vuoto.
 * Costo ed effetto atteso mancanti sono invece l'informazione onesta `null`.
 */
export function normalizeCouncilProposalContent(raw: unknown): CouncilProposalContent {
  if (!isRecord(raw)) return fail('invalid_content');
  const title = contentField(raw, 'title', true)!;
  const problem = contentField(raw, 'problem', true)!;
  const action = contentField(raw, 'action', true)!;
  const cost = contentField(raw, 'cost', false);
  const expectedEffect = contentField(raw, 'expectedEffect', false);
  const risk = contentField(raw, 'risk', true)!;
  const content: CouncilProposalContent = { title, problem, action, cost, expectedEffect, risk };
  if (title.split(/\s+/).filter(Boolean).length > COUNCIL_PROPOSAL_TITLE_MAX_WORDS) {
    return fail('invalid_content', 'title');
  }
  if (councilProposalWordCount(content) > COUNCIL_PROPOSAL_TEXT_MAX_WORDS) {
    return fail('invalid_content');
  }
  return content;
}

/**
 * Chiave semantica stabile. Non è il titolo: due formulazioni della stessa
 * decisione devono deduplicare, quindi si eliminano accenti, maiuscole,
 * punteggiatura e spazi ripetuti. Una chiave vuota o troppo lunga è rifiutata:
 * troncarla creerebbe collisioni silenziose.
 */
export function normalizeCouncilIntentKey(raw: unknown): string {
  if (typeof raw !== 'string') return fail('invalid_intent_key');
  const normalized = raw
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return fail('invalid_intent_key');
  if (normalized.length > COUNCIL_PROPOSAL_INTENT_KEY_MAX) return fail('invalid_intent_key');
  return normalized;
}

function boundedIdentifier(raw: unknown, field: string): string {
  if (typeof raw !== 'string') return fail('invalid_scope', field);
  const value = raw.trim();
  if (!value) return fail('invalid_scope', field);
  if (value.length > COUNCIL_PROPOSAL_ID_MAX) return fail('invalid_scope', field);
  return value;
}

function normalizeBranchId(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') return fail('invalid_scope', 'branchId');
  const value = raw.trim();
  if (!value) return null;
  if (value.length > COUNCIL_PROPOSAL_ID_MAX) return fail('invalid_scope', 'branchId');
  return value;
}

export function normalizeCouncilProposalScope(raw: unknown): CouncilProposalScope {
  if (!isRecord(raw)) return fail('invalid_scope');
  const gameId = boundedIdentifier(raw.gameId, 'gameId');
  const branchId = normalizeBranchId(raw.branchId);
  const seat = raw.seat;
  if (typeof seat !== 'string' || !(CABINET_SEATS as readonly string[]).includes(seat)) {
    return fail('invalid_scope', 'seat');
  }
  if (typeof raw.mandate !== 'string') return fail('invalid_scope', 'mandate');
  const mandate = normalizeCouncilProposalLine(raw.mandate);
  if (!mandate || mandate.length > COUNCIL_PROPOSAL_MANDATE_MAX) {
    return fail('invalid_scope', 'mandate');
  }
  return { gameId, branchId, seat: seat as CabinetSeat, mandate };
}

export function normalizeCouncilProposalBranchScope(
  gameId: unknown,
  branchId: unknown,
): CouncilProposalBranchScope {
  return {
    gameId: boundedIdentifier(gameId, 'gameId'),
    branchId: normalizeBranchId(branchId),
  };
}

export function normalizeCouncilProposalId(raw: unknown): string {
  if (typeof raw !== 'string') return fail('invalid_id');
  const id = raw.trim();
  if (!id || id.length > COUNCIL_PROPOSAL_ID_MAX) return fail('invalid_id');
  return id;
}

export function normalizeCouncilProposalVersion(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) return fail('invalid_version');
  return raw;
}

function nonNegativeInteger(raw: unknown, field: string): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    return fail('invalid_anchor', field);
  }
  if (!Number.isSafeInteger(raw)) return fail('invalid_anchor', field);
  return raw;
}

const GAME_DATE = /^\d{4}-\d{2}-\d{2}$/;

function validGameDate(raw: unknown): string {
  if (typeof raw !== 'string' || !GAME_DATE.test(raw)) return fail('invalid_anchor', 'date');
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  // Una data come 2000-02-31 verrebbe normalizzata da JS: il round-trip la rifiuta.
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
    return fail('invalid_anchor', 'date');
  }
  return raw;
}

export function normalizeCouncilProposalAnchor(raw: unknown): CouncilProposalAnchor {
  if (!isRecord(raw)) return fail('invalid_anchor');
  return {
    turn: nonNegativeInteger(raw.turn, 'turn'),
    date: validGameDate(raw.date),
    worldRevision: nonNegativeInteger(raw.worldRevision, 'worldRevision'),
  };
}

/** Ordine totale degli anchor: turno, poi data di gioco, poi revisione. */
export function compareCouncilProposalAnchors(
  left: CouncilProposalAnchor,
  right: CouncilProposalAnchor,
): number {
  if (left.turn !== right.turn) return left.turn < right.turn ? -1 : 1;
  if (left.date !== right.date) return left.date < right.date ? -1 : 1;
  if (left.worldRevision !== right.worldRevision) {
    return left.worldRevision < right.worldRevision ? -1 : 1;
  }
  return 0;
}

export function sameCouncilProposalAnchor(
  left: CouncilProposalAnchor,
  right: CouncilProposalAnchor,
): boolean {
  return compareCouncilProposalAnchors(left, right) === 0;
}

export function normalizeCouncilProposalActor(raw: unknown, fallback: string): string {
  const fallbackLine = normalizeCouncilProposalLine(fallback);
  if (!fallbackLine || fallbackLine.length > COUNCIL_PROPOSAL_ACTOR_MAX) return fail('invalid_actor');
  if (raw === undefined || raw === null) return fallbackLine;
  if (typeof raw !== 'string') return fail('invalid_actor');
  const actor = normalizeCouncilProposalLine(raw);
  if (!actor || actor.length > COUNCIL_PROPOSAL_ACTOR_MAX) return fail('invalid_actor');
  return actor;
}
