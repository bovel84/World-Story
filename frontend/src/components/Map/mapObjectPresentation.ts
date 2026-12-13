/**
 * Opere sulla mappa — modello puro dell'ispettore e delle prove di stato
 * =======================================================================
 * Il marker e il suo popup devono raccontare **lo stesso** oggetto e lo stesso
 * stato. Questo modulo trasforma un `MapObject` in un modello leggibile:
 *
 *  - nome, tipo in italiano, regione e stato: mai il tipo tecnico inglese;
 *  - «Cantiere aperto»/«In formazione» per le opere in preparazione;
 *  - «Completata il …» e la decorazione «completata di recente» **solo** quando
 *    l'oggetto porta una `metadata.completedDate` valida: il cambio dell'intera
 *    provincia non è una prova che *quell'opera* sia nuova o finita;
 *  - nessuna percentuale, nessuna operatività dedotta da un bool assente.
 *
 * Il modulo non conosce React, MapLibre, colori o pixel: è il modello che il
 * renderer (MapboxMapView) e il ripiego statico applicano, e che i test possono
 * provare senza montare una mappa.
 */
import type { MapObject } from '../../types';
import { constructionReport } from '../../utils/construction';
import { WORK_PRESENTATIONS, workTypeLabel } from './workPresentation';

export type ObjectWorkState = 'existing' | 'in_progress' | 'completed';

/**
 * Etichette italiane: la mappa non stampa mai `construction_site` all'utente.
 * La tabella deriva dal catalogo condiviso (`workPresentation`), così il
 * popup, il marker e il ripiego statico non possono divergere.
 */
export const OBJECT_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  Object.entries(WORK_PRESENTATIONS).map(([code, presentation]) => [code, presentation.label]),
);

export function objectTypeLabel(type: string): string {
  return workTypeLabel(type);
}

export interface ObjectChangeEvidence {
  kind: 'in_progress' | 'completed';
  /** Data oggetto-specifica (ISO `YYYY-MM-DD`), mai inventata. */
  date: string | null;
}

export interface ObjectInspectorRow {
  label: string;
  value: string;
}

export interface ObjectInspectorModel {
  /** Nome mostrato (display name del luogo quando fornito). */
  name: string;
  typeLabel: string;
  /** Tipo finale dichiarato dal cantiere/leva, in italiano; `null` se ignoto. */
  plannedLabel: string | null;
  regionName: string;
  /** Stato leggibile e onesto. Vuoto quando non c'è nulla da dichiarare. */
  state: string;
  stateKind: ObjectWorkState;
  /** `metadata.completedDate` valida: prova oggetto-specifica del completamento. */
  completedDate: string | null;
  /** Decorazione ammessa dal dato: in corso, oppure completata di recente. */
  change: ObjectChangeEvidence | null;
  /** Righe già verificate (fase, avvio, previsione, completamento). */
  rows: ObjectInspectorRow[];
  /** «Nome — Regione · Stato · previsto: Tipo» per aria-label e title. */
  accessibleLabel: string;
}

/** Un completamento più vecchio non è più «nuovo»: nessuna decorazione. */
export const COMPLETION_WINDOW_DAYS = 30;

