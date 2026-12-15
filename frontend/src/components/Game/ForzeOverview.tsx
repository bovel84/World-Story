/**
 * Forze — i numeri in testa (P0).
 * ===============================
 * Prima schermata del modulo: uomini, armi e forze dispiegate senza aprire
 * sottomenu, con la prontezza spiegata e le due azioni primarie
 * («Organizza forze», «Produci / Importa»).
 */
import React from 'react';
import type { ArsenalResponse, ForceRecallPreview, ForceRecallResult, OrganizationRequest } from '../../services/api';
import { formatNumber } from '../../utils/format';
import { displayPlaceName } from '../../utils/displayNames';
import { forzeOverview, weaponGroups } from './forzeOverviewModel';
import { ForzeOrganize } from './ForzeOrganize';
import { ForzeProduction } from './ForzeProduction';
import { ForzeRecall } from './ForzeRecall';
import { ForzeReceipts } from './ForzeReceipts';
import { useIsMobile } from '../../hooks/useIsMobile';
import type { Region } from '../../types';

export interface ForzeOverviewProps {
  arsenal?: ArsenalResponse | null;
  regions?: Region[];
  onOrganize?: (request: OrganizationRequest) => Promise<import('../../services/api').OrganizationImpactPayload>;
  onProcure?: (mode: 'build' | 'buy', equipmentId: string, quantity: number) => Promise<void>;
  onRecall?: (men: number, dryRun?: boolean) => Promise<ForceRecallPreview | ForceRecallResult>;
  /** Registro degli ordini di forza (ricevute del motore). */
  receipts?: import('../../services/api').ForceReceiptPayload[] | null;
}

const pct = (value: number) => `${formatNumber(Math.round(value * 10) / 10)}%`;

