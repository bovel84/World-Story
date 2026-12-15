/**
 * World Story — WS-GOVOFFICE-03: il Registro degli atti (prima schermata)
 * ======================================================================
 * L'autore: «gli ordini registrati non si devono vedere nella pagina di dialogo
 * con il ministro. Possiamo immaginare gli ordini nella prima schermata come
 * magari un registro ufficiale con la firma del presidente.»
 *
 * Questo è quel registro. Non è una lista di lavoro — non si modifica, non si
 * rimuove, non si spunta: è la **lettura** degli atti che il governo ha
 * deliberato e che attendono il turno. Per cambiarli si torna in seduta dal
 * ministro, dove l'ordine nasce.
 *
 * Task D2 — le prove tipizzate del Tesoro hanno un posto qui, ma non
 * sostituiscono la coda:
 *
 *  · una riga per `actionId`, non due: un atto pendente e la sua ricevuta sono
 *    la stessa storia, non due atti;
 *  · «In coda» è la firma accodata, non un effetto: nessun numero e nessuna
 *    data promessa finché non esiste una ricevuta;
 *  · «Applicato il …» usa solo la data e i saldi persistiti nella ricevuta;
 *  · «Non applicato» è uno skip reale, senza inventare cassa o debito;
 *  · una prova rimasta dopo il ritiro dell'ordine si legge nella sua sezione,
 *    senza risuscitare l'ordine ritirato né dedurre un esito dalla sparizione.
 *
 * Tre cose dette apertamente, perché un registro ufficiale non bluffa:
 *
 *  · **il motore non ha un nome di persona.** Non esiste un «Presidente Mario
 *    Rossi»: l'unico nome autorevole è quello dello **Stato** (`nationalName`).
 *    La firma quindi è d'ufficio — «Il Presidente del Consiglio» — e quando il
 *    nome dello Stato non è pubblicato la riga «Per il Governo di …» **si
 *    omette** invece di inventarla (`isNameUnknown`);
 *  · **la data è quella corrente di gioco**, non la data del singolo atto. Il
 *    motore registra `{ id, text }` e basta: sedia e data per atto non esistono,
 *    e non si deducono;
 *  · **la firma sta in calce, una volta sola**, come in un registro rilegato:
 *    ripeterla per ogni atto suggerirebbe diciassette firme che nessuno ha
 *    messo.
 */

import { formatDateLong, formatDateNumeric, formatDecimal, formatNumber } from '../../utils/format';
import type {
  CouncilProposalExecution,
  CouncilProposalView,
  ForceReceiptPayload,
} from '../../services/api';
import { isNameUnknown } from './polityName';

export interface OrderRegisterOrder {
  id: string;
  text: string;
}

export interface OrderRegisterProps {
  /** Gli atti in attesa del turno, nell'ordine in cui il governo li ha deliberati. */
  orders: OrderRegisterOrder[];
  /**
   * Le prove tipizzate dello stesso scope. Sono unite alla coda per `actionId`:
   * non si sommano a essa e non creano righe per un atto che non esiste.
   */
  treasuryActs?: CouncilProposalExecution[];
  /** Le proposte dello stesso scope, per dare un testo alle prove senza coda. */
  proposals?: CouncilProposalView[];
  /** Il nome dello Stato che firma (da `nationalName`; può essere non noto). */
  nationalName: string;
  /** La data corrente di gioco (ISO), per la firma. */
  date?: string | null;
  /** Identità dello scope letto: cambia con partita/ramo/turno/mandato. */
  scopeKey?: string;
  /**
   * Ritirare un atto **prima** che il tempo avanzi. È l'unico modo di togliere
   * un ordine dalla coda: la coda non si mostra più nella seduta. Passa da
   * `removeQueuedAction` (rotta del motore), non da una mutazione locale.
   */
  onWithdraw?: (id: string) => void | Promise<void>;
  /**
   * Gli ordini di forza firmati ed eseguiti dal motore (ricevute persistenti):
   * lo stesso registro del modulo Forze, con data, costo e stato. Un atto
   * eseguito non sparisce dal registro: cambia stato.
   */
  receipts?: readonly ForceReceiptPayload[] | null;
}

const RECEIPT_STATE: Record<ForceReceiptPayload['status'], string> = {
  eseguito: 'Completato',
  in_corso: 'In corso',
  parziale: 'Parziale',
  respinto: 'Respinto',
};

function receiptStateLabel(receipt: ForceReceiptPayload): string {
  return RECEIPT_STATE[receipt.status] ?? receipt.status;
}

interface RegisterRow {
  id: string;
  text: string;
  execution: CouncilProposalExecution | null;
  /** La riga è ancora nella coda letta: solo allora «In coda» è una prova. */
  inQueue: boolean;
  /** La prova non ha più un ordine pendente: è storia, non un atto ritirabile. */
  orphan: boolean;
}

