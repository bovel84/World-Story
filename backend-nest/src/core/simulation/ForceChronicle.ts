/**
 * Voce di cronaca di un ordine di forza eseguito (ricevuta del motore).
 * Una sola funzione condivisa fra la persistenza del turno e la lettura
 * immediata della timeline: stessa voce, stesso id `force-<ricevuto>`, così
 * non compare due volte quando il turno viene poi salvato.
 */
export interface ForceChronicleReceipt {
  id: string;
  gameDate: string;
  title: string;
  status: string;
  summary: string;
  costMld: number;
  timing: string;
  source: string;
  rows: Array<{ label: string; before: number; after: number; unit: string }>;
}

export interface ForceChronicleEvent {
  id: string;
  date: string;
  headline: string;
  detail: string;
}

const number = (row: { unit: string }, value: number) => row.unit === 'mld'
  ? `${value.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} mld`
  : Math.round(value).toLocaleString('it-IT');

export function forceChronicleEvent(receipt: ForceChronicleReceipt): ForceChronicleEvent {
  const changed = receipt.rows.filter(row => row.before !== row.after).slice(0, 6);
  const diff = changed.map(row => `${row.label} ${number(row, row.before)} → ${number(row, row.after)}`).join(' · ');
  const cost = receipt.costMld > 0 ? `costo ${receipt.costMld.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} mld` : 'costo 0';
  const origin = receipt.source === 'chat' ? 'ordine dal Ministro della Guerra' : receipt.source === 'atto' ? 'atto firmato' : 'modulo Forze';
  const stateLabel = receipt.status === 'parziale' ? ' (parziale)' : receipt.status === 'in_corso' ? ' (in corso)' : '';
  const costCap = `${cost[0].toUpperCase()}${cost.slice(1)}`;
  return {
    id: `force-${receipt.id}`,
    date: receipt.gameDate,
    headline: `Forze — ${receipt.title}${stateLabel}: ${receipt.summary} Verifica: ${diff || 'nessuna variazione numerica'}. ${costCap}, ${receipt.timing} (${origin}).`,
    detail: `${receipt.summary}\n\nVerifica del motore: ${diff || 'nessuna variazione numerica'}.\n${cost}, ${receipt.timing}. Origine: ${origin}, ${receipt.gameDate}.`,
  };
}
