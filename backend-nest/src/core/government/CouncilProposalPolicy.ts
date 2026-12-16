import { CABINET_SEATS, type CabinetSeat } from './Cabinet';
import { normalizeCouncilIntentKey, type CouncilProposal, type CouncilProposalContent } from './CouncilProposal';
import type { CouncilProposalQuote, CouncilProposalReview } from './CouncilProposalReview';

export const COUNCIL_POLICY_VERSION = 1;
export const COUNCIL_POLICY_TEXT = 'Dopo ogni avanzamento tutti i ministri rivalutano le misure sui dati attuali. Al massimo una proposta spontanea per ministro; nessuna scadenza fissa.';

export interface CouncilProposalSignal {
  seat: CabinetSeat;
  subjectKey: string;
  state: 'present' | 'resolved' | 'unknown' | 'blocked';
  priority: number;
  evidence: string[];
  evidenceKey: string;
  reason: string;
  proposal?: { intentKey: string; content: CouncilProposalContent; quote: CouncilProposalQuote | null };
}

export interface CouncilProposalPolicyInput {
  date: string;
  signals: readonly CouncilProposalSignal[];
  rows: readonly CouncilProposal[];
  signedTexts: readonly string[];
  /** Una proposta modificata va verificata sul proprio testo, non sul candidato nuovo. */
  individualQuotes?: ReadonlyMap<string, CouncilProposalQuote | null>;
}

export type CouncilSeatAssessment = { seat: CabinetSeat; reason: string };

function reviewFrom(signal: CouncilProposalSignal, date: string): CouncilProposalReview {
  return { origin: 'spontaneous', subjectKey: signal.subjectKey, priority: signal.priority,
    evidence: signal.evidence, reason: signal.reason, evaluatedAt: date, evidenceKey: signal.evidenceKey,
    quote: signal.proposal?.quote ?? null, disposition: signal.proposal?.quote ? 'current' : 'unverified',
    policyVersion: COUNCIL_POLICY_VERSION };
}

export function isOpenCouncilProposal(p: CouncilProposal): boolean {
  return (p.status === 'proposed' || p.status === 'approved') && p.review?.disposition !== 'withdrawn';
}

export function evaluateCouncilProposals(input: CouncilProposalPolicyInput) {
  const updates: Array<{ id: string; review: CouncilProposalReview }> = [];
  const creates: Array<{ seat: CabinetSeat; intentKey: string; content: CouncilProposalContent; review: CouncilProposalReview }> = [];
  const assessments: CouncilSeatAssessment[] = [];
  const active = input.rows.filter(isOpenCouncilProposal);
  const signals = input.signals.slice().sort((a, b) => b.priority - a.priority || a.subjectKey.localeCompare(b.subjectKey, 'it'));
  const bySubject = new Map(signals.map(s => [`${s.seat}|${s.subjectKey}`, s]));
  for (const p of active) {
    const prior = p.review;
    if (!prior) continue;
    const signal = bySubject.get(`${p.scope.seat}|${prior.subjectKey}`);
    const individual = input.individualQuotes?.has(p.id);
    const quote = individual ? input.individualQuotes!.get(p.id) ?? null
      : signal?.proposal?.content.action === p.content.action ? signal.proposal.quote : null;
    const review = signal ? { ...reviewFrom(signal, input.date), origin: prior.origin } : { ...prior, evaluatedAt: input.date };
    const baseline = prior.quote ?? prior.previousQuote ?? null;
    if (signal?.state === 'resolved' || signal?.state === 'blocked') {
      review.disposition = 'withdrawn';
      review.quote = null;
      review.previousQuote = baseline;
    } else if ((!signal && prior.origin !== 'requested') || signal?.state === 'unknown' || !quote) {
      review.disposition = 'unverified';
      review.quote = null;
      review.previousQuote = baseline;
      review.reason = signal?.state === 'unknown' ? signal.reason : 'I dati attuali non bastano a verificare la misura.';
    } else {
      review.quote = quote;
      if (prior.disposition === 'needs_review' || (baseline && baseline.fingerprint !== quote.fingerprint)) {
        review.disposition = 'needs_review';
        review.previousQuote = prior.disposition === 'needs_review' ? prior.previousQuote ?? baseline : baseline;
      } else {
        review.disposition = 'current';
      }
    }
    if (JSON.stringify(prior) !== JSON.stringify(review)) updates.push({ id: p.id, review });
  }
  const signed = new Set(input.signedTexts.map(text => text.trim()));
  for (const seat of CABINET_SEATS) {
    const seatRows = input.rows.filter(row => row.scope.seat === seat);
    if (active.some(p => p.scope.seat === seat && p.review?.origin !== 'requested'
      && !updates.some(update => update.id === p.id && update.review.disposition === 'withdrawn'))) {
      assessments.push({ seat, reason: 'Una proposta spontanea è già in esame.' });
      continue;
    }
    const found = signals.find(s => s.seat === seat && s.state === 'present' && s.proposal
      && !signed.has(s.proposal.content.action.trim()) && !seatRows.some(p => {
        if (p.status === 'signed') return p.content.action === s.proposal!.content.action;
        if (isOpenCouncilProposal(p)) return p.review?.subjectKey === s.subjectKey || p.content.action === s.proposal!.content.action;
        return p.review ? p.review.subjectKey === s.subjectKey && p.review.evidenceKey === s.evidenceKey
          : p.intentKey === normalizeCouncilIntentKey(s.proposal!.intentKey);
      }));
    if (!found?.proposal) {
      assessments.push({ seat, reason: 'Nessuna nuova misura sostenuta dai dati attuali o già trattata.' });
      continue;
    }
    const intent = normalizeCouncilIntentKey(found.proposal.intentKey);
    // Le chiavi tipizzate legacy sono anche prove di esecuzione: non cambiarle.
    if (seatRows.some(p => p.intentKey === intent) && seat === 'tesoro') {
      assessments.push({ seat, reason: 'La misura tipizzata risulta già trattata nel registro.' });
      continue;
    }
    const intentKey = seatRows.some(p => p.intentKey === intent) ? `${intent} ${found.evidenceKey}`.slice(0, 230) : intent;
    creates.push({ seat, intentKey, content: found.proposal.content, review: reviewFrom(found, input.date) });
    assessments.push({ seat, reason: found.reason });
  }
  return { updates, creates, assessments };
}
