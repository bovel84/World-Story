/** Normalizzazione dei dispacci SSE: supporta l'outbox canonico a evento singolo
 * e il vecchio payload aggregato di fine turno. */

export interface WorldEventPayload {
  eventId?: string;
  runId?: string;
  date?: string;
  headline?: string;
  detail?: string;
  source?: string;
  sourceActionIds?: string[];
  /**
   * B2 — regioni che il motore ha mutato applicando **questo** evento. Il campo
   * è per evento: assente = nessuna prova. Non va mai confuso con il diff del
   * lotto (`changedRegions`), che resta solo una notizia sulla mappa.
   */
  regionIds?: string[];
  events?: string[];
  eventDetails?: Array<{
    id?: string;
    date?: string;
    headline?: string;
    detail?: string;
    source?: string;
    sourceActionIds?: string[];
    /** B2: stessa prova geografica per evento del formato canonico. */
    regionIds?: string[];
  }>;
  newTurn?: number;
  newDate?: string;
  /** Diff dell'intero lotto: aggiorna la mappa, non attribuisce luoghi. */
  changedRegions?: Array<{ id: string; [key: string]: unknown }>;
}

export interface NormalizedDispatch {
  eventId?: string;
  date?: string;
  headline: string;
  detail?: string;
  source: string;
  regionIds: string[];
  /**
   * Gli ordini da cui nasce il dispaccio. Il motore li collega per ID (§6.2) e
   * il frontend li traduce nel testo dell'ordine per il «Perché è accaduto».
   */
  sourceActionIds?: string[];
}

/**
 * ID canonici e non vuoti, deduplicati. Tutto-o-niente anche nel trasporto:
 * un elenco con un elemento malformato non può diventare una mappa ridotta.
 */
export function readEventRegionIds(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length) return [];
  if (!value.every((id): id is string => typeof id === 'string' && id.length > 0)) return [];
  return [...new Set(value)];
}

export function normalizeWorldEventPayload(data: WorldEventPayload): NormalizedDispatch[] {
  if (!data || typeof data !== 'object') return [];
  // Il diff del lotto non è mai la geografia di un singolo evento: qui non si
  // legge `changedRegions`, si legge solo il campo per evento già pubblicato.
  const regionIds = readEventRegionIds(data.regionIds);

  // F02: una riga outbox committata equivale a un singolo dispaccio.
  if (typeof data.headline === 'string' && data.headline.trim()) {
    return [{
      eventId: typeof data.eventId === 'string' ? data.eventId : undefined,
      date: data.date,
      headline: data.headline.trim(),
      detail: typeof data.detail === 'string' ? data.detail : undefined,
      source: typeof data.source === 'string' ? data.source : 'world',
      regionIds,
      sourceActionIds: Array.isArray(data.sourceActionIds) ? data.sourceActionIds.filter((id): id is string => typeof id === 'string') : undefined,
    }];
  }

  // Compatibilità con advanceDate/vecchi server: eventi e dettagli aggregati.
  // Ogni evento conserva solo la **propria** attribuzione; il diff del lotto
  // non viene prestato al primo evento.
  return (Array.isArray(data.events) ? data.events : []).flatMap((headline, index) => {
    if (typeof headline !== 'string' || !headline.trim()) return [];
    const detail = data.eventDetails?.[index];
    return [{
      eventId: typeof detail?.id === 'string' ? detail.id : undefined,
      date: detail?.date || data.newDate,
      headline: (detail?.headline || headline).trim(),
      detail: detail?.detail,
      source: detail?.source || 'world',
      regionIds: readEventRegionIds(detail?.regionIds),
      sourceActionIds: Array.isArray(detail?.sourceActionIds) ? detail.sourceActionIds : undefined,
    }];
  });
}
