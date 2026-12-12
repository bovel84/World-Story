/**
 * P1 Task C1 — Ricevuta tipizzata del rimborso del Tesoro (non cablata).
 * =====================================================================
 *
 * Una misura del Tesoro esiste due volte, e in due momenti diversi:
 *
 *  - **firma** (`register`): l'ordine è stato accodato dal Consiglio, ma la
 *    cassa non si muove. Il repository riconosce la sola prova canonica —
 *    partita, ramo, sedia `tesoro`, intento `tesoro:rimborso-nominale`,
 *    `actionId` firmato e testo esatto ancora in coda — e vincola l'importo al
 *    preventivo puro calcolato **adesso** sulla scorta persistita. Nessun
 *    campo del client decide importo o copertura.
 *  - **chiusura** (`settle`): a una data di gioco realmente trascorsa,
 *    l'importo firmato viene eseguito sulla scorta **reale**. Cassa e ricevuta
 *    sono scritte nella stessa `withCanonicalTransaction`: o entrambe o
 *    nessuna. Un rifiuto economico non muove nulla e non produce ricevuta.
 *    `settle` da solo lascia l'effetto `pending` e riporta il codice: è il
 *    chiamante canonico di chiusura (`closeTreasuryActs`) a renderlo
 *    **terminale** con `skipped`, perché senza una nuova firma/riautorizzazione
 *    del giocatore l'atto non va ritentato al turno successivo.
 *
 * Perché non c'è una cache qui: il chiamante canonico (Task C2) adotterà o
 * invaliderà la propria cache **dopo** la transazione. Questo modulo restituisce
 * lo stock risultante e non tocca né sessioni né provider.
 *
 * `settle` è deliberatamente **non gettante** per gli input e le prove: scope
 * malformato, firma archiviata/sparita/cambiata e coda ritirata o riscritta
 * tornano `{ ok: false, code }` prima di qualunque scrittura. Restano gettanti
 * solo gli errori SQL e il fallimento del CAS **dopo** l'upsert dello stock:
 * l'eccezione annulla stock e ricevuta insieme.
 *
 * La ricevuta è deliberatamente **narrow**: una tabella additiva, chiave
 * partita+azione, importo in centesimi interi, stato terminale non ripetibile.
 * Snapshot e adozione di un ramo appartengono a C2; una firma archiviata non
 * viene «resuscitata» qui.
 */
import db, { withCanonicalTransaction } from '../database';
import { resourceRepository } from './resource.repository';
import type { ResourceStock } from '../core/simulation/MaterialEconomy';
import {
  applyTreasuryDebtRetirement,
  quoteTreasuryDebtRetirement,
  TREASURY_RETIREMENT_HARD_CAP_MLD,
  TREASURY_RETIREMENT_MIN_MLD,
  type TreasuryDebtRetirementErrorCode,
  type TreasuryDebtRetirementNumbers,
  type TreasuryDebtRetirementRetiredTranche,
} from '../core/simulation/TreasuryDebtRetirement';
import {
  readTreasuryActReceipt,
  type TreasuryActReceipt,
} from '../core/simulation/TreasuryActReceipt';

// La prova tipizzata è un tipo del dominio puro: il repository la ri-esporta
// per i chiamanti storici, senza duplicarne la definizione.
export type { TreasuryActReceipt };

/** La chiave d'intento dell'atto: il repository del Consiglio la normalizza. */
export const TESORO_RETIREMENT_INTENT_KEY = 'tesoro:rimborso-nominale';
/** La stessa chiave come è conservata nel journal (`normalizeCouncilIntentKey`). */
export const TESORO_RETIREMENT_INTENT_NORMALIZED = 'tesoro rimborso nominale';
/** L'unica sedia che può firmare questo tipo di atto. */
export const TESORO_RETIREMENT_SEAT = 'tesoro';

/** Limite lessicale condiviso con il registro del Consiglio. */
const ID_MAX = 200;
const GAME_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CENT_SCALE = 100;

export type TreasuryActStatus = 'pending' | 'applied' | 'skipped';

/** Scope server-side: la partita, il ramo e la polity del giocatore. */
export interface TreasuryActScope {
  readonly gameId: string;
  readonly branchId: string | null;
  /** La polity del giocatore derivata dal server, mai un id del client. */
  readonly polityId: string;
}

export interface RegisterTreasuryActInput extends TreasuryActScope {
  /** L'ID canonico restituito dalla firma esplicita del Consiglio. */
  readonly actionId: string;
  /** Importo firmato, in mld, esattamente al centesimo. */
  readonly amountMld: number;
}

export interface RegisteredTreasuryAct {
  readonly actionId: string;
  readonly gameId: string;
  readonly branchId: string | null;
  readonly polityId: string;
  readonly amountMld: number;
  /** Data di GIOCO della firma, presa dal journal: non dal client. */
  readonly signedDate: string;
  readonly status: TreasuryActStatus;
  /** `true` per un replay identico: nessuna riga toccata. */
  readonly replayed: boolean;
}

export interface SettleTreasuryActInput extends TreasuryActScope {
  readonly actionId: string;
  /** Data di GIOCO realmente raggiunta alla chiusura, autorevole. */
  readonly endDate: string;
  /** Turno corrente della chiusura, per la riga di scorta scritta. */
  readonly turn: number;
}

/** Prova economica conservata con lo stock: gli stessi numeri del motore. */
// `TreasuryActReceipt` è definita in `core/simulation/TreasuryActReceipt`.

export type TreasuryActSettlementErrorCode =
  | 'invalid_input'
  | 'effect_not_found'
  | 'effect_scope_mismatch'
  | 'already_applied'
  | 'already_skipped'
  | 'date_not_after_signed'
  | 'signed_act_not_found'
  | 'act_text_mismatch'
  | 'queue_missing'
  | 'queue_not_current'
  | 'queue_text_mismatch'
  | 'corrupt_record'
  | 'stock_missing'
  | 'settlement_rejected';

export type SettleTreasuryActResult =
  | {
      readonly ok: true;
      readonly replayed: boolean;
      /** Lo stock risultante: il chiamante può adottarlo dopo il commit. */
      readonly stock: ResourceStock;
      readonly receipt: TreasuryActReceipt;
    }
  | {
      readonly ok: false;
      readonly code: TreasuryActSettlementErrorCode;
      /** Solo per `settlement_rejected`: il codice stabile del motore puro. */
      readonly reason?: TreasuryDebtRetirementErrorCode;
    };

