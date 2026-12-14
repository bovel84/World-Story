/**
 * World Story — Stato di lettura dei dispacci
 * =========================================
 * Funzioni pure per il feed «Dispacci del mondo». Il modello è quello della
 * Cronaca (vedi `feedProjection.ts`): un solo record per ID, copie equivalenti
 * dello stesso contenuto condivise, varianti distinte indipendenti.
 *
 * Lettura esplicita (apertura articolo/«Leggi tutto»):
 *  - marca lette tutte le copie equivalenti del contenuto aperto;
 *  - **non** marca le varianti distinte con lo stesso titolo.
 *
 * La dismissione del bollettino automatico (Chiudi/Prossima/Apri archivio)
 * **non** è una lettura: passa da `newsFlashReads.dismissTeaser`.
 *
 * Atto esplicito («Segna tutti come letti»): marca ogni variante, perché è il
 * giocatore a chiederlo.
 *
 * L'idratazione della timeline conserva le letture per ID e per contenuto
 * equivalente: una nuova copia non riattiva l'avviso, una variante nuova non
 * viene dedotta letta.
 */
import {
  dispatchContentKey,
  mergeFeedRecord,
  projectFeed,
  type ProjectableFeedItem,
} from './feedProjection';

export type ReadableFeedItem = ProjectableFeedItem;

/**
 * Numero di dispacci visibili ancora da leggere: un gruppo (titolo) conta una
 * volta, anche quando le sue edizioni sono più di una. È lo stesso numero che
 * la Cronaca mostra come riga principale e che il badge HUD pubblica.
 */
export function countUnread(items: ReadableFeedItem[]): number {
  return projectFeed(items).filter(group => group.unread).length;
}

/**
 * Lettura automatica di un contenuto: marca tutte le copie equivalenti.
 * Restituisce lo stesso array se l'ID è assente o non resta nulla da marcare.
 */
export function markItemRead<T extends ReadableFeedItem>(items: T[], id: string): T[] {
  const target = items.find(item => item.id === id);
  if (!target) return items;
  const key = dispatchContentKey(target);
  let changed = false;
  const next = items.map(item => {
    if (item.read || dispatchContentKey(item) !== key) return item;
    changed = true;
    return { ...item, read: true };
  });
  return changed ? next : items;
}

/**
 * Atto esplicito: marca letto tutto, incluse le varianti distinte.
 * Restituisce lo stesso array se non c'è nulla da fare.
 */
export function markAllRead<T extends ReadableFeedItem>(items: T[]): T[] {
  return items.some(item => !item.read)
    ? items.map(item => (item.read ? item : { ...item, read: true }))
    : items;
}

/**
 * Riconcilia lo stato letto del feed precedente con la timeline idratata.
 * - stesso ID (anche con testo aggiornato) → conserva la lettura;
 * - contenuto equivalente (copia/alias con ID diverso) → conserva la lettura;
 * - variante nuova realmente distinta → rispetta il flag in arrivo (di norma
 *   resta da leggere), senza dedurre la lettura.
 */
export function reconcileFeedReads<T extends ReadableFeedItem>(
  previous: T[],
  incoming: T[],
): T[] {
  if (!previous.length || !incoming.length) return incoming;

  const readIds = new Set<string>();
  const readContentKeys = new Set<string>();
  const previousById = new Map<string, T>();
  const previousByContent = new Map<string, T>();
  for (const item of previous) {
    previousById.set(item.id, item);
    const contentKey = dispatchContentKey(item);
    if (!previousByContent.has(contentKey)) previousByContent.set(contentKey, item);
    if (!item.read) continue;
    readIds.add(item.id);
    readContentKeys.add(contentKey);
  }

  let changed = false;
  const next = incoming.map(item => {
    const source = previousById.get(item.id) ?? previousByContent.get(dispatchContentKey(item));
    // Regione e ordine noti restano anche se la copia in arrivo non li ripete.
    let nextItem = source ? mergeFeedRecord(source, item) : item;
    const knownRead = readIds.has(item.id) || readContentKeys.has(dispatchContentKey(item));
    if (!nextItem.read && knownRead) nextItem = { ...nextItem, read: true };
    if (nextItem !== item) changed = true;
    return nextItem;
  });
  return changed ? next : incoming;
}
