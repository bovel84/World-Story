/**
 * World Story — A2: integrazione della Cronaca con la proiezione di lettura
 * ========================================================================
 * La proiezione pura (`feedProjection.ts` + `feedUnread.ts`, A1) descrive
 * *cosa* il lettore vede. Questo modulo collega quella descrizione ai due
 * scrittori reali del feed, senza aggiungere stato al motore:
 *
 *  1. **Annunci** (`rememberAnnouncement`): un avviso è legato all'ID e al
 *     contenuto equivalente. Copie con ID diverso e replay SSE/HTTP non
 *     riaprono il bollettino; una variante sostanziale (corpo o mese diverso)
 *     sì.
 *  2. **Timeline canonica** (`mergeCanonicalTimeline`): al primo caricamento
 *     l'archivio storico è considerato letto (compromesso dichiarato dalla
 *     spec); dai poll successivi in poi le letture si conservano per ID e per
 *     contenuto equivalente, mentre un evento confermato nuovo resta da
 *     leggere — niente marcature silenziose e niente riavvolgimenti.
 *  3. **Eventi confermati dal turno** (`mergeConfirmedFeed`): lo scrittore
 *     diretto di `useSimulationStream` sostituisce le anteprime live, non
 *     duplica gli ID già presenti e eredita la lettura dall'anteprima
 *     equivalente.
 *
 * Le date ignote non diventano gennaio: l'equivalenza usa le stesse chiavi di
 * A1 (`dispatchMonth`), che per una data incompleta restituisce `null`.
 */
import {
  dispatchContentKey,
  mergeFeedRecord,
  type ProjectableFeedItem,
} from '../components/Game/feedProjection';
import { reconcileFeedReads, type ReadableFeedItem } from '../components/Game/feedUnread';

/** Cap storico del feed: lo stesso di `useFeed` (ultimi 120 eventi). */
export const MAX_FEED_ITEMS = 120;

/** Dimensione della finestra recente letta dai poll della cronaca. */
export const RECENT_FEED_TURNS = 50;

export interface TimedFeedItem extends ReadableFeedItem {
  kind: 'timeline' | 'world' | 'live';
  regionIds?: string[];
  actionText?: string;
  sourceActionIds?: string[];
}

/**
 * Finestra recente della cronaca. La timeline si pagina **in avanti**
 * (`turn > after`): per non chiedere sempre i primi 50 turni si parte dal
 * turno canonico della partita e si torna indietro della dimensione della
 * pagina. Una sola richiesta per poll, mai un cursore negativo.
 */
export function recentTimelineWindow(
  currentTurn: number | undefined,
  limit = RECENT_FEED_TURNS,
): { after: number; limit: number } {
  const safeLimit = Number.isFinite(limit) && limit > 0
    ? Math.min(Math.floor(limit), 500)
    : RECENT_FEED_TURNS;
  const turn = Number(currentTurn);
  const safeTurn = Number.isFinite(turn) && turn > 0 ? Math.floor(turn) : 0;
  return { after: Math.max(0, safeTurn - safeLimit), limit: safeLimit };
}

/**
 * Unisce una pagina della timeline alla cronaca già caricata dalla scrivania.
 * I turni già presenti non si perdono quando il feed chiede solo la finestra
 * recente; lo stesso turno viene aggiornato con la pagina in arrivo. Una
 * pagina vuota (rete o DB momentaneamente vuoti) non cancella la cronaca.
 */
export function mergeTimelineEntries<T extends { turn: number }>(existing: T[], incoming: T[]): T[] {
  if (!incoming.length) return existing;
  const byTurn = new Map<number, T>();
  for (const entry of existing) byTurn.set(entry.turn, entry);
  for (const entry of incoming) byTurn.set(entry.turn, entry);
  return [...byTurn.values()].sort((a, b) => a.turn - b.turn);
}

/**
 * Toglie solo il prefisso di anteprima «Evento N:». Le cifre del titolo
 * restano: `Bilancio 2000` non diventa `Bilancio`.
 */
export function normalizeDispatchHeadline(value?: string): string {
  return String(value ?? '').replace(/^\s*Evento\s+\d+\s*:\s*/i, '').trim();
}

/**
 * ID di ripiego stabile per un evento confermato senza ID canonico. Due
 * replay dello stesso contenuto ricevono lo stesso ID (FNV-1a su titolo, mese
 * e corpo), quindi non si accumulano righe e la lettura non si perde.
 *
 * `seed` è la **posizione stabile** dell'evento nello stream (`turno:indice`,
 * vedi `streamEventPosition`). Serve solo quando il contenuto non distingue due
 * resoconti — stesso titolo, stesso mese, nessun corpo —: senza posizione il
 * secondo veniva scartato come copia del primo. Un replay conserva la stessa
 * posizione, quindi lo stesso ID.
 */
export function stableDispatchId(item: ProjectableFeedItem, seed = ''): string {
  const contentKey = dispatchContentKey({ ...item, id: 'stable' });
  const key = seed ? `${contentKey}|${seed}` : contentKey;
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `tc-${hash.toString(36)}`;
}

/**
 * Posizione stabile di un evento di turno nello stream: il turno (o il nuovo
 * turno) e l'indice nell'elenco degli eventi. Un replay dello stesso turno
 * riproduce la stessa posizione; due eventi distinti dello stesso turno no.
 */
export function streamEventPosition(turn: unknown, index: number): string {
  const numeric = Number(turn);
  const stableTurn = Number.isFinite(numeric) ? String(Math.floor(numeric)) : 'x';
  const stableIndex = Number.isFinite(index) ? Math.max(0, Math.floor(index)) : 0;
  return `${stableTurn}:${stableIndex}`;
}

