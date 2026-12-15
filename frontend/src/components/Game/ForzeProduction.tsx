/**
 * Forze — «Produci / Importa» (P0).
 * =================================
 * Il catalogo militare con **selettore di quantità**: costo e tempo prima della
 * conferma, un solo pezzo non è più l'unica scelta. Costruire apre un ordine di
 * produzione (consegna alla fine dei lavori); importare consegna subito.
 */
import React from 'react';
import type { ArsenalResponse } from '../../services/api';
import { formatNumber } from '../../utils/format';

export interface ForzeProductionProps {
  arsenal?: ArsenalResponse | null;
  onProcure: (mode: 'build' | 'buy', equipmentId: string, quantity: number) => Promise<void>;
}

export function ForzeProduction({ arsenal, onProcure }: ForzeProductionProps) {
  const [quantity, setQuantity] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  const catalog = (arsenal?.catalog ?? []).filter(item => item.canBuild || item.canBuy);

  const amountOf = (id: string) => Math.max(1, Math.floor(Number(quantity[id]) || 1));
  const run = async (mode: 'build' | 'buy', id: string) => {
    setBusy(`${mode}:${id}`);
    setMessage(null);
    try {
      await onProcure(mode, id, amountOf(id));
      setMessage(`${mode === 'build' ? 'Produzione avviata' : 'Importazione consegnata'}: ${formatNumber(amountOf(id))} × pezzo.`);
    } catch {
      setMessage('Operazione non riuscita: il motore non ha applicato nulla.');
    } finally {
      setBusy(null);
    }
  };

  if (catalog.length === 0) return <p className="forze-hint">Il catalogo non è disponibile per questa partita.</p>;

  return (
    <section className="forze-production" aria-label="Produci o importa equipaggiamento">
      <header>
        <h4>Produci / Importa</h4>
        <p className="forze-hint">
          Scegli la quantità: il costo è quello del motore (cassa o debito entro il tetto).
          La costruzione consegna alla fine dei lavori, l’importazione subito.
        </p>
      </header>
      <div className="forze-table-wrap forze-desktop-only">
        <table className="forze-table">
          <thead>
            <tr>
              <th scope="col">Equipaggiamento</th>
              <th scope="col">Categoria</th>
              <th scope="col" className="num">In deposito</th>
              <th scope="col" className="num">Costo unitario</th>
              <th scope="col" className="num">Quantità</th>
              <th scope="col">Azione</th>
            </tr>
          </thead>
          <tbody>
            {catalog.map(item => (
              <tr key={item.id}>
                <th scope="row">{item.name}</th>
                <td>{item.domain} · {item.category}</td>
                <td className="num">{formatNumber(arsenal?.stockpile?.[item.id] ?? 0)}</td>
                <td className="num">{formatNumber(Math.round((item.canBuild ? item.buildCostMln : item.buyCostMln) * 100) / 100)} mln</td>
                <td className="num">
                  <input
                    type="number"
                    min={1}
                    aria-label={`Quantità di ${item.name}`}
                    value={quantity[item.id] ?? '1'}
                    onChange={event => setQuantity({ ...quantity, [item.id]: event.target.value })}
                  />
                </td>
                <td className="forze-production-actions">
                  {item.canBuild && (
                    <button type="button" disabled={busy !== null} onClick={() => { void run('build', item.id); }}>Produci</button>
                  )}
                  {item.canBuy && (
                    <button type="button" disabled={busy !== null} onClick={() => { void run('buy', item.id); }}>Importa</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="forze-production-cards forze-mobile-only" aria-label="Catalogo produzione e importazione">
        {catalog.map(item => {
          const cost = Math.round((item.canBuild ? item.buildCostMln : item.buyCostMln) * 100) / 100;
          return (
            <li key={item.id} className="forze-production-card">
              <span className="forze-card-kicker">{item.domain} · {item.category}</span>
              <div className="forze-card-name">{item.name}</div>
              <dl className="forze-production-figures">
                <div><dt>In deposito</dt><dd>{formatNumber(arsenal?.stockpile?.[item.id] ?? 0)}</dd></div>
                <div><dt>Costo unitario</dt><dd>{formatNumber(cost)} mln</dd></div>
              </dl>
              <div className="forze-production-controls">
                <label className="forze-number-field">
                  <span className="visually-hidden">Quantità di {item.name}</span>
                  <input
                    type="number"
                    min={1}
                    inputMode="numeric"
                    value={quantity[item.id] ?? '1'}
                    onChange={event => setQuantity({ ...quantity, [item.id]: event.target.value })}
                  />
                  <span className="forze-input-unit" aria-hidden="true">pz</span>
                </label>
                <div className="forze-production-actions">
                  {item.canBuild && (
                    <button type="button" disabled={busy !== null} onClick={() => { void run('build', item.id); }}>Produci</button>
                  )}
                  {item.canBuy && (
                    <button type="button" disabled={busy !== null} onClick={() => { void run('buy', item.id); }}>Importa</button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {message && <p className="forze-message" role="status">{message}</p>}
    </section>
  );
}

export default ForzeProduction;
