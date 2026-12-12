/**
 * World Story — P1 Forze: lettura riconciliata dei totali (Task E2)
 * ================================================================
 * Il pannello «Forze» non ricalcola il motore: legge la riconciliazione che il
 * backend pubblica in `objects.reconciliation` e la rende in righe leggibili.
 *
 * Le tre regole della vista:
 *
 *  1. **chiudere i conti**, non spalmare: totale = terra + equipaggi +
 *     eventuale residuo dichiarato (`unattributed`), mai una quota inventata;
 *  2. **misure diverse restano diverse**: la prontezza osservabile (ponderata
 *     per uomini) non è la prontezza di dottrina del motore;
 *  3. **spiegare, non nascondere**: linee libere al 100% non sono «industria
 *     spenta», e le linee di manutenzione non sono navi.
 *
 * Se la riconciliazione non c'è (payload vecchio) la vista restituisce `null`:
 * meglio nessuna scheda che numeri inventati.
 */
import type {
  OperatingPicturePayload,
  OperatingReconciliationPayload,
} from '../../services/api';
import { formatMoney, formatNumber, formatPercent } from '../../utils/format';

export type ReadoutTone = 'neutral' | 'positive' | 'warning' | 'critical';

export interface ReadoutLine {
  label: string;
  value: string;
  note?: string | null;
  tone: ReadoutTone;
}

interface ReadoutBlock {
  title: string;
  headline: string;
  lines: ReadoutLine[];
}

export interface PersonnelReadout extends ReadoutBlock {
  unattributed: ReadoutLine | null;
  legacy: boolean;
}

export interface SpendReadout extends ReadoutBlock {
  unattributed: ReadoutLine | null;
}

export interface ReadinessReadout extends ReadoutBlock {
  observedPct: number | null;
  doctrinePct: number | null;
  gapPct: number | null;
}

export interface CountsReadout extends ReadoutBlock {
  formations: number;
  containers: number;
  ships: number;
  fleets: number;
}

export interface IndustryReadout extends ReadoutBlock {
  freeLines: number;
  totalLines: number;
  utilizationPct: number;
  explanation: string;
}

export interface NavalReadout extends ReadoutBlock {
  ships: number;
  fleets: number;
  maintenanceShips: number | null;
  maintenanceLines: number;
}

export interface ForzeReadout {
  personnel: PersonnelReadout;
  spend: SpendReadout;
  readiness: ReadinessReadout;
  counts: CountsReadout;
  industry: IndustryReadout;
  naval: NavalReadout;
  notes: string[];
}

const people = (value: number | null | undefined): string => formatNumber(value);
const money = (value: number | null | undefined): string => formatMoney(value, { decimals: 3, currency: 'mld' });
const pct = (value: number | null | undefined): string => formatPercent(value, 1);
const plural = (value: number, one: string, many: string): string => `${formatNumber(value)} ${value === 1 ? one : many}`;

/**
 * Un residuo si legge alla precisione con cui lo si mostra: sotto mezza unità
 * dell'ultima cifra è zero (non «0,000» spacciato per un numero).
 */
const isZeroAtPrecision = (value: number, decimals: number): boolean =>
  Math.abs(value) < 0.5 / 10 ** decimals;

/**
 * Coda del residuo nella frase di chiusura: `+` per il positivo, `−` (U+2212)
 * per il negativo, mai «+ −». Il valore negativo si formatta in modulo perché
 * il segno è già nella frase.
 */
const residualTail = (
  value: number | null,
  decimals: number,
  format: (value: number) => string,
): string => {
  if (value === null || !Number.isFinite(value) || isZeroAtPrecision(value, decimals)) return '';
  return value > 0
    ? ` + ${format(value)} non attribuiti`
    : ` − ${format(Math.abs(value))} non attribuiti`;
};

/** Riconciliazione pubblicata, oppure `null` se il payload non la contiene. */
export function reconciliationOf(picture?: OperatingPicturePayload | null): OperatingReconciliationPayload | null {
  return picture?.reconciliation ?? null;
}

