import db from '../database';
import { seatOfVoice } from '../core/government/Cabinet';
import { normalizeCouncilProposalContent, type CouncilProposal, type CouncilProposalAnchor, type CouncilProposalScope } from '../core/government/CouncilProposal';
import { evaluateCouncilProposals, type CouncilProposalPolicyInput, type CouncilProposalSignal } from '../core/government/CouncilProposalPolicy';
import type { CouncilProposalQuote } from '../core/government/CouncilProposalReview';
import type { GovernmentAgenda } from '../core/government/GovernmentAgenda';
import type { VerifiedWorldSnapshot } from '../core/government/VerifiedWorldSnapshot';
import { councilProposalRepository as journal } from '../repositories/council-proposal.repository';

const short = (s: string, count = 24) => s.trim().split(/\s+/).slice(0, count).join(' ').slice(0, 360);
const priority = (salience: string) => salience === 'critica' ? 3 : salience === 'urgente' ? 2 : 1;

/** Le voci di agenda sono segnali, non attestazioni di fattibilità o effetto. */
export function buildCouncilProposalSignals(input: {
  agenda: GovernmentAgenda;
  snapshot: VerifiedWorldSnapshot;
  rows: readonly CouncilProposal[];
  treasury?: CouncilProposalSignal;
  quoteCivil: (text: string, effect: string) => CouncilProposalQuote | null;
}): CouncilProposalSignal[] {
  const { snapshot } = input;
  const signals: CouncilProposalSignal[] = input.treasury ? [input.treasury] : [];
  for (const voice of input.agenda.voices) {
    const seat = seatOfVoice(voice);
    if (seat === 'tesoro') continue;
    const path = voice.paths.find(p => p.recommended && p.id !== 'hold') ?? voice.paths.find(p => p.id !== 'hold');
    const figures = voice.figures.filter(f => f.basis.kind === 'measured').map(f => short(`${f.label}: ${f.value} ${f.unit}`));
    if (!path || !figures.length) continue;
    const content = normalizeCouncilProposalContent({
      title: short(path.title, 8), problem: short(voice.because), action: short(path.detail), cost: null,
      expectedEffect: short(path.expected), risk: short(path.prerequisites.join('; ') || 'L’effetto atteso non è garantito.'),
    });
    // Un'opera senza dichiarazione e un ordine militare non tipizzato non sono atti generici.
    const quote = seat === 'guerra' || voice.work || seat === 'lavori' ? null : input.quoteCivil(content.action, content.expectedEffect!);
    signals.push({ seat, subjectKey: `agenda:${voice.id}`, state: 'present', priority: priority(voice.urgency),
      evidence: figures.slice(0, 6), evidenceKey: `${voice.id} ${voice.urgency} ${path.id}`.slice(0, 350), reason: short(voice.because),
      proposal: { intentKey: `agenda ${voice.id} ${path.id}`, content: { ...content, cost: quote?.cost ?? null }, quote } });
  }
  for (const relation of snapshot.diplomacy.relations ?? []) {
    if (!['hostile', 'enemy'].includes(relation.relationship)) continue;
    const name = relation.polityName ?? relation.polityId;
    const reason = `Il registro diplomatico segnala una relazione ostile con ${name}.`;
    signals.push({ seat: 'esteri', subjectKey: `relation:${relation.polityId}`, state: 'present', priority: 2,
      evidence: [short(reason)], evidenceKey: `relationship ${relation.polityId} hostile`, reason: short(reason),
      proposal: { intentKey: `esteri colloquio ${relation.polityId}`, quote: null, content: normalizeCouncilProposalContent({
        title: 'Aprire un canale diplomatico', problem: short(reason), action: short(`Avviare una consultazione diplomatica con ${name}.`),
        cost: null, expectedEffect: 'Aprire un confronto, senza presumere l’assenso della controparte.',
        risk: 'La controparte può rifiutare e gli impegni richiedono un atto distinto.',
      }) } });
  }
  for (const p of input.rows) {
    const subject = p.review?.subjectKey;
    if (!subject || signals.some(s => s.seat === p.scope.seat && s.subjectKey === subject)) continue;
    const relation = subject.startsWith('relation:')
      ? snapshot.diplomacy.relations?.find(r => `relation:${r.polityId}` === subject) : undefined;
    const fact = subject === 'agenda:education_condition' ? snapshot.facts.socialTension
      : subject === 'agenda:health_condition' ? snapshot.facts.stability : undefined;
    // Un record presente che cambia è una prova. Una relazione non restituita non è un trattato di pace.
    const reason = relation && !['hostile', 'enemy'].includes(relation.relationship)
      ? `Il registro non classifica più come ostile ${relation.polityName ?? relation.polityId}.`
      : subject === 'treasury:debt' && snapshot.economy.debt === 0
        ? 'Il motore non registra più debito lordo da rimborsare.' : null;
    if (reason) {
      signals.push({ seat: p.scope.seat, subjectKey: subject, state: 'resolved', priority: 0,
        evidence: [short(reason)], evidenceKey: `resolved ${subject}`, reason: short(reason) });
    } else if (fact) {
      // Una soglia di salienza non equivale alla scomparsa del problema.
      signals.push({ seat: p.scope.seat, subjectKey: subject, state: 'present', priority: 0,
        evidence: [short(`${fact.label}: ${fact.value}`)], evidenceKey: `ordinary ${subject}`,
        reason: short(`${fact.label}: ${fact.value}. Il segnale non supera più la soglia d’urgenza.`),
        proposal: { intentKey: p.intentKey, content: p.content, quote: input.quoteCivil(p.content.action, p.content.expectedEffect ?? '') } });
    }
  }
  return signals;
}

/** Registro e nota di rivalutazione entrano nello stesso commit. */
export function refreshCouncilProposals(input: CouncilProposalPolicyInput & {
  anchor: CouncilProposalAnchor;
  scope: (seat: CouncilProposalScope['seat']) => CouncilProposalScope;
  isCurrent: () => boolean;
}) {
  const plan = evaluateCouncilProposals(input);
  return db.transaction(() => {
    if (!input.isCurrent()) return null;
    const rows = new Map(input.rows.map(row => [row.id, row]));
    for (const update of plan.updates) {
      const p = rows.get(update.id)!;
      journal.applyReview({ id: p.id, scope: p.scope, version: p.version, anchor: input.anchor, review: update.review });
    }
    for (const candidate of plan.creates) {
      journal.create({ ...candidate, scope: input.scope(candidate.seat), anchor: input.anchor });
    }
    return plan.assessments;
  }).immediate();
}