/**
 * L'etichetta dipende dalla coda, non dalla prova. Una prova `queued` che non
 * è più nella coda NON è «In coda»: è un'esecuzione non verificata e non prova
 * nemmeno un ritiro esplicito. `planned`/`unknown` non sono pagamenti.
 */
function executionLabel(execution: CouncilProposalExecution | null, inQueue: boolean): string {
  if (!execution) {
    return inQueue ? 'In coda' : 'Non risulta in coda: esecuzione non verificata';
  }
  switch (execution.state) {
    case 'applied':
      return execution.receipt && execution.appliedDate
        ? `Applicato il ${formatDateNumeric(execution.appliedDate) || execution.appliedDate}`
        : 'Applicato, ma la ricevuta non è leggibile';
    case 'skipped':
      return 'Non applicato';
    case 'unknown':
      return inQueue ? 'In coda · nessuna prova dell’atto' : 'Non risulta più in coda: nessuna prova dell’atto';
    case 'planned':
      return inQueue ? 'In coda' : 'Non risulta in coda: esecuzione non verificata';
    case 'queued':
      return inQueue ? 'In coda' : 'Non risulta più in coda: esecuzione non verificata';
    default:
      return inQueue ? 'In coda' : 'Non risulta in coda: esecuzione non verificata';
  }
}

function movement(label: string, before: number, after: number): string {
  return `${label}: ${formatDecimal(after - before, 2)} mld `
    + `(da ${formatDecimal(before, 2)} a ${formatDecimal(after, 2)})`;
}

function ReceiptMovements({ execution }: { execution: CouncilProposalExecution }) {
  const receipt = execution.receipt;
  if (execution.state !== 'applied' || !receipt) return null;
  return (
    <div className="order-register-receipt" data-action-id={execution.actionId ?? ''}>
      <p>{movement('Cassa', receipt.cashBeforeMld, receipt.cashAfterMld)}</p>
      <p>{movement('Debito lordo', receipt.grossDebtBeforeMld, receipt.grossDebtAfterMld)}</p>
      <p>{movement('Debito netto', receipt.netDebtBeforeMld, receipt.netDebtAfterMld)}</p>
      <p>Risparmio annuo sugli interessi: {formatDecimal(receipt.annualSavingMld, 2)} mld.</p>
    </div>
  );
}

function mergeRows(
  orders: readonly OrderRegisterOrder[],
  treasuryActs: readonly CouncilProposalExecution[] | undefined,
  proposals: readonly CouncilProposalView[] | undefined,
): { pending: RegisterRow[]; evidence: RegisterRow[] } {
  const acts = (treasuryActs ?? []).filter(
    (execution): execution is CouncilProposalExecution => Boolean(execution && execution.actionId),
  );
  const byAction = new Map(acts.map(execution => [execution.actionId!, execution]));
  const pending = orders.map(order => ({
    id: order.id,
    text: order.text,
    execution: byAction.get(order.id) ?? null,
    inQueue: true,
    orphan: false,
  }));
  const pendingIds = new Set(pending.map(row => row.id));
  const evidence = [...byAction.values()]
    .filter(execution => !pendingIds.has(execution.actionId!))
    .map(execution => {
      const proposal = proposals?.find(candidate => candidate.actionId === execution.actionId);
      return {
        id: execution.actionId!,
        text: proposal?.content.action || proposal?.content.title || `Atto del Tesoro ${execution.actionId}`,
        execution,
        inQueue: false,
        orphan: true,
      };
    });
  return { pending, evidence };
}

