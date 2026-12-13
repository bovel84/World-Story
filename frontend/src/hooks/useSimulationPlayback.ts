/**
 * World Story — Fase 2: `useSimulationPlayback`
 * ============================================
 * Il playback «un evento alla volta» dei salti fissi — lettore del checkpoint,
 * cicatrici temporali del confine appena cambiato, ripresa dopo refresh,
 * «Continua» e «Intervieni qui» — viveva in `App.tsx`. Questo hook lo possiede.
 *
 * Contratto invariato (§9.3/F06):
 *  - un run in pausa possiede il turno; il lettore è ricostruito dal server,
 *    mai indovinato dal client;
 *  - la coda persistita è riletta dopo ogni decisione del lettore;
 *  - la cicatrice temporale segna solo un vero cambio di padronanza e decade
 *    da sola dopo qualche secondo;
 *  - HTTP e SSE possono arrivare in ordine diverso: l'ID canonico evita
 *    duplicati nel foglio degli eventi divulgati.
 */
import { useEffect, useRef, useState } from 'react';
import { gameApi } from '../services/api';
import type { Game } from '../types';
import type { TemporalScar } from '../components/Map/TemporalScarLayer';
import type { PlaybackReaderState } from '../components/Game/SimulationEventReader';
import { useGameStore, useUIStore } from '../stores';
import {
  clearPausedRun,
  completionAppliesToGame,
  isClosedSimulationRunStatus,
  pauseMatchesRun,
} from './pausedSimulation';

export interface RunCompletionOutcome {
  type: string;
  simulationId: string;
  /** Partita in cui il run è stato chiuso. Obbligatoria: un esito senza
   *  identità esatta non applica alcun effetto. */
  gameId: string;
  actions?: any[];
  newDate: string;
  newTurn: number;
  result?: { turn: number; narration: string; events: string[]; eventDetails?: any[]; periodStart: string; periodEnd: string };
}

export interface SimulationPlayback {
  pausedReader: PlaybackReaderState | null;
  setPausedReader: React.Dispatch<React.SetStateAction<PlaybackReaderState | null>>;
  temporalScars: TemporalScar[];
  setTemporalScars: React.Dispatch<React.SetStateAction<TemporalScar[]>>;
  scarTimersRef: React.MutableRefObject<ReturnType<typeof setTimeout>[]>;
  applyCheckpointRegions: (changedRegions: any[] | undefined) => void;
  applyRunCompletion: (outcome: RunCompletionOutcome) => Promise<void>;
  restorePausedReader: (game: Game) => Promise<void>;
  handleContinueNext: () => Promise<void>;
  /** Prova del 13/12 — un click autorizza i checkpoint rimanenti fino alla destinazione. */
  handleSkipToDestination: () => Promise<void>;
  /** Vero mentre «Salta al …» sta autorizzando i checkpoint uno per uno. */
  skippingToDestination: boolean;
  handleInterveneHere: () => Promise<void>;
}