/**
 * Registra un annuncio una sola volta. L'avviso è condiviso da ID e contenuto
 * equivalente; restituisce `true` solo quando il bollettino va aperto.
 */
export function rememberAnnouncement(seen: Set<string>, item: ProjectableFeedItem): boolean {
  const idKey = `id:${item.id}`;
  const contentKey = `content:${dispatchContentKey({
    ...item,
    text: normalizeDispatchHeadline(item.text),
  })}`;
  if (seen.has(idKey) || seen.has(contentKey)) return false;
  seen.add(idKey);
  seen.add(contentKey);
  return true;
}

function mergeById<T extends TimedFeedItem>(items: T[]): T[] {
  const byId = new Map<string, T>();
  for (const item of items) {
    const existing = byId.get(item.id);
    if (!existing) {
      byId.set(item.id, item);
      continue;
    }
    // Un ID ripetuto non duplica la riga né riavvolge la lettura; regione e
    // ordine già noti non si perdono se la copia in arrivo non li ripete.
    byId.set(item.id, mergeFeedRecord(existing, item));
  }
  return [...byId.values()];
}

/**
 * Fusione della timeline HTTP con il feed locale.
 *
 * - `firstLoad` è il primo caricamento riuscito della partita: l'archivio
 *   storico è letto, come accettato dalla spec.
 * - nei poll successivi l'evento in arrivo non è mai dato per letto: le
 *   letture del feed precedente si conservano per ID e per contenuto
 *   equivalente (`reconcileFeedReads`), le altre restano da leggere.
 * - la pagina recente non è l'intero archivio: le voci confermate che cadono
 *   fuori dalla finestra restano nello stesso snapshot (fino al cap), così un
 *   poll non cancella gli eventi nuovi solo perché non sono nella pagina.
 * - le anteprime live ancora in corso sopravvivono al poll.
 */
export function mergeCanonicalTimeline<T extends TimedFeedItem>(
  previous: T[],
  incoming: T[],
  firstLoad: boolean,
): T[] {
  const live = previous.filter(item => item.kind === 'live');
  const unreadIncoming = incoming.map(item => ({ ...item, read: false }));
  let canonical: T[];
  if (firstLoad) {
    // Compromesso dichiarato: l'archivio storico è letto. Ma ciò che SSE/HTTP
    // aveva già annunciato come nuovo non viene letto in silenzio dal primo
    // caricamento: il giocatore lo vede ancora da leggere.
    const knownUnreadIds = new Set(previous.filter(item => !item.read).map(item => item.id));
    const knownUnreadContent = new Set(
      previous.filter(item => !item.read).map(item => dispatchContentKey(item)),
    );
    const previousById = new Map(previous.map(item => [item.id, item]));
    const previousByContent = new Map(previous.map(item => [dispatchContentKey(item), item]));
    canonical = unreadIncoming.map(item => {
      const source = previousById.get(item.id) ?? previousByContent.get(dispatchContentKey(item));
      const merged = source ? mergeFeedRecord(source, item) : item;
      const knownUnread = knownUnreadIds.has(item.id)
        || knownUnreadContent.has(dispatchContentKey(item));
      return { ...merged, read: !knownUnread };
    });
  } else {
    // La pagina recente non è l'intero archivio: le voci già confermate che
    // oggi cadono fuori dalla finestra restano nel feed dello stesso snapshot
    // (fino al cap). Un rewind o un load azzera il feed, quindi non si
    // riusano voci di un'altra fotografia.
    const reconciled = reconcileFeedReads(previous, unreadIncoming);
    const incomingById = new Map(reconciled.map(item => [item.id, item]));
    const incomingByContent = new Map<string, T>();
    for (const item of reconciled) {
      const key = dispatchContentKey(item);
      if (!incomingByContent.has(key)) incomingByContent.set(key, item);
    }
    const consumed = new Set<string>();
    const kept: T[] = [];
    for (const previousItem of previous) {
      if (previousItem.kind === 'live') continue;
      const sameId = incomingById.get(previousItem.id);
      if (sameId) {
        consumed.add(sameId.id);
        kept.push(sameId);
        continue;
      }
      // Una copia equivalente con ID diverso: vince l'ID canonico in arrivo,
      // che ha già ereditato lettura e metadati noti.
      const sameContent = incomingByContent.get(dispatchContentKey(previousItem));
      if (sameContent) {
        consumed.add(sameContent.id);
        kept.push(sameContent);
        continue;
      }
      kept.push(previousItem);
    }
    for (const item of reconciled) {
      if (!consumed.has(item.id)) kept.push(item);
    }
    canonical = kept;
  }
  return mergeById([...live, ...canonical]).slice(-MAX_FEED_ITEMS);
}

/**
 * Fusione degli eventi confermati dal turno (scrittore diretto SSE).
 * Le anteprime live sono sostituite; un ID già presente vince e conserva la
 * lettura; una conferma equivalente a un'anteprima letta eredita la lettura.
 */
export function mergeConfirmedFeed<T extends TimedFeedItem>(
  previous: T[],
  confirmed: T[],
): T[] {
  const kept = previous.filter(item => item.kind !== 'live');
  const reconciled = reconcileFeedReads(
    previous,
    confirmed.map(item => ({ ...item, read: item.read ?? false })),
  );
  return mergeById([...kept, ...reconciled]).slice(-MAX_FEED_ITEMS);
}
