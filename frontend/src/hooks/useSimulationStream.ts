/**
 * World Story — Fase 2: `useSimulationStream`
 * ==========================================
 * La sottoscrizione SSE — turni, eventi di salto, dispacci committati, chat
 * diplomatica live, crisi e fine partita — era un blocco di ~240 righe dentro
 * `App.tsx`. Questo hook lo possiede, con il contratto invariato:
 *
 *  - le anteprime LLM non mutano mai data, mappa o bollettino: solo il
 *    checkpoint committato aggiorna il client (I11);
 *  - HTTP, SSE e polling possono arrivare in ordine diverso: gli ID canonici
 *    rendono innocui replay e duplicati;
 *  - alla riconnessione si reinvia la chiave browser prima della prossima
 *    elaborazione LLM;
 *  - l'errore SSE non sblocca «Avanza»: il job HTTP asincrono resta autorevole.
 *
 * Feed, playback e timeline sono hook con stato proprio: qui ricevono i loro
 * valori dall'unica istanza creata in `App`, mai da una seconda chiamata.
 */
import { useCallback, useEffect, useRef } from 'react';
import { chatsApi, gameApi } from '../services/api';
import type { GameEnding } from '../services/api';
import { normalizeWorldEventPayload } from '../services/dispatches';
import { useSSE, type SSEScope } from '../services/sse';
import { useChatStore, useGameStore } from '../stores';
import { useSimulationStore } from '../stores/simulationRuntime';
import { useToast } from '../components/ui/ToastProvider';
import { clearPausedRun, isClosedSimulationRunStatus } from './pausedSimulation';
import { mergeConfirmedFeed, normalizeDispatchHeadline, stableDispatchId, streamEventPosition } from './feedIntegration';

/** GET di riconciliazione per una pausa senza lettore né turno SSE noto: il
 *  fallback c'è, ma non diventa un polling senza fine. */
const HIDDEN_PAUSE_PROBES = 3;

export interface UseSimulationStreamOptions {
  gameId: string | null;
  pushFeed: (
    text: string,
    kind: any,
    date?: string,
    detail?: string,
    eventId?: string,
    announce?: boolean,
    regionIds?: string[],
    sourceActionIds?: string[],
  ) => void;
  /**
   * Traduce gli ID degli ordini nel loro testo, per il «Perché è accaduto».
   * Il testo vive nella coda autorevole, non nel titolo del dispaccio.
   */
  actionTextFor: (sourceActionIds?: string[]) => string | undefined;
  setFeedItems: React.Dispatch<React.SetStateAction<any[]>>;
  resetForRewind: () => void;
  applyCheckpointRegions: (changedRegions: any[] | undefined) => void;
  setPausedReader: React.Dispatch<React.SetStateAction<any>>;
  pausedReader: any;
  handleTimelineOpen: () => Promise<void>;
  rehydrateBrowserApiKey: () => Promise<void>;
  setGameEnding: React.Dispatch<React.SetStateAction<GameEnding | null>>;
  setIsProcessingTurn: React.Dispatch<React.SetStateAction<boolean>>;
  setTurnProgress: React.Dispatch<React.SetStateAction<string>>;
}

export interface SimulationStream {
  /** ID del run in corso visto dallo stream: usato da Intervieni e dalla ripresa. */
  activeSimulationIdRef: React.MutableRefObject<string | undefined>;
}

