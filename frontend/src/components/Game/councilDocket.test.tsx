import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CouncilJournalProposal, CouncilProposalsList, selectCouncilJournalProposal } from './CouncilDocket';
import type { CouncilProposalOfficeView, CouncilProposalView } from '../../services/api';

const proposal = (id: string, extra: Partial<CouncilProposalView> = {}): CouncilProposalView => ({
  id, seat: 'sanita', branchId: 'b', intentKey: id, createdBy: 'sanita', createdDate: '2000-01-01',
  changedBy: 'sanita', changedDate: '2000-01-20', status: 'proposed', version: 2,
  anchor: { turn: 1, date: '2000-01-20', worldRevision: 7 }, actionId: null, queueState: null, outcome: 'non_verificato',
  content: { title: id, problem: 'La stabilità è scesa.', action: 'Rivedere il sostegno mirato.',
    cost: '1 mld', expectedEffect: 'Sostegno più stabile', risk: 'Margine di cassa ridotto' }, ...extra,
});
const older = proposal('Vecchia ancora in esame', { review: {
  origin: 'requested', priority: 1, evaluatedAt: '2000-01-20', evidence: ['Stabilità 35/100'],
  disposition: 'needs_review', reason: 'Quota cambiata',
  quote: { fingerprint: 'new', cost: '2 mld', duration: '20 giorni', effect: 'Misura ridotta' },
  previousQuote: { fingerprint: 'old', cost: '1 mld', duration: '12 giorni', effect: 'Misura intera' },
} });
const newest = proposal('Altra proposta');
const withdrawn = proposal('Superata dal turno', { review: {
  origin: 'spontaneous', priority: 0, evaluatedAt: '2000-01-20', evidence: ['Emergenza finita'],
  disposition: 'withdrawn', reason: 'Emergenza finita', quote: null,
} });
const office: CouncilProposalOfficeView = { branchId: 'b', date: '2000-01-20', turn: 1, worldRevision: 7, queueVersion: 0,
  pendingCount: 2, rule: 'Decisione sui dati del mondo', assessments: [], proposals: [newest, older, withdrawn] };

describe('Registro unificato delle proposte', () => {
  it('apre la riga esatta, non l’ultima per ministro, anche per la Tavola', () => {
    const selected = selectCouncilJournalProposal(office.proposals, 'sanita', older.id);
    expect(selected?.id).toBe(older.id);
    const html = renderToStaticMarkup(<CouncilJournalProposal proposal={selected!} onDecide={() => {}} onSign={() => {}} />);
    expect(html).toContain('Vecchia ancora in esame');
    expect(html).not.toContain('Altra proposta');
    expect(html).toContain('2 mld');
    expect(html).toContain('20 giorni');
    expect(html).toContain('12 giorni');
    expect(html).toContain('Riapprova');
    expect(html).not.toContain('>Firma<');
  });
  it('mostra il ritiro nel registro ma non come proposta in attesa', () => {
    const html = renderToStaticMarkup(<CouncilProposalsList office={office} onOpen={() => {}} />);
    expect(html).toContain('2 in attesa');
    expect(html).toContain('Registro delle proposte');
    expect(html).toContain('Emergenza finita');
    expect(html).not.toContain('PROPOSTA DEL TESORO');
    expect(html).not.toContain('RICHIESTA DEL TESORO');
  });
});