export type CouncilTreasuryActErrorCode =
  | 'invalid_scope'
  | 'invalid_action_id'
  | 'invalid_amount'
  | 'signed_act_not_found'
  | 'act_not_signed'
  | 'act_not_treasury'
  | 'act_not_retirement'
  | 'act_branch_mismatch'
  | 'act_text_mismatch'
  | 'queue_missing'
  | 'queue_text_mismatch'
  | 'stock_missing'
  | 'quote_unavailable'
  | 'retirement_unavailable'
  | 'amount_above_quote'
  | 'corrupt_record'
  | 'effect_conflict';

/**
 * Rifiuto client-safe della registrazione. Solo un codice stabile, nessun
 * dettaglio SQL: l'adapter HTTP di un task successivo lo tradurrà in italiano.
 */
export class CouncilTreasuryActError extends Error {
  constructor(readonly code: CouncilTreasuryActErrorCode) {
    super(`council_treasury_act_${code}`);
    this.name = 'CouncilTreasuryActError';
  }
}

const fail = (code: CouncilTreasuryActErrorCode): never => {
  throw new CouncilTreasuryActError(code);
};

/**
 * Il testo canonico dell'atto per un importo già al centesimo. È l'unica
 * forma che `register` accetta: né una proposta modificata né un ordine
 * riscritto possono sostituirla. Esportata pura per C2/D, che la useranno per
 * generare la proposta e per mostrare il Registro.
 */
export function formatTreasuryRetirementActionText(amountMld: number): string {
  const cents = toAmountCents(amountMld);
  if (cents === null || cents < TREASURY_RETIREMENT_MIN_MLD * CENT_SCALE) {
    throw new CouncilTreasuryActError('invalid_amount');
  }
  const whole = Math.floor(cents / CENT_SCALE);
  const fraction = String(cents % CENT_SCALE).padStart(2, '0');
  return `Il Tesoro rimborsa ${whole},${fraction} miliardi di dollari di titoli di Stato al valore `
    + 'nominale, prelevandoli dalla cassa disponibile: nessun nuovo titolo, nessuno scoperto.';
}

/** Centesimi interi esatti, oppure `null` per tutto ciò che non è una firma. */
function toAmountCents(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const cents = Math.round(raw * CENT_SCALE);
  // Round-trip esatto, senza tolleranza: 0,999999 non è 1,00.
  return cents / CENT_SCALE === raw ? cents : null;
}

/**
 * L'importo di un ordine che è **esattamente** il testo canonico di un atto del
 * Tesoro, oppure `null` per qualunque altra prosa.
 *
 * Serve al ripristino (C2a): un ordine tipizzato può tornare in coda solo se lo
 * snapshot verificato porta la sua ricevuta. Il riconoscimento non è una
 * somiglianza — è il round-trip con `formatTreasuryRetirementActionText`, così
 * le due funzioni non possono divergere in silenzio.
 */
export function parseTreasuryRetirementActionText(text: unknown): number | null {
  if (typeof text !== 'string') return null;
  const match = /^Il Tesoro rimborsa (\d{1,3}),(\d{2}) miliardi di dollari di titoli di Stato al valore\s+nominale, prelevandoli dalla cassa disponibile: nessun nuovo titolo, nessuno scoperto\.$/.exec(text);
  if (!match) return null;
  const cents = Number(match[1]) * CENT_SCALE + Number(match[2]);
  const amountMld = cents / CENT_SCALE;
  if (cents < Math.round(TREASURY_RETIREMENT_MIN_MLD * CENT_SCALE)) return null;
  if (cents > Math.round(TREASURY_RETIREMENT_HARD_CAP_MLD * CENT_SCALE)) return null;
  return formatTreasuryRetirementActionText(amountMld) === text ? amountMld : null;
}

interface NormalizedScope {
  readonly gameId: string;
  readonly branchId: string;
  readonly publicBranchId: string | null;
  readonly polityId: string;
  readonly actionId: string;
}

function bounded(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > ID_MAX) return null;
  return value;
}

type NormalizedScopeResult =
  | { readonly ok: true; readonly scope: NormalizedScope }
  | { readonly ok: false; readonly code: 'invalid_scope' | 'invalid_action_id' };

function normalizeScopeResult(raw: unknown): NormalizedScopeResult {
  if (!raw || typeof raw !== 'object') return { ok: false, code: 'invalid_scope' };
  const input = raw as Record<string, unknown>;
  const gameId = bounded(input.gameId);
  if (!gameId) return { ok: false, code: 'invalid_scope' };
  const rawBranch = input.branchId;
  let branch: string | null = null;
  if (rawBranch !== undefined && rawBranch !== null) {
    branch = bounded(rawBranch);
    if (!branch) return { ok: false, code: 'invalid_scope' };
  }
  const polityId = bounded(input.polityId);
  if (!polityId) return { ok: false, code: 'invalid_scope' };
  const actionId = bounded(input.actionId);
  if (!actionId) return { ok: false, code: 'invalid_action_id' };
  return {
    ok: true,
    scope: { gameId, branchId: branch ?? '', publicBranchId: branch, polityId, actionId },
  };
}

function normalizeScope(raw: unknown): NormalizedScope {
  const result = normalizeScopeResult(raw);
  if (!result.ok) return fail(result.code);
  return result.scope;
}

function validGameDate(raw: unknown): string | null {
  if (typeof raw !== 'string' || !GAME_DATE.test(raw)) return null;
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) return null;
  return raw;
}

interface SignedActRow {
  id: string;
  branch_id: string;
  seat: string;
  intent_key: string;
  content_json: string;
  status: string;
  action_id: string | null;
  changed_date: string;
  archived_at: string | null;
}

interface EffectRow {
  game_id: string;
  action_id: string;
  branch_id: string;
  polity_id: string;
  intent_key: string;
  amount_cents: number;
  signed_date: string;
  status: string;
  applied_date: string | null;
  receipt_json: string | null;
  /** 1 = riga adottata da uno snapshot verificato (C2a). */
  adopted_from_snapshot: number;
}

function readEffect(gameId: string, actionId: string): EffectRow | undefined {
  return db.prepare(`
    SELECT game_id, action_id, branch_id, polity_id, intent_key, amount_cents,
           signed_date, status, applied_date, receipt_json, adopted_from_snapshot
      FROM council_treasury_effects
     WHERE game_id = ? AND action_id = ?
  `).get(gameId, actionId) as EffectRow | undefined;
}

