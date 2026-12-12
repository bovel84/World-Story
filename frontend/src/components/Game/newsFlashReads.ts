/**
 * P2 — Il bollettino automatico non è una lettura.
 * ================================================
 * Il difetto del report («i pallini spariscono solo all'apertura») nasce qui:
 * la dismissione dell'avviso automatico marcava letto il dispaccio anche se il
 * giocatore aveva solo chiuso il bollettino o saltato alla notizia successiva.
 *
 * Regole, in un unico posto e senza stato:
 *  - **dismettere** (`Chiudi`, `Prossima notizia`, `Apri archivio`) toglie solo
 *    l'avviso dalla coda; la lista dei dispacci non viene toccata, quindi il
 *    pallino, il contatore e la HUD restano coerenti;
 *  - **leggere** è un atto esplicito — apertura dell'articolo o «Leggi tutto»
 *    nel bollettino — e usa la stessa regola di `feedUnread`: marca la variante
 *    annunciata con le sue copie equivalenti, mai le varianti distinte;
 *  - «Segna tutti come letti» resta l'atto esplicito separato (`markAllRead`).
 */
import { markItemRead, type ReadableFeedItem } from './feedUnread';

export interface TeaserDismissal<T> {
  /** La lista dei dispacci, restituita intatta: dismettere non marca nulla. */
  items: T[];
  /** La coda senza l'avviso corrente. */
  queue: T[];
  /** Vero solo se si è chiesto di mostrare la successiva e c'è davvero. */
  open: boolean;
}

/** Chiude o salta l'avviso corrente. Non legge: la lista torna invariata. */
export function dismissTeaser<T extends ReadableFeedItem>(
  items: T[],
  queue: T[],
  showNext: boolean,
): TeaserDismissal<T> {
  const rest = queue.slice(1);
  return { items, queue: rest, open: showNext && rest.length > 0 };
}

/** «Leggi tutto» esplicito: legge la variante annunciata e le sue copie. */
export function readTeaser<T extends ReadableFeedItem>(items: T[], id: string): T[] {
  return markItemRead(items, id);
}