export function useSimulationStream({
  gameId,
  pushFeed,
  actionTextFor,
  setFeedItems,
  resetForRewind,
  applyCheckpointRegions,
  setPausedReader,
  pausedReader,
  handleTimelineOpen,
  rehydrateBrowserApiKey,
  setGameEnding,
  setIsProcessingTurn,
  setTurnProgress,
}: UseSimulationStreamOptions): SimulationStream {
  const { setCurrentGame, setCurrentWorld, setChangedRegions, clearChangedRegions, addHistory, setHistory } = useGameStore();
  const { notify } = useToast();

  const activeSimulationIdRef = useRef<string | undefined>();
  const streamedEventCountRef = useRef(0);
  const hiddenPauseProbeRef = useRef<{ runId: string; attempts: number } | null>(null);

  // Identità del ramo corrente: un restore cambia ramo senza cambiare gioco.
  // La sottoscrizione si rilega al nuovo ramo e gli handler della vecchia
  // EventSource non pubblicano più nulla (review A).
  const liveBranchId = useSimulationStore(state => state.state?.branchId ?? null);
  const currentSseScope = useCallback((): SSEScope | null => {
    const live = useSimulationStore.getState().state;
    return live ? { gameId: live.gameId, branchId: live.branchId } : null;
  }, []);

  useSSE(gameId, {
    onTurnStart: (data) => {
      console.log('[SSE] Turn started:', data);
      activeSimulationIdRef.current = data?.simulationId;
      streamedEventCountRef.current = 0;
      setIsProcessingTurn(true);
      setTurnProgress('Elaborazione mossa...');
    },
    onGeneratingNarration: () => {
      console.log('[SSE] Generating narration...');
      setTurnProgress('Generazione narrazione...');
    },
    onLLMProgress: (data) => {
      const ready = data.eventsReady ?? streamedEventCountRef.current;
      setTurnProgress(ready > 0
        ? `Generazione del prossimo evento… ${ready} già ${ready === 1 ? 'pubblicato' : 'pubblicati'}`
        : `Generazione del primo evento… ${data.chars} car.`);
    },
    onJumpEvent: (data) => {
      // §9.3: checkpoint per-evento committato — data, mappa e lettore si
      // aggiornano insieme al checkpoint, con ID canonico per la dedup HTTP/SSE.
      if (data.checkpoint) {
        // F06 µ2: l’evento va allo stesso reducer di HTTP e polling.
        useSimulationStore.getState().dispatch({
          scope: 'timeline',
          worldRevision: data.revision,
          sequence: data.revision ?? data.index + 1,
          eventId: data.eventId || (data.simulationId ? `${data.simulationId}-${data.index}` : undefined),
          payload: {
            event: {
              id: data.eventId || (data.simulationId ? `${data.simulationId}-${data.index}` : ''),
              date: data.event?.date || '', headline: data.event?.headline || '',
              detail: data.event?.description, source: 'world',
              ...(data.event?.regionIds?.length ? { regionIds: data.event.regionIds } : {}),
            },
            changedRegions: data.changedRegions,
            awaitingNext: data.awaitingNext ? { remaining: data.awaitingNext.remaining, destination: data.awaitingNext.destination } : undefined,
            checkpointId: data.checkpointId,
          },
        });
        if (data.event?.date) {
          setCurrentGame(prev => prev ? { ...prev, currentDate: data.event.date } : prev);
        }
        applyCheckpointRegions(data.changedRegions);
        if (data.event?.headline) {
          // Il checkpoint che richiede decisione è già presentato dal lettore
          // G22: non sovrapponiamo una seconda notizia centrale. La geografia
          // del dispaccio è quella **dell'evento**, mai il diff del lotto.
          pushFeed(
            data.event.headline, 'world', data.event.date, data.event.description, data.eventId,
            !data.awaitingNext,
            data.event.regionIds?.length ? data.event.regionIds : undefined,
          );
        }
        if (data.awaitingNext && data.simulationId) {
          const event = {
            id: data.eventId || `${data.simulationId}-${data.index}`,
            date: data.event.date,
            headline: data.event.headline,
            detail: data.event.description,
            source: 'world',
            ...(data.event.regionIds?.length ? { regionIds: data.event.regionIds } : {}),
          };
          setPausedReader((previous: any) => {
            const earlier = previous && previous.simulationId === data.simulationId
              ? (previous.disclosedEvents || [previous.event])
              : [];
            // B1 — se la stessa pagina è già arrivata con l'attribuzione
            // autorevole (HTTP/GET) e l'ordine di arrivo SSE non la ripete,
            // il luogo **della stessa pagina** resta. Mai una geografia presa
            // da un altro evento o dal cambiamento del lotto.
            const known = earlier.find((item: any) => item.id === event.id);
            const attributed = event.regionIds?.length
              ? event
              : known?.regionIds?.length ? { ...event, regionIds: known.regionIds } : event;
            return {
              simulationId: data.simulationId!, event: attributed,
              remaining: data.awaitingNext!.remaining,
              destination: data.awaitingNext!.destination,
              checkpointId: data.checkpointId, revision: data.revision,
              disclosedEvents: [...earlier.filter((item: any) => item.id !== attributed.id), attributed],
            };
          });
        }
        setTurnProgress(`Evento applicato: ${data.event?.headline || ''}`);
        return;
      }
      const number = data.index + 1;
      streamedEventCountRef.current = Math.max(streamedEventCountRef.current, number);
      setTurnProgress(`Evento ${number}: ${data.event?.headline || ''}`);
      // Feed live: l'evento appare nel momento esatto in cui il modello lo completa.
      // F06 passo 6: le ANTEPRIME non commesse non aprono mai il bollettino
      // (news flash riservato ai checkpoint commessi); restano solo in cronaca.
      if (data.event?.headline) {
        pushFeed(`Evento ${number}: ${data.event.headline}`, 'live', data.event.date, data.event.description, undefined, false);
      }
      // Anteprime LLM non mutano mai il client: data e mappa si aggiornano
      // solo con il checkpoint committato (turn_complete).
      if (data.checkpoint && data.event?.date) {
        setCurrentGame(prev => prev ? { ...prev, currentDate: data.event.date } : prev);
      }
      if (data.checkpoint && data.changedRegions?.length) {
        const liveWorld = useGameStore.getState().currentWorld;
        if (liveWorld) {
          const regions = { ...liveWorld.regions };
          for (const changed of data.changedRegions || []) {
            if (regions[changed.id]) regions[changed.id] = { ...regions[changed.id], ...changed };
          }
          setCurrentWorld({ ...liveWorld, regions });
        }
        const ids = data.changedRegions.map((region: any) => region.id);
        setChangedRegions(ids);
        setTimeout(() => clearChangedRegions(), 3000);
      }
    },
    onActionVoided: (data) => {
      setTurnProgress(`⊘ Azione rifiutata: ${data.reason || data.action}`);
    },
    // La nazione è caduta: la partita si chiude con un epilogo, non con un
    // ennesimo turno. Il pannello resta finché il giocatore non sceglie.
    onGameOver: (data) => {
      if (data?.ending) {
        setGameEnding(data.ending);
        setIsProcessingTurn(false);
        setTurnProgress('');
      }
    },
    // Messaggio diplomatico live: aggiorna thread/lista e badge senza polling.
    onChatMessage: (data) => {
      const chatStore = useChatStore.getState();
      const isNewChannel = !chatStore.chats.some(chat => chat.id === data.chatId);
      const messageAlreadyPresent = !!data.message?.id
        && (chatStore.messagesByChat[data.chatId] || []).some(message => message.id === data.message.id);
      const isViewingThread = chatStore.chatPanelVisible && chatStore.activeChatId === data.chatId;
      chatStore.handleIncomingChatMessage(data);
      // Reused conversations receive dispatches on later turns too. The badge
      // alone was easy to miss; notify on every NEW incoming NPC message outside
      // the visible thread, not only when a brand-new channel is created.
      if (!messageAlreadyPresent && !isViewingThread) {
        const interlocutors = (data.participants || [])
          .filter(participant => participant.role !== 'player')
          .map(participant => participant.name);
        const source = data.senderName || interlocutors.join(', ') || data.polityName;
        const label = isNewChannel
          ? (interlocutors.length > 1 ? 'Nuova riunione diplomatica' : 'Nuovo canale diplomatico')
          : 'Nuovo messaggio diplomatico';
        notify(`${label}${source ? `: ${source}` : ''}`, 'info');
      }
      const updated = useChatStore.getState();
      if (updated.chatPanelVisible && updated.activeChatId === data.chatId && gameId) {
        chatsApi.markRead(gameId, data.chatId)
          .then(() => useChatStore.getState().markRead(data.chatId))
          .catch(e => console.warn('[App] Impossibile segnare la chat come letta:', e));
      }
    },
    // Fase 3: commento proattivo del consulente dopo il turno — nel feed con nota
    onAdvisorProactive: (data) => {
      if (data?.content) {
        useChatStore.getState().addAdvisorMessage({
          role: 'assistant',
          content: data.content,
          proactive: true,
        });
      }
    },
    // Dispacci committati: l'outbox F02 invia un evento canonico alla volta;
    // advanceDate e i server precedenti possono ancora inviare un blocco.
    onWorldEvent: (data) => {
      console.log('[SSE] World event:', data);
      for (const dispatch of normalizeWorldEventPayload(data)) {
        pushFeed(
          dispatch.headline,
          'world',
          dispatch.date,
          dispatch.detail,
          dispatch.eventId,
          true,
          dispatch.regionIds,
          dispatch.sourceActionIds,
        );
      }
      // Aggiorna data/turno e le regioni cambiate (payload aggregato legacy).
      // L'evento outbox singolo viene seguito dal turn_complete autorevole.
      if (data.newTurn && data.newDate) {
        setCurrentGame(prev => prev ? {
          ...prev,
          currentTurn: data.newTurn!,
          currentDate: data.newDate!,
        } : prev);
      }
      if (data.changedRegions?.length) {
        applyCheckpointRegions(data.changedRegions);
      }
    },
    onTurnComplete: (data) => {
      // Additivo dal server nuovo: il terminale dichiara il run chiuso. Se non
      // c'è (server precedente) non si indovina l'identità da un ref.
      const closedRunId = typeof data?.simulationId === 'string' && data.simulationId
        ? data.simulationId as string
        : undefined;
      const liveGame = useGameStore.getState().currentGame;
      const currentRunId = activeSimulationIdRef.current
        || pausedReader?.simulationId
        || liveGame?.pausedSimulation?.simulationId;
      // Un terminale di un altro run (o arrivato in ritardo su un run più
      // nuovo) non chiude questa pausa, non spegne il turno in corso e non
      // pubblica la sua data su questa partita.
      if (closedRunId && currentRunId && closedRunId !== currentRunId) {
        console.warn('[SSE] Terminale di un altro run ignorato:', closedRunId, '≠', currentRunId);
        return;
      }
      console.log('[SSE] Turn complete:', data);
      setIsProcessingTurn(false);
      setTurnProgress('');
      if (closedRunId) {
        // Identità confermata: spariscono il lettore e la pausa **esatti** di
        // questo gioco e run. La pausa di un run più nuovo resta e possiede il
        // turno: altrimenti una risposta persa riaprirebbe lo stesso stallo.
        if (pausedReader?.simulationId === closedRunId) setPausedReader(null);
        clearPausedRun(gameId, closedRunId);
        if (activeSimulationIdRef.current === closedRunId) activeSimulationIdRef.current = undefined;
      } else {
        // Server precedente senza identità: il lettore del turno chiuso si
        // chiude, la pausa esatta la riconcilia il polling con la GET del run
        // (nessun azzeramento per timing o per ref indovinato).
        setPausedReader(null);
      }
      if (data?.rewound || data?.resetTimeline) {
        // Rewind NON è un nuovo dispaccio. Cancella subito notizie in anteprima,
        // card obsolete e storico locale del turno scartato, poi refetch canonico.
        resetForRewind();
        const restoredTurn = Number(data.newTurn) || 1;
        setHistory(useGameStore.getState().history.filter(item => item.turn < restoredTurn));
        if (data.newDate) {
          setCurrentGame(prev => prev ? {
            ...prev, currentTurn: restoredTurn, currentDate: data.newDate,
          } : prev);
        }
        void handleTimelineOpen();
        return;
      }
      if (data?.pausedBudget) {
        pushFeed('Nessun ulteriore sviluppo viene confermato nel periodo. Avanza di nuovo per proseguire la cronaca.', 'world', data.newDate);
      }

      // Il feed: gli eventi «live» di questo turno diventano eventi definitivi.
      // Stesso scrittore della proiezione: le anteprime sono sostituite, gli ID
      // canonici non si duplicano e un contenuto equivalente già letto resta
      // letto (nessun nuovo avviso, nessun riavvolgimento).
      // A5: senza ID canonico il ripiego usa la posizione stabile del turno
      // **solo quando manca il corpo**. Stesso titolo, stesso mese e nessun
      // dettaglio rendono due resoconti identici al contenuto: senza posizione
      // il secondo veniva scartato come copia del primo. Col corpo l'ID resta
      // quello di sempre (autorità della timeline invariata), e un replay dello
      // stesso turno riproduce comunque la stessa posizione.
      setFeedItems(prev => {
        const confirmed = (data?.events || []).map((ev: string, index: number) => {
          const detail = data?.eventDetails?.[index];
          const text = normalizeDispatchHeadline(ev);
          const date = detail?.date || data?.newDate;
          const body = detail?.detail || data?.narration;
          return {
            id: detail?.id
              ? `tl-${detail.id}`
              : stableDispatchId(
                { id: '', text, detail: body, date },
                body ? '' : streamEventPosition(data?.turn ?? data?.newTurn, index),
              ),
            date,
            text,
            detail: body,
            kind: 'world' as const,
            actionText: actionTextFor(detail?.sourceActionIds),
            // B2 — la conferma canonica porta la geografia provata per questo
            // evento; il diff `changedRegions` del lotto resta solo mappa.
            regionIds: detail?.regionIds?.length ? detail.regionIds : undefined,
          };
        });
        return mergeConfirmedFeed(prev, confirmed);
      });

      // Add to history
      if (data) {
        addHistory({
          turn: data.turn,
          action: data.action || 'Mossa',
          result: data.narration,
          events: data.events,
          eventDetails: data.eventDetails,
          periodEnd: data.newDate,
        });

        // Update current game state
        if (data.newTurn && data.newDate) {
          setCurrentGame(prev => prev ? {
            ...prev,
            currentTurn: data.newTurn,
            currentDate: data.newDate,
          } : prev);
        }
        if (data.changedRegions?.length) {
          const liveWorld = useGameStore.getState().currentWorld;
          if (liveWorld) {
            const regions = { ...liveWorld.regions };
            for (const changed of data.changedRegions) {
              if (regions[changed.id]) regions[changed.id] = { ...regions[changed.id], ...changed };
            }
            setCurrentWorld({ ...liveWorld, regions });
          }
          setChangedRegions(data.changedRegions.map((region: any) => region.id));
          setTimeout(() => clearChangedRegions(), 3000);
        }
        void handleTimelineOpen();
      }
    },
    onConnected: () => {
      console.log('[SSE] Connected to game events');
      // Una riconnessione SSE spesso indica un riavvio del backend: reinvia
      // subito la chiave browser prima della prossima elaborazione LLM.
      void rehydrateBrowserApiKey();
    },
    onAutosaveFailed: (data) => {
      notify(
        `Partita non salvata automaticamente${data?.message ? `: ${data.message}` : ''}. Usa «Salva partita» per riprovare.`,
        'error',
      );
    },
    onError: (error) => {
      console.error('[SSE] Error:', error);
      // Il job HTTP asincrono resta autorevole anche se il proxy interrompe
      // temporaneamente SSE: non nascondere il progresso né sbloccare Avanza.
    },
  }, { branchId: liveBranchId, currentScope: currentSseScope });

  // F06 passo 6: se SSE cade, il polling del run recupera i checkpoint già
  // commessi: gli eventi vanno allo stesso reducer (la dedup per eventId rende
  // innocui i doppioni) e il lettore in pausa si riconcilia con awaitingNext.
  useEffect(() => {
    if (!gameId) return;
    const timer = window.setInterval(async () => {
      const liveGame = useGameStore.getState().currentGame;
      const pausedRunId = liveGame?.pausedSimulation?.simulationId;
      const readerRunId = pausedReader?.simulationId;
      const activeRunId = activeSimulationIdRef.current;
      // La pausa pubblicata è un ulteriore candidato: se SSE ha già chiuso il
      // lettore e la risposta HTTP di `/next` si è persa, il fallback non può
      // sparire con il lettore.
      const runId = activeRunId || readerRunId || pausedRunId;
      if (!runId) return;
      if (!activeRunId && !readerRunId) {
        // Solo pausa: riconciliazione dal server ma limitata, così una pausa
        // vera (che il click riapre dal server) non diventa polling infinito.
        const probe = hiddenPauseProbeRef.current;
        if (!probe || probe.runId !== runId) {
          hiddenPauseProbeRef.current = { runId, attempts: 0 };
        }
        const current = hiddenPauseProbeRef.current!;
        if (current.attempts >= HIDDEN_PAUSE_PROBES) return;
        current.attempts += 1;
      } else if (hiddenPauseProbeRef.current) {
        hiddenPauseProbeRef.current = null;
      }
      try {
        const data = await gameApi.getSimulationRun(gameId, runId);
        const sim = useSimulationStore.getState();
        // Un run è chiuso solo per uno stato terminale dichiarato dal server:
        // `running` o `awaiting_next` restano una pausa valida.
        const runClosed = !data.awaitingNext && isClosedSimulationRunStatus(data.run?.status);
        for (const event of data.events || []) {
          sim.dispatch({
            scope: 'timeline',
            eventId: event.id,
            payload: {
              event: {
                id: event.id, date: event.date, headline: event.headline, detail: event.detail,
                source: event.source || 'world',
                ...(event.regionIds?.length ? { regionIds: event.regionIds } : {}),
              },
              changedRegions: [],
              checkpointId: event.checkpointId,
              awaitingNext: data.awaitingNext && data.awaitingNext.eventId === event.id
                ? { remaining: data.awaitingNext.remaining, destination: data.awaitingNext.destination }
                : undefined,
              runCompleted: runClosed && event.id === data.events?.[data.events.length - 1]?.id,
            },
          });
        }
        if (data.awaitingNext && pausedReader?.simulationId === runId
            && (pausedReader.remaining !== data.awaitingNext.remaining
                || pausedReader.destination !== data.awaitingNext.destination)) {
          setPausedReader((prev: any) => prev && prev.simulationId === runId ? {
            ...prev,
            remaining: data.awaitingNext!.remaining,
            destination: data.awaitingNext!.destination,
            revision: data.awaitingNext!.revision ?? prev.revision,
            checkpointId: data.awaitingNext!.checkpointId ?? prev.checkpointId,
          } : prev);
        }
        if (runClosed) {
          // Il terminale esterno chiude il lettore; la pausa chiusa non può
          // restare nello store, altrimenti il salto successivo è rifiutato
          // prima della POST. Si azzera solo quella di questo gioco e run.
          if (pausedReader?.simulationId === runId) setPausedReader(null);
          if (activeSimulationIdRef.current === runId) activeSimulationIdRef.current = undefined;
          clearPausedRun(gameId, runId);
          hiddenPauseProbeRef.current = null;
        }
      } catch (e: any) {
        // Run non più noto al server: non lo si interroga per sempre. La pausa
        // resta (identità non confermata): mai azzerarla per un errore.
        if (e?.status === 404 && activeSimulationIdRef.current === runId) {
          activeSimulationIdRef.current = undefined;
        }
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [gameId, pausedReader?.simulationId, pausedReader?.remaining, pausedReader?.destination]);

  return { activeSimulationIdRef };
}

