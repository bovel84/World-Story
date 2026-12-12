/**
 * World Story — collisioni delle etichette di mappa (Task C, P2)
 * ==============================================================
 * Paesi, regioni e città vivevano in due liste di collisione separate: una
 * etichetta di San Marino poteva coprire Firenze, e una città poteva coprire
 * l'icona di un reparto. Qui la decisione è **pura** e unica: rettangoli reali
 * proiettati sullo schermo, priorità esplicita, budget per le etichette non
 * interattive e protezione dei pittogrammi di unità/fronti.
 *
 * Non muove ancore e non rimpicciolisce hitbox: chiama questa funzione il
 * renderer, che applica solo visibilità/opacità e, se previsto, una posizione
 * alternativa del testo.
 */

export interface MapLabelRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface MapLabelCandidate {
  id: string;
  /** Più alto vince: selezionato/capitale sopra le etichette minori. */
  priority: number;
  /** Rettangolo reale dell'etichetta nella posizione primaria. */
  rect: MapLabelRect;
  /** Posizioni alternative da provare (es. sopra il marker) prima di tacere. */
  alternates?: readonly MapLabelRect[];
  /** Le etichette non interattive consumano il budget della vista ampia. */
  countsTowardBudget?: boolean;
}

export interface MapLabelPlacement {
  rect: MapLabelRect;
  alternateIndex: number;
}

export interface MapLabelLayoutInput {
  candidates: readonly MapLabelCandidate[];
  /** Pittogrammi di unità/fronti (non il bottone da 44px) e altri ostacoli. */
  obstacles?: readonly MapLabelRect[];
  budget?: number;
  padding?: number;
}

export interface MapLabelLayoutResult {
  accepted: Map<string, MapLabelPlacement>;
  suppressed: string[];
  budgetUsed: number;
}

/** Vero se i due rettangoli si sovrappongono, con padding simmetrico. */
export function rectsOverlap(a: MapLabelRect, b: MapLabelRect, padding = 4): boolean {
  return a.left - padding < b.right && a.right + padding > b.left
    && a.top - padding < b.bottom && a.bottom + padding > b.top;
}

/**
 * Budget delle etichette oggetto/città: a vista mondo poche, poi sempre più
 * dettaglio. Le etichette prioritarie (selezionata/capitale) possono essere
 * esenti dal budget tramite `countsTowardBudget: false`.
 */
export function mapCityLabelBudget(zoom: number, compact = false): number {
  const base = zoom < 3.0 ? 10
    : zoom < 3.6 ? 18
      : zoom < 4.5 ? 28
        : 48;
  return compact ? Math.max(4, Math.round(base * 0.65)) : base;
}

/**
 * Spaziatura dei rettangoli. A vista mondo i nomi dei paesi sono grandi e
 * vicini: senza più aria due nomi confinanti si toccano. La policy resta
 * conservativa (non nasconde una nazione perché un'altra è vicina) e si
 * adatta alla viewport compatta, dove i pixel sono più stretti.
 */
export function mapLabelPadding(zoom: number, compact = false): number {
  const safe = Number.isFinite(zoom) ? zoom : 0;
  const overview = safe < 2.4 ? 12 : safe < 3.0 ? 8 : 4;
  return compact ? Math.max(4, Math.round(overview * 0.75)) : overview;
}

/**
 * Ordina per priorità decrescente e accetta la prima posizione libera. Gli
 * ostacoli sono sempre occupati; le etichette soppresse sono dichiarate.
 */
export function layoutMapLabels(input: MapLabelLayoutInput): MapLabelLayoutResult {
  const padding = input.padding ?? 4;
  const budget = input.budget ?? Number.POSITIVE_INFINITY;
  const occupied: MapLabelRect[] = [...(input.obstacles ?? [])];
  const accepted = new Map<string, MapLabelPlacement>();
  const suppressed: string[] = [];
  let budgetUsed = 0;

  const ordered = input.candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => b.candidate.priority - a.candidate.priority || a.index - b.index);

  for (const { candidate } of ordered) {
    const counts = candidate.countsTowardBudget === true;
    if (counts && budgetUsed >= budget) {
      suppressed.push(candidate.id);
      continue;
    }
    const variants = [candidate.rect, ...(candidate.alternates ?? [])];
    let placedIndex = -1;
    for (let index = 0; index < variants.length; index += 1) {
      if (!occupied.some(box => rectsOverlap(variants[index], box, padding))) {
        placedIndex = index;
        break;
      }
    }
    if (placedIndex < 0) {
      suppressed.push(candidate.id);
      continue;
    }
    const rect = variants[placedIndex];
    occupied.push(rect);
    accepted.set(candidate.id, { rect, alternateIndex: placedIndex });
    if (counts) budgetUsed += 1;
  }

  return { accepted, suppressed, budgetUsed };
}
