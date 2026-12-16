/**
 * World Story — Dossier Nazionale vivo: blocchi «confronto con l'inizio»
 * =================================================================
 * Presentazione del read model `buildNationalDossierLive`. Nessuna cifra è
 * calcolata qui: il componente impagina solo `current`, `initial`, `delta` già
 * derivati dal motore e dalla baseline. Riusa i blocchi del Dossier esistente
 * (`DossierBlock`, `Metric`, `MetricGrid`) per non introdurre una seconda
 * grammatica visiva.
 */
import React from 'react';
import { formatDateNumeric, formatNumber, formatPercent } from '../../utils/format';
import { money, index } from './NationDock/format';
import { DossierBlock, Footnote, Metric, MetricGrid } from './NationDock/widgets';
import {
  type DossierLive, type DossierLiveMetric, type DossierLiveResourceRow, technologyLabel,
} from './nationalDossierLive';

export type DossierLivePart = 'stato' | 'finanze' | 'militare' | 'risorse' | 'capacita' | 'tecnologia';

const MONEY_KEYS = new Set([
  'nominalGdpUsdBillions', 'money', 'monthlyRevenue', 'monthlyExpenses', 'monthlyBalance',
  'debt', 'debtNet', 'annualInterest', 'creditHeadroom', 'treasuryUsdBillions',
]);

function formatMetric(key: string, value: number | null): string {
  if (value === null) return '—';
  if (key === 'gdpPerCapitaUsd') return `${formatNumber(value)} $`;
  if (MONEY_KEYS.has(key)) return money(value, 2);
  if (key.endsWith('Pct')) return formatPercent(value, 1);
  if (key === 'qualityIndex') return index(value, 1);
  return formatNumber(value);
}

/**
 * Come si chiama la baseline. Solo la riga persistita del giorno 1 è
 * «verificata»; il profilo resta una stima e non può affermare che nulla è
 * cambiato.
 */
function baselineLabel(live: DossierLive): string {
  if (!live.verifiedBaseline) return 'Inizio (stima dal profilo)';
  return live.baselineDate ? `Inizio verificato (${formatDateNumeric(live.baselineDate, live.baselineDate)})` : 'Inizio verificato';
}

/** Riga di confronto: valore attuale in evidenza, baseline e variazione sotto. */
function compareHint(metric: DossierLiveMetric, live: DossierLive, format: (value: number | null) => string): string | undefined {
  if (!live.hasBaseline) return undefined;
  const label = baselineLabel(live);
  // Un campo che la baseline non registra resta dichiarato, mai riempito dal
  // profilo grezzo.
  if (metric.initial === null) return `${label}: non registrato`;
  const initial = format(metric.initial);
  if (metric.delta === null) return `${label}: ${initial}`;
  const flat = Math.abs(metric.delta) < 1e-9;
  // «invariato» è una misura: solo la baseline verificata può affermarla.
  if (flat && !live.verifiedBaseline) return `${label}: ${initial}`;
  if (flat) return `${label}: ${initial} · invariato`;
  const delta = format(metric.delta);
  // La percentuale usa lo stesso formattatore condiviso: meno tipografico,
  // virgola it-IT e un solo segno (il `+` resta opzionale per i positivi).
  const pct = metric.deltaPct === null
    ? ''
    : ` (${metric.deltaPct > 0 ? '+' : ''}${formatPercent(metric.deltaPct, 1)})`;
  return `${label}: ${initial} · ${metric.delta > 0 ? '+' : ''}${delta}${pct}`;
}

function MetricRow({ metric, live }: { metric: DossierLiveMetric; live: DossierLive }) {
  const format = (value: number | null) => formatMetric(metric.key, value);
  // N4 — il PIL pro capite è una stima in dollari di oggi: si dichiara, non si
  // spaccia per la moneta del paese.
  const gdpNote = metric.key === 'gdpPerCapitaUsd' ? 'Tenore di vita medio in dollari di oggi (stima del motore)' : undefined;
  const hint = [gdpNote, compareHint(metric, live, format)].filter(Boolean).join(' · ') || undefined;
  return (
    <Metric
      label={metric.label}
      value={format(metric.current)}
      hint={hint}
    />
  );
}

