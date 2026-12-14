/**
 * World Story — Proiezione di lettura dei dispacci
 * ===============================================
 * Funzioni pure per la Cronaca: un solo record visivo per ID, copie dello
 * stesso contenuto riconosciute senza confronti approssimativi, titoli uguali
 * riuniti **solo nello stesso mese di gioco**.
 *
 * Regole:
 *  - il titolo è normalizzato (case, punteggiatura, spazi, accenti) ma le cifre
 *    restano: `2000`, `11/01/2000` non spariscono;
 *  - date ignote o non complete non diventano gennaio di un anno reale e non si
 *    fondono con un mese noto;
 *  - lo stesso titolo è un gruppo anche fra mesi (un evento che continua non
 *    diventa una seconda notizia), ma i contenuti diversi restano varianti
 *    distinte, consultabili con la propria data;
 *  - copie equivalenti (stesso titolo e stesso corpo nello stesso mese) sono un
 *    solo contenuto: se una copia è letta, il contenuto è letto e una nuova
 *    copia non riattiva l'avviso.
 *
 * Nessuna dipendenza da React: A2 collegherà queste funzioni a `useFeed` e
 * `EventFeed` senza cambiare il modello dei dati.
 */

export interface ProjectableFeedItem {
  id: string;
  text?: string;
  detail?: string;
  date?: string;
  read?: boolean;
  /** Regioni toccate dall'evento, quando la fonte le conosce. */
  regionIds?: string[];
  /** Testo dell'ordine da cui nasce il dispaccio, quando esiste. */
  actionText?: string;
  /** ID canonici degli ordini collegati dal motore, quando esistono. */
  sourceActionIds?: string[];
}

export interface FeedVariant<T extends ProjectableFeedItem> {
  /** Chiave di equivalenza del contenuto (titolo + mese + corpo). */
  key: string;
  /** Copia equivalente più recente e coerente: rappresentante del contenuto. */
  item: T;
  /** Tutte le copie equivalenti (ID diversi, stesso contenuto). */
  items: T[];
  /** ID alias che rappresentano questo stesso contenuto. */
  sourceIds: string[];
  /** Falso quando almeno una copia equivalente è stata letta. */
  unread: boolean;
  /** Date gregoriane distinte delle copie equivalenti (ISO, crescenti). */
  sourceDates: string[];
}

export interface FeedGroup<T extends ProjectableFeedItem> {
  /** Chiave del gruppo: titolo normalizzato + mese (o `?` se ignoto). */
  key: string;
  title: string;
  /** Data più recente del gruppo (i metadati di riga usano la variante aperta). */
  date?: string;
  month: string | null;
  variants: FeedVariant<T>[];
  sourceIds: string[];
  /** Vero se almeno una variante distinta è ancora da leggere. */
  unread: boolean;
}

export interface DispatchDateParts {
  year: number;
  month: number;
  day: number;
  /** Giorno canonico `YYYY-MM-DD`. */
  iso: string;
  /** Mese canonico `YYYY-MM`. */
  monthKey: string;
}

const ISO_DISPATCH_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:[Zz]|([+-])(\d{2}):?(\d{2}))?)?$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/**
 * Data/tempo ammessi dal payload: ISO `YYYY-MM-DD`, oppure ISO con orario
 * (`T`/spazio, secondi e fuso opzionali). Solo date gregoriane reali: un giorno
 * inesistente (31 aprile, 29 febbraio non bisestile) o un'ora fuori dominio non
 * diventano una data di gioco. Una data parziale (`2000-01`) resta ignota.
 */
