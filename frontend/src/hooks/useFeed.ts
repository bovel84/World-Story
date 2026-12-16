/**
 * World Story — Fase 2: `useFeed`
 * ==============================
 * La cronaca live — dispacci, coda delle notizie «arrivate ora», stato di
 * lettura — era un blocco di stato e callback in `App.tsx`. Questo hook lo
 * possiede, con lo stesso contratto:
 *
 *  - gli eventi con ID canonico del server non vengono duplicati (replay SSE,
 *    riconnessioni e refetch restano innocui);
 *  - il feed conserva gli ultimi 120 eventi;
 *  - solo il flusso annunciato mette la notizia in primo piano: replay e copie
 *    equivalenti (anche con ID diverso) non riaprono il bollettino;
 *  - i poll della timeline non marcano né riavvolgono le letture: il primo
 *    caricamento considera letto l'archivio storico, poi solo le letture già
 *    fatte si conservano e gli eventi nuovi restano da leggere;
 *  - al cambio partita feed, coda e memo degli annunci ripartono puliti.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { gameApi, type TimelineEntry } from '../services/api';
import type { FeedItem } from '../components/Game/EventFeed';
import { countUnread, markAllRead } from '../components/Game/feedUnread';
import { dismissTeaser, readTeaser } from '../components/Game/newsFlashReads';
import { useGameStore } from '../stores/gameStore';
import {
  MAX_FEED_ITEMS,
  mergeCanonicalTimeline,
  mergeTimelineEntries,
  normalizeDispatchHeadline,
  recentTimelineWindow,
  rememberAnnouncement,
} from './feedIntegration';

export interface UseFeedOptions {
  gameId: string | null;
  /** Setter della timeline: il preload della cronaca la riallinea insieme al feed. */
  setTimeline: React.Dispatch<React.SetStateAction<TimelineEntry[]>>;
}

export interface Feed {
  feedItems: FeedItem[];
  setFeedItems: React.Dispatch<React.SetStateAction<FeedItem[]>>;
  newsQueue: FeedItem[];
  newsOpen: boolean;
  unreadFeedCount: number;
  pushFeed: (
    text: string,
    kind: FeedItem['kind'],
    date?: string,
    detail?: string,
    eventId?: string,
    announce?: boolean,
    regionIds?: string[],
    /** ID degli ordini da cui nasce il dispaccio (§3.2/8). */
    sourceActionIds?: string[],
  ) => void;
  /** Traduce gli ID degli ordini nel loro testo (§3.2/8). */
  actionTextFor: (sourceActionIds?: string[]) => string | undefined;
  publishEventDetails: (details: any[]) => void;
  markFeedRead: (id: string) => void;
  markAllFeedRead: () => void;
  dismissNews: (showNext: boolean) => void;
  /** Svuota le anteprime del futuro scartato e ricarica il feed canonico. */
  resetForRewind: () => void;
}

