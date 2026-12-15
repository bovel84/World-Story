/**
 * Forze — registro degli ordini (P0 costi e cronaca coerenti).
 * ===========================================================
 * Ogni operazione eseguita (chat, atto firmato, pulsanti di Forze) lascia una
 * ricevuta: diff PRIMA→DOPO letto dal motore, costo addebitato e durata reale.
 * Gli ordini respinti restano qui con la causa, ma non diventano cronaca.
 */
import React from 'react';
import type { ForceReceiptPayload } from '../../services/api';
import { formatDateLong, formatNumber } from '../../utils/format';

const SOURCE: Record<ForceReceiptPayload['source'], string> = {
  chat: 'Ministro della Guerra',
  atto: 'Atto firmato',
  forze: 'Modulo Forze',
};
const STATUS: Record<ForceReceiptPayload['status'], string> = {
  eseguito: 'Eseguito',
  in_corso: 'In corso',
  parziale: 'Parziale',
  respinto: 'Respinto',
};

export const receiptValue = (value: number, unit: string): string => unit === 'mld'
  ? `${value.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} mld`
  : formatNumber(Math.round(value));

export const receiptCost = (costMld: number): string => (costMld > 0
  ? `${costMld.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} mld`
  : '0');

export function ForzeReceipts({ receipts }: { receipts?: ForceReceiptPayload[] | null }) {
  if (!receipts || receipts.length === 0) {
    return <p className="forze-hint">Nessun ordine registrato: ogni operazione eseguita comparirà qui con costo, durata e verifica.</p>;
  }
  return (
    <ol className="forze-receipts" aria-label="Registro degli ordini di forza">
      {receipts.map(receipt => {
        const changed = receipt.rows.filter(row => row.before !== row.after);
        return (
          <li key={receipt.id} className={`forze-receipt status-${receipt.status}`}>
            <div className="forze-receipt-head">
              <span className={`forze-receipt-status status-${receipt.status}`}>{STATUS[receipt.status]}</span>
              <strong>{receipt.title}</strong>
            </div>
            <p className="forze-receipt-summary">{receipt.summary}</p>
            <p className="forze-receipt-meta">
              {formatDateLong(receipt.gameDate)} · {SOURCE[receipt.source]} · costo {receiptCost(receipt.costMld)} · {receipt.timing}
            </p>
            {changed.length > 0 && (
              <details className="forze-receipt-diff">
                <summary>Verifica del motore ({changed.length})</summary>
                <ul>
                  {changed.map(row => (
                    <li key={row.label}><span>{row.label}</span><span className="num">{receiptValue(row.before, row.unit)} → {receiptValue(row.after, row.unit)}</span></li>
                  ))}
                </ul>
              </details>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export default ForzeReceipts;
