/**
 * Task 2 — La proposta del Consiglio come vista pubblica.
 *
 * Perché esiste: lo stato canonico vive nel journal (`council_proposals`) e la
 * coda vive in `pending_actions`. La vista non ricopia né interpreta: prende la
 * riga del registro e allega SOLO la prova esatta della coda per lo stesso
 * `actionId`.
 *
 * Regole:
 *  - `queueState` è `pending`/`processing` soltanto se la coda contiene una
 *    riga con QUEL `actionId`; nessuna somiglianza di testo, nessuna inferenza.
 *  - `outcome` non dice mai «eseguito»: in questa fase l'unica prova è la coda
 *    (`in_coda`/`in_elaborazione`); tutto il resto è `non_verificato`. Un ordine
 *    rimosso o consumato dal turno non prova un effetto economico.
 *  - la vista è pura: non legge il database, non firma, non accoda.
 */
import type {
  CouncilProposal,
  CouncilProposalAnchor,
  CouncilProposalContent,
  CouncilProposalScope,
  CouncilProposalStatus,
} from './CouncilProposal';
import type { CabinetSeat } from './Cabinet';

/** Ciò che serve alla coda per collegare un ordine alla sua proposta. */
export interface CouncilQueueEntry {
  readonly id: string;
  readonly status: string;
}

export type CouncilProposalQueueState = 'pending' | 'processing';

/**
 * `in_coda`/`in_elaborazione` sono prova della CODA. `non_verificato` è
 * l'assenza di prova: non è «eseguito», non è «fallito», non è un effetto.
 */
export type CouncilProposalOutcome = 'in_coda' | 'in_elaborazione' | 'non_verificato';

/** La sola misura tipizzata che il Tesoro può proporre oggi. */
export type CouncilProposalMeasureKind = 'debt_retirement';

/**
 * La misura misurata dal motore: numeri server-side, non testo del client.
 * `amountMld` è l'importo proposto al centesimo; `maxAmountMld` è il tetto
 * corrente di una modifica (lo stesso preventivo attuale). `earliestDate` è
 * `addDays(anchor.date, 1)`: la prima chiusura che trascorre un giorno di gioco.
 */
export interface CouncilProposalMeasure {
  readonly kind: CouncilProposalMeasureKind;
  readonly amountMld: number;
  readonly maxAmountMld: number;
  readonly earliestDate: string;
  /** Spiegazione deterministica del preventivo, al massimo 80 parole. */
  readonly explanation: string;
  /**
   * Il criterio del SOLO tetto corrente (limite, cassa, titoli eleggibili),
   * senza saldi previsti. Campo additivo e facoltativo: un preventivo
   * precedente non lo pubblica e la scheda non mostra il blocco.
   */
  readonly maxExplanation?: string;
  readonly cashBeforeMld: number;
  readonly cashAfterMld: number;
  readonly grossDebtBeforeMld: number;
  readonly grossDebtAfterMld: number;
  readonly netDebtBeforeMld: number;
  readonly netDebtAfterMld: number;
  readonly annualSavingMld: number;
}

/**
 * Lo stato dell'atto tipizzato, separato dalla coda e dal testo.
 * `planned` = proposta senza ordine; `unknown` = firma storica senza effetto
 * tipizzato; `queued` = effetto registrato e non ancora chiuso.
 */
export type CouncilProposalExecutionState =
  | 'planned' | 'queued' | 'skipped' | 'applied' | 'unknown';

export interface CouncilProposalExecutionTranche {
  readonly id: string;
  readonly label: string;
  readonly principalRetiredMld: number;
  readonly annualRatePct: number;
}

/** Solo i numeri e le date conservati con l'atto; nessuna stima ricalcolata. */
export interface CouncilProposalExecutionReceipt {
  readonly actionId: string;
  readonly polityId: string;
  readonly signedDate: string;
  readonly appliedDate: string;
  readonly amountMld: number;
  readonly cashBeforeMld: number;
  readonly cashAfterMld: number;
  readonly grossDebtBeforeMld: number;
  readonly grossDebtAfterMld: number;
  readonly netDebtBeforeMld: number;
  readonly netDebtAfterMld: number;
  readonly annualInterestBeforeMld: number;
  readonly annualInterestAfterMld: number;
  readonly annualSavingMld: number;
  readonly retired: readonly CouncilProposalExecutionTranche[];
}

/**
 * La prova strutturata dell'atto per `actionId`. `receipt` è `null` finché
 * l'atto non è applicato (e anche quando la prova conservata non è leggibile:
 * niente numeri inventati).
 */
export interface CouncilProposalExecution {
  readonly state: CouncilProposalExecutionState;
  readonly actionId: string | null;
  readonly amountMld: number | null;
  readonly signedDate: string | null;
  readonly appliedDate: string | null;
  readonly receipt: CouncilProposalExecutionReceipt | null;
}

