/**
 * World Story — P1 Forze: scheda Aeronautica (Task F2)
 * ==================================================
 * Sola lettura, dentro il modulo Forze esistente (nessun sesto modulo):
 * elenca gli **aeromobili** del catalogo con totale nazionale, quota nel
 * deposito e quote già assegnate a reparti di terra da salvataggi precedenti.
 *
 * Non crea squadriglie, non mostra personale o spesa e non offre azioni: il
 * motore non modella queste operazioni e la scheda non le inventa.
 */
import type { AirArmView } from './airArm';
import { formatNumber } from '../../utils/format';

export function AirArmPanel({ view }: { view: AirArmView | null | undefined }) {
  if (!view) return null;
  return (
    <section className="air-arm-panel" aria-labelledby="air-arm-title">
      <header className="air-arm-panel-head">
        <h4 id="air-arm-title">Aeronautica</h4>
        <p className="air-arm-note" id="air-arm-note">{view.note}</p>
      </header>

      {view.hasSplit && (
        <dl className="obj-facts wide air-arm-totals">
          <div>
            <dt>Totale aeromobili</dt>
            <dd>{formatNumber(view.total)}</dd>
          </div>
          <div>
            <dt>In deposito</dt>
            <dd>{formatNumber(view.inDepot)}</dd>
          </div>
          <div className={view.legacyAssigned ? 'tone-warning' : ''}>
            <dt>Assegnati a terra</dt>
            <dd>{formatNumber(view.assigned)}</dd>
          </div>
        </dl>
      )}

      <div className="air-arm-table-wrap">
        <table className="air-arm-table" aria-describedby="air-arm-note">
          <caption className="visually-hidden">Aeromobili per tipo, deposito e assegnazioni</caption>
          <thead>
            <tr>
              <th scope="col">Aeromobile</th>
              {view.hasSplit && <th scope="col" className="num">Deposito</th>}
              {view.hasSplit && <th scope="col" className="num">A terra</th>}
              <th scope="col" className="num">Totale</th>
            </tr>
          </thead>
          <tbody>
            {view.items.map(item => (
              <tr key={item.id}>
                <th scope="row">
                  {item.label}
                  <span className="air-arm-category">{item.category}</span>
                </th>
                {view.hasSplit && <td className="num">{formatNumber(item.inDepot)}</td>}
                {view.hasSplit && (
                  <td className={`num ${(item.assigned ?? 0) > 0 ? 'tone-warning' : ''}`}>
                    {formatNumber(item.assigned)}
                  </td>
                )}
                <td className="num">{formatNumber(item.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default AirArmPanel;