function MetricBlock({ title, description, metrics, live }: {
  title: string;
  description: string;
  metrics: DossierLiveMetric[];
  live: DossierLive;
}) {
  return (
    <DossierBlock title={title} description={description}>
      <MetricGrid>
        {metrics.map(metric => <MetricRow key={metric.key} metric={metric} live={live} />)}
      </MetricGrid>
    </DossierBlock>
  );
}

function baselineNote(live: DossierLive): React.ReactNode {
  if (!live.hasBaseline) {
    return (
      <Footnote>
        Baseline iniziale non disponibile per questo salvataggio: sono mostrati solo i valori attuali.
      </Footnote>
    );
  }
  if (!live.verifiedBaseline) {
    return (
      <Footnote>
        Inizio partita: stima dal profilo iniziale. I conti del salvataggio non conservano una
        fotografia del giorno di partenza, quindi le variazioni sono misurate rispetto a quella stima.
      </Footnote>
    );
  }
  return (
    <Footnote>
      Inizio partita: conti registrati al giorno di partenza del salvataggio.
    </Footnote>
  );
}

function ResourcesBlock({ live }: { live: DossierLive }) {
  const label = baselineLabel(live);
  return (
    <DossierBlock title="Risorse strategiche — confronto con l'inizio" description="Scorte del magazzino materiale, con riempimento rispetto alla capacità. I punti ricerca sono nella scheda «Tecnologia».">
      <MetricGrid>
        {live.resources.map((row: DossierLiveResourceRow) => {
          const fill = row.fillPct === null ? undefined : `Riempimento: ${formatPercent(row.fillPct, 1)}${row.capacity !== null ? ` su ${formatNumber(row.capacity)}` : ''}`;
          const initial = live.hasBaseline
            ? (row.initial === null
              ? `${label}: non registrato`
              : `${label}: ${formatNumber(row.initial)}${row.delta !== null && Math.abs(row.delta) > 1e-9 ? ` · ${row.delta > 0 ? '+' : ''}${formatNumber(row.delta)}` : ''}`)
            : undefined;
          const hint = [initial, fill].filter(Boolean).join(' · ') || undefined;
          return <Metric key={row.id} label={row.label} value={formatNumber(row.current)} hint={hint} />;
        })}
      </MetricGrid>
      {live.hasBaseline && !live.verifiedBaseline && (
        <Footnote>Inizio partita: stima dal profilo iniziale, non la fotografia del magazzino del salvataggio.</Footnote>
      )}
    </DossierBlock>
  );
}