export interface CouncilProposalView {
  readonly id: string;
  readonly seat: CabinetSeat;
  readonly branchId: string | null;
  readonly intentKey: string;
  readonly content: CouncilProposalContent;
  readonly status: CouncilProposalStatus;
  readonly review?: CouncilProposal['review'];
  readonly version: number;
  readonly anchor: CouncilProposalAnchor;
  readonly createdBy: string;
  readonly createdDate: string;
  readonly changedBy: string;
  readonly changedDate: string;
  readonly actionId: string | null;
  /** Stato della coda per lo STESSO `actionId`; `null` se non c'è quella riga. */
  readonly queueState: CouncilProposalQueueState | null;
  /** Esito dichiarato solo dalla coda; altrimenti `non_verificato`. */
  readonly outcome: CouncilProposalOutcome;
  /**
   * Stato strutturato dell'atto tipizzato. Non è dedotto dalla sparizione
   * dell'ordine: `planned`/`unknown` non sono un pagamento.
   */
  readonly execution: CouncilProposalExecution;
}

/**
 * Il contesto caldo di una sedia: scope derivato dal server, ancora del mondo
 * corrente, versione della coda e fatti già misurati. Il client non può
 * comporre nessuno di questi campi.
 */
export interface CouncilProposalContext {
  readonly gameId: string;
  readonly seat: CabinetSeat;
  readonly branchId: string | null;
  readonly turn: number;
  readonly date: string;
  readonly worldRevision: number;
  readonly queueVersion: number;
  readonly mandate: string;
  readonly scope: CouncilProposalScope;
  readonly metrics: CouncilProposalFacts;
  /** La polity del giocatore, derivata dal server: mai un id del client. */
  readonly polityId: string;
  /** In strict la misura non esiste: il contesto lo dichiara. */
  readonly strict: boolean;
  /** Preventivo misurato adesso, oppure `null` se non sostenibile. */
  readonly measure: CouncilProposalMeasure | null;
  /** Atti tipizzati dello scope, solo prove persistite. */
  readonly treasuryActs: CouncilProposalExecution[];
  readonly proposals: CouncilProposalView[];
}

/** Solo i fatti del Tesoro che il caso supportato può leggere. */
export interface CouncilProposalFacts {
  readonly debtRatioPct: number | null;
  readonly monthlyBalanceUsdBillions: number | null;
  readonly treasuryUsdBillions: number | null;
}

function queueStateFor(
  actionId: string | null,
  queue: readonly CouncilQueueEntry[],
): CouncilProposalQueueState | null {
  if (!actionId) return null;
  const entry = queue.find(item => item.id === actionId);
  if (!entry) return null;
  if (entry.status === 'pending') return 'pending';
  if (entry.status === 'processing') return 'processing';
  return null;
}

function outcomeFor(state: CouncilProposalQueueState | null): CouncilProposalOutcome {
  if (state === 'pending') return 'in_coda';
  if (state === 'processing') return 'in_elaborazione';
  return 'non_verificato';
}

/** Senza una prova persistita l'atto non è eseguito: `planned` o `unknown`. */
function defaultExecution(proposal: CouncilProposal): CouncilProposalExecution {
  return {
    state: proposal.actionId ? 'unknown' : 'planned',
    actionId: proposal.actionId,
    amountMld: null,
    signedDate: null,
    appliedDate: null,
    receipt: null,
  };
}

export function projectCouncilProposal(
  proposal: CouncilProposal,
  queue: readonly CouncilQueueEntry[] = [],
  execution?: CouncilProposalExecution | null,
): CouncilProposalView {
  const actionId = proposal.actionId;
  const queueState = queueStateFor(actionId, queue);
  return {
    id: proposal.id,
    seat: proposal.scope.seat,
    branchId: proposal.scope.branchId,
    intentKey: proposal.intentKey,
    content: proposal.content,
    status: proposal.status,
    ...(proposal.review ? { review: proposal.review } : {}),
    version: proposal.version,
    anchor: proposal.anchor,
    createdBy: proposal.createdBy,
    createdDate: proposal.createdDate,
    changedBy: proposal.changedBy,
    changedDate: proposal.changedDate,
    actionId,
    queueState,
    outcome: outcomeFor(queueState),
    execution: execution ?? defaultExecution(proposal),
  };
}

export function projectCouncilProposals(
  proposals: readonly CouncilProposal[],
  queue: readonly CouncilQueueEntry[] = [],
  executions?: ReadonlyMap<string, CouncilProposalExecution>,
): CouncilProposalView[] {
  return proposals.map(proposal => projectCouncilProposal(
    proposal,
    queue,
    proposal.actionId ? executions?.get(proposal.actionId) : undefined,
  ));
}
