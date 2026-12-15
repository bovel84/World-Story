/**
 * Forze — «Arruola / Richiama» (P1).
 * ==================================
 * Il richiamo usa la stessa funzione del consigliere: nessun numero inventato.
 * L'anteprima è PRIMA→DOPO (uomini in armi invariati, riserva su, bacino giù),
 * con costo calcolato sui conti del paese e tempo dichiarato dal motore.
 */
import React from 'react';
import type { ArsenalResponse, ForceRecallPreview, ForceRecallResult } from '../../services/api';
import { formatNumber } from '../../utils/format';

export interface ForzeRecallProps {
  arsenal?: ArsenalResponse | null;
  onRecall?: (men: number, dryRun?: boolean) => Promise<ForceRecallPreview | ForceRecallResult>;
}

export function ForzeRecall({ arsenal, onRecall }: ForzeRecallProps) {
  const [men, setMen] = React.useState('');
  const [preview, setPreview] = React.useState<ForceRecallPreview | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const quantity = Math.max(0, Math.floor(Number(men) || 0));
  const run = async (dryRun: boolean) => {
    if (!onRecall || quantity <= 0) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await onRecall(quantity, dryRun);
      if (dryRun) {
        setPreview(result as ForceRecallPreview);
      } else {
        const applied = result as ForceRecallResult;
        if (applied.blocked) setMessage(applied.blockedReason || 'Richiamo non applicato.');
        else {
          setMessage(applied.note || 'Richiamo eseguito.');
          setPreview(null);
          setMen('');
        }
      }
    } catch (error: any) {
      setMessage(String(error?.message || 'Richiamo non riuscito.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="forze-card forze-recall" aria-labelledby="forze-recall-title">
      <h4 id="forze-recall-title">Arruola / Richiama</h4>
      <p className="forze-hint">
        Richiama dal bacino mobilitabile gli uomini che diventano riserva addestrata.
        Non è una leva di nuovi soldati: il richiamo non aumenta gli uomini in armi,
        li rende disponibili per i reparti.
      </p>
      <label className="forze-field">
        <span>Uomini da richiamare <small>riserva disponibile {formatNumber(Number(arsenal?.manpower?.availableReserve ?? 0))}</small></span>
        <input
          type="number"
          min={0}
          inputMode="numeric"
          value={men}
          placeholder="0"
          onChange={event => { setMen(event.target.value); setPreview(null); setMessage(null); }}
        />
      </label>
      <div className="forze-actions">
        <button type="button" className="forze-secondary" disabled={busy || quantity <= 0 || !onRecall} onClick={() => run(true)}>
          Anteprima
        </button>
        <button type="button" className="forze-primary" disabled={busy || quantity <= 0 || !onRecall} onClick={() => run(false)}>
          Conferma richiamo
        </button>
      </div>
      {message && <p className="forze-hint" role="status">{message}</p>}
      {preview && (
        <>
          <p className="forze-hint">{preview.summary}</p>
          {preview.blockers.length > 0 && (
            <ul className="forze-blockers">
              {preview.blockers.map(reason => <li key={reason}>⛔ {reason}</li>)}
            </ul>
          )}
          <div className="forze-table-wrap">
            <table className="forze-table">
              <thead><tr><th scope="col">Voce</th><th scope="col" className="num">Prima</th><th scope="col" className="num">Dopo</th></tr></thead>
              <tbody>
                {preview.rows.map(row => (
                  <tr key={row.label}>
                    <th scope="row">{row.label}</th>
                    <td className="num">{row.unit === 'mld' ? row.before.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 }) : formatNumber(row.before)}</td>
                    <td className="num">{row.unit === 'mld' ? row.after.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 }) : formatNumber(row.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="forze-hint">
            Costo: {preview.costMld === null ? '—' : `${preview.costMld.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} mld`} ·
            Tempo: {(preview.timeDays ?? 0) <= 0 ? ' immediato (nessuna attesa di addestramento)' : ` ${formatNumber(preview.timeDays ?? 0)} giorni`}.
          </p>
          {preview.notes.map(note => <p key={note} className="forze-hint">{note}</p>)}
        </>
      )}
    </article>
  );
}
