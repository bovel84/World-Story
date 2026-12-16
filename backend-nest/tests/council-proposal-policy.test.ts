import { describe, expect, it } from 'vitest';
import { CABINET_SEATS } from '../src/core/government/Cabinet';
import { evaluateCouncilProposals, type CouncilProposalSignal } from '../src/core/government/CouncilProposalPolicy';
import type { CouncilProposal } from '../src/core/government/CouncilProposal';

const content = { title: 'Rivedere il cantiere', problem: 'La cassa non copre il preventivo.',
  action: 'Ridimensionare il cantiere registrato.', cost: '2 mld', expectedEffect: 'Una fase finanziata', risk: 'Ritardo' };
const quote = { cost: '2 mld', duration: '20 giorni', effect: 'Una fase finanziata', fingerprint: 'quote-2' };
const review = { origin: 'spontaneous' as const, subjectKey: 'work:1', priority: 3, evaluatedAt: '2000-01-01',
  evidence: ['Saldo –2 mld'], evidenceKey: 'alto', disposition: 'current' as const, reason: 'Saldo –2 mld', quote, policyVersion: 1 };
const open: CouncilProposal = { id: 'preserved', scope: { gameId: 'g', branchId: 'b', seat: 'lavori', mandate: 'lavori@ITA:m' },
  intentKey: 'work 1 phase', content, review, status: 'approved', version: 2,
  anchor: { turn: 1, date: '2000-01-01', worldRevision: 7 },
  createdBy: 'lavori', createdDate: '2000-01-01', changedBy: 'presidente', changedDate: '2000-01-01', actionId: null };
const observed: CouncilProposalSignal = { seat: 'lavori', subjectKey: 'work:1', state: 'present', priority: 1,
  evidence: ['Cassa in miglioramento'], evidenceKey: 'basso', reason: 'Rimane il carico del cantiere.',
  proposal: { intentKey: 'work 1 phase', content, quote } };

function day20(signal?: CouncilProposalSignal, rows: CouncilProposal[] = [open]) {
  return evaluateCouncilProposals({ date: '2000-01-20', signals: signal ? [signal] : [], rows, signedTexts: [] });
}

describe('Proposte contestuali: dal giorno 1 al giorno 20', () => {
  it('mantiene l’identità e l’approvazione se cambia solo la priorità', () => {
    expect(day20(observed).updates).toEqual([expect.objectContaining({ id: 'preserved', review: expect.objectContaining({
      disposition: 'current', priority: 1, evaluatedAt: '2000-01-20', reason: 'Rimane il carico del cantiere.',
    }) })]);
    expect(day20(observed).creates).toEqual([]);
  });
  it('assenza della prova e risoluzione dimostrata non sono lo stesso esito', () => {
    expect(day20().updates[0]?.review.disposition).toBe('unverified');
    const resolved = day20({ ...observed, state: 'resolved', reason: 'Il cantiere è concluso.' });
    expect(resolved.updates[0]?.review).toMatchObject({ disposition: 'withdrawn', reason: 'Il cantiere è concluso.', evaluatedAt: '2000-01-20' });
    expect(resolved.creates).toEqual([]);
  });
  it('chiede una nuova approvazione se la durata cambia, mostrando le due quote', () => {
    const later = { ...quote, duration: '50 giorni', fingerprint: 'quote-2-slow' };
    const signal = { ...observed, proposal: { intentKey: 'work 1 phase', content, quote: later } };
    expect(day20(signal).updates[0]?.review).toMatchObject({ disposition: 'needs_review', quote: later, previousQuote: quote });
  });
  it('valuta le sette sedie ma non crea righe fittizie né ripete un rifiuto invariato', () => {
    const plan = day20({ ...observed, evidenceKey: review.evidenceKey }, [{ ...open, status: 'rejected' }]);
    expect(plan.assessments.map(a => a.seat)).toEqual([...CABINET_SEATS]);
    expect(plan.creates).toEqual([]);
    expect(day20(observed, [{ ...open, status: 'signed', actionId: 'order' }]).updates).toEqual([]);
  });
});
