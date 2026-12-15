/**
 * Task D2 — il Registro degli atti legge le prove tipizzate del Tesoro.
 *
 * Regole: una sola riga per `actionId` (mai doppio conteggio), «In coda» per
 * l'atto firmato non ancora applicato, «Applicato il …» con i numeri realmente
 * persistiti nella ricevuta, «Non applicato» per lo skip. Una firma senza
 * ricevuta non mostra né effetto né data promessa.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { OrderRegister } from './OrderRegister';
import type {
  CouncilProposalExecution,
  CouncilProposalExecutionReceipt,
} from '../../services/api';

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
  retired: [{ id: 't1', label: 'Titolo 1', principalRetiredMld: 1, annualRatePct: 5 }],
};

function execution(state: CouncilProposalExecution['state'], extra: Partial<CouncilProposalExecution> = {}): CouncilProposalExecution {
  return {
    state,
    actionId: 'act-1',
    amountMld: state === 'planned' ? null : 1,
    signedDate: state === 'planned' ? null : '1951-01-01',
    appliedDate: state === 'applied' ? '1951-01-02' : null,
    receipt: state === 'applied' ? RECEIPT : null,
    ...extra,
  };
}

const render = (orders: Array<{ id: string; text: string }>, treasuryActs: CouncilProposalExecution[]) =>
  renderToStaticMarkup(<OrderRegister orders={orders} treasuryActs={treasuryActs} nationalName="Italia" date="1951-01-02" onWithdraw={() => undefined} />);

describe('OrderRegister — prove tipizzate del Tesoro', () => {
  it('un atto in coda resta «In coda», senza effetti o date promesse', () => {
    const html = render([{ id: 'act-1', text: 'Il Tesoro rimborsa 1,00 miliardi.' }], [execution('queued')]);
    expect(html).toContain('In coda');
    expect(html).not.toContain('Applicato il');
    expect(html).not.toContain('Cassa');
    expect(html).not.toContain('Debito lordo');
    expect(html.split('Il Tesoro rimborsa 1,00 miliardi.').length - 1).toBe(1);
  });

  it('un atto applicato mostra la data della ricevuta e i movimenti reali', () => {
    const html = render([{ id: 'act-1', text: 'Il Tesoro rimborsa 1,00 miliardi.' }], [execution('applied')]);
    expect(html).toContain('Applicato il 02/01/1951');
    expect(html).toContain('Cassa');
    expect(html).toContain('−1,00 mld');
    expect(html).toContain('21,92');
    expect(html).toContain('Debito lordo');
    expect(html).toContain('1.249,14');
    expect(html).toContain('Debito netto');
    expect(html).toContain('1.226,22');
    expect(html.split('Il Tesoro rimborsa 1,00 miliardi.').length - 1).toBe(1);
  });

  it('un atto non applicato è leggibile e non porta numeri di pagamento', () => {
    const html = render([{ id: 'act-1', text: 'Il Tesoro rimborsa 1,00 miliardi.' }], [execution('skipped')]);
    expect(html).toContain('Non applicato');
    expect(html).not.toContain('Applicato il');
    expect(html).not.toContain('Cassa');
  });

  it('una firma senza ricevuta non diventa un eseguito', () => {
    const html = render(
      [{ id: 'act-1', text: 'Il Tesoro rimborsa 1,00 miliardi.' }],
      [execution('unknown', { receipt: null, appliedDate: null })],
    );
    expect(html).toContain('nessuna prova');
    expect(html).not.toContain('Applicato il');
  });

  it('una prova pendente senza ordine non dice «In coda»: non è in coda e non è verificata', () => {
    const html = render([], [execution('queued')]);
    expect(html).toContain('Prove degli atti del Tesoro');
    expect(html).toContain('Non risulta più in coda: esecuzione non verificata');
    expect(html).not.toContain('In coda</span>');
    // La sparizione dalla coda NON è la prova di un ritiro esplicito.
    expect(html).toContain('non se ne deduce un ritiro esplicito');
  });

  it('lo stesso atto ancora in coda resta «In coda»', () => {
    const html = render([{ id: 'act-1', text: 'Il Tesoro rimborsa 1,00 miliardi.' }], [execution('queued')]);
    expect(html).toContain('In coda');
    expect(html).not.toContain('Non risulta più in coda');
  });

  it('la prova di un ordine ritirato non raddoppia la riga e non inventa uno stato', () => {
    const html = render([], [execution('applied')]);
    expect(html).toContain('Prove degli atti del Tesoro');
    expect(html).toContain('Applicato il 02/01/1951');
    expect(html.split('Applicato il 02/01/1951').length - 1).toBe(1);
  });

  it('le azioni ordinarie restano nel registro con il loro ritiro', () => {
    const html = render([{ id: 'ordinary-1', text: 'Costruire una scuola.' }], []);
    expect(html).toContain('Costruire una scuola.');
    expect(html).toContain('Ritira');
    expect(html).toContain('In coda');
  });

  it('leggere un nuovo scope senza prove non conserva la ricevuta precedente', () => {
    const html = render([], []);
    expect(html).not.toContain('Applicato il');
    expect(html).not.toContain('1.249,14');
  });
});

describe('Registro degli atti — ordini di forza eseguiti', () => {
  const base = { nationalName: 'Repubblica Italiana', date: '2000-01-20', scopeKey: 's' };
  const receipt = {
    id: 'r1', gameDate: '2000-01-13', turn: 3, source: 'atto' as const, status: 'eseguito' as const,
    title: 'Fusione di reparti',
    summary: '«2ª Brigata corazzata» fusa in «1ª Brigata corazzata»: 31.160 uomini e dotazione sommati.',
    rows: [{ label: 'Reparti', before: 12, after: 11, unit: 'numero' }, { label: 'Tesoreria', before: 23.4, after: 23.208, unit: 'mld' }],
    costMld: 0.192, timing: 'effetto immediato', chronicledTurn: 4, createdAt: '',
  };

  it('un atto eseguito resta nel registro con data italiana, costo e stato (mai «Nessun atto firmato»)', () => {
    const html = renderToStaticMarkup(<OrderRegister orders={[]} receipts={[receipt]} {...base} />);
    expect(html).not.toContain('Nessun atto firmato');
    expect(html).toContain('Atti eseguiti');
    expect(html).toContain('Fusione di reparti');
    expect(html).toContain('13 gennaio 2000');
    expect(html).toContain('costo 0,192 mld');
    expect(html).toContain('Completato');
    expect(html).toContain('Reparti: 12 → 11');
    expect(html).not.toContain('2000-01-13');
  });

  it('un ordine di produzione in corso dice «In corso» con la data prevista', () => {
    const html = renderToStaticMarkup(<OrderRegister orders={[]} {...base} receipts={[{ ...receipt, id: 'r2', status: 'in_corso', title: 'Ordine di produzione avviato', summary: '10 × Carri armati in produzione.', timing: 'in corso — consegna prevista 1 marzo 2000' }]} />);
    expect(html).toContain('In corso');
    expect(html).toContain('consegna prevista 1 marzo 2000');
  });

  it('senza atti né ricevute resta il messaggio vuoto', () => {
    const html = renderToStaticMarkup(<OrderRegister orders={[]} receipts={[]} {...base} />);
    expect(html).toContain('Nessun atto firmato');
  });
});
