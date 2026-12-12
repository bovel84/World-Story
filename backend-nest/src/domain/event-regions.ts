/**
 * B2 — prova geografica **per evento** del percorso applicativo.
 *
 * `regionIds` di un evento nasce solo dalle regioni che il motore ha davvero
 * mutato applicando la `mapChanges` di quell'evento (`applyMapChanges` →
 * regioni mutate). Non è il nome grezzo proposto dal modello: un cambio su un
 * luogo inesistente, respinto o già in essere non produce alcuna regione, e un
 * evento senza effetti non eredita la geografia del resto del lotto.
 *
 * Il campo resta **opzionale**: `undefined` significa «nessuna prova per
 * evento» (evento legacy, narrativo o non applicato), mai «nessun luogo».
 *
 * Il modulo è puro e vive in `domain` perché è usato sia dal percorso
 * applicativo (`game/*`) sia dal repository di lettura (`repositories/*`):
 * nessuno dei due deve importare l'altro per condividere la stessa regola.
 */

/** Regione minima: basta l'id canonico restituito dal mutatore. */
export interface MutatedRegionLike {
  id?: unknown;
}

/**
 * Id delle regioni mutate da un singolo evento applicato: deduplicati, in
 * ordine di applicazione, senza valori non canonici. Vuoto → `undefined`, così
 * il campo sparisce dal payload invece di dichiarare una mappa vuota.
 */
export function eventRegionIds(changed: readonly MutatedRegionLike[] | undefined): string[] | undefined {
  if (!changed?.length) return undefined;
  const ids: string[] = [];
  for (const region of changed) {
    const raw = region?.id;
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (!id || ids.includes(id)) continue;
    ids.push(id);
  }
  return ids.length ? ids : undefined;
}

/**
 * Sanifica un elenco letto da JSON persistito (save/checkpoint/`turn_results`):
 * un elenco vuoto o malformato non diventa un luogo attribuito.
 */
export function sanitizeEventRegionIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return eventRegionIds(value.map(id => ({ id })));
}

/** Fonte ordinata di una riga di cronaca: l'evento **esatto** da cui nasce. */
export interface TimelineRowSource {
  /** Titolo già pubblico della riga (quello che entra in `turn_results.events`). */
  headline: string;
  /** Data dell'evento datato; assente per le righe che non sono eventi. */
  date?: string;
  /** Descrizione dell'evento; assente per le righe che non sono eventi. */
  detail?: string;
  /** Regioni mutate applicando **questo** evento; assente = nessuna prova. */
  regionIds?: string[];
}

/** Riga di cronaca del turno (sottoinsieme di `TimelineEventRecord`). */
export interface TimelineRow {
  id: string;
  date: string;
  headline: string;
  detail: string;
  source: 'world';
  simulationId?: string;
  sourceActionIds?: string[];
  regionIds?: string[];
}

export interface TimelineRowOptions {
  /** Prefisso degli id di riga (l'id del `turnResult`). */
  idPrefix: string;
  /** Data di gioco usata quando la riga non è un evento datato. */
  fallbackDate: string;
  /** Testo di cronaca usato quando la riga non ha una descrizione propria. */
  narration: string;
  /** Direttive respinte: la loro riga conserva il proprio testo. */
  voidedHeadlines: readonly string[];
  /** Ordini del lotto associati al titolo (legame del motore, non geografia). */
  sourceActionIdsByHeadline?: ReadonlyMap<string, readonly string[]>;
  simulationId?: string;
}

/**
 * Riga di cronaca per ogni titolo, con l'attribuzione presa dalla fonte della
 * **stessa posizione**.
 *
 * Il titolo non è una chiave: due eventi applicati possono ripeterlo e una
 * riga che non è un evento applicato (direttiva respinta, nota economica) può
 * coincidere con il titolo di un evento vero. Per questo `sources` è ordinato
 * come `headlines` e la riga eredita data, descrizione e `regionIds` solo dalla
 * propria fonte — verificata anche sul titolo. Senza fonte (o con fonti
 * disallineate) la riga resta senza prova geografica, invece di prendere in
 * prestito quella di un altro evento.
 */
export function buildTimelineRows(
  headlines: readonly string[],
  sources: readonly TimelineRowSource[],
  options: TimelineRowOptions,
): TimelineRow[] {
  return headlines.map((headline, index) => {
    const candidate = sources[index];
    const source = candidate && candidate.headline === headline ? candidate : undefined;
    const regionIds = source?.regionIds?.length ? [...source.regionIds] : undefined;
    const sourceActionIds = [...(options.sourceActionIdsByHeadline?.get(headline) || [])];
    return {
      id: `${options.idPrefix}-${index}`,
      date: source?.date || options.fallbackDate,
      headline,
      detail: source?.detail || (options.voidedHeadlines.includes(headline) ? headline : options.narration),
      source: 'world' as const,
      simulationId: options.simulationId,
      sourceActionIds,
      ...(regionIds ? { regionIds } : {}),
    };
  });
}

/**
 * Copia pubblica di un evento senza `regionIds` proposti dal modello.
 *
 * Gli eventi del provider sono JSON non tipizzati: una chiave `regionIds`
 * scritta dal modello arriverebbe intatta fino al client e verrebbe letta come
 * prova geografica. Solo la regione restituita dal mutatore può viaggiare,
 * quindi le anteprime e i payload grezzi partono da questa copia.
 */
export function withoutProposedRegionIds(event: object): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...event };
  delete copy.regionIds;
  return copy;
}
