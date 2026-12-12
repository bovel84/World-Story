/**
 * P1 Task C2a — Snapshot non-strict di cassa e atti del Tesoro.
 * ============================================================
 *
 * Una partita **non-strict** tiene la cassa e il debito del giocatore in
 * `game_resource_stocks` e la ricevuta tipizzata dell'atto in
 * `council_treasury_effects`. Lo snapshot economico (`open_pax_economy`) non
 * copre né l'una né l'altra: senza questo codec un restore lasciava la cassa
 * del futuro accanto a un atto del checkpoint.
 *
 * Regole del contratto (V1, opzionale nel `SaveData`):
 *
 *  - **cattura** = sola lettura, dal repository. La scorta è quella **già
 *    persistita**, mai una semina o una riparazione (`peekResourceStock` può
 *    scrivere: qui non si usa). Se la riga non esiste, lo snapshot non contiene
 *    `stock` e non inventa zero.
 *  - **la cattura è un sottoinsieme di ciò che il ripristino accetta**. Ogni
 *    riga viene validata con le stesse funzioni del preflight e un atto
 *    `pending` vale solo con l'ordine **dello snapshot stesso** (la coda che
 *    il ripristino vedrà, non quella viva). Una riga che il preflight
 *    rifiuterebbe (pendente senza ordine, ricevuta malformata, scorta fuori
 *    dalla precisione del motore) resta fuori dal campo: mai serializzata
 *    come prova. Se dopo la pulizia un atto vivo resterebbe senza la scorta
 *    persistita, o la scorta stessa non è validabile, l'intero campo opzionale
 *    resta assente e il ripristino prende il percorso legacy.
 *  - **prima del pagamento** l'effetto è `pending` con l'ordine reale in coda;
 *    **dopo** è `applied` con la ricevuta della chiusura. Entrambi sono copiati
 *    intatti, con i soli campi che il dominio già conosce.
 *  - **ripristino** in una sola transazione canonica: cassa e righe degli
 *    effetti del ramo di destinazione vengono sostituite dal checkpoint. Le
 *    righe di un ramo lasciato (il futuro abbandonato) non restano vive: i
 *    pendenti sono resi `skipped` dal chiamante e le collisioni di chiave
 *    partita+azione vengono liberate.
 *  - **provenienza**: le righe ripristinate hanno `adopted_from_snapshot = 1`.
 *    È l'unica prova che il repository degli atti accetta per riconoscere il
 *    journal archiviato del ramo lasciato; senza, una firma archiviata resta il
 *    rifiuto `signed_act_not_found` di C1.
 *  - **legacy/assenza**: nessun campo = nessuna scrittura di cassa o ricevute.
 *    Nessun effetto tipizzato viene creato da un vecchio ordine in coda: un
 *    ordine tipizzato senza prova viene scartato dal ripristino.
 *
 * Le partite **strict** non usano questa fonte: il chiamante non cattura e non
 * ripristina questo campo.
 */
import db from '../database';
import { resourceRepository } from './resource.repository';
import type { ResourceStock } from '../core/simulation/MaterialEconomy';
import {
  formatTreasuryRetirementActionText,
  parseTreasuryRetirementActionText,
  TESORO_RETIREMENT_INTENT_NORMALIZED,
  type TreasuryActReceipt,
  type TreasuryActStatus,
} from './council-treasury-act.repository';
import {
  isEnginePrecision,
  TREASURY_RETIREMENT_HARD_CAP_MLD,
  TREASURY_RETIREMENT_MIN_MLD,
} from '../core/simulation/TreasuryDebtRetirement';
import { readTreasuryActReceipt } from '../core/simulation/TreasuryActReceipt';

export const LEGACY_TREASURY_SCHEMA = 'open_pax_legacy_treasury';
export const LEGACY_TREASURY_VERSION = 1;

const CENT_SCALE = 100;
const MIN_CENTS = Math.round(TREASURY_RETIREMENT_MIN_MLD * CENT_SCALE);
const MAX_CENTS = Math.round(TREASURY_RETIREMENT_HARD_CAP_MLD * CENT_SCALE);
const ID_MAX = 200;
const SAFE_MLD_LIMIT = 1e9;
const SAFE_RATE_PCT_LIMIT = 1000;
const GAME_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Una riga tipizzata dell'atto, con la sola prova che il dominio conosce. */
export interface LegacyTreasuryEffect {
  readonly actionId: string;
  readonly intentKey: string;
  readonly amountCents: number;
  readonly signedDate: string;
  readonly status: TreasuryActStatus;
  readonly appliedDate: string | null;
  /** Ricevuta della chiusura: presente **solo** per `applied`. */
  readonly receipt: TreasuryActReceipt | null;
}

