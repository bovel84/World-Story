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

export interface CouncilProposalView {
  readonly id: string;
  readonly seat: CabinetSeat;
  readonly branchId: string | null;
  readonly intentKey: string;
  readonly content: CouncilProposalContent;
  readonly status: CouncilProposalStatus;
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

export function projectCouncilProposal(
  proposal: CouncilProposal,
  queue: readonly CouncilQueueEntry[] = [],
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
    version: proposal.version,
    anchor: proposal.anchor,
    createdBy: proposal.createdBy,
    createdDate: proposal.createdDate,
    changedBy: proposal.changedBy,
    changedDate: proposal.changedDate,
    actionId,
    queueState,
    outcome: outcomeFor(queueState),
  };
}

export function projectCouncilProposals(
  proposals: readonly CouncilProposal[],
  queue: readonly CouncilQueueEntry[] = [],
): CouncilProposalView[] {
  return proposals.map(proposal => projectCouncilProposal(proposal, queue));
}