/**
 * La firma canonica: una sola riga firmata del Tesoro per quell'`actionId`.
 * Una riga archiviata non esiste più (il ripristino di un ramo non deve
 * applicare un atto del futuro). Sedia, intento e ramo sono controlli
 * separati, così un ID di un altro ufficio non viene mai confuso con questo.
 * La variante `Result` serve a `settle`, che traduce il rifiuto in un codice
 * dichiarato invece di lanciare prima delle scritture.
 */
type SignedActResult =
  | { readonly ok: true; readonly act: SignedActRow }
  | { readonly ok: false; readonly code: CouncilTreasuryActErrorCode };

function readSignedActResult(scope: NormalizedScope): SignedActResult {
  const row = db.prepare(`
    SELECT id, branch_id, seat, intent_key, content_json, status, action_id,
           changed_date, archived_at
      FROM council_proposals
     WHERE game_id = ? AND action_id = ?
     LIMIT 1
  `).get(scope.gameId, scope.actionId) as SignedActRow | undefined;
  if (!row || row.archived_at !== null) return { ok: false, code: 'signed_act_not_found' };
  if (row.status !== 'signed') return { ok: false, code: 'act_not_signed' };
  if (row.seat !== TESORO_RETIREMENT_SEAT) return { ok: false, code: 'act_not_treasury' };
  if (row.intent_key !== TESORO_RETIREMENT_INTENT_NORMALIZED) {
    return { ok: false, code: 'act_not_retirement' };
  }
  if (row.branch_id !== scope.branchId) return { ok: false, code: 'act_branch_mismatch' };
  return { ok: true, act: row };
}

function readSignedAct(scope: NormalizedScope): SignedActRow {
  const result = readSignedActResult(scope);
  if (!result.ok) return fail(result.code);
  return result.act;
}

/**
 * La firma **originale** di un atto adottato da uno snapshot verificato.
 *
 * Il ripristino di un ramo archivia il journal del ramo lasciato (e un ramo
 * nuovo non ne possiede uno): la ricevuta adottata è l'unica prova ammessa per
 * riconoscerlo. La lettura è quindi volutamente più larga del percorso vivo —
 * ammette `archived_at` e un ramo diverso — ma resta stretta su tutto ciò che
 * identifica l'atto: sedia, intento e `changed_date` devono ancora combaciare
 * con la riga dell'effetto. Senza `adopted_from_snapshot = 1` questo percorso
 * non viene mai interrogato (fail-closed, come in C1).
 */
function readAdoptedSignedActResult(scope: NormalizedScope): SignedActResult {
  const row = db.prepare(`
    SELECT id, branch_id, seat, intent_key, content_json, status, action_id,
           changed_date, archived_at
      FROM council_proposals
     WHERE game_id = ? AND action_id = ?
     LIMIT 1
  `).get(scope.gameId, scope.actionId) as SignedActRow | undefined;
  if (!row) return { ok: false, code: 'signed_act_not_found' };
  if (row.status !== 'signed') return { ok: false, code: 'act_not_signed' };
  if (row.seat !== TESORO_RETIREMENT_SEAT) return { ok: false, code: 'act_not_treasury' };
  if (row.intent_key !== TESORO_RETIREMENT_INTENT_NORMALIZED) {
    return { ok: false, code: 'act_not_retirement' };
  }
  return { ok: true, act: row };
}

/** Il testo canonico conservato nel journal, o `null` se illeggibile. */
function canonicalJournalText(act: SignedActRow): string | null {
  try {
    const content = JSON.parse(act.content_json) as { action?: unknown } | null;
    return content && typeof content.action === 'string' ? content.action : null;
  } catch {
    return null;
  }
}

interface QueueRow {
  text: string;
  status: string;
}

function readQueue(gameId: string, actionId: string): QueueRow | undefined {
  return db.prepare(
    'SELECT text, status FROM pending_actions WHERE game_id = ? AND id = ?',
  ).get(gameId, actionId) as QueueRow | undefined;
}

function receiptFrom(
  result: TreasuryDebtRetirementNumbers & { retired: TreasuryDebtRetirementRetiredTranche[] },
  actionId: string,
  polityId: string,
  signedDate: string,
  appliedDate: string,
): TreasuryActReceipt {
  return {
    actionId,
    polityId,
    signedDate,
    appliedDate,
    amountMld: result.amountMld,
    cashBeforeMld: result.cashBeforeMld,
    cashAfterMld: result.cashAfterMld,
    grossDebtBeforeMld: result.grossDebtBeforeMld,
    grossDebtAfterMld: result.grossDebtAfterMld,
    netDebtBeforeMld: result.netDebtBeforeMld,
    netDebtAfterMld: result.netDebtAfterMld,
    annualInterestBeforeMld: result.annualInterestBeforeMld,
    annualInterestAfterMld: result.annualInterestAfterMld,
    annualSavingMld: result.annualSavingMld,
    retired: result.retired.map(tranche => ({ ...tranche })),
  };
}

/**
 * Registra il preventivo firmato **senza spendere**. Va chiamata nella
 * transazione della firma (o da sola: la transazione è già sua): un rifiuto
 * lancia un codice stabile e non lascia righe.
 *
 * Un replay identico non tocca nulla e non rilegge la coda: dopo il commit
 * l'ordine può già essere stato consumato, ma la firma registrata resta.
 */