/**
 * Fotografia V1 della cassa e degli atti del giocatore.
 *
 * `stock` assente = al checkpoint la riga non era persistita: il ripristino
 * lascia la riga corrente, senza inventare zeri. `branchId` è il ramo del
 * checkpoint (`null` = ramo legacy `''`, stessa convenzione del Consiglio).
 */
export interface LegacyTreasurySnapshot {
  readonly schema: typeof LEGACY_TREASURY_SCHEMA;
  readonly version: typeof LEGACY_TREASURY_VERSION;
  readonly gameId: string;
  readonly branchId: string | null;
  readonly polityId: string;
  readonly stock?: ResourceStock;
  readonly effects: readonly LegacyTreasuryEffect[];
}

/** Piano di ripristino già validato: snapshot + ordini tipizzati testimoniati. */
export interface LegacyTreasuryRestorePlan {
  readonly snapshot: LegacyTreasurySnapshot;
  readonly pendingActionIds: ReadonlySet<string>;
}

/** Un ordine della coda nello snapshot: la **sola** testimonianza ammessa. */
export interface LegacyTreasuryQueueAction {
  readonly id: string;
  readonly text: string;
  readonly status?: string;
}

/** Rifiuto client-safe di uno snapshot legacy non ripristinabile. */
export class LegacyTreasurySnapshotError extends Error {
  readonly code = 'legacy_treasury_snapshot_invalid';
  constructor(readonly detail: string) {
    super(`legacy_treasury_snapshot_invalid: ${detail}`);
    this.name = 'LegacyTreasurySnapshotError';
  }
}

function invalid(detail: string): never {
  throw new LegacyTreasurySnapshotError(detail);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > ID_MAX) invalid(`${field} non valido`);
  return value;
}

function canonicalDate(value: unknown, field: string): string {
  if (typeof value !== 'string' || !GAME_DATE.test(value)) invalid(`${field} non è una data`);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    invalid(`${field} non è una data`);
  }
  return value;
}

function branchKey(branchId: string | null | undefined): string {
  return branchId ?? '';
}

// ── Cattura ────────────────────────────────────────────────────────────────

interface EffectDbRow {
  action_id: string;
  intent_key: string;
  amount_cents: number;
  signed_date: string;
  status: string;
  applied_date: string | null;
  receipt_json: string | null;
}

function receiptFromJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Legge dal repository la **sola** fotografia persistita. Nessun `upsert`,
 * nessuna semina, nessuna riparazione: una cattura non cambia la partita.
 *
 * `pendingActions` è la coda **dello snapshot in costruzione** (la stessa che
 * il ripristino leggerà): un atto `pending` entra solo se quell'ordine è ancora
 * corrente e porta il testo canonico della firma. Un atto senza questa prova,
 * una ricevuta malformata o una scorta non validabile non vengono serializzati
 * come se fossero verificati: o restano fuori (singola riga) o l'intero campo
 * opzionale resta assente, così il ripristino resta quello legacy.
 *
 * Restituisce `undefined` quando il campo non è una fotografia affidabile:
 * nessuna scrittura, nessuna resurrezione, cassa e ricevute correnti intatte.
 */
