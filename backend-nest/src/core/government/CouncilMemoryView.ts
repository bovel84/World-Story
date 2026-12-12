/**
 * Task 1 — Memoria del Consiglio: proiezione compatta e deterministica.
 * ====================================================================
 * Questo modulo è **puro**: riceve la fotografia verificata del mondo e i
 * ricordi già letti per sedia, restituisce lo stato compatto e le sette schede.
 * Non legge il database, non chiama il modello, non scrive nulla.
 *
 * Regole:
 *  - le cifre vengono solo dai fatti della `VerifiedWorldSnapshot`; se un fatto
 *    manca, la metrica è `null` (assenza ≠ zero);
 *  - il PIL pro capite nasce dalla stessa popolazione e dallo stesso PIL, non
 *    da una seconda lettura;
 *  - la tensione sociale NON è il rischio di rivolta, e la coesione del governo
 *    non si deduce dalla pressione politica. La coesione esatta arriva dal
 *    riepilogo del governo in carica; il punteggio esatto del rischio di rivolta
 *    non è persistito e il solo canale canonico (`peekCrisis`) lo ricalcola da
 *    `resourceStock`, che su lettura può seminare o riparare il magazzino e
 *    quindi scrivere: senza un canale verificato la metrica resta `null`, mai
 *    una stima al posto della misura;
 *  - i ricordi legacy non sono proposte finché il loro genere non lo dice; una
 *    proposta respinta dal Presidente non rende il ministro «contrario»;
 *  - se la sedia ha una proposta di prima classe, la posizione corrente è quella
 *    del journal (stesso `id`, stesso stato, stesso attore e stessa data), non
 *    una copia del testo: l'approvazione non è una coda, la firma non è
 *    un'esecuzione e una proposta appena registrata non è «in attesa»;
 *  - senza proposta di prima classe valgono i record legacy, come prima: la
 *    posizione corrente è il record attivo (non revocato) più recente e, se
 *    illeggibile, resta `null` — non si promuove un record vecchio a «attuale»;
 *  - i riferimenti si ricopiano solo per chiavi tipizzate e limitate, mai con
 *    uno spread della riga JSON; il testo tecnico non entra nelle schede e le
 *    sintesi sono limitate, senza riscrivere le righe già salvate.
 */
import { CABINET_SEATS, SEAT_LABEL, SEAT_READS, type CabinetSeat } from './Cabinet';
import {
  COUNCIL_PROPOSAL_ACTOR_MAX,
  compareCouncilProposalAnchors,
  type CouncilProposalStatus,
} from './CouncilProposal';
import type { CouncilProposalView } from './CouncilProposalView';
import type { MinisterMemoryRecord, MinisterMemoryRef, MinisterMemoryState } from './MinisterMemory';
import type { VerifiedWorldSnapshot } from './VerifiedWorldSnapshot';

export const COUNCIL_MEMORY_EVENT_LIMIT = 3;
export const COUNCIL_MEMORY_HEADLINE_MAX = 120;
export const COUNCIL_MEMORY_TEXT_MAX = 200;
export const COUNCIL_MEMORY_ACT_MAX = 300;

export interface CouncilMemoryMetrics {
  population: number | null;
  nominalGdpUsdBillions: number | null;
  gdpPerCapitaUsd: number | null;
  debtRatioPct: number | null;
  monthlyBalanceUsdBillions: number | null;
  treasuryUsdBillions: number | null;
  /** Solo una misura esatta del motore; `null` quando non è disponibile. */
  revoltRisk: number | null;
  /** Solo la coesione misurata dal governo; `null` quando non è disponibile. */
  governmentCohesion: number | null;
}

export interface CouncilMemoryRecentEvent {
  id: string | null;
  date: string | null;
  title: string;
}

export interface CouncilMemorySignedAct {
  id: string;
  text: string;
  status: 'signed_pending_execution';
  createdAt: string;
}

export interface CouncilMemoryState {
  gameId: string;
  branchId: string | null;
  /** Revisione della fonte; `null` se non è un intero noto, mai uno zero finto. */
  worldRevision: number | null;
  date: string | null;
  turn: number | null;
  polity: { id: string; name: string | null };
  metrics: CouncilMemoryMetrics;
  signedActs: CouncilMemorySignedAct[];
  /** Al massimo tre, nell'ordine canonico degli eventi già registrati. */
  recentEvents: CouncilMemoryRecentEvent[];
}