function personnelReadout(data: OperatingReconciliationPayload): PersonnelReadout {
  const { personnel } = data;
  const legacy = data.source === 'derived';
  const lines: ReadoutLine[] = [
    {
      label: 'Reparti di terra',
      value: people(personnel.land),
      note: personnel.armies > 0
        ? `${plural(personnel.armies, 'armata', 'armate')} · ${plural(personnel.units, 'scheda reparto', 'schede reparto')}`
        : 'Nessuna armata nel quadro',
      tone: 'neutral',
    },
  ];
  if (personnel.crews !== null) {
    lines.push({
      label: 'Equipaggi navali',
      value: people(personnel.crews),
      note: 'Stock persistente del personale di mare',
      tone: 'neutral',
    });
  } else {
    lines.push({
      label: 'Equipaggi navali',
      value: 'non separati',
      note: legacy
        ? 'Partita legacy: gli equipaggi non sono uno stock distinto, non si sommano al totale'
        : 'Stock equipaggi non noto: non si inventa uno zero e non si somma al totale',
      tone: 'neutral',
    });
  }

  const residual = personnel.unattributed;
  const showResidual = !isZeroAtPrecision(residual, 0);
  const unattributed: ReadoutLine | null = !showResidual
    ? null
    : {
      label: 'Non attribuito',
      value: people(residual),
      note: 'Uomini del totale che il quadro non assegna a un reparto: dichiarati, non spalmati',
      tone: residual > 0 ? 'warning' : 'critical',
    };
  if (unattributed) lines.push(unattributed);

  const headline = personnel.crews !== null
    ? `${people(personnel.total)} uomini in armi = ${people(personnel.land)} di terra + ${people(personnel.crews)} equipaggi${residualTail(residual, 0, people)}`
    : `${people(personnel.total)} uomini in armi = ${people(personnel.land)} di terra${residualTail(residual, 0, people)}`;

  return {
    title: 'Uomini: i conti chiusi',
    headline,
    lines,
    unattributed,
    legacy,
  };
}

function spendReadout(data: OperatingReconciliationPayload): SpendReadout {
  const { spend } = data;
  const legacy = data.source === 'derived';
  if (spend.total === null) {
    return {
      title: 'Spesa militare',
      headline: 'Il motore non pubblica un totale di spesa per questa partita.',
      lines: [],
      unattributed: null,
    };
  }
  const lines: ReadoutLine[] = [
    { label: 'Reparti di terra', value: money(spend.land), tone: 'neutral' },
  ];
  if (spend.navy !== null) {
    lines.push({
      label: 'Marina',
      value: money(spend.navy),
      note: 'Quota attribuita agli equipaggi navali',
      tone: 'neutral',
    });
  } else {
    lines.push({
      label: 'Marina',
      value: 'non separata',
      note: legacy
        ? 'Partita legacy: la spesa navale non è uno stock distinto, non si inventa'
        : 'Equipaggi navali non noti: la quota marina non è separabile',
      tone: 'neutral',
    });
  }
  const residual = spend.unattributed;
  const showResidual = residual !== null && !isZeroAtPrecision(residual, 3);
  const unattributed: ReadoutLine | null = !showResidual
    ? null
    : {
      label: 'Non attribuito',
      value: money(residual),
      note: 'Differenza fra totale pubblicato e somma delle voci: dichiarata, non spalmata',
      tone: residual > 0 ? 'warning' : 'critical',
    };
  if (unattributed) lines.push(unattributed);

  const headline = spend.navy !== null
    ? `${money(spend.total)} = ${money(spend.land)} reparti + ${money(spend.navy)} marina${residualTail(residual, 3, money)}`
    : `${money(spend.total)} di spesa pubblicata = ${money(spend.land)} reparti${residualTail(residual, 3, money)}`;

  return { title: 'Spesa: i conti chiusi', headline, lines, unattributed };
}