export function ForzeOverview({ arsenal, regions = [], onOrganize, onProcure, onRecall, receipts = null }: ForzeOverviewProps) {
  const view = React.useMemo(() => forzeOverview(arsenal), [arsenal]);
  const [panel, setPanel] = React.useState<'organize' | 'production' | 'recall' | null>(null);
  const mobile = useIsMobile();
  const [openCard, setOpenCard] = React.useState<string | null>('forze-uomini');
  if (!view) return null;

  const { manpower, weapons, deployed, readiness } = view;

  /** Su desktop resta la scheda di sempre; su mobile diventa un accordion
      esclusivo con intestazione sticky (una carta alla volta). */
  const card = (id: string, title: string, content: React.ReactNode, extraClass = '') => (
    mobile ? (
      <details
        key={id}
        className={`forze-card forze-accordion ${extraClass}`.trim()}
        open={openCard === id}
        onToggle={event => {
          if (event.currentTarget.open) setOpenCard(id);
          else setOpenCard(previous => (previous === id ? null : previous));
        }}
      >
        <summary>{title}</summary>
        <div className="forze-accordion-body">{content}</div>
      </details>
    ) : (
      <article key={id} className={`forze-card ${extraClass}`.trim()} aria-labelledby={id}>
        <h4 id={id}>{title}</h4>
        {content}
      </article>
    )
  );

  const uominiContent = (
    <>
      <dl className="forze-figures">
        <div><dt>Terra</dt><dd>{formatNumber(manpower.land)}</dd></div>
        <div><dt>Marina</dt><dd>{formatNumber(manpower.navy)}</dd></div>
        <div><dt>Aeronautica</dt><dd>{formatNumber(manpower.air)}</dd></div>
        <div className="strong"><dt>Attivi</dt><dd>{formatNumber(manpower.total)}</dd></div>
      </dl>
      <div className="forze-bar" role="img" aria-label={`Attivi ${formatNumber(manpower.total)} su massimo richiamabile ${formatNumber(manpower.max)}`}>
        <span style={{ width: `${Math.min(100, manpower.fillPct)}%` }} />
      </div>
      <dl className="forze-figures small">
        <div><dt>Riserva richiamabile</dt><dd>{formatNumber(manpower.reserve)}</dd></div>
        <div><dt>Massimo richiamabile</dt><dd>{formatNumber(manpower.max)}</dd></div>
        <div><dt>Bacino mobilitabile</dt><dd>{formatNumber(manpower.pool)}</dd></div>
      </dl>
      <p className="forze-hint">
        {manpower.overMobilized
          ? 'I richiamati superano il tetto d’epoca: il fatto resta, il quadro lo segnala.'
          : `Restano ${formatNumber(manpower.headroom)} richiamabili dentro il tetto. Il tetto è la quota d’epoca del bacino, non una scelta casuale.`}
      </p>
    </>
  );

  const prontezzaContent = readiness ? (
    <>
      <p className="forze-readiness-value">{pct(readiness.pct)} <span>{readiness.label}</span></p>
      <p className="forze-hint">{readiness.formula}.</p>
      <ul className="forze-drivers">
        {readiness.drivers.slice(0, 4).map(driver => (
          <li key={driver.label} className={`tone-${driver.tone}`}>
            <b>{driver.label}</b>{driver.detail ? ` — ${driver.detail}` : ''}
          </li>
        ))}
      </ul>
      <p className="forze-hint">
        Sale con più personale equipaggiato e con la copertura delle armi; scende con scorte di
        carburante o armamenti insufficienti.
      </p>
    </>
  ) : <p className="forze-hint">Il motore non pubblica la prontezza per questa partita.</p>;

  const armiContent = (
    <>
      {weapons.length === 0 ? (
        <p className="forze-hint">Nessun pezzo in arsenale: produci o importa dalla sezione qui sotto.</p>
      ) : (
        <>
          <div className="forze-table-wrap forze-desktop-only">
            <table className="forze-table">
              <caption className="visually-hidden">Armi per tipo: totale nazionale, assegnate ai reparti, in deposito</caption>
              <thead>
                <tr>
                  <th scope="col">Arma</th>
                  <th scope="col">Categoria</th>
                  <th scope="col" className="num">Totale</th>
                  <th scope="col" className="num">Assegnate</th>
                  <th scope="col" className="num">In deposito</th>
                </tr>
              </thead>
              <tbody>
                {weapons.map(row => (
                  <tr key={row.id}>
                    <th scope="row">{row.label}</th>
                    <td>{row.domainLabel} · {row.category}</td>
                    <td className="num">{formatNumber(row.total)}</td>
                    <td className="num">{formatNumber(row.assigned)}</td>
                    <td className="num">{formatNumber(row.depot)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="forze-weapon-groups forze-mobile-only">
            {weaponGroups(weapons).map(group => (
              <section key={group.domainLabel} className="forze-weapon-group" aria-label={`Armi · ${group.domainLabel}`}>
                <h5 className="forze-weapon-group-title">{group.domainLabel}</h5>
                <ul className="forze-weapon-cards">
                  {group.weapons.map(row => (
                    <li key={row.id} className="forze-weapon-card">
                      <span className="forze-card-kicker">{row.category}</span>
                      <div className="forze-card-name">{row.label}</div>
                      <dl className="forze-weapon-figures">
                        <div><dt>Totale</dt><dd>{formatNumber(row.total)}</dd></div>
                        <div><dt>Assegnate</dt><dd>{formatNumber(row.assigned)}</dd></div>
                        <div><dt>In deposito</dt><dd>{formatNumber(row.depot)}</dd></div>
                      </dl>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </>
      )}
      <p className="forze-hint">Totale = assegnate ai reparti + in deposito. Le stesse cifre delle schede reparto.</p>
    </>
  );

  const dispiegateContent = (
    <>
      {deployed.land.length === 0 ? (
        <p className="forze-hint">Nessun reparto di terra. Creane uno con «Organizza forze».</p>
      ) : (
        <>
          <div className="forze-table-wrap forze-desktop-only">
            <table className="forze-table">
              <thead>
                <tr>
                  <th scope="col">Reparto</th>
                  <th scope="col">Armata</th>
                  <th scope="col">Posizione</th>
                  <th scope="col" className="num">Uomini</th>
                  <th scope="col" className="num">Prontezza</th>
                  <th scope="col">Ordine</th>
                </tr>
              </thead>
              <tbody>
                {deployed.land.map(unit => (
                  <tr key={unit.id}>
                    <th scope="row">
                      {unit.name}
                      {unit.composition && <small className="forze-unit-composition">{unit.composition}</small>}
                    </th>
                    <td>{unit.army ?? '—'}</td>
                    <td>{unit.region ? displayPlaceName(unit.region, arsenal?.polityId) : '—'}{unit.moving ? ' · in marcia' : ''}</td>
                    <td className="num">{formatNumber(unit.men)}</td>
                    <td className="num">{unit.readinessPct === null ? '—' : pct(unit.readinessPct)}</td>
                    <td>{unit.order ?? unit.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="forze-unit-cards forze-mobile-only" aria-label="Reparti dispiegati">
            {deployed.land.map(unit => {
              const place = unit.region ? displayPlaceName(unit.region, arsenal?.polityId) : '—';
              return (
                <li key={unit.id} className="forze-unit-card">
                  <div className="forze-unit-line">
                    <b className="forze-unit-name">{unit.name}</b>
                    <span className="forze-unit-place">{place}{unit.moving ? ' · in marcia' : ''}</span>
                  </div>
                  <div className="forze-unit-line forze-unit-numbers">
                    <span><b>{formatNumber(unit.men)}</b> uomini</span>
                    <span>Prontezza <b>{unit.readinessPct === null ? '—' : pct(unit.readinessPct)}</b></span>
                    <span>Ordine <b>{unit.order ?? unit.status}</b></span>
                  </div>
                  <details className="forze-unit-details">
                    <summary>Composizione ed equipaggiamento</summary>
                    <dl className="forze-unit-meta">
                      <div><dt>Armata</dt><dd>{unit.army ?? '—'}</dd></div>
                      <div><dt>Posizione</dt><dd>{place}{unit.moving ? ' · in marcia' : ''}</dd></div>
                      <div><dt>Composizione</dt><dd>{unit.composition ?? 'Non pubblicata'}</dd></div>
                    </dl>
                  </details>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <div className="forze-domains">
        <div>
          <b>Marina</b>
          <span>{formatNumber(deployed.navy.ships)} navi · {formatNumber(deployed.navy.crew)} equipaggi</span>
          {deployed.navy.vessels.length > 0 && <small>{deployed.navy.vessels.join(' · ')}</small>}
        </div>
        <div>
          <b>Aeronautica</b>
          <span>{deployed.air ? `${formatNumber(deployed.air.aircraft)} aeromobili · ${formatNumber(deployed.air.inDepot)} in deposito` : 'Nessun aeromobile in arsenale'}</span>
          <small>Gli aeromobili compaiono nella tabella Armi e si producono da qui.</small>
        </div>
      </div>
    </>
  );

  return (
    <section className="forze-overview" aria-label="Numeri delle forze">
      <header className="forze-overview-head">
        <div>
          <div className="forces-panel-kicker">Forze</div>
          <h3>Uomini, armi, dispiegamento</h3>
          <p className="forze-overview-note">
            Le tre domande del modulo, in chiaro: quanti uomini ci sono e quanti se ne possono richiamare,
            quali armi si possiedono e dove sono, come sono disposte le forze.
          </p>
        </div>
        <div className="forze-actions">
          <button type="button" className="forze-primary" onClick={() => setPanel(panel === 'organize' ? null : 'organize')} disabled={!onOrganize}>
            Organizza forze
          </button>
          <button type="button" className="forze-secondary" onClick={() => setPanel(panel === 'production' ? null : 'production')} disabled={!onProcure}>
            Produci / Importa
          </button>
          <button type="button" className="forze-secondary" onClick={() => setPanel(panel === 'recall' ? null : 'recall')} disabled={!onRecall}>
            Arruola / Richiama
          </button>
        </div>
      </header>

      <div className="forze-cards">
        {card('forze-uomini', 'Uomini', uominiContent)}
        {card('forze-prontezza', 'Prontezza', prontezzaContent)}
      </div>

      {card('forze-armi', 'Armi', armiContent, 'forze-weapons')}

      {card('forze-dispiegate', 'Forze dispiegate', dispiegateContent)}

      {card('forze-registro', `Registro degli ordini${receipts && receipts.length ? ` (${receipts.length})` : ''}`, <ForzeReceipts receipts={receipts} />)}

      {panel === 'organize' && onOrganize && (
        <ForzeOrganize arsenal={arsenal} regions={regions} onOrganize={onOrganize} />
      )}
      {panel === 'production' && onProcure && (
        <ForzeProduction arsenal={arsenal} onProcure={onProcure} />
      )}
      {panel === 'recall' && onRecall && (
        <ForzeRecall arsenal={arsenal} onRecall={onRecall} />
      )}
    </section>
  );
}
export default ForzeOverview;