export function captureLegacyTreasurySnapshot(
  gameId: string,
  branchId: string | null,
  polityId: string,
  pendingActions: readonly LegacyTreasuryQueueAction[],
): LegacyTreasurySnapshot | undefined {
  let stockRecord: ReturnType<typeof resourceRepository.get>;
  try {
    stockRecord = resourceRepository.get(gameId, polityId);
  } catch {
    // Una riga di scorta illeggibile non è un fatto verificato: nessun campo.
    return undefined;
  }
  let stock: ResourceStock | undefined;
  if (stockRecord) {
    try {
      // La precisione canonica del motore vale anche qui: si rifiuta, mai si
      // arrotonda (un capitale o un tasso che il motore non riconoscerebbe non
      // può essere la base di una ricevuta).
      stock = validateStock(stockRecord.stock);
    } catch (error) {
      if (error instanceof LegacyTreasurySnapshotError) return undefined;
      throw error;
    }
  }

  const rows = db.prepare(`
    SELECT action_id, intent_key, amount_cents, signed_date, status, applied_date, receipt_json
      FROM council_treasury_effects
     WHERE game_id = ? AND branch_id = ? AND polity_id = ?
     ORDER BY action_id ASC
  `).all(gameId, branchKey(branchId), polityId) as EffectDbRow[];

  const queue = indexQueue(pendingActions);
  const effects: LegacyTreasuryEffect[] = [];
  for (const row of rows) {
    let effect: LegacyTreasuryEffect;
    try {
      // Stessa validazione del preflight: una riga che il ripristino
      // rifiuterebbe non entra nello snapshot come se fosse provata.
      effect = validateEffect({
        actionId: row.action_id,
        intentKey: row.intent_key,
        amountCents: Number(row.amount_cents),
        signedDate: row.signed_date,
        status: row.status,
        appliedDate: row.applied_date,
        receipt: receiptFromJson(row.receipt_json),
      }, polityId);
    } catch (error) {
      if (error instanceof LegacyTreasurySnapshotError) continue;
      throw error;
    }
    // Un pendente senza l'ordine reale nello snapshot non è una prova: il
    // ripristino non potrebbe ricrearlo né lasciarlo eseguibile.
    if (effect.status === 'pending' && !pendingActWitness(effect, queue).ok) continue;
    effects.push(effect);
  }

  // Una ricevuta o un atto vivo senza la scorta persistita che lo sostiene non
  // è verificabile: l'intero campo è inaffidabile e resta fuori dal salvataggio.
  if (stock === undefined && effects.some(effect => effect.status !== 'skipped')) {
    return undefined;
  }

  try {
    // La stessa porta del ripristino: se il candidato non è esattamente ciò che
    // `loadFromSave` accetterà, il campo opzionale non viene scritto affatto.
    return planLegacyTreasuryRestore(
      {
        schema: LEGACY_TREASURY_SCHEMA,
        version: LEGACY_TREASURY_VERSION,
        gameId,
        branchId,
        polityId,
        ...(stock ? { stock } : {}),
        effects,
      },
      { gameId, polityId, pendingActions },
    )?.snapshot;
  } catch (error) {
    if (error instanceof LegacyTreasurySnapshotError) return undefined;
    throw error;
  }
}

/**
 * La riga di scorta **autoritativa** del repository, per riallineare la cache
 * dopo un commit/rollback. È una lettura pura: nessuna semina, nessun upsert.
 */
export function readPersistedPlayerStock(
  gameId: string,
  polityId: string,
): ResourceStock | null {
  return resourceRepository.get(gameId, polityId)?.stock ?? null;
}

// ── Validazione ────────────────────────────────────────────────────────────

function validateStock(value: unknown): ResourceStock {
  if (!isRecord(value)) invalid('stock non è un oggetto');
  const money = value.money;
  if (typeof money !== 'number' || !Number.isFinite(money) || Math.abs(money) > SAFE_MLD_LIMIT) {
    invalid('stock.money non valido');
  }
  if (!Array.isArray(value.debts)) invalid('stock.debts non è una lista');
  const ids = new Set<string>();
  const debts = value.debts.map((item, index) => {
    if (!isRecord(item)) invalid(`stock.debts[${index}] non è un oggetto`);
    const id = item.id;
    if (typeof id !== 'string' || !id.trim() || id.length > ID_MAX || ids.has(id)) {
      invalid(`stock.debts[${index}].id non valido`);
    }
    ids.add(id);
    const principal = item.principal;
    const rate = item.annualRatePct;
    if (typeof principal !== 'number' || !Number.isFinite(principal)
      || principal <= 0 || principal > SAFE_MLD_LIMIT) {
      invalid(`stock.debts[${index}].principal non valido`);
    }
    if (!isEnginePrecision(principal)) {
      invalid(`stock.debts[${index}].principal non è alla precisione del motore`);
    }
    if (typeof rate !== 'number' || !Number.isFinite(rate)
      || rate < 0 || rate > SAFE_RATE_PCT_LIMIT) {
      invalid(`stock.debts[${index}].annualRatePct non valido`);
    }
    if (!isEnginePrecision(rate)) {
      invalid(`stock.debts[${index}].annualRatePct non è alla precisione del motore`);
    }
    for (const field of ['label', 'issuedDate', 'maturityDate'] as const) {
      if (typeof item[field] !== 'string') invalid(`stock.debts[${index}].${field} non valido`);
    }
    if (typeof item.termYears !== 'number' || !Number.isInteger(item.termYears) || item.termYears < 1) {
      invalid(`stock.debts[${index}].termYears non valido`);
    }
    return {
      id,
      label: item.label as string,
      principal,
      annualRatePct: rate,
      issuedDate: item.issuedDate as string,
      maturityDate: item.maturityDate as string,
      termYears: item.termYears,
    };
  });
  const quantities: Record<'food' | 'clothing' | 'weapons' | 'fuel' | 'research', number> = {
    food: 0, clothing: 0, weapons: 0, fuel: 0, research: 0,
  };
  for (const key of Object.keys(quantities) as Array<keyof typeof quantities>) {
    const amount = value[key];
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
      invalid(`stock.${key} non valido`);
    }
    quantities[key] = amount;
  }
  if (!Array.isArray(value.technologies)
    || value.technologies.some(item => typeof item !== 'string')) {
    invalid('stock.technologies non è una lista di stringhe');
  }
  return {
    money: money as number,
    debts,
    ...quantities,
    technologies: [...(value.technologies as string[])],
  };
}