export function useFeed({ gameId, setTimeline }: UseFeedOptions): Feed {
  const [feedItems, setFeedItems] = useState<FeedItem[]>([]);
  /** Dispacci arrivati ora: mostrati uno per volta, mai dalla timeline storica. */
  const [newsQueue, setNewsQueue] = useState<FeedItem[]>([]);
  const [newsOpen, setNewsOpen] = useState(false);
  /** ID e contenuti già annunciati: una copia equivalente non riapre il bollettino. */
  const announcedNewsRef = useRef(new Set<string>());
  /** Il primo caricamento riuscito della timeline segna letto l'archivio storico. */
  const archiveLoadedRef = useRef(false);
  /** Fence di sequenza: una risposta partita prima di un reset non pubblica. */
  const timelineRequestRef = useRef(0);
  /** Un solo GET della cronaca alla volta: i tick lenti si coalescono. */
  const timelineInFlightRef = useRef(false);
  const [feedRevision, setFeedRevision] = useState(0);
  const resetForRewind = useCallback(() => {
    // Invalida la GET in volo e riapre la corsa alla prossima fotografia.
    timelineRequestRef.current += 1;
    timelineInFlightRef.current = false;
    announcedNewsRef.current.clear();
    archiveLoadedRef.current = false;
    setNewsQueue([]);
    setNewsOpen(false);
    setFeedItems([]);
    setFeedRevision(revision => revision + 1);
  }, []);

  /**
   * Risolve gli ID degli ordini nel loro testo, leggendo la **coda autorevole**
   * (RAM e DB). È l'ultimo miglio del «Perché è accaduto»: il motore collega il
   * dispaccio all'ordine per ID, e qui l'ID diventa la frase che il giocatore
   * aveva scritto. Se la coda non contiene più l'ordine (è già stato emesso e
   * rimosso), il testo non si inventa: la sezione resta nascosta.
   */
  const actionTextFor = useCallback((sourceActionIds?: string[]): string | undefined => {
    if (!sourceActionIds?.length) return undefined;
    const coda = useGameStore.getState().pendingActions || [];
    const testi = coda
      .filter((action: { id?: string; text?: string }) => sourceActionIds.includes(String(action.id)))
      .map((action: { text?: string }) => String(action.text || '').trim())
      .filter(Boolean);
    return testi.length ? testi.join(' · ') : undefined;
  }, []);

  const pushFeed = useCallback((
    text: string,
    kind: FeedItem['kind'],
    date?: string,
    detail?: string,
    eventId?: string,
    announce = true,
    regionIds?: string[],
    /**
     * §3.2/8: gli ID degli ordini da cui nasce il dispaccio. Il testo si
     * risolve dalla coda, che è la sola fonte del testo originale dell'ordine
     * (mai ricostruito dal titolo del dispaccio).
     */
    sourceActionIds?: string[],
  ) => {
    const actionText = actionTextFor(sourceActionIds);
    // Gli eventi provenienti dal server hanno un ID stabile: riusarlo rende
    // innocui replay SSE, riconnessioni e refetch della cronaca.
    const item: FeedItem = {
      id: eventId ? `tl-${eventId}` : `f${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      // L'anteprima live porta «Evento N:»: la Cronaca mostra il titolo, così
      // anteprima e conferma sono la stessa voce (e la stessa lettura).
      text: normalizeDispatchHeadline(text),
      kind,
      date,
      detail,
      regionIds: regionIds?.length ? regionIds : undefined,
      actionText: actionText?.trim() ? actionText : undefined,
      sourceActionIds: sourceActionIds?.length ? sourceActionIds : undefined,
      // Ogni nuovo dispaccio arriva da leggere; l'archivio viene marcato letto
      // al primo pre-caricamento della timeline.
      read: false,
    };
    setFeedItems(prev => {
      if (eventId && prev.some(existing => existing.id === item.id)) return prev;
      const next = [...prev, item];
      // Cap: tieni gli ultimi 120 eventi
      return next.length > MAX_FEED_ITEMS ? next.slice(next.length - MAX_FEED_ITEMS) : next;
    });
    // Solo il flusso live/SSE mette la notizia in primo piano. La timeline
    // ricaricata è archivio e non deve riaprire vecchie notizie. L'avviso è
    // deduplicato per ID **e** contenuto equivalente: una copia o un replay
    // non riaprono il bollettino.
    if (announce && rememberAnnouncement(announcedNewsRef.current, item)) {
      setNewsQueue(prev => [...prev, item]);
      setNewsOpen(true);
    }
  }, [actionTextFor]);

  useEffect(() => {
    // Cambio partita: invalida anche la GET della partita precedente.
    timelineRequestRef.current += 1;
    timelineInFlightRef.current = false;
    announcedNewsRef.current.clear();
    archiveLoadedRef.current = false;
    setNewsQueue([]);
    setNewsOpen(false);
    setFeedItems([]); // la cronaca riparte dalla timeline della nuova partita
  }, [gameId]);

  // Al cambio partita: prediscarica la finestra recente della timeline e la
  // tiene allineata ogni 15s (recupero affidabile quando lo stream SSE viene
  // chiuso dal proxy; i dispacci già presenti conservano lo stato di lettura).
  //
  // Il turno canonico evita di chiedere sempre i primi 50 turni: con molti
  // turni la pagina sarebbe vecchia e la fusione cancellerebbe gli eventi
  // confermati più recenti. Una sola richiesta per poll, sequenza fenced e
  // senza sovrascrivere la cronaca paginata dalla scrivania.
  useEffect(() => {
    if (!gameId) return;
    let cancelled = false;
    // Ogni generazione dell'effetto invalida le risposte precedenti.
    timelineRequestRef.current += 1;
    timelineInFlightRef.current = false;
    const refreshTimeline = async () => {
      if (cancelled || timelineInFlightRef.current) return;
      timelineInFlightRef.current = true;
      const requestId = ++timelineRequestRef.current;
      try {
        const currentTurn = useGameStore.getState().currentGame?.currentTurn;
        const data = await gameApi.timeline(gameId, recentTimelineWindow(currentTurn));
        if (cancelled || requestId !== timelineRequestRef.current) return;
        // Un load della stessa partita può aver già pubblicato un'altra
        // fotografia: la risposta vecchia non appartiene più a questa corsa.
        if (useGameStore.getState().currentGame?.id !== gameId) return;
        const items: FeedItem[] = [];
        for (const entry of data.timeline || []) {
          for (const ev of entry.events || []) {
            items.push({
              id: `tl-${ev.id}`,
              date: ev.date,
              // Stessa forma del feed live: niente prefisso «Evento N:».
              text: normalizeDispatchHeadline(ev.headline),
              detail: ev.detail || entry.narration,
              kind: 'timeline',
              // Il primo caricamento marca letto l'archivio; i poll successivi
              // non marcano nulla in silenzio (vedi mergeCanonicalTimeline).
              read: false,
              // Il collegamento all'ordine viaggia anche nell'archivio: la
              // Timeline espone `sourceActionIds` per evento.
              actionText: actionTextFor(ev.sourceActionIds),
              sourceActionIds: ev.sourceActionIds?.length ? ev.sourceActionIds : undefined,
              // B2 — geografia per evento dall'archivio canonico: se il motore
              // non l'ha provata il campo resta assente, mai il diff del lotto.
              regionIds: ev.regionIds?.length ? [...ev.regionIds] : undefined,
            });
          }
        }
        const firstLoad = !archiveLoadedRef.current;
        archiveLoadedRef.current = true;
        // Il feed chiede solo la finestra recente: unirlo alla cronaca della
        // scrivania non perde i turni già paginati né azzera la cronaca.
        setTimeline(prev => mergeTimelineEntries(prev, data.timeline || []));
        // La cronaca HTTP canonica è autoritativa per la pagina ricevuta; le
        // voci confermate fuori pagina restano nello stesso snapshot. Le
        // anteprime live ancora in corso restano; le letture si conservano per
        // ID e per contenuto equivalente; un evento confermato nuovo resta da
        // leggere.
        setFeedItems(prev => mergeCanonicalTimeline(prev, items, firstLoad));
      } catch (e) {
        console.warn('[App] Feed: impossibile aggiornare la timeline:', e);
      } finally {
        if (requestId === timelineRequestRef.current) timelineInFlightRef.current = false;
      }
    };
    void refreshTimeline();
    const timer = window.setInterval(() => void refreshTimeline(), 15_000);
    // Un'operazione del motore (Forze, chat) chiede subito la cronaca: la voce
    // compare nella stessa sessione senza aspettare il prossimo turno o il poll.
    const onRefresh = () => { void refreshTimeline(); };
    window.addEventListener('ws:feed-refresh', onRefresh);
    return () => {
      cancelled = true;
      timelineInFlightRef.current = false;
      timelineRequestRef.current += 1;
      window.clearInterval(timer);
      window.removeEventListener('ws:feed-refresh', onRefresh);
    };
  }, [gameId, setTimeline, feedRevision, actionTextFor]);

  /** Riconcilia i dettagli restituiti via HTTP con lo stesso feed dell'SSE.
   * Gli ID canonici rendono innocui ordine di arrivo e duplicati per azione. */
  const publishEventDetails = useCallback((details: any[]) => {
    const unique = new Map<string, any>();
    for (const detail of details || []) {
      if (!detail?.headline) continue;
      const key = detail.id || `${detail.date || ''}|${detail.headline}`;
      if (!unique.has(key)) unique.set(key, detail);
    }
    for (const detail of unique.values()) {
      pushFeed(
        detail.headline, 'world', detail.date, detail.detail, detail.id, true,
        // Geografia **dell'evento** ricevuta sullo stesso dettaglio; niente
        // deduzione dal lotto o dal testo.
        detail.regionIds?.length ? detail.regionIds : undefined,
        detail.sourceActionIds,
      );
    }
  }, [pushFeed]);

  /** Lettura esplicita: apertura articolo o «Leggi tutto» del bollettino. */
  const markFeedRead = useCallback((id: string) => {
    setFeedItems(prev => readTeaser(prev, id));
  }, []);

  /** «Segna tutti come letti» dal pannello Dispacci. */
  const markAllFeedRead = useCallback(() => {
    setFeedItems(prev => markAllRead(prev));
  }, []);

  const dismissNews = (showNext: boolean) => {
    // Chiudere o saltare un avviso automatico non è leggere: la coda avanza,
    // la lista dei dispacci resta intatta (nessun `read`, pallini invariati).
    const next = dismissTeaser(feedItems, newsQueue, showNext);
    setFeedItems(next.items);
    setNewsQueue(next.queue);
    setNewsOpen(next.open);
  };

  /** Dispacci ancora da leggere: il badge della HUD mostra questo, non il totale. */
  const unreadFeedCount = useMemo(() => countUnread(feedItems), [feedItems]);

  return {
    feedItems,
    setFeedItems,
    newsQueue,
    newsOpen,
    unreadFeedCount,
    pushFeed,
    /** Traduce gli ID degli ordini nel loro testo (§3.2/8). */
    actionTextFor,
    publishEventDetails,
    markFeedRead,
    markAllFeedRead,
    dismissNews,
    resetForRewind,
  };
}