export function parseDispatchDate(value?: string): DispatchDateParts | null {
  const match = ISO_DISPATCH_DATE.exec(String(value ?? '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] === undefined ? 0 : Number(match[6]);
    if (hour > 23 || minute > 59 || second > 59) return null;
    if (match[7] && (Number(match[8]) > 23 || Number(match[9]) > 59)) return null;
  }
  return {
    year,
    month,
    day,
    iso: `${match[1]}-${match[2]}-${match[3]}`,
    monthKey: `${match[1]}-${match[2]}`,
  };
}

/** Mese di gioco `YYYY-MM`, oppure `null` per date ignote o non valide. */
export function dispatchMonth(date?: string): string | null {
  return parseDispatchDate(date)?.monthKey ?? null;
}

/**
 * Forma normalizzata per confronti esatti: minuscole, senza accenti, con
 * punteggiatura e spazi ridotti a un separatore. Lettere e cifre restano.
 */
export function normalizeDispatchText(value?: string): string {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/\p{Diacritic}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Titolo normalizzato. Un titolo vuoto non fonde dispacci diversi: usa l'ID
 * come identità, così due righe senza titolo restano distinte.
 */
function titleKey(item: ProjectableFeedItem): string {
  const normalized = normalizeDispatchText(item.text);
  return normalized || `id:${item.id}`;
}

/** Chiave del gruppo editoriale: stesso titolo, anche fra mesi diversi. */
export function dispatchGroupKey(item: ProjectableFeedItem): string {
  return titleKey(item);
}

/**
 * Chiave di equivalenza del contenuto. Lo stesso titolo e lo stesso corpo in
 * mesi diversi sono lo stesso dispaccio aggiornato (una sola voce, con le date
 * sorgente); contenuti diversi restano varianti distinte.
 */
export function dispatchContentKey(item: ProjectableFeedItem): string {
  const normalizedDetail = normalizeDispatchText(item.detail);
  const title = titleKey(item);
  // Solo i bollettini standard del saldo sono aggiornamenti periodici dello
  // stesso dispaccio. In cronaca, cifre diverse possono cambiare il fatto.
  const periodicBalance = /^(il bilancio del periodo chiude in (avanzo|disavanzo))$/.test(title)
    && normalizedDetail.includes('il saldo mensile del periodo si chiude');
  const detail = periodicBalance ? normalizedDetail.replace(/\d+/g, '#') : normalizedDetail;
  // Senza corpo non c'è prova che due record distinti siano copie: l'ID resta
  // l'identità, così non si fondono né si marcano letti insieme per errore.
  const body = detail ? `body:${detail}` : `id:${item.id}`;
  return `${title}#${body}`;
}

function laterDate(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return b > a ? b : a;
}

/** Unisce due record dello stesso ID senza perdere fonti già note. */
export function mergeFeedRecord<T extends ProjectableFeedItem>(existing: T, incoming: T): T {
  const merged = { ...existing, ...incoming };
  merged.read = existing.read || incoming.read ? true : incoming.read;
  if (!incoming.text && existing.text) merged.text = existing.text;
  if (!incoming.detail && existing.detail) merged.detail = existing.detail;
  if (!incoming.date && existing.date) merged.date = existing.date;
  if (!incoming.regionIds?.length && existing.regionIds?.length) merged.regionIds = existing.regionIds;
  if (!incoming.actionText && existing.actionText) merged.actionText = existing.actionText;
  if (!incoming.sourceActionIds?.length && existing.sourceActionIds?.length) merged.sourceActionIds = existing.sourceActionIds;
  return merged;
}

function canonicalDate(item: ProjectableFeedItem): string {
  return parseDispatchDate(item.date)?.iso ?? '';
}

/** Rappresentante: la copia equivalente con la data valida più recente. */
function latestCoherentCopy<T extends ProjectableFeedItem>(items: T[]): T {
  let representative = items[0];
  for (const item of items) {
    const candidateDate = canonicalDate(item);
    const representativeDate = canonicalDate(representative);
    if (!candidateDate) continue;
    if (!representativeDate || candidateDate > representativeDate) representative = item;
  }
  // Le fonti note (regione, ordine) non si perdono se la copia più recente non
  // le ripete: sono metadati dello stesso contenuto, non del giorno.
  let enriched = representative;
  const regionIds = representative.regionIds?.length
    ? representative.regionIds
    : items.find(item => item.regionIds?.length)?.regionIds;
  const actionText = representative.actionText || items.find(item => item.actionText)?.actionText;
  const sourceActionIds = representative.sourceActionIds?.length
    ? representative.sourceActionIds
    : items.find(item => item.sourceActionIds?.length)?.sourceActionIds;
  if (regionIds && regionIds !== representative.regionIds) {
    enriched = { ...enriched, regionIds };
  }
  if (actionText && actionText !== representative.actionText) {
    enriched = { ...enriched, actionText };
  }
  if (sourceActionIds && sourceActionIds !== representative.sourceActionIds) {
    enriched = { ...enriched, sourceActionIds };
  }
  return enriched;
}

function sourceDatesOf(items: ProjectableFeedItem[]): string[] {
  const dates = new Set<string>();
  for (const item of items) {
    const iso = canonicalDate(item);
    if (iso) dates.add(iso);
  }
  return [...dates].sort();
}

/**
 * Proiezione pura del feed. Deduplica prima per ID (un record visivo per ID),
 * poi raggruppa per titolo + mese e separa le varianti di contenuto. L'ordine
 * di prima comparsa è conservato.
 */
export function projectFeed<T extends ProjectableFeedItem>(items: T[]): FeedGroup<T>[] {
  // 1. Un solo record per ID. Se lo stesso ID arriva più volte, i campi più
  // recenti aggiornano il record e la lettura non regredisce.
  const byId = new Map<string, T>();
  const order: string[] = [];
  for (const item of items) {
    const existing = byId.get(item.id);
    if (!existing) {
      order.push(item.id);
      byId.set(item.id, item);
      continue;
    }
    byId.set(item.id, mergeFeedRecord(existing, item));
  }

  // 2. Raggruppa per titolo + mese, poi per contenuto equivalente.
  const groups = new Map<string, FeedGroup<T>>();
  for (const id of order) {
    const item = byId.get(id)!;
    const groupKey = dispatchGroupKey(item);
    const contentKey = dispatchContentKey(item);
    let group = groups.get(groupKey);
    if (!group) {
      group = {
        key: groupKey,
        title: item.text || '',
        date: item.date,
        month: dispatchMonth(item.date),
        variants: [],
        sourceIds: [],
        unread: false,
      };
      groups.set(groupKey, group);
    }

    group.sourceIds.push(item.id);
    group.date = laterDate(group.date, item.date);
    if (!group.title && item.text) group.title = item.text;

    let variant = group.variants.find(candidate => candidate.key === contentKey);
    if (!variant) {
      variant = { key: contentKey, item, items: [], sourceIds: [], unread: true, sourceDates: [] };
      group.variants.push(variant);
    }
    variant.items.push(item);
    variant.sourceIds.push(item.id);
    // Copie equivalenti: se una qualsiasi è letta, il contenuto è letto.
    variant.unread = !variant.items.some(copy => copy.read);
  }

  for (const group of groups.values()) {
    for (const variant of group.variants) {
      variant.item = latestCoherentCopy(variant.items);
      variant.sourceDates = sourceDatesOf(variant.items);
    }
    group.unread = group.variants.some(variant => variant.unread);
  }
  return [...groups.values()];
}