function validateReceipt(
  value: unknown,
  effect: { actionId: string; polityId: string; amountCents: number; signedDate: string; appliedDate: string },
): TreasuryActReceipt {
  // Una sola lettura strict, condivisa con Registro e replay: la ricevuta deve
  // descrivere questa riga **e** i suoi numeri devono raccontare lo stesso
  // rimborso. Nessun valore viene ricostruito qui.
  const read = readTreasuryActReceipt(value, effect);
  if (!read.ok) invalid(read.detail);
  return read.receipt;
}

function validateEffect(
  value: unknown,
  polityId: string,
): LegacyTreasuryEffect {
  if (!isRecord(value)) invalid('effetto non è un oggetto');
  const actionId = text(value.actionId, 'effect.actionId');
  if (value.intentKey !== TESORO_RETIREMENT_INTENT_NORMALIZED) {
    invalid('effect.intentKey non è il rimborso del Tesoro');
  }
  const amountCents = value.amountCents;
  if (typeof amountCents !== 'number' || !Number.isSafeInteger(amountCents)
    || amountCents < MIN_CENTS || amountCents > MAX_CENTS) {
    invalid('effect.amountCents non valido');
  }
  const signedDate = canonicalDate(value.signedDate, 'effect.signedDate');
  const status = value.status;
  if (status !== 'pending' && status !== 'applied' && status !== 'skipped') {
    invalid('effect.status non valido');
  }
  if (status === 'pending' || status === 'skipped') {
    if (value.appliedDate !== null || value.receipt !== null) {
      invalid(`effect ${status} non può avere una ricevuta`);
    }
    return {
      actionId, intentKey: TESORO_RETIREMENT_INTENT_NORMALIZED, amountCents,
      signedDate, status, appliedDate: null, receipt: null,
    };
  }
  const appliedDate = canonicalDate(value.appliedDate, 'effect.appliedDate');
  if (appliedDate <= signedDate) invalid('effect.appliedDate non successiva alla firma');
  const receipt = validateReceipt(value.receipt, {
    actionId, polityId, amountCents, signedDate, appliedDate,
  });
  return {
    actionId, intentKey: TESORO_RETIREMENT_INTENT_NORMALIZED, amountCents,
    signedDate, status, appliedDate, receipt,
  };
}

function assertBranchOfGame(gameId: string, branchId: string | null): void {
  if (branchId === null) return;
  const row = db.prepare('SELECT game_id FROM game_branches WHERE id = ?').get(branchId) as
    { game_id: string } | undefined;
  if (!row || row.game_id !== gameId) invalid('branchId non appartiene alla partita');
}

export interface LegacyTreasuryExpectedScope {
  readonly gameId: string;
  /** Polity primaria del giocatore: l'unica scorta che questo snapshot copre. */
  readonly polityId: string | null;
  /** Coda dello snapshot, già filtrata a `pending`/`processing`. */
  readonly pendingActions: readonly LegacyTreasuryQueueAction[];
}

interface QueueEntry {
  readonly text: string;
  readonly status: string;
}

