/**
 * Task D — date civili nei confini P2.
 *
 * La data del gioco è un giorno civile (YYYY-MM-DD): a schermo si legge
 * GG/MM/AAAA, mai ISO grezzo. Il timestamp di generazione non è una data di
 * gioco e non deve comparire al suo posto. Qui si verificano le superfici
 * visibili citate dal report: intestazione, seduta del Consiglio e Registro.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { formatDateNumeric } from '../../utils/format';
import { OrderRegister } from './OrderRegister';
import { CouncilRoomView } from './CouncilRoomView';
import { CouncilRoomBoard } from './CouncilRoomBoard';
import { createCouncilRoom } from './councilRoom';
import type { CouncilIssue, CouncilProposalExecution, CouncilProposalExecutionReceipt } from '../../services/api';

const RECEIPT: CouncilProposalExecutionReceipt = {
  actionId: 'act-1',
  polityId: 'ITA',
  signedDate: '1951-01-01',
  appliedDate: '1951-01-02',
  amountMld: 1,
  cashBeforeMld: 22.92,
  cashAfterMld: 21.92,
  grossDebtBeforeMld: 1249.14,
  grossDebtAfterMld: 1248.14,
  netDebtBeforeMld: 1226.22,
  netDebtAfterMld: 1226.22,
  annualInterestBeforeMld: 0.2,
  annualInterestAfterMld: 0.15,
  annualSavingMld: 0.05,
  retired: [],
};

const applied: CouncilProposalExecution = {
  state: 'applied',
  actionId: 'act-1',
  amountMld: 1,
  signedDate: '1951-01-01',
  appliedDate: '1951-01-02',
  receipt: RECEIPT,
};

const issue: CouncilIssue = {
  id: 'issue-date', title: 'La cassa regge?', question: 'Come procediamo?',
  origin: 'advisor', createdDate: '2000-06-01', verifiedFacts: [],
  suggestedMinisters: ['tesoro'], sourceRefs: [],
};

function councilView() {
  return renderToStaticMarkup(
    <CouncilRoomView
      room={{ ...createCouncilRoom({ id: 'c1', scopeKey: 'turn-1', initiatorMinister: 'tesoro' }), topic: 'La cassa regge?', participants: ['tesoro'] }}
      evidenceIndex={{}}
      onFocusEvidence={() => {}}
      nationalName="Italia"
      currentDate="2000-01-01"
      isMobile={false}
      busy={true}
      speaking="tesoro"
      streamText=""
      input=""
      target="council"
      onInput={() => {}}
      onTarget={() => {}}
      onSend={() => {}}
      onInterrupt={() => {}}
      onConvene={() => {}}
      onBack={() => {}}
      onClose={() => {}}
      onConclude={() => {}}
      onSheetChange={() => {}}
      board={null}
      draftPrepared={false}
    />,
  );
}

describe('Task D — date civili GG/MM/AAAA', () => {
  it('la data ISO diventa un giorno civile italiano', () => {
    expect(formatDateNumeric('2000-01-01')).toBe('01/01/2000');
    expect(formatDateNumeric('1951-12-31')).toBe('31/12/1951');
    expect(formatDateNumeric('non una data')).toBe('');
    expect(formatDateNumeric('')).toBe('');
  });

  it('la seduta del Consiglio mostra la data di gioco, non l’ISO', () => {
    const html = councilView();
    expect(html).toContain('01/01/2000');
    expect(html).not.toContain('2000-01-01');
  });

  it('il Registro firma con la data civile e conserva lo spazio prima del nome', () => {
    const html = renderToStaticMarkup(
      <OrderRegister orders={[{ id: 'act-1', text: 'Il Tesoro rimborsa.' }]} treasuryActs={[applied]} nationalName="Italia" date="1951-01-02" />,
    );
    expect(html).toContain('02/01/1951');
    expect(html).not.toContain('1951-01-02');
    expect(html).toContain('Applicato il 02/01/1951');
    // Il nome è reso con markup proprio, ma la parola resta separata.
    expect(html).toContain('Per il Governo di <span class="order-register-signature-nation">Italia</span>');
    expect(html).not.toContain('diItalia');
  });

  it('la Tavola del Consiglio formatta provenienza e scadenza del rapporto', () => {
    const fromIssue = createCouncilRoom({ id: 'issue-room', scopeKey: 'turn-1', initiatorMinister: 'tesoro', sourceIssue: issue });
    const issueHtml = renderToStaticMarkup(<CouncilRoomBoard room={fromIssue} />);
    expect(issueHtml).toContain('01/06/2000');
    expect(issueHtml).not.toContain('2000-06-01');

    const followUp = createCouncilRoom({
      id: 'follow-up-room', scopeKey: 'turn-1', initiatorMinister: 'tesoro',
      sourceFollowUp: {
        pressureId: 'p1', label: 'Rapporto sul confine', owner: 'guerra',
        dueDate: '2000-07-01', checks: [], outcome: [], originDecision: 'd1',
      },
    });
    const followUpHtml = renderToStaticMarkup(<CouncilRoomBoard room={followUp} />);
    expect(followUpHtml).toContain('01/07/2000');
    expect(followUpHtml).not.toContain('2000-07-01');
  });
});