export function OrderRegister({
  orders,
  treasuryActs,
  proposals,
  nationalName,
  date,
  scopeKey,
  onWithdraw,
  receipts = null,
}: OrderRegisterProps) {
  const nameKnown = !isNameUnknown(nationalName);
  const signedOn = formatDateNumeric(date);
  const { pending, evidence } = mergeRows(orders, treasuryActs, proposals);
  const executed = (receipts ?? []).filter(receipt => !!receipt && !!receipt.id);
  const empty = pending.length === 0 && evidence.length === 0 && executed.length === 0;

  return (
    <section className="order-register" aria-labelledby="order-register-title" data-scope={scopeKey ?? ''}>
      <header className="order-register-head">
        <h3 className="order-register-title" id="order-register-title">Registro degli atti</h3>
        <p className="order-register-sub">
          Gli atti deliberati con i ministri. Saranno eseguiti quando avanzi il
          tempo dalla data in alto: finché restano qui, non è passato nulla.
        </p>
      </header>

      {empty ? (
        <p className="order-register-empty" role="status">
          Nessun atto firmato. Entra da un ministro e concludi la seduta con un ordine.
        </p>
      ) : (
        <>
          {pending.length > 0 && (
            <ol className="order-register-list">
              {pending.map((order, index) => (
                <li
                  key={order.id}
                  className="order-register-act"
                  data-action-id={order.id}
                  data-execution-state={order.execution?.state ?? 'queued'}
                  data-in-queue={order.inQueue ? 'true' : 'false'}
                >
                  <span className="order-register-number">{index + 1}.</span>
                  <span className="order-register-text">{order.text}</span>
                  <span className={`order-register-state order-register-state-${order.execution?.state ?? 'queued'}`}>
                    {executionLabel(order.execution, order.inQueue)}
                  </span>
                  {order.execution && <ReceiptMovements execution={order.execution} />}
                  {/* Ritirare un atto: l'unico modo per non eseguirlo, finché il
                      tempo non è avanzato. Il gesto si chiama «ritira», come su un
                      registro — non «elimina», che è un gesto da lista di lavoro. */}
                  {onWithdraw && (
                    <button
                      type="button"
                      className="order-register-withdraw"
                      onClick={() => void Promise.resolve(onWithdraw(order.id)).catch(() => undefined)}
                      title="Ritira l'atto: non sarà eseguito al salto"
                      aria-label={`Ritira l'atto ${index + 1}`}
                    >
                      Ritira
                    </button>
                  )}
                </li>
              ))}
            </ol>
          )}

          {evidence.length > 0 && (
            <section className="order-register-evidence" aria-label="Prove degli atti del Tesoro">
              <h4 className="order-register-evidence-title">Prove degli atti del Tesoro</h4>
              <p className="order-register-evidence-note">
                Queste righe non risultano nella coda letta: non se ne deduce un ritiro esplicito
                né un esito. Lo stato viene solo dalla prova conservata.
              </p>
              <ol className="order-register-list order-register-evidence-list">
                {evidence.map((row, index) => (
                  <li
                    key={row.id}
                    className="order-register-act order-register-act-evidence"
                    data-action-id={row.id}
                    data-execution-state={row.execution?.state ?? 'unknown'}
                    data-in-queue={row.inQueue ? 'true' : 'false'}
                  >
                    <span className="order-register-number">{pending.length + index + 1}.</span>
                    <span className="order-register-text">{row.text}</span>
                    <span className={`order-register-state order-register-state-${row.execution?.state ?? 'unknown'}`}>
                      {executionLabel(row.execution, row.inQueue)}
                    </span>
                    {row.execution && <ReceiptMovements execution={row.execution} />}
                  </li>
                ))}
              </ol>
            </section>
          )}

          {executed.length > 0 && (
            <section className="order-register-executed" aria-label="Atti eseguiti">
              <h4 className="order-register-evidence-title">Atti eseguiti</h4>
              <ol className="order-register-list order-register-executed-list">
                {executed.map((receipt, index) => (
                  <li
                    key={receipt.id}
                    className="order-register-act order-register-act-executed"
                    data-receipt-id={receipt.id}
                    data-receipt-status={receipt.status}
                    data-receipt-source={receipt.source}
                  >
                    <span className="order-register-number">{pending.length + index + 1}.</span>
                    <span className="order-register-text">
                      <strong>{receipt.title}</strong> — {receipt.summary}
                      <span className="order-register-receipt-meta">
                        {' '}{formatDateLong(receipt.gameDate)} · costo {receipt.costMld > 0
                          ? `${receipt.costMld.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} mld`
                          : '0'} · {receipt.timing}
                      </span>
                    </span>
                    <span className={`order-register-state order-register-state-${receipt.status}`}>
                      {receiptStateLabel(receipt)}
                    </span>
                    {receipt.rows.filter(row => row.before !== row.after).length > 0 && (
                      <details className="order-register-receipt-details">
                        <summary>Verifica del motore</summary>
                        <ul>
                          {receipt.rows.filter(row => row.before !== row.after).map(row => (
                            <li key={row.label}>
                              {row.label}: {row.unit === 'mld'
                                ? `${row.before.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} → ${row.after.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} mld`
                                : `${formatNumber(row.before)} → ${formatNumber(row.after)}`}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </li>
                ))}
              </ol>
            </section>
          )}

          {/* La firma: in calce, una volta, come su un registro rilegato. */}
          <footer className="order-register-signature">
            {nameKnown && (
              <div className="order-register-signature-state">Per il Governo di{' '}<span className="order-register-signature-nation">{nationalName}</span></div>
            )}
            <div className="order-register-signature-office">Il Presidente del Consiglio</div>
            {signedOn && <div className="order-register-signature-date">{signedOn}</div>}
          </footer>
        </>
      )}
    </section>
  );
}

export default OrderRegister;