export function registerTreasuryAct(input: RegisterTreasuryActInput): RegisteredTreasuryAct {
  const scope = normalizeScope(input);
  const cents = toAmountCents(input.amountMld);
  const hardCapCents = Math.round(TREASURY_RETIREMENT_HARD_CAP_MLD * CENT_SCALE);
  if (cents === null || cents < TREASURY_RETIREMENT_MIN_MLD * CENT_SCALE || cents > hardCapCents) {
    return fail('invalid_amount');
  }

  return withCanonicalTransaction(() => {
    const existing = readEffect(scope.gameId, scope.actionId);
    if (existing) {
      if (
        existing.branch_id !== scope.branchId
        || existing.polity_id !== scope.polityId
        || Number(existing.amount_cents) !== cents
      ) {
        return fail('effect_conflict');
      }
      return {
        actionId: existing.action_id,
        gameId: existing.game_id,
        branchId: scope.publicBranchId,
        polityId: existing.polity_id,
        amountMld: Number(existing.amount_cents) / CENT_SCALE,
        signedDate: existing.signed_date,
        status: existing.status as TreasuryActStatus,
        replayed: true,
      };
    }

    const act = readSignedAct(scope);
    const signedDate = validGameDate(act.changed_date);
    if (!signedDate) return fail('corrupt_record');

    let actionText: string;
    try {
      const content = JSON.parse(act.content_json) as { action?: unknown };
      if (typeof content.action !== 'string') return fail('corrupt_record');
      actionText = content.action;
    } catch {
      return fail('corrupt_record');
    }
    // Il testo conservato deve essere quello canonico dell'importo firmato:
    // una proposta modificata non è più questo atto.
    if (actionText !== formatTreasuryRetirementActionText(cents / CENT_SCALE)) {
      return fail('act_text_mismatch');
    }

    const queued = db.prepare(
      'SELECT text FROM pending_actions WHERE game_id = ? AND id = ?',
    ).get(scope.gameId, scope.actionId) as { text: string } | undefined;
    if (!queued) return fail('queue_missing');
    // Testo esatto, non una somiglianza: un ordine riscritto non è la firma.
    if (queued.text !== actionText) return fail('queue_text_mismatch');

    const stockRecord = resourceRepository.get(scope.gameId, scope.polityId);
    if (!stockRecord) return fail('stock_missing');
    // Preventivo **reale di adesso**: il client non può né gonfiare né
    // congelare un importo che la cassa o il capitale non coprono più.
    const quote = quoteTreasuryDebtRetirement(stockRecord.stock);
    if (!quote) return fail('quote_unavailable');
    if (cents > Math.round(quote.amountMld * CENT_SCALE)) return fail('amount_above_quote');

    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO council_treasury_effects (
        game_id, action_id, branch_id, polity_id, intent_key, amount_cents,
        signed_date, status, applied_date, receipt_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, ?)
    `).run(
      scope.gameId, scope.actionId, scope.branchId, scope.polityId,
      TESORO_RETIREMENT_INTENT_NORMALIZED, cents, signedDate, now, now,
    );

    return {
      actionId: scope.actionId,
      gameId: scope.gameId,
      branchId: scope.publicBranchId,
      polityId: scope.polityId,
      amountMld: cents / CENT_SCALE,
      signedDate,
      status: 'pending',
      replayed: false,
    };
  });
}

/**
 * Chiude l'atto alla prima data utile. L'importo è quello firmato, mai
 * ridimensionato: se la cassa o il capitale reali non lo coprono, il rifiuto
 * non muove nulla e non scrive una ricevuta. Input, firma e coda sono
 * rivalidati **prima** di ogni scrittura e tornano un codice dichiarato;
 * `resourceRepository.upsert` e il CAS della ricevuta vivono nella stessa
 * transazione, e un'eccezione SQL/CAS dopo l'upsert annulla entrambi lasciando
 * l'effetto `pending`.
 *
 * Il replay di una ricevuta terminale non rilegge la firma né la coda: dopo il
 * completamento del turno l'ordine può essere stato ripulito, ma la prova
 * conservata resta valida.
 */
export function settleTreasuryAct(input: SettleTreasuryActInput): SettleTreasuryActResult {
  const normalized = normalizeScopeResult(input);
  if (!normalized.ok) return { ok: false, code: 'invalid_input' };
  const scope = normalized.scope;
  const endDate = validGameDate(input.endDate);
  if (!endDate) return { ok: false, code: 'invalid_input' };
  if (typeof input.turn !== 'number' || !Number.isInteger(input.turn) || input.turn < 0) {
    return { ok: false, code: 'invalid_input' };
  }
  const turn = input.turn;

  return withCanonicalTransaction((): SettleTreasuryActResult => {
    const effect = readEffect(scope.gameId, scope.actionId);
    if (!effect) return { ok: false, code: 'effect_not_found' };
    if (effect.branch_id !== scope.branchId || effect.polity_id !== scope.polityId) {
      return { ok: false, code: 'effect_scope_mismatch' };
    }
    if (effect.status === 'skipped') return { ok: false, code: 'already_skipped' };
    if (effect.status === 'applied') {
      // Replay della **stessa** chiusura: nessuna seconda spesa. Una data
      // diversa sarebbe un secondo effetto, e non è ammessa.
      if (effect.applied_date !== endDate) return { ok: false, code: 'already_applied' };
      let parsed: unknown;
      try {
        parsed = JSON.parse(effect.receipt_json ?? '');
      } catch {
        return { ok: false, code: 'corrupt_record' };
      }
      // `null`, un numero, una stringa o un array non sono una ricevuta: senza
      // questo controllo un `receipt_json = 'null'` farebbe esplodere il replay.
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, code: 'corrupt_record' };
      }
      // La prova conservata deve descrivere **questa** riga e i suoi numeri
      // devono raccontare lo stesso rimborso: la stessa lettura strict dello
      // snapshot legacy, così una ricevuta sostituita non torna «applicata».
      const read = readTreasuryActReceipt(parsed, {
        actionId: effect.action_id,
        polityId: effect.polity_id,
        amountCents: Number(effect.amount_cents),
        signedDate: effect.signed_date,
        appliedDate: effect.applied_date,
      });
      if (!read.ok) return { ok: false, code: 'corrupt_record' };
      const stored = resourceRepository.get(scope.gameId, scope.polityId);
      if (!stored) return { ok: false, code: 'stock_missing' };
      return { ok: true, replayed: true, stock: stored.stock, receipt: read.receipt };
    }
    if (effect.status !== 'pending') return { ok: false, code: 'corrupt_record' };

    // La firma deve essere ancora quella registrata: nessun atto archiviato,
    // riscritto o di un altro ramo viene eseguito alla chiusura. Una firma
    // mancante/archiviata/data cambiata è un rifiuto, non un'eccezione.
    const signature = readSignedActResult(scope);
    // Solo una riga adottata da uno snapshot verificato può riconoscere un
    // journal archiviato (o rimasto su un ramo lasciato): ogni altra firma
    // archiviata resta un rifiuto dichiarato, mai un pagamento.
    const witness = signature.ok
      ? signature
      : (Number(effect.adopted_from_snapshot) === 1
        ? readAdoptedSignedActResult(scope)
        : { ok: false as const, code: 'signed_act_not_found' as const });
    if (!witness.ok) return { ok: false, code: 'signed_act_not_found' };
    const act = witness.act;
    if (act.changed_date !== effect.signed_date) return { ok: false, code: 'signed_act_not_found' };
    if (endDate <= effect.signed_date) return { ok: false, code: 'date_not_after_signed' };

    // L'importo conservato deve essere ancora un centesimo valido; altrimenti
    // la riga è corrotta e nessun testo canonico può descriverla.
    const signedCents = Number(effect.amount_cents);
    const hardCapCents = Math.round(TREASURY_RETIREMENT_HARD_CAP_MLD * CENT_SCALE);
    if (
      !Number.isSafeInteger(signedCents)
      || signedCents < TREASURY_RETIREMENT_MIN_MLD * CENT_SCALE
      || signedCents > hardCapCents
    ) {
      return { ok: false, code: 'corrupt_record' };
    }
    const amountMld = signedCents / CENT_SCALE;
    let actionText: string;
    try {
      actionText = formatTreasuryRetirementActionText(amountMld);
    } catch {
      return { ok: false, code: 'corrupt_record' };
    }

    // Il journal deve conservare **esattamente** il testo canonico della firma:
    // una proposta modificata dopo la registrazione non è più questo atto.
    if (canonicalJournalText(act) !== actionText) {
      return { ok: false, code: 'act_text_mismatch' };
    }

    // L'ordine deve essere la riga reale ancora in coda. Ritirata (riga
    // assente) o già consumata (`completed`) non sono una coda corrente; un
    // testo riscritto non è la firma. C2 chiude prima della pulizia, quando la
    // riga è `pending` o `processing`.
    const queued = readQueue(scope.gameId, scope.actionId);
    if (!queued) return { ok: false, code: 'queue_missing' };
    if (queued.status !== 'pending' && queued.status !== 'processing') {
      return { ok: false, code: 'queue_not_current' };
    }
    if (queued.text !== actionText) return { ok: false, code: 'queue_text_mismatch' };

    const stockRecord = resourceRepository.get(scope.gameId, scope.polityId);
    if (!stockRecord) return { ok: false, code: 'stock_missing' };
    const applied = applyTreasuryDebtRetirement(stockRecord.stock, amountMld);
    if (!applied.ok) {
      // Rifiuto economico: nessuno stock, nessuna ricevuta. Questo primitivo
      // non decide la terminalità e lascia la riga `pending` (il test C1 lo
      // richiede). La chiusura canonica (`closeTreasuryActs`) marca l'atto
      // `skipped` di proposito: senza una nuova firma/riautorizzazione del
      // giocatore non deve essere ritentato a ogni avanzamento.
      return { ok: false, code: 'settlement_rejected', reason: applied.error };
    }

    const receipt = receiptFrom(
      applied, effect.action_id, effect.polity_id, effect.signed_date, endDate,
    );
    resourceRepository.upsert(
      scope.gameId, scope.polityId, applied.stock, turn, endDate,
    );
    // CAS: se la riga non è più `pending` (o è cambiata sotto), l'eccezione
    // annulla anche l'upsert appena scritto. Mai cassa senza ricevuta.
    // Questo è l'unico rifiuto che **deve** lanciare: siamo già dopo lo stock.
    const claimed = db.prepare(`
      UPDATE council_treasury_effects
         SET status = 'applied', applied_date = ?, receipt_json = ?, updated_at = ?
       WHERE game_id = ? AND action_id = ? AND branch_id = ? AND polity_id = ?
         AND status = 'pending' AND amount_cents = ? AND signed_date = ?
    `).run(
      endDate, JSON.stringify(receipt), new Date().toISOString(),
      scope.gameId, scope.actionId, scope.branchId, scope.polityId,
      signedCents, effect.signed_date,
    );
    if (Number(claimed.changes) !== 1) return fail('effect_conflict');

    return { ok: true, replayed: false, stock: applied.stock, receipt };
  });
}

export const councilTreasuryActRepository = {
  register: registerTreasuryAct,
  settle: settleTreasuryAct,
};

// ── C2b: esecuzione canonica alla chiusura ─────────────────────────────────

/**
 * Un atto firmato **ancora da eseguire**, nella forma minima del lotto di
 * chiusura: l'importo è quello firmato e la data è quella del journal. Il
 * chiamante non può né ricavarlo dal testo né dal client.
 */
export interface PendingTreasuryAct {
  readonly actionId: string;
  readonly amountMld: number;
  readonly signedDate: string;
}

/** Normalizzazione dello scope **senza** un'azione (lotto di chiusura). */
function normalizeBatchScope(
  raw: unknown,
): { gameId: string; publicBranchId: string | null; polityId: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const input = raw as Record<string, unknown>;
  const gameId = bounded(input.gameId);
  if (!gameId) return null;
  const rawBranch = input.branchId;
  let branch: string | null = null;
  if (rawBranch !== undefined && rawBranch !== null) {
    branch = bounded(rawBranch);
    if (!branch) return null;
  }
  const polityId = bounded(input.polityId);
  if (!polityId) return null;
  return { gameId, publicBranchId: branch, polityId };
}

/**
 * Gli atti **ancora pendenti** della partita, del ramo e della polity indicati.
 * Sola lettura: nessuna scrittura, nessuna semina. Il ramo è la chiave del
 * futuro: un atto firmato su un altro ramo non appartiene a questa chiusura.
 */
export function listPendingTreasuryActs(input: TreasuryActScope): readonly PendingTreasuryAct[] {
  const scope = normalizeBatchScope(input);
  if (!scope) return [];
  const rows = db.prepare(`
    SELECT action_id, amount_cents, signed_date
      FROM council_treasury_effects
     WHERE game_id = ? AND branch_id = ? AND polity_id = ? AND status = 'pending'
     ORDER BY action_id ASC
  `).all(scope.gameId, scope.publicBranchId ?? '', scope.polityId) as Array<{
    action_id: string;
    amount_cents: number;
    signed_date: string;
  }>;
  return rows.map(row => ({
    actionId: row.action_id,
    amountMld: Number(row.amount_cents) / CENT_SCALE,
    signedDate: row.signed_date,
  }));
}

/**
 * L'atto tipizzato nella forma che il Registro e la scheda possono leggere:
 * solo importo, date e ricevuta **persistiti**. Non c'è alcun ricalcolo del
 * motore né una stima dalla coda.
 */
export interface TreasuryActRecord {
  readonly actionId: string;
  readonly gameId: string;
  readonly branchId: string | null;
  readonly polityId: string;
  readonly amountMld: number;
  readonly signedDate: string;
  readonly status: TreasuryActStatus;
  readonly appliedDate: string | null;
  /** `null` finché non è `applied` o se la prova conservata non è leggibile. */
  readonly receipt: TreasuryActReceipt | null;
}

/**
 * Legge una ricevuta conservata per mostrarla, senza inventare nulla. La
 * lettura è la stessa strict della prova (snapshot legacy e replay): una
 * ricevuta che non descrive la propria riga o i cui numeri non tornano vale
 * `null`. Lo stato dell'atto resta quello persistito, i numeri no.
 */
function readReceiptForDisplay(row: EffectRow, amountCents: number): TreasuryActReceipt | null {
  if (!row.receipt_json || row.applied_date === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.receipt_json);
  } catch {
    return null;
  }
  const read = readTreasuryActReceipt(parsed, {
    actionId: row.action_id,
    polityId: row.polity_id,
    amountCents,
    signedDate: row.signed_date,
    appliedDate: row.applied_date,
  });
  return read.ok ? read.receipt : null;
}

/** Riga d'effetto nella forma pubblica, oppure `null` se la riga è illeggibile. */
function effectToRecord(row: EffectRow): TreasuryActRecord | null {
  const cents = Number(row.amount_cents);
  if (!Number.isSafeInteger(cents) || cents <= 0) return null;
  const amountMld = cents / CENT_SCALE;
  const signedDate = validGameDate(row.signed_date);
  if (!signedDate) return null;
  const status = row.status as TreasuryActStatus;
  if (status !== 'pending' && status !== 'applied' && status !== 'skipped') return null;
  const appliedDate = row.applied_date === null ? null : validGameDate(row.applied_date);
  if (row.applied_date !== null && appliedDate === null) return null;
  return {
    actionId: row.action_id,
    gameId: row.game_id,
    branchId: row.branch_id === '' ? null : row.branch_id,
    polityId: row.polity_id,
    amountMld,
    signedDate,
    status,
    appliedDate,
    receipt: status === 'applied' ? readReceiptForDisplay(row, cents) : null,
  };
}

/**
 * Tutti gli atti tipizzati **dello scope** (partita, ramo, polity), in ordine
 * cronologico stabile. Include `pending`, `applied` e `skipped`: la ricevuta di
 * un ramo adottato da uno snapshot resta così leggibile senza dedurre nulla
 * dalla coda.
 *
 * L'ordine è la data in cui l'atto è stato **conosciuto** (chiusura, altrimenti
 * firma), con l'`actionId` solo come ultimo criterio di stabilità: gli ID sono
 * casuali e non raccontano la storia. In questo punto di lettura non si applica
 * un taglio: un limite per riga scarterebbe prima o poi un atto ancora `pending`
 * (che il Registro deve mostrare) o la prova citata da una proposta attiva.
 */
export function listTreasuryActs(input: TreasuryActScope): readonly TreasuryActRecord[] {
  const scope = normalizeBatchScope(input);
  if (!scope) return [];
  const rows = db.prepare(`
    SELECT game_id, action_id, branch_id, polity_id, intent_key, amount_cents,
           signed_date, status, applied_date, receipt_json, adopted_from_snapshot
      FROM council_treasury_effects
     WHERE game_id = ? AND branch_id = ? AND polity_id = ?
     ORDER BY COALESCE(applied_date, signed_date) ASC, signed_date ASC, action_id ASC
  `).all(scope.gameId, scope.publicBranchId ?? '', scope.polityId) as EffectRow[];
  return rows.flatMap(row => {
    const record = effectToRecord(row);
    return record ? [record] : [];
  });
}

/** Un atto per la chiave stabile partita+azione, solo nello scope richiesto. */
export function readTreasuryAct(
  input: TreasuryActScope & { readonly actionId: string },
): TreasuryActRecord | null {
  const normalized = normalizeScopeResult(input);
  if (!normalized.ok) return null;
  const scope = normalized.scope;
  const row = readEffect(scope.gameId, scope.actionId);
  if (!row) return null;
  if (row.branch_id !== scope.branchId || row.polity_id !== scope.polityId) return null;
  return effectToRecord(row);
}

/**
 * Separa il lotto fra atti **eseguibili adesso** e atti da **rimandare**.
 *
 * Regola unica (nessun caso speciale nei due percorsi di chiusura): un atto si
 * esegue solo se la data di chiusura è **strettamente successiva** alla data di
 * gioco della firma. Una firma di oggi non si liquida a zero giorni: l'atto
 * resta pendente e il suo ordine resta in coda per il primo avanzamento che
 * trascorre tempo. Una data non canonica non chiude nulla.
 */
export function partitionTreasuryActs(
  pending: readonly PendingTreasuryAct[],
  actionIds: readonly string[],
  endDate: string,
): { closableActionIds: string[]; retainedActionIds: string[] } {
  const scope = new Set(actionIds.filter(id => typeof id === 'string' && id.length > 0));
  const canonicalEnd = validGameDate(endDate);
  const closableActionIds: string[] = [];
  const retainedActionIds: string[] = [];
  for (const act of pending) {
    if (!scope.has(act.actionId)) continue;
    if (canonicalEnd && act.signedDate < canonicalEnd) closableActionIds.push(act.actionId);
    else retainedActionIds.push(act.actionId);
  }
  return { closableActionIds, retainedActionIds };
}

/**
 * La prova server-side che un `actionId` appartiene a un **atto tipizzato** del
 * Tesoro in questo scope, qualunque sia lo stato dell'effetto.
 *
 * Serve all'esclusione dal preventivo generico e alle derivazioni d'esito del
 * modello: un atto `skipped` (rifiuto economico o prova non più eseguibile) o
 * `applied` (ricevuta già spesa) resta un atto tipizzato, non torna mai a essere
 * una spesa a testo libero. Una prosa che somiglia al comando, senza riga
 * d'effetto, non è tipizzata e continua a pagare la stima generica.
 */
export function hasTreasuryActEffect(
  input: TreasuryActScope & { readonly actionId: string },
): boolean {
  const normalized = normalizeScopeResult(input);
  if (!normalized.ok) return false;
  const scope = normalized.scope;
  const effect = readEffect(scope.gameId, scope.actionId);
  if (!effect) return false;
  return effect.branch_id === scope.branchId && effect.polity_id === scope.polityId;
}

/**
 * La prova server-side che un ordine in coda è **l'atto tipizzato** del Tesoro
 * e non prosa che gli somiglia. Serve all'unica esenzione dal preventivo
 * generico: un `actionId` della partita, una riga d'effetto dello stesso ramo e
 * polity, l'importo al centesimo, il testo canonico **in coda** e la firma
 * reale nel journal (o la firma adottata da uno snapshot verificato).
 *
 * Un testo formattato senza questa prova non esenta nulla: resta un ordine
 * ordinario e paga la stima generica, com'era prima di C2b.
 */
export function hasTreasuryActWitness(
  input: TreasuryActScope & { readonly actionId: string; readonly text: string },
): boolean {
  const normalized = normalizeScopeResult(input);
  if (!normalized.ok) return false;
  const scope = normalized.scope;
  const amountMld = parseTreasuryRetirementActionText(input.text);
  if (amountMld === null) return false;
  const effect = readEffect(scope.gameId, scope.actionId);
  if (!effect) return false;
  if (effect.branch_id !== scope.branchId || effect.polity_id !== scope.polityId) return false;
  // `applied` è la stessa prova appena spesa in questa chiusura e `skipped` è
  // la prova di un atto che la chiusura ha già rifiutato: in nessuno dei due
  // casi la stima generica può tornare a gravare sull'ordine tipizzato.
  if (effect.status !== 'pending' && effect.status !== 'applied' && effect.status !== 'skipped') return false;
  const signedCents = Number(effect.amount_cents);
  if (!Number.isSafeInteger(signedCents)) return false;
  if (signedCents !== Math.round(amountMld * CENT_SCALE)) return false;
  const queued = readQueue(scope.gameId, scope.actionId);
  if (queued) {
    if (queued.text !== input.text) return false;
    if (queued.status !== 'pending' && queued.status !== 'processing') return false;
  }
  const signature = readSignedActResult(scope);
  const witness = signature.ok
    ? signature
    : (Number(effect.adopted_from_snapshot) === 1
      ? readAdoptedSignedActResult(scope)
      : { ok: false as const, code: 'signed_act_not_found' as const });
  if (!witness.ok) return false;
  if (witness.act.changed_date !== effect.signed_date) return false;
  return canonicalJournalText(witness.act) === input.text;
}

/**
 * Marca **terminale** un atto che la chiusura non può eseguire: nessuna cassa
 * mossa, nessuna ricevuta, nessuna ripetizione al turno successivo. CAS su
 * `pending`: un atto già applicato o già saltato non viene riscritto.
 */
export function skipTreasuryAct(input: TreasuryActScope & { readonly actionId: string }): boolean {
  const normalized = normalizeScopeResult(input);
  if (!normalized.ok) return false;
  const scope = normalized.scope;
  return withCanonicalTransaction(() => {
    const result = db.prepare(`
      UPDATE council_treasury_effects
         SET status = 'skipped', applied_date = NULL, receipt_json = NULL, updated_at = ?
       WHERE game_id = ? AND action_id = ? AND branch_id = ? AND polity_id = ?
         AND status = 'pending'
    `).run(
      new Date().toISOString(),
      scope.gameId, scope.actionId, scope.branchId, scope.polityId,
    );
    return Number(result.changes) === 1;
  });
}

/** Un atto eseguito in questa chiusura: ricevuta persistita e scorta risultante. */
export interface ClosedTreasuryAct {
  readonly actionId: string;
  readonly amountMld: number;
  readonly receipt: TreasuryActReceipt;
  /** Scorta già scritta in transazione: il chiamante può adottarla in RAM. */
  readonly stock: ResourceStock;
  /** `true` = replay della stessa chiusura (nessuna seconda spesa). */
  readonly replayed: boolean;
}

/** Un atto che la chiusura non esegue e che diventa terminale (`skipped`). */
export interface RejectedTreasuryAct {
  readonly actionId: string;
  readonly amountMld: number;
  readonly code: TreasuryActSettlementErrorCode;
  readonly reason?: TreasuryDebtRetirementErrorCode;
}

export interface CloseTreasuryActsInput {
  readonly gameId: string;
  readonly branchId: string | null;
  readonly polityId: string;
  readonly actionIds: readonly string[];
  /** Data di gioco realmente raggiunta dalla chiusura (autorevole). */
  readonly endDate: string;
  readonly turn: number;
}

/**
 * Esito tipizzato del lotto di chiusura. `closed` porta le ricevute, `retained`
 * gli atti rimandati (firma non ancora trascorsa) e `rejected` quelli resi
 * terminali: il chiamante traduce solo questi fatti in cronaca, senza inventare.
 */
export interface TreasuryActCloseOutcome {
  readonly closed: readonly ClosedTreasuryAct[];
  readonly retained: readonly PendingTreasuryAct[];
  readonly rejected: readonly RejectedTreasuryAct[];
}

/**
 * Esegue gli atti tipizzati del lotto **dentro** la transazione della chiusura.
 *
 * Va chiamata prima della pulizia della coda (l'ordine reale deve essere ancora
 * `pending`/`processing`) e prima dello snapshot durevole: cassa, ricevuta e
 * stato dell'atto entrano nello stesso commit del resto del turno. Nessuna
 * cache viene scritta qui: l'adozione in RAM è del chiamante, dopo il commit (o
 * l'invalidazione, dopo un errore).
 *
 * Codici: un atto senza giorno trascorso resta pendente (`retained`); un atto
 * che il server non può più eseguire diventa `skipped` terminale (`rejected`),
 * così non viene ritentato e non resta orfano con l'ordine già consumato.
 */
export function closeTreasuryActs(input: CloseTreasuryActsInput): TreasuryActCloseOutcome {
  const empty: TreasuryActCloseOutcome = { closed: [], retained: [], rejected: [] };
  const scope = normalizeBatchScope(input);
  const endDate = validGameDate((input as { endDate?: unknown } | null)?.endDate);
  if (!scope || !endDate) return empty;
  const rawTurn = (input as { turn?: unknown }).turn;
  if (typeof rawTurn !== 'number' || !Number.isInteger(rawTurn) || rawTurn < 0) return empty;
  const turn = rawTurn;

  const pending = listPendingTreasuryActs(input);
  const { retainedActionIds } = partitionTreasuryActs(pending, input.actionIds, endDate);
  const retained = new Set(retainedActionIds);

  const outcome: { closed: ClosedTreasuryAct[]; retained: PendingTreasuryAct[]; rejected: RejectedTreasuryAct[] } = {
    closed: [], retained: [], rejected: [],
  };
  for (const act of pending) {
    if (!input.actionIds.includes(act.actionId)) continue;
    if (retained.has(act.actionId)) {
      outcome.retained.push(act);
      continue;
    }
    const result = settleTreasuryAct({
      gameId: scope.gameId,
      branchId: scope.publicBranchId,
      polityId: scope.polityId,
      actionId: act.actionId,
      endDate,
      turn,
    });
    if (result.ok) {
      outcome.closed.push({
        actionId: act.actionId,
        amountMld: act.amountMld,
        receipt: result.receipt,
        stock: result.stock,
        replayed: result.replayed,
      });
      continue;
    }
    // Già terminale (o riga sparita fra le due letture): nessuna ripetizione.
    if (result.code === 'already_skipped' || result.code === 'effect_not_found') continue;
    // Zero giorni: non è un rifiuto, è un rinvio al primo avanzamento utile.
    if (result.code === 'date_not_after_signed') {
      outcome.retained.push(act);
      continue;
    }
    skipTreasuryAct({
      gameId: scope.gameId,
      branchId: scope.publicBranchId,
      polityId: scope.polityId,
      actionId: act.actionId,
    });
    outcome.rejected.push({
      actionId: act.actionId,
      amountMld: act.amountMld,
      code: result.code,
      reason: result.reason,
    });
  }
  return outcome;
}

// ── C2b: cronaca tipizzata e fattuale (nessuna prosa del modello) ───────────

/** Importo in mld con la virgola e le migliaia italiane, al centesimo. */
function formatMldForNote(value: number): string {
  const [whole, fraction] = Number(value).toFixed(2).split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${fraction}`;
}

/** Cedola in forma italiana (virgola decimale), senza zeri inutili. */
function formatRatePct(value: number): string {
  return String(Number(value)).replace('.', ',');
}

/** La riga di cronaca di un atto eseguito: solo i numeri della ricevuta. */
export function describeExecutedTreasuryAct(receipt: TreasuryActReceipt): string {
  const tranches = receipt.retired
    .map(tranche => `${tranche.label} (${formatMldForNote(tranche.principalRetiredMld)} mld al ${formatRatePct(tranche.annualRatePct)}%)`)
    .join(', ');
  return `Il Tesoro esegue il rimborso di ${formatMldForNote(receipt.amountMld)} miliardi al valore nominale: `
    + `la cassa scende da ${formatMldForNote(receipt.cashBeforeMld)} a ${formatMldForNote(receipt.cashAfterMld)} miliardi, `
    + `il debito lordo da ${formatMldForNote(receipt.grossDebtBeforeMld)} a ${formatMldForNote(receipt.grossDebtAfterMld)}, `
    + `il risparmio annuo sugli interessi è ${formatMldForNote(receipt.annualSavingMld)} miliardi. `
    + `Titoli estinti: ${tranches || 'nessuno'} (atto applicato il ${receipt.appliedDate}, firmato il ${receipt.signedDate}).`;
}

/**
 * La riga di cronaca di un atto **non** eseguito: il motivo è un codice stabile
 * del motore o della verifica, mai un'interpretazione del testo dell'ordine.
 */
export function describeRejectedTreasuryAct(input: {
  readonly amountMld: number;
  readonly code: TreasuryActSettlementErrorCode;
  readonly reason?: TreasuryDebtRetirementErrorCode;
}): string {
  const why = input.code === 'settlement_rejected'
    ? (input.reason === 'cash_insufficient'
      ? 'la cassa disponibile non copre più l\'importo firmato'
      : input.reason === 'principal_insufficient'
        ? 'i titoli eleggibili non coprono più l\'importo firmato'
        : 'il motore non riconosce più i numeri della firma')
    : `la prova della firma non è più eseguibile (${input.code})`;
  return `Il Tesoro non esegue il rimborso di ${formatMldForNote(input.amountMld)} miliardi: ${why}. `
    + 'Nessuna cassa mossa e nessun titolo estinto; l\'atto è chiuso senza ripetizione.';
}

/** La riga di cronaca di un atto rimandato: la firma non ha ancora un giorno. */
export function describeRetainedTreasuryAct(act: PendingTreasuryAct): string {
  return `Il Tesoro non esegue ancora il rimborso di ${formatMldForNote(act.amountMld)} miliardi: `
    + `la firma è del ${act.signedDate} e nessun giorno di gioco è trascorso. `
    + 'L\'atto resta in coda per la prima chiusura utile.';
}

/**
 * L'esito canonico di un atto chiuso o rifiutato, nella forma minima che i due
 * percorsi di chiusura traducono in `ActionOutcome`. Solo fatti della ricevuta o
 * del codice stabile: nessuna prosa del modello può fabbricare un pagamento o
 * smentire un rifiuto.
 */
export interface TreasuryActOutcomeFact {
  readonly actionId: string;
  readonly status: 'accepted' | 'rejected';
  readonly summary: string;
}

/**
 * Gli esiti canonici del lotto chiuso: `accepted` per ogni ricevuta reale,
 * `rejected` per ogni atto reso terminale senza pagamento. Gli atti rimandati
 * (`retained`) non hanno un esito e non compaiono qui.
 */
export function canonicalTreasuryActOutcomes(
  outcome: TreasuryActCloseOutcome,
): Map<string, TreasuryActOutcomeFact> {
  const facts = new Map<string, TreasuryActOutcomeFact>();
  for (const act of outcome.closed) {
    facts.set(act.actionId, {
      actionId: act.actionId,
      status: 'accepted',
      summary: describeExecutedTreasuryAct(act.receipt),
    });
  }
  for (const act of outcome.rejected) {
    facts.set(act.actionId, {
      actionId: act.actionId,
      status: 'rejected',
      summary: describeRejectedTreasuryAct(act),
    });
  }
  return facts;
}

export default councilTreasuryActRepository;