const MILITARY_OBJECT_TYPES = new Set(['army', 'battalion', 'fleet', 'missile']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

type ObjectLike = Pick<MapObject, 'type' | 'name'> & {
  metadata?: Record<string, unknown> | null;
};

export interface ObjectInspectorContext {
  /** Nome del luogo già localizzato; altrimenti il nome dell'oggetto. */
  displayName?: string;
  /** Regione/autorità che pubblica l'oggetto. */
  regionName?: string;
  /** Data corrente di gioco (ISO): serve solo per la recenza. */
  currentDate?: string;
  /** Finestra di recenza; default documentato qui sopra. */
  completionWindowDays?: number;
}

/** Solo date ISO reali: `2026-02-31` non è una data e non diventa una prova. */
function validIsoDate(value: unknown): string | null {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

function formatIsoDate(value: string): string {
  return new Date(`${value}T00:00:00Z`).toLocaleDateString('it-IT', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
}

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86_400_000);
}

function inspectorState(
  object: ObjectLike,
  metadata: Record<string, unknown>,
  currentDate?: string,
): Pick<ObjectInspectorModel, 'state' | 'stateKind' | 'completedDate'> {
  if (object.type === 'construction_site' || object.type === 'construction') {
    return {
      state: metadata.status === 'paused' ? 'Lavori sospesi' : 'Cantiere aperto',
      stateKind: 'in_progress',
      completedDate: null,
    };
  }
  if (object.type === 'mobilization') {
    return { state: 'In formazione', stateKind: 'in_progress', completedDate: null };
  }
  if (object.type === 'city' || object.type === 'capital') {
    return { state: '', stateKind: 'existing', completedDate: null };
  }
  if (MILITARY_OBJECT_TYPES.has(object.type) || object.type === 'grouping') {
    return { state: 'Reparto', stateKind: 'existing', completedDate: null };
  }
  let completedDate = validIsoDate(metadata.completedDate);
  // Una data futura rispetto al gioco non prova che l'opera sia già finita:
  // si scarta il dato invece di anticipare lo stato.
  const today = validIsoDate(currentDate);
  if (completedDate && today && daysBetween(today, completedDate) > 0) completedDate = null;
  if (completedDate) {
    return {
      state: `Completata il ${formatIsoDate(completedDate)}`,
      stateKind: 'completed',
      completedDate,
    };
  }
  return {
    // Il solido dice «esiste», non «è attiva»: l'operatività si dichiara solo
    // quando è l'oggetto stesso a pubblicarla.
    state: metadata.status === 'operational' ? 'Opera esistente e operativa' : 'Opera esistente',
    stateKind: 'existing',
    completedDate: null,
  };
}

function changeEvidence(input: {
  stateKind: ObjectWorkState;
  completedDate: string | null;
  startedDate: unknown;
  currentDate?: string;
  windowDays: number;
}): ObjectChangeEvidence | null {
  if (input.stateKind === 'in_progress') {
    return { kind: 'in_progress', date: validIsoDate(input.startedDate) };
  }
  if (input.stateKind !== 'completed' || !input.completedDate) return null;
  // Senza data corrente non c'è prova di recenza: il fatto resta nel popup,
  // ma il marker non viene decorato come «nuovo».
  const today = validIsoDate(input.currentDate);
  if (!today) return null;
  const elapsed = daysBetween(input.completedDate, today);
  return elapsed >= 0 && elapsed <= input.windowDays
    ? { kind: 'completed', date: input.completedDate }
    : null;
}

/**
 * Evidenza ammessa per un oggetto, senza costruire l'intero ispettore. Serve al
 * renderer per la firma del marker: quando un completamento invecchia, la
 * decorazione sparisce anche se l'oggetto non è cambiato.
 */
export function objectChangeEvidence(
  object: ObjectLike,
  currentDate?: string,
  completionWindowDays: number = COMPLETION_WINDOW_DAYS,
): ObjectChangeEvidence | null {
  const metadata = object.metadata || {};
  const { stateKind, completedDate } = inspectorState(object, metadata, currentDate);
  return changeEvidence({
    stateKind,
    completedDate,
    startedDate: metadata.startedDate,
    currentDate,
    windowDays: Math.max(0, completionWindowDays),
  });
}

export function buildObjectInspector(
  object: ObjectLike,
  context: ObjectInspectorContext = {},
): ObjectInspectorModel {
  const metadata = object.metadata || {};
  const name = context.displayName || object.name;
  const regionName = context.regionName || '';
  const plannedType = typeof metadata.plannedType === 'string' ? metadata.plannedType : '';
  // Un tipo previsto sconosciuto non si stampa come id tecnico: meglio nessuna
  // promessa che una parola incomprensibile.
  const plannedLabel = plannedType && OBJECT_TYPE_LABELS[plannedType]
    ? OBJECT_TYPE_LABELS[plannedType]
    : null;
  const { state, stateKind, completedDate } = inspectorState(object, metadata, context.currentDate);
  const change = objectChangeEvidence(object, context.currentDate, context.completionWindowDays);

  // `constructionReport` è l'autorità delle righe qualitative del cantiere:
  // riusarla evita due verità. «Stato» è già nella riga di stato principale.
  const rows = constructionReport(object).filter(row => row.label !== 'Stato');
  if (plannedLabel && object.type === 'mobilization') {
    rows.unshift({ label: 'Formazione prevista', value: plannedLabel });
  }
  if (completedDate) rows.push({ label: 'Completata', value: formatIsoDate(completedDate) });

  const accessibleLabel = [
    name,
    regionName ? `— ${regionName}` : '',
    state ? `· ${state}` : '',
    plannedLabel ? `· previsto: ${plannedLabel}` : '',
  ].filter(Boolean).join(' ');

  return {
    name,
    typeLabel: objectTypeLabel(object.type),
    plannedLabel,
    regionName,
    state,
    stateKind,
    completedDate,
    change,
    rows,
    accessibleLabel,
  };
}