export function useSimulationPlayback(): SimulationPlayback {
  const { loading, setLoading } = useUIStore();
  const {
    currentGame, setCurrentGame, setCurrentWorld,
    setPendingActions, addHistory, setChangedRegions, clearChangedRegions,
  } = useGameStore();

  const [pausedReader, setPausedReader] = useState<PlaybackReaderState | null>(null);
  const [temporalScars, setTemporalScars] = useState<TemporalScar[]>([]);
  const scarTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  // Fence delle GET di ripristino: una richiesta partita prima di un terminale
  // non può riaprire il lettore né resuscitare una pausa già chiusa.
  const restoreRequestRef = useRef(0);

  const applyCheckpointRegions = (changedRegions: any[] | undefined) => {
    if (!changedRegions?.length) return;
    const liveWorld = useGameStore.getState().currentWorld;
    const previousStates: TemporalScar[] = [];
    if (liveWorld) {
      const regions = { ...liveWorld.regions };
      for (const changed of changedRegions) {
        const before = regions[changed.id];
        if (!before) continue;
        // Cicatrice solo su vero cambio di padronanza: aggiornamenti non territoriali
        // (oggetti, statistiche) non lasciano segno sul confine.
        const ownerChanged = !!changed.owner && changed.owner !== before.owner;
        if (ownerChanged) {
          previousStates.push({
            id: changed.id,
            name: changed.name || before.name || changed.id,
            previousOwner: before.owner || '',
            previousColor: before.color || '#8a8f9a',
            startedAt: Date.now(),
          });
        }
        regions[changed.id] = { ...before, ...changed };
      }
      setCurrentWorld({ ...liveWorld, regions });
    }
    if (previousStates.length > 0) {
      const fresh = previousStates.map(scar => ({ ...scar, startedAt: Date.now() }));
      setTemporalScars(prev => [
        // Le cicatrici già presenti sulla stessa regione vengono sostituite:
        // vale l'ultimo confine noto.
        ...prev.filter(existing => !fresh.some(item => item.id === existing.id)),
        ...fresh,
      ]);
      const scarIds = fresh.map(scar => scar.id);
      const timer = setTimeout(() => {
        setTemporalScars(prev => prev.filter(existing => !scarIds.includes(existing.id)));
      }, 9000);
      scarTimersRef.current.push(timer);
    }
    setChangedRegions(changedRegions.map((region: any) => region.id));
    setTimeout(() => clearChangedRegions(), 3000);
  };

  /** Il run scaglionato è chiuso: finalizza cronaca, data e turno con gli
   * stessi percorsi di actions_processed/world_advanced. */
  const applyRunCompletion = async (outcome: RunCompletionOutcome) => {
    // Fence esatto PRIMA di ogni effetto: un esito di un'altra partita non
    // svuota questo lettore, non scrive nella cronaca aperta, non invalida i
    // ripristini in volo e non pubblica la sua data/turno.
    if (!completionAppliesToGame(useGameStore.getState().currentGame, outcome.gameId)) return;
    // Da qui in poi ogni ripristino in volo è superato: il run non è più in
    // pausa, quindi non deve tornare a chiedere una decisione.
    restoreRequestRef.current += 1;
    setPausedReader(null);
    for (const action of outcome.actions || []) {
      if (action.result) {
        addHistory({
          turn: action.result.turn,
          action: action.text,
          result: action.result.narration,
          events: action.result.events,
          eventDetails: action.result.eventDetails,
          periodStart: action.result.periodStart,
          periodEnd: action.result.periodEnd,
        });
      }
    }
    if (outcome.result && !(outcome.actions || []).some((action: any) => action.result)) {
      addHistory({
        turn: outcome.result.turn,
        action: outcome.type === 'paused_budget' ? '⏸ Salto sospeso: budget esaurito' : 'Salto temporale',
        result: outcome.result.narration,
        events: outcome.result.events,
        eventDetails: outcome.result.eventDetails,
        periodStart: outcome.result.periodStart,
        periodEnd: outcome.result.periodEnd,
      });
    }
    // Data, turno e pausa si aggiornano nello stesso commit: la pausa del run
    // appena chiuso sparisce, una pausa di un altro run (o di un'altra
    // partita) resta intatta e continua a possedere il turno.
    setCurrentGame(prev => {
      if (!prev) return prev;
      if (prev.id !== outcome.gameId) return prev;
      const closedPause = pauseMatchesRun(prev, outcome.gameId, outcome.simulationId);
      return {
        ...prev,
        currentTurn: outcome.newTurn,
        currentDate: outcome.newDate,
        ...(closedPause ? { pausedSimulation: null } : {}),
      };
    });
  };

  /** Dopo refresh o ripristino, un run in pausa riapre il lettore al suo
   * checkpoint: il playback scaglionato è durevole (§9.2). */
  const restorePausedReader = async (game: Game) => {
    const paused = game.pausedSimulation;
    // Ogni chiamata è una generazione: solo l'ultima può pubblicare il lettore.
    const requestId = ++restoreRequestRef.current;
    if (!paused?.simulationId) {
      setPausedReader(null);
      return;
    }
    // Il fence vale per **entrambe** le uscite (risposta ed errore): una GET
    // partita prima del terminale non appartiene più a questa partita.
    const isCurrentRequest = () => requestId === restoreRequestRef.current
      && completionAppliesToGame(useGameStore.getState().currentGame, game.id);
    try {
      const run = await gameApi.getSimulationRun(game.id, paused.simulationId);
      if (!isCurrentRequest()) return;
      const liveGame = useGameStore.getState().currentGame;
      if (!liveGame || liveGame.id !== game.id) return;
      const stillPaused = pauseMatchesRun(liveGame, game.id, paused.simulationId);
      const lastEvent = run.events?.[run.events.length - 1];
      if (run.awaitingNext && lastEvent) {
        // Un run più nuovo può possedere il turno: la pausa vera resta sua.
        if (!stillPaused) return;
        setPausedReader({
          simulationId: paused.simulationId,
          event: {
            id: lastEvent.id,
            date: lastEvent.date,
            headline: lastEvent.headline,
            detail: lastEvent.detail,
            source: lastEvent.source,
            // B1/B2: l'attribuzione opzionale viaggia con la stessa pagina
            // ripristinata; se il motore non l'ha pubblicata resta assente.
            ...(lastEvent.regionIds ? { regionIds: lastEvent.regionIds } : {}),
          },
          remaining: run.awaitingNext.remaining,
          destination: run.awaitingNext.destination,
          checkpointId: run.awaitingNext.checkpointId,
          revision: run.awaitingNext.revision,
          disclosedEvents: run.events.map(event => ({
            id: event.id, date: event.date, headline: event.headline,
            detail: event.detail, source: event.source,
            ...(event.regionIds ? { regionIds: event.regionIds } : {}),
          })),
        });
        return;
      }
      // Il server ha chiuso il run (terminale perso): chiudere il lettore non
      // basta, la pausa esatta va azzerata, altrimenti il salto successivo è
      // rifiutato per sempre prima della POST. Solo un'identità confermata dal
      // server (stato terminale del run) autorizza l'azzeramento.
      if (stillPaused) setPausedReader(null);
      if (isClosedSimulationRunStatus(run.run?.status)) {
        clearPausedRun(game.id, paused.simulationId);
      }
    } catch (e) {
      console.warn('[App] Impossibile ricostruire il run in pausa:', e);
      // Un errore di una GET superata non chiude il lettore del run corrente.
      if (!isCurrentRequest()) return;
      setPausedReader(null);
    }
  };

  // Riconcilia qualunque percorso che abbia ottenuto un Game già in pausa
  // (apertura diretta, refresh, save/load): il lettore G22 non può restare
  // invisibile mentre il server giustamente blocca un nuovo salto.
  useEffect(() => {
    const runId = currentGame?.pausedSimulation?.simulationId;
    if (runId && pausedReader?.simulationId !== runId) {
      void restorePausedReader(currentGame);
    }
  }, [currentGame?.id, currentGame?.pausedSimulation?.simulationId, pausedReader?.simulationId]);

  /** Un checkpoint successivo arrivato da `/next`: stessa pagina, stessa data. */
  type ContinueResult = Awaited<ReturnType<typeof gameApi.continueSimulation>>;
  const applyAwaitingNext = (result: ContinueResult): void => {
    setPausedReader(previous => {
      const earlier = previous?.simulationId === result.simulationId
        ? (previous.disclosedEvents || [previous.event])
        : [];
      return {
        simulationId: result.simulationId,
        event: result.event!,
        remaining: result.remaining ?? 0,
        destination: result.destination ?? '',
        checkpointId: result.checkpointId,
        revision: result.revision,
        disclosedEvents: [...earlier.filter(event => event.id !== result.event!.id), result.event!],
      };
    });
    setCurrentGame(prev => prev ? { ...prev, currentDate: result.newDate, currentTurn: result.newTurn } : prev);
    applyCheckpointRegions(result.changedRegions);
  };

  /**
   * Prova del 13/12 — «Salta al …»: un solo click al posto di un «Evento
   * successivo» per ogni dispaccio. Ogni checkpoint resta autorizzato dalla
   * stessa POST canonica `/next`, in ordine; gli eventi restano nelle Notizie.
   * Si ferma se la partita o il run cambiano, o al primo errore.
   */
  const [skippingToDestination, setSkippingToDestination] = useState(false);
  const handleSkipToDestination = async () => {
    if (!currentGame || !pausedReader || loading) return;
    const gameId = currentGame.id;
    const runId = pausedReader.simulationId;
    const stillOurs = () => useGameStore.getState().currentGame?.id === gameId;
    setLoading(true);
    setSkippingToDestination(true);
    try {
      // Tetto difensivo: un run ha al più qualche decina di checkpoint.
      for (let step = 0; step < 64; step += 1) {
        const result = await gameApi.continueSimulation(gameId, runId);
        if (!stillOurs() || result.simulationId !== runId) return;
        if (result.type === 'awaiting_next' && result.event) {
          applyAwaitingNext(result);
          continue;
        }
        await applyRunCompletion({ ...result, gameId });
        break;
      }
      if (!stillOurs()) return;
      const authoritativeQueue = await gameApi.getPendingActions(gameId);
      setPendingActions(authoritativeQueue.pendingActions || []);
    } catch (e) {
      console.error('Skip to destination failed:', e);
    } finally {
      setSkippingToDestination(false);
      setLoading(false);
    }
  };

  /** «Continua»: autorizza il checkpoint per-evento successivo del run sospeso. */
  const handleContinueNext = async () => {
    if (!currentGame || !pausedReader || loading) return;
    const gameId = currentGame.id;
    setLoading(true);
    try {
      const result = await gameApi.continueSimulation(currentGame.id, pausedReader.simulationId);
      if (result.type === 'awaiting_next' && result.event) {
        setPausedReader(previous => {
          const earlier = previous?.simulationId === result.simulationId
            ? (previous.disclosedEvents || [previous.event])
            : [];
          return {
            simulationId: result.simulationId,
            event: result.event!,
            remaining: result.remaining ?? 0,
            destination: result.destination ?? '',
            checkpointId: result.checkpointId,
            revision: result.revision,
            // HTTP e SSE possono arrivare in ordine diverso: l'ID canonico
            // impedisce di duplicare una pagina già letta nel foglio G22.
            disclosedEvents: [...earlier.filter(event => event.id !== result.event!.id), result.event!],
          };
        });
        setCurrentGame(prev => prev ? { ...prev, currentDate: result.newDate, currentTurn: result.newTurn } : prev);
        applyCheckpointRegions(result.changedRegions);
      } else {
        // run_completed / paused_budget / intervened: il salto è chiuso.
        await applyRunCompletion({ ...result, gameId });
      }
      // La coda autorevole dopo ogni decisione del lettore (G14/G15).
      const authoritativeQueue = await gameApi.getPendingActions(currentGame.id);
      setPendingActions(authoritativeQueue.pendingActions || []);
    } catch (e) {
      console.error('Continue simulation failed:', e);
    } finally {
      setLoading(false);
    }
  };

  /** «Intervieni qui»: chiude il salto al checkpoint mostrato (§9.3). */
  const handleInterveneHere = async () => {
    if (!currentGame || !pausedReader || loading) return;
    const gameId = currentGame.id;
    setLoading(true);
    try {
      const result = await gameApi.intervene(currentGame.id, pausedReader.simulationId,
        pausedReader.revision != null
          ? { eventId: pausedReader.event.id, revision: pausedReader.revision }
          : undefined);
      if (result.intervened) {
        // Intervieni chiude lo stesso run del lettore: la pausa corrispondente
        // va rimossa anche quando la risposta non ripete l'identificativo.
        await applyRunCompletion({
          type: result.type || 'intervened',
          simulationId: result.simulationId || pausedReader.simulationId,
          gameId,
          actions: result.actions,
          result: result.result,
          newDate: result.newDate ?? result.result?.periodEnd ?? currentGame.currentDate ?? '',
          newTurn: result.newTurn ?? currentGame.currentTurn,
        });
        useUIStore.getState().openModule('orders');
      } else {
        setPausedReader(null);
      }
      const authoritativeQueue = await gameApi.getPendingActions(currentGame.id);
      setPendingActions(authoritativeQueue.pendingActions || []);
    } catch (e) {
      console.error('Intervene here failed:', e);
    } finally {
      setLoading(false);
    }
  };

  return {
    pausedReader, setPausedReader,
    temporalScars, setTemporalScars,
    scarTimersRef,
    applyCheckpointRegions,
    applyRunCompletion,
    restorePausedReader,
    handleContinueNext,
    handleSkipToDestination,
    skippingToDestination,
    handleInterveneHere,
  };
}