function EquipmentBlock({ live }: { live: DossierLive }) {
  if (!live.equipment.length) {
    return (
      <DossierBlock title="Equipaggiamento in servizio" description="Dotazione attuale del paese, raggruppata per dominio.">
        <Footnote>Il motore non pubblica equipaggiamento in servizio: nessuna capacità da mostrare.</Footnote>
      </DossierBlock>
    );
  }
  return (
    <DossierBlock title="Equipaggiamento in servizio" description="Dotazione attuale raggruppata per dominio: Terra, Aria, Mare, Missili, Droni.">
      {live.equipment.map(group => (
        <div key={group.domain} className="nation-equipment-group">
          <p className="nation-equipment-head">
            <b>{group.label}</b>{' '}
            <span>{formatNumber(group.current)} in servizio</span>
            {live.hasBaseline && (
              <em>
                {group.initial === null
                  ? ' · inizio: non registrato'
                  : ` · inizio: ${formatNumber(group.initial)}${group.delta !== null && Math.abs(group.delta) > 1e-9 ? ` (${group.delta > 0 ? '+' : ''}${formatNumber(group.delta)})` : ''}`}
              </em>
            )}
          </p>
          <ul className="nation-equipment-list">
            {group.rows.map(row => (
              <li key={row.id}>
                <span className="nation-equipment-name">{row.name}</span>
                <span className="nation-equipment-value">
                  {formatNumber(row.current)}
                  {live.hasBaseline && row.initial !== null && row.initial > 0 && row.delta !== null && Math.abs(row.delta) > 1e-9 && (
                    <em> ({row.delta > 0 ? '+' : ''}{formatNumber(row.delta)})</em>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </DossierBlock>
  );
}

function TechnologyBlock({ live }: { live: DossierLive }) {
  return (
    <DossierBlock title="Tecnologia" description="Tecnologie possedute e punti ricerca, dal magazzino del motore.">
      <MetricRow metric={live.research} live={live} />
      {live.technology.current.length > 0 ? (
        <p className="nation-technology-owned">
          <b>Tecnologie possedute:</b> {live.technology.current.map(technologyLabel).join(', ')}
        </p>
      ) : (
        <Footnote>Nessuna tecnologia sbloccata nel magazzino.</Footnote>
      )}
      {live.hasBaseline && live.technology.initial === null && (
        <Footnote>
          Tecnologie iniziali non registrate nel punto di partenza: il confronto non è disponibile.
        </Footnote>
      )}
      {live.hasBaseline && live.technology.unlockedSinceStart !== null && live.technology.unlockedSinceStart.length > 0 && (
        <Footnote>Sbloccate dall’inizio partita: {live.technology.unlockedSinceStart.map(technologyLabel).join(', ')}.</Footnote>
      )}
      {live.hasBaseline && live.technology.lostSinceStart !== null && live.technology.lostSinceStart.length > 0 && (
        <Footnote>Tecnologie iniziali non più possedute: {live.technology.lostSinceStart.map(technologyLabel).join(', ')}.</Footnote>
      )}
    </DossierBlock>
  );
}

export function NationalDossierLive({ live, part }: { live: DossierLive; part: DossierLivePart }) {
  if (part === 'stato') {
    return (
      <>
        <MetricBlock
          title="Stato nazionale — confronto con l'inizio"
          description="Popolazione, economia e tenuta sociale: il presente accanto al Turno 0."
          metrics={live.state}
          live={live}
        />
        {baselineNote(live)}
      </>
    );
  }
  if (part === 'finanze') {
    // Nota compatta del bilancio ordinario: solo le voci che il server pubblica
    // davvero (extra e interessi), nessuno zero al posto di un dato assente.
    const budgetParts = live.ordinaryBudget
      ? [
          live.ordinaryBudget.extraRevenue !== null
            ? `ricavi extra ${money(live.ordinaryBudget.extraRevenue, 2)}`
            : null,
          live.ordinaryBudget.interest !== null
            ? `interessi ${money(live.ordinaryBudget.interest, 2)}`
            : null,
        ].filter(Boolean)
      : [];
    return (
      <>
        <MetricBlock
          title="Finanze pubbliche — confronto con l'inizio"
          description="Tesoreria, flussi mensili e debito: quanto il paese può spendere oggi."
          metrics={live.finance}
          live={live}
        />
        {budgetParts.length > 0 && (
          <Footnote>
            Bilancio ordinario del mese: entrate e spese includono{' '}{budgetParts.join(' · ')}.
          </Footnote>
        )}
        {live.financeNote && <Footnote>{live.financeNote}</Footnote>}
        {baselineNote(live)}
      </>
    );
  }
  if (part === 'militare') {
    return (
      <>
        <MetricBlock
          title="Forze armate — confronto con l'inizio"
          description="Personale, formazioni e qualità operativa pubblicati dal motore."
          metrics={[...live.military, ...live.quality]}
          live={live}
        />
        <EquipmentBlock live={live} />
        {baselineNote(live)}
      </>
    );
  }
  if (part === 'risorse') return <ResourcesBlock live={live} />;
  if (part === 'capacita') {
    return (
      <>
        <MetricBlock
          title="Capacità nazionale — confronto con l'inizio"
          description="Fabbriche, porti e università: capacità corrente a confronto con il Turno 0."
          metrics={live.capacity}
          live={live}
        />
        {baselineNote(live)}
      </>
    );
  }
  return <TechnologyBlock live={live} />;
}