export interface CouncilMinisterPosition {
  state: MinisterMemoryState;
  summary: string;
  reason: string | null;
  date: string;
  turn: number | null;
  /**
   * Journal — l'`id` della stessa proposta esposta in `proposals`. `null` per
   * una posizione legacy: un ricordo non ha identità di prima classe.
   */
  proposalId: string | null;
  /**
   * Journal — lo stato ESATTO della proposta. `state` resta la famiglia legacy;
   * né un'approvazione né l'assenza della riga in coda diventano «eseguito».
   */
  proposalStatus: CouncilProposalStatus | null;
  /**
   * L'attore dell'ultima transizione (`changedBy`): il ministro per la propria
   * proposta, il Presidente per approvazione, rifiuto e firma. Non è il lettore
   * della scheda e non si deduce dal testo.
   */
  actor: string | null;
}

/** Un record legacy che il suo genere prova essere una proposta. */
export interface CouncilMinisterProposal {
  id: string;
  kind: 'proposal-discussed' | 'proposal-rejected' | 'queued-decision';
  state: MinisterMemoryState;
  summary: string;
  reason: string | null;
  refs: MinisterMemoryRef;
  /** Il record è storico: non è una proposta di prima classe del journal. */
  historical: true;
}

export interface CouncilMinisterCard {
  seat: CabinetSeat;
  role: string;
  reads: string;
  /**
   * `true` solo quando lo scope non ha né ricordi legacy né proposte di prima
   * classe: una proposta registrata dal ministro non è «in attesa».
   */
  waiting: boolean;
  /** Solo i ricordi legacy dello store; le proposte sono in `proposals`. */
  memoryCount: number;
  /**
   * Task 2 — Le proposte di prima classe dello stesso scope sedia/mandato.
   * Sono la proiezione del journal, non una copia: lo stesso `id` e la stessa
   * versione letti dalla rotta `council-proposals`. Lo stato della coda è
   * allegato solo per lo stesso `actionId` (vedi `CouncilProposalView`).
   */
  proposals: CouncilProposalView[];
  position: CouncilMinisterPosition | null;
  lastProposal: CouncilMinisterProposal | null;
  /** Lo schema esistente non tipizza una promessa: non se ne inventa una. */
  promise: null;
  /** Nemmeno un rifiuto del ministro: il rifiuto del Presidente non lo prova. */
  refusal: null;
}

export interface CouncilMemoryView {
  state: CouncilMemoryState;
  ministers: CouncilMinisterCard[];
}

export interface CouncilMemoryInput {
  snapshot: VerifiedWorldSnapshot;
  worldRevision: number | null;
  /** Coesione esatta già calcolata dal governo in carica (0–100). */
  governmentCohesion?: number | null;
  memoryBySeat: Readonly<Record<CabinetSeat, readonly MinisterMemoryRecord[]>>;
  /**
   * Task 2 — Proposte di prima classe già proiettate dallo stesso journal per
   * sedia. Opzionale per i chiamanti della fase 1 e per i test puri; assente
   * significa «nessuna proposta», mai una proposta inventata.
   */
  proposalsBySeat?: Partial<Record<CabinetSeat, readonly CouncilProposalView[]>>;
}

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const positive = (value: number | null): number | null => value !== null && value > 0 ? value : null;

const nonNegative = (value: number | null): number | null => value !== null && value >= 0 ? value : null;

/** Solo una misura finita nel dominio dichiarato; fuori dominio è assenza. */
const boundedScore = (value: unknown): number | null => {
  const number = finite(value);
  return number !== null && number >= 0 && number <= 100 ? number : null;
};

/** Chiave di riferimento: tipo e lunghezza stretti, niente valori arbitrari.
 *  Un id oltre il limite è un riferimento inutilizzabile: si omette, non si
 *  tronca in un id che non esiste. */
const REF_TEXT_MAX = 80;

function refText(value: unknown, max = REF_TEXT_MAX): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text) return undefined;
  return Array.from(text).length <= max ? text : undefined;
}