/** La coda dello snapshot come mappa id → ordine (una sola lettura). */
function indexQueue(
  pendingActions: readonly LegacyTreasuryQueueAction[],
): ReadonlyMap<string, QueueEntry> {
  const queue = new Map<string, QueueEntry>();
  for (const action of pendingActions) {
    if (!action || typeof action.id !== 'string' || typeof action.text !== 'string') continue;
    queue.set(action.id, { text: action.text, status: action.status ?? 'pending' });
  }
  return queue;
}

/**
 * La prova di coda di un atto pendente: l'ordine è ancora corrente e il testo è
 * **esattamente** quello canonico della firma. Condivisa fra cattura e
 * ripristino: la cattura non serializza un pendente che il preflight rifiuterà.
 */
function pendingActWitness(
  effect: { readonly actionId: string; readonly amountCents: number },
  queue: ReadonlyMap<string, QueueEntry>,
): { readonly ok: true } | { readonly ok: false; readonly detail: string } {
  const queued = queue.get(effect.actionId);
  // Un atto pendente senza il suo ordine reale non è una prova: il ripristino
  // non può ricrearlo dalla sola coda né lasciarlo pendente per sempre.
  if (!queued) return { ok: false, detail: `atto pendente ${effect.actionId} senza ordine in coda` };
  if (queued.status !== 'pending' && queued.status !== 'processing') {
    return { ok: false, detail: `ordine ${effect.actionId} non più corrente` };
  }
  if (queued.text !== formatTreasuryRetirementActionText(effect.amountCents / CENT_SCALE)) {
    return { ok: false, detail: `ordine ${effect.actionId} non è il testo canonico della firma` };
  }
  return { ok: true };
}

function validateQueueWitness(
  effects: readonly LegacyTreasuryEffect[],
  pendingActions: readonly LegacyTreasuryQueueAction[],
): ReadonlySet<string> {
  const queue = indexQueue(pendingActions);
  const witnessed = new Set<string>();
  for (const effect of effects) {
    if (effect.status !== 'pending') continue;
    const witness = pendingActWitness(effect, queue);
    if (!witness.ok) invalid(witness.detail);
    witnessed.add(effect.actionId);
  }
  return witnessed;
}

/**
 * Valida lo snapshot e la sua coda **prima** di mutare la sessione, oppure
 * restituisce `null` per un salvataggio precedente al campo (nessuna fonte).
 * `null` esplicito nel JSON non è «assente»: è un dato malformato e rifiuta.
 */
export function planLegacyTreasuryRestore(
  value: unknown,
  expected: LegacyTreasuryExpectedScope,
): LegacyTreasuryRestorePlan | null {
  if (value === undefined) return null;
  if (!isRecord(value)) invalid('non è un oggetto');
  if (value.schema !== LEGACY_TREASURY_SCHEMA || value.version !== LEGACY_TREASURY_VERSION) {
    invalid('schema o versione non supportati');
  }
  const gameId = text(value.gameId, 'gameId');
  if (gameId !== expected.gameId) invalid('gameId diverso dalla partita');
  const polityId = text(value.polityId, 'polityId');
  if (!expected.polityId) invalid('polity primaria non determinabile');
  if (polityId !== expected.polityId) invalid('polityId diversa dal giocatore');
  const branchId = value.branchId === null ? null : text(value.branchId, 'branchId');
  assertBranchOfGame(gameId, branchId);

  const stock = value.stock === undefined ? undefined : validateStock(value.stock);
  if (!Array.isArray(value.effects)) invalid('effects non è una lista');
  const effects = value.effects.map(effect => validateEffect(effect, polityId));
  const actionIds = new Set<string>();
  for (const effect of effects) {
    if (actionIds.has(effect.actionId)) invalid(`effetto duplicato ${effect.actionId}`);
    actionIds.add(effect.actionId);
  }
  // Una ricevuta o un preventivo vivo senza la scorta che l'ha prodotto non è
  // un fatto verificabile. Un insieme di soli `skipped` è invece inerte.
  if (effects.some(effect => effect.status !== 'skipped') && stock === undefined) {
    invalid('effetti senza scorta persistita');
  }

  const pendingActionIds = validateQueueWitness(effects, expected.pendingActions);
  return {
    snapshot: {
      schema: LEGACY_TREASURY_SCHEMA,
      version: LEGACY_TREASURY_VERSION,
      gameId,
      branchId,
      polityId,
      ...(stock ? { stock } : {}),
      effects,
    },
    pendingActionIds,
  };
}