function readinessReadout(data: OperatingReconciliationPayload): ReadinessReadout {
  const { readiness } = data;
  const observed = readiness.weightedPct;
  const doctrine = readiness.doctrinePct;
  const gap = observed !== null && doctrine !== null ? Math.round((observed - doctrine) * 10) / 10 : null;
  const lines: ReadoutLine[] = [
    {
      label: 'Reparti osservati',
      value: observed === null ? 'non calcolabile' : pct(observed),
      note: observed === null
        ? 'Nessun reparto con uomini e prontezza nel quadro'
        : `${plural(readiness.unitsCounted, 'reparto', 'reparti')} · ${people(readiness.personnelCounted)} uomini · media ponderata per uomini`,
      tone: observed === null ? 'warning' : observed >= 70 ? 'positive' : observed >= 50 ? 'warning' : 'critical',
    },
  ];
  if (doctrine !== null) {
    lines.push({
      label: 'Dottrina del motore',
      value: pct(doctrine),
      note: 'Misura di dottrina pubblicata dal motore: non è la media dei reparti',
      tone: 'neutral',
    });
  }
  if (gap !== null) {
    lines.push({
      label: 'Differenza',
      value: `${gap > 0 ? '+' : ''}${pct(gap)}`,
      note: 'Le due misure rispondono a domande diverse: non è un errore di somma',
      tone: gap < 0 ? 'warning' : 'neutral',
    });
  }
  const headline = observed !== null && doctrine !== null
    ? `${pct(observed)} osservabile sui reparti · ${pct(doctrine)} di dottrina`
    : observed !== null
      ? `${pct(observed)} osservabile sui reparti`
      : 'Prontezza osservabile non calcolabile dal quadro attuale.';
  return { title: 'Prontezza: due misure, non un errore', headline, lines, observedPct: observed, doctrinePct: doctrine, gapPct: gap };
}

function countsReadout(data: OperatingReconciliationPayload): CountsReadout {
  const { counts } = data;
  const containers = counts.armies;
  const lines: ReadoutLine[] = [
    {
      label: 'Reparti e armate',
      value: `${plural(counts.formations, 'reparto', 'reparti')} in ${plural(containers, 'armata', 'armate')}`,
      note: counts.units > 0
        ? `Il quadro pubblica anche ${plural(counts.units, 'scheda reparto', 'schede reparto')}: contenitori e reparti non sono lo stesso numero`
        : 'Il quadro non pubblica schede reparto separate',
      tone: 'neutral',
    },
    {
      label: 'Scafi e flotte',
      value: `${plural(counts.ships, 'scafo', 'scafi')} in ${plural(counts.fleets, 'flotta', 'flotte')}`,
      note: 'Le flotte sono raggruppamenti dichiarati: non sono scafi',
      tone: 'neutral',
    },
    {
      label: 'Impianti',
      value: `${plural(counts.facilities, 'impianto', 'impianti')} = ${formatNumber(counts.factories)} fabbriche + ${formatNumber(counts.shipyards)} cantieri + ${formatNumber(counts.researchCenters)} centri di ricerca`,
      note: `Il riepilogo «${plural(counts.facilities, 'impianto', 'impianti')}» e il dettaglio per tipo ora dicono la stessa cosa`,
      tone: 'neutral',
    },
  ];
  if (counts.mines > 0 || counts.constructions > 0) {
    lines.push({
      label: 'Altri oggetti',
      value: `${plural(counts.mines, 'miniera', 'miniere')} · ${plural(counts.constructions, 'cantiere', 'cantieri')}`,
      tone: 'neutral',
    });
  }
  return {
    title: 'Conteggi reali',
    headline: `${plural(counts.formations, 'reparto', 'reparti')} · ${plural(counts.ships, 'scafo', 'scafi')} · ${plural(counts.facilities, 'impianto', 'impianti')}`,
    lines,
    formations: counts.formations,
    containers,
    ships: counts.ships,
    fleets: counts.fleets,
  };
}