/** Solo un giorno ISO `YYYY-MM-DD` reale (mese e giorno nel dominio). */
function isoDay(value: string): string {
  const [, , month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) ?? [];
  if (!month) return '';
  const m = Number(month);
  const d = Number(day);
  return m >= 1 && m <= 12 && d >= 1 && d <= 31 ? value : '';
}

/** Data di riferimento: un giorno ISO, oppure il giorno di un datetime ISO
 *  valido (`2000-05-01T00:00:00.000Z` → `2000-05-01`). Il limite di lunghezza
 *  resta per i testi/ID, dove troncare produrrebbe un id che non esiste. */
function refDate(value: unknown): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  const day = isoDay(text);
  if (day) return day;
  const datetime = /^(\d{4}-\d{2}-\d{2})[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/.exec(text);
  return datetime ? isoDay(datetime[1]) : '';
}

function refTurn(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/** Ricopia solo le chiavi tipizzate del contratto: nessuno spread dal JSON. */
function selectRefs(raw: unknown): MinisterMemoryRef {
  const source = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const messageId = refText(source.messageId);
  const actId = refText(source.actId);
  const orderId = refText(source.orderId);
  const turn = refTurn(source.turn);
  return {
    ...(messageId ? { messageId } : {}),
    ...(actId ? { actId } : {}),
    ...(orderId ? { orderId } : {}),
    gameDate: refDate(source.gameDate),
    ...(turn !== null ? { turn } : {}),
  };
}

function factNumber(snapshot: VerifiedWorldSnapshot, key: string): number | null {
  return finite(snapshot.facts?.[key]?.rawValue);
}

/**
 * Materiale che non appartiene alla voce del giocatore: JSON, codice, HTML,
 * URL, marcatori di errore o valori tecnici. La riga originale resta nel
 * database; qui si decide solo cosa è leggibile in una scheda.
 */
const TECHNICAL_PATTERNS: readonly RegExp[] = [
  /```/,
  /^\s*[\[{]/,
  /\{\s*"[^"]+"\s*:/,
  /\[object Object\]/i,
  /\b(?:undefined|NaN|null)\b/,
  /\b(?:function|class|import|export|const|let|var|return|async|await)\b/,
  /=>/,
  /\b(?:SELECT|INSERT|UPDATE|DELETE|CREATE\s+TABLE|DROP\s+TABLE)\b/i,
  /\b(?:api[_-]?key|bearer|authorization|stack\s+trace)\b/i,
  /(?:https?:\/\/|www\.)/i,
  /<\/?[a-z][^>]*>/i,
];

function looksTechnical(text: string): boolean {
  return TECHNICAL_PATTERNS.some(pattern => pattern.test(text));
}

function clampText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  const chars = Array.from(normalized);
  if (chars.length <= max) return normalized;
  return `${chars.slice(0, Math.max(0, max - 1)).join('').trimEnd()}…`;
}

function playerText(value: unknown, max: number): string | null {
  const text = clampText(value, max);
  return text === null || looksTechnical(text) ? null : text;
}

/** Stesso ordine del repository: tempo del mondo, poi id. */
function canonicalRecords(records: readonly MinisterMemoryRecord[]): MinisterMemoryRecord[] {
  return records
    .map((record, index) => ({ record, index }))
    .sort((left, right) => {
      const byDate = refDate(left.record.refs?.gameDate).localeCompare(refDate(right.record.refs?.gameDate));
      if (byDate !== 0) return byDate;
      const leftTurn = refTurn(left.record.refs?.turn);
      const rightTurn = refTurn(right.record.refs?.turn);
      if (leftTurn !== rightTurn) {
        if (leftTurn === null) return -1;
        if (rightTurn === null) return 1;
        return leftTurn - rightTurn;
      }
      const byId = left.record.id.localeCompare(right.record.id);
      return byId !== 0 ? byId : left.index - right.index;
    })
    .map(entry => entry.record);
}

/** Il record attivo più recente: la revoca esce dalla proiezione corrente. */
function latestActive(records: readonly MinisterMemoryRecord[]): MinisterMemoryRecord | null {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    if (records[index].state !== 'revoked') return records[index];
  }
  return null;
}

const PROPOSAL_KINDS = new Set<MinisterMemoryRecord['kind']>([
  'proposal-discussed', 'proposal-rejected', 'queued-decision',
]);

function isProposal(record: MinisterMemoryRecord): boolean {
  return PROPOSAL_KINDS.has(record.kind);
}

/**
 * L'ultima proposta leggibile **storica**: se la più recente è illeggibile si
 * scende alla precedente, dichiarandola storica con la sua data. Le revocate
 * restano fuori dalla proiezione.
 */
function readableProposal(
  records: readonly MinisterMemoryRecord[],
): { record: MinisterMemoryRecord; summary: string; reason: string | null; refs: MinisterMemoryRef } | null {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index];
    if (record.state === 'revoked' || !isProposal(record)) continue;
    const summary = playerText(record.summary, COUNCIL_MEMORY_TEXT_MAX);
    if (summary === null) continue;
    const reason = record.reason ? playerText(record.reason, COUNCIL_MEMORY_TEXT_MAX) : null;
    return { record, summary, reason, refs: selectRefs(record.refs) };
  }
  return null;
}

/**
 * Famiglia legacy di uno stato del journal. `state` non è un secondo stato: lo
 * stato esatto resta `proposalStatus`. Un'approvazione è una bozza accettata,
 * non una decisione in coda; una firma è l'atto accodato, mai «eseguito».
 */
const POSITION_STATE_OF: Readonly<Record<CouncilProposalStatus, MinisterMemoryState>> = {
  proposed: 'discussed',
  approved: 'discussed',
  rejected: 'rejected',
  signed: 'queued',
};

/**
 * La proposta corrente della sedia: la più recente per ancora canonica
 * (turno, data di gioco, revisione) e, a parità, per `id`. L'ordine totale è
 * solo stabilità: non aggiunge un significato che il journal non ha.
 */
function newestProposal(proposals: readonly CouncilProposalView[]): CouncilProposalView | null {
  let newest: CouncilProposalView | null = null;
  for (const proposal of proposals) {
    if (newest === null) { newest = proposal; continue; }
    const byAnchor = compareCouncilProposalAnchors(proposal.anchor, newest.anchor);
    if (byAnchor > 0 || (byAnchor === 0 && proposal.id.localeCompare(newest.id) > 0)) {
      newest = proposal;
    }
  }
  return newest;
}

/**
 * La posizione corrente di una proposta di prima classe, derivata dal journal.
 * Non inventa un motivo di rifiuto (il registro non lo conserva) e non deduce
 * un'esecuzione: l'attore dice chi ha compiuto l'ultima transizione, quindi il
 * rifiuto è del Presidente, non un «contrario» del ministro. Se nemmeno il
 * titolo è leggibile la posizione resta assente, invece di promuovere testo
 * tecnico a posizione.
 */
function journalPosition(proposal: CouncilProposalView): CouncilMinisterPosition | null {
  const state = POSITION_STATE_OF[proposal.status];
  if (!state) return null;
  const summary = clampText(proposal.content.title, COUNCIL_MEMORY_TEXT_MAX)
    ?? clampText(proposal.content.action, COUNCIL_MEMORY_TEXT_MAX)
    ?? clampText(proposal.intentKey, COUNCIL_MEMORY_TEXT_MAX);
  if (summary === null) return null;
  return {
    state,
    summary,
    reason: null,
    date: refDate(proposal.anchor.date) || refDate(proposal.changedDate),
    turn: refTurn(proposal.anchor.turn),
    proposalId: proposal.id,
    proposalStatus: proposal.status,
    // Solo l'attore registrato: un campo illeggibile resta `null`.
    actor: refText(proposal.changedBy, COUNCIL_PROPOSAL_ACTOR_MAX) ?? null,
  };
}

function ministerCard(
  seat: CabinetSeat,
  rawRecords: readonly MinisterMemoryRecord[],
  proposals: readonly CouncilProposalView[],
): CouncilMinisterCard {
  const records = canonicalRecords(rawRecords);
  const latest = latestActive(records);
  const latestSummary = latest ? playerText(latest.summary, COUNCIL_MEMORY_TEXT_MAX) : null;
  const latestRefs = latest ? selectRefs(latest.refs) : null;
  const proposal = readableProposal(records);
  // Il journal vince sulla memoria legacy quando esiste: è l'autorità della
  // proposta di prima classe, e la scheda non ne tiene una seconda copia.
  const current = newestProposal(proposals);
  const journaled = current ? journalPosition(current) : null;
  // Posizione legacy: un record attivo illeggibile non viene sostituito da uno
  // più vecchio; la posizione corrente o è quella vera, o è assente.
  const legacyPosition: CouncilMinisterPosition | null = latest && latestSummary !== null && latestRefs ? {
    state: latest.state,
    summary: latestSummary,
    reason: latest.reason ? playerText(latest.reason, COUNCIL_MEMORY_TEXT_MAX) : null,
    date: latestRefs.gameDate,
    turn: latestRefs.turn ?? null,
    proposalId: null,
    proposalStatus: null,
    actor: null,
  } : null;
  return {
    seat,
    role: SEAT_LABEL[seat],
    reads: SEAT_READS[seat],
    waiting: records.length === 0 && proposals.length === 0,
    memoryCount: records.length,
    proposals: [...proposals],
    position: journaled ?? legacyPosition,
    lastProposal: proposal ? {
      id: proposal.record.id,
      kind: proposal.record.kind as CouncilMinisterProposal['kind'],
      state: proposal.record.state,
      summary: proposal.summary,
      reason: proposal.reason,
      refs: proposal.refs,
      historical: true,
    } : null,
    promise: null,
    refusal: null,
  };
}

function recentEvents(snapshot: VerifiedWorldSnapshot): CouncilMemoryRecentEvent[] {
  const events = Array.isArray(snapshot.recent?.events) ? snapshot.recent.events : [];
  const readable: CouncilMemoryRecentEvent[] = [];
  for (const event of events) {
    const title = playerText(event.headline, COUNCIL_MEMORY_HEADLINE_MAX);
    if (title === null) continue;
    readable.push({ id: event.id, date: event.date, title });
  }
  return readable.slice(-COUNCIL_MEMORY_EVENT_LIMIT);
}

function signedActs(snapshot: VerifiedWorldSnapshot): CouncilMemorySignedAct[] {
  const acts = Array.isArray(snapshot.recent?.signedActs) ? snapshot.recent.signedActs : [];
  return acts.map(act => ({
    id: act.id,
    text: clampText(act.text, COUNCIL_MEMORY_ACT_MAX) ?? '',
    status: 'signed_pending_execution' as const,
    createdAt: act.createdAt,
  }));
}

export function buildCouncilMemoryView(input: CouncilMemoryInput): CouncilMemoryView {
  const { snapshot } = input;
  const population = positive(factNumber(snapshot, 'population'));
  const nominalGdpUsdBillions = positive(factNumber(snapshot, 'nominalGdpUsdBillions'));
  const gdpPerCapitaUsd = population !== null && nominalGdpUsdBillions !== null
    ? finite(Math.round(nominalGdpUsdBillions * 1_000_000_000 / population))
    : null;

  const state: CouncilMemoryState = {
    gameId: snapshot.gameId,
    branchId: snapshot.branchId,
    worldRevision: typeof input.worldRevision === 'number' && Number.isSafeInteger(input.worldRevision)
      ? input.worldRevision
      : null,
    date: snapshot.date,
    turn: finite(snapshot.turn),
    polity: { id: snapshot.polityId, name: snapshot.polityName ?? null },
    metrics: {
      population,
      nominalGdpUsdBillions,
      gdpPerCapitaUsd,
      debtRatioPct: nonNegative(factNumber(snapshot, 'debtRatioPct')),
      monthlyBalanceUsdBillions: factNumber(snapshot, 'monthlyBalance'),
      treasuryUsdBillions: factNumber(snapshot, 'treasury'),
      // Senza il punteggio esatto del motore, la tensione sociale non è un
      // rischio di rivolta. Il canale canonico (`peekCrisis`) ricalcola da
      // `resourceStock`, che in lettura può seminare o riparare e scrivere:
      // finché non esiste un canale verificato senza effetti, resta `null`.
      revoltRisk: null,
      // La coesione, invece, è già misurata dal governo in carica.
      governmentCohesion: boundedScore(input.governmentCohesion),
    },
    signedActs: signedActs(snapshot),
    recentEvents: recentEvents(snapshot),
  };

  return {
    state,
    ministers: CABINET_SEATS.map(seat => ministerCard(
      seat,
      input.memoryBySeat[seat] ?? [],
      input.proposalsBySeat?.[seat] ?? [],
    )),
  };
}