/**
 * La coda ripristinabile: un ordine tipizzato torna **solo** se lo snapshot
 * verificato porta il suo atto pendente. Per un salvataggio senza il campo non
 * esiste prova e l'ordine non viene rianimato; la prosa resta intatta.
 */
export function filterRestorablePendingActions<T extends { id: string; text: string }>(
  actions: readonly T[],
  plan: LegacyTreasuryRestorePlan | null,
): T[] {
  return actions.filter(action => {
    if (parseTreasuryRetirementActionText(action.text) === null) return true;
    if (!plan) return false;
    return plan.pendingActionIds.has(action.id);
  });
}

// ── Ripristino ─────────────────────────────────────────────────────────────

/**
 * Marca terminali gli atti pendenti del ramo che si sta lasciando. Il futuro
 * abbandonato non può più eseguire un pagamento, anche se una vecchia coda lo
 * nominasse ancora. Nessuna cassa è toccata: solo lo stato dell'effetto.
 */
export function abandonPendingTreasuryEffects(gameId: string, branchId: string | null): number {
  const result = db.prepare(`
    UPDATE council_treasury_effects
       SET status = 'skipped', applied_date = NULL, receipt_json = NULL, updated_at = ?
     WHERE game_id = ? AND branch_id = ? AND status = 'pending'
  `).run(new Date().toISOString(), gameId, branchKey(branchId));
  return Number(result.changes) || 0;
}

export interface RestoreLegacyTreasuryInput {
  readonly gameId: string;
  /** Ramo che riceve lo stato (già creato se il restore ne apre uno nuovo). */
  readonly targetBranchId: string;
  /** Ramo che si sta lasciando: le sue righe sono il futuro abbandonato. */
  readonly sourceBranchId: string | null;
  readonly snapshot: LegacyTreasurySnapshot;
  readonly turn: number;
  readonly date: string;
}

/**
 * Scrive cassa e atti del checkpoint nello stesso commit del resto del
 * ripristino. Va invocata **dentro** `withCanonicalTransaction` e **dopo** aver
 * scelto il ramo di destinazione.
 */
export function restoreLegacyTreasurySnapshot(input: RestoreLegacyTreasuryInput): void {
  const { gameId, targetBranchId, sourceBranchId, snapshot, turn, date } = input;
  const branch = db.prepare('SELECT game_id FROM game_branches WHERE id = ?').get(targetBranchId) as
    { game_id: string } | undefined;
  if (!branch || branch.game_id !== gameId) {
    throw new Error(`legacy_treasury_target_branch_invalid: ${targetBranchId}`);
  }

  // La scorta prima delle righe: entrambe sono nello stesso savepoint.
  if (snapshot.stock) {
    resourceRepository.upsert(gameId, snapshot.polityId, snapshot.stock, turn, date);
  }

  if (targetBranchId === branchKey(sourceBranchId)) {
    // Stesso ramo: tutte le righe presenti sono il futuro, si sostituiscono.
    db.prepare('DELETE FROM council_treasury_effects WHERE game_id = ? AND branch_id = ?')
      .run(gameId, targetBranchId);
  } else if (snapshot.effects.length > 0) {
    // Ramo nuovo: la chiave partita+azione è globale, quindi le righe del
    // futuro vanno liberate prima di riassegnarle al ramo ripristinato.
    const remove = db.prepare('DELETE FROM council_treasury_effects WHERE game_id = ? AND action_id = ?');
    for (const effect of snapshot.effects) remove.run(gameId, effect.actionId);
  }

  const insert = db.prepare(`
    INSERT INTO council_treasury_effects (
      game_id, action_id, branch_id, polity_id, intent_key, amount_cents,
      signed_date, status, applied_date, receipt_json, adopted_from_snapshot,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);
  const now = new Date().toISOString();
  for (const effect of snapshot.effects) {
    insert.run(
      gameId,
      effect.actionId,
      targetBranchId,
      snapshot.polityId,
      effect.intentKey,
      effect.amountCents,
      effect.signedDate,
      effect.status,
      effect.appliedDate,
      effect.receipt ? JSON.stringify(effect.receipt) : null,
      now,
      now,
    );
  }
}