function industryReadout(data: OperatingReconciliationPayload): IndustryReadout {
  const { industry } = data;
  const lines: ReadoutLine[] = [
    { label: 'Linee totali', value: formatNumber(industry.totalLines), tone: 'neutral' },
    { label: 'Linee usate', value: formatNumber(industry.usedLines), tone: 'neutral' },
    {
      label: 'Linee libere',
      value: formatNumber(industry.freeLines),
      note: industry.maintenanceLines > 0
        ? `${plural(industry.maintenanceLines, 'linea richiesta', 'linee richieste')} dalla manutenzione, già dentro le linee usate`
        : null,
      tone: industry.freeLines > 0 ? 'neutral' : 'warning',
    },
    { label: 'Utilizzo', value: pct(industry.utilizationPct), tone: 'neutral' },
  ];
  if (industry.maintenanceLines > 0) {
    lines.push({
      label: 'Linee di manutenzione',
      value: formatNumber(industry.maintenanceLines),
      note: 'Domanda di capacità dei cantieri: concorre alle linee usate e non è una quota garantita se l’industria è satura; non è il numero di navi',
      tone: 'warning',
    });
  }

  let headline: string;
  let explanation: string;
  if (industry.blocked) {
    headline = 'Produzione bloccata: nessuna capacità industriale disponibile.';
    explanation = 'Il motore dichiara zero linee utilizzabili: le consegne restano ferme finché non torna capacità.';
  } else if (industry.totalLines > 0 && industry.usedLines === 0) {
    headline = `${formatNumber(industry.freeLines)} linee libere su ${formatNumber(industry.totalLines)} · industria inattiva, non spenta`;
    explanation = 'Lo 0% di utilizzo non è un guasto: le linee sono libere perché non ci sono ordini o progetti in lavorazione. La capacità resta disponibile per il prossimo ordine.';
  } else {
    headline = `${formatNumber(industry.usedLines)} linee usate su ${formatNumber(industry.totalLines)} (${pct(industry.utilizationPct)}) · ${formatNumber(industry.freeLines)} libere`;
    explanation = industry.saturated
      ? 'L’industria è satura: un nuovo ordine slitta finché non si libera una linea.'
      : 'Le linee libere sono capacità disponibile, non produzione persa.';
  }
  return {
    title: 'Industria: capacità, non percentuale-mistero',
    headline,
    lines,
    explanation,
    freeLines: industry.freeLines,
    totalLines: industry.totalLines,
    utilizationPct: industry.utilizationPct,
  };
}

function navalReadout(data: OperatingReconciliationPayload): NavalReadout {
  const { naval } = data;
  const lines: ReadoutLine[] = [
    { label: 'Scafi', value: formatNumber(naval.ships), tone: 'neutral' },
    { label: 'Flotte', value: formatNumber(naval.fleets), note: 'Raggruppamenti dichiarati, non scafi', tone: 'neutral' },
    {
      label: 'Scafi in manutenzione',
      value: naval.maintenanceShips === null ? 'non pubblicati' : formatNumber(naval.maintenanceShips),
      note: naval.maintenanceShips === null ? 'Il quadro non espone navi persistenti: il numero non si deduce dalle linee' : null,
      tone: naval.maintenanceShips && naval.maintenanceShips > 0 ? 'warning' : 'neutral',
    },
    {
      label: 'Linee di manutenzione',
      value: formatNumber(naval.maintenanceLines),
      note: 'Domanda di capacità dei cantieri: concorre alle linee usate, non è il numero di navi e non è una quota garantita se l’industria è satura',
      tone: naval.maintenanceLines > 0 ? 'warning' : 'neutral',
    },
    { label: 'In costruzione', value: formatNumber(naval.underConstruction), tone: 'neutral' },
  ];
  return {
    title: 'Marina: scafi, flotte, linee',
    headline: `${plural(naval.ships, 'scafo', 'scafi')} in ${plural(naval.fleets, 'flotta', 'flotte')}${naval.maintenanceShips !== null ? ` · ${plural(naval.maintenanceShips, 'scafo in manutenzione', 'scafi in manutenzione')}` : ''}`,
    lines,
    ships: naval.ships,
    fleets: naval.fleets,
    maintenanceShips: naval.maintenanceShips,
    maintenanceLines: naval.maintenanceLines,
  };
}

/**
 * Vista completa del pannello. `null` quando il payload non porta la
 * riconciliazione: nessuna scheda, nessun numero dedotto a mano.
 */
export function forzeReadout(picture?: OperatingPicturePayload | null): ForzeReadout | null {
  const data = reconciliationOf(picture);
  if (!data) return null;
  return {
    personnel: personnelReadout(data),
    spend: spendReadout(data),
    readiness: readinessReadout(data),
    counts: countsReadout(data),
    industry: industryReadout(data),
    naval: navalReadout(data),
    notes: data.notes,
  };
}
