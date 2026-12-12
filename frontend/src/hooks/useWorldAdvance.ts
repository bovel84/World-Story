/**
 * World Story — Fase 2: `useWorldAdvance`
 * ======================================
 * I comandi che fanno avanzare (o tornare indietro nel) mondo: salto temporale,
 * rewind, ripristino di un checkpoint, «Continua da qui», «Intervieni». Erano
 * ~320 righe di orchestrazione in `App.tsx`. Questo hook li possiede.
 *
 * Contratti invariati:
 *  - un run in pausa possiede il turno: un nuovo salto è rifiutato finché il
 *    giocatore non decide sul checkpoint mostrato;
 *  - F06: un game switch o un restore invalidano le risposte in volo (token di
 *    generazione e `invalidateCommand`);
 *  - HTTP, SSE e polling possono arrivare in ordine diverso: dopo ogni comando
 *    la coda persistita è riletta e il gioco è rifetchato dal server;
 *  - il 409 non è un errore generico: si riconcilia e si riapre il checkpoint.
 */
import { useEffect, useRef } from 'react';
import { gameApi } from '../services/api';
import type { RunCompletionOutcome } from './useSimulationPlayback';
import type { GameEnding } from '../services/api';
import { useActionsStore, useChatStore, useGameStore, useUIStore } from '../stores';
import { shouldResetSuggestions } from '../components/Game/suggestionsLifecycle';
import { useSimulationStore } from '../stores/simulationRuntime';
import { useToast } from '../components/ui/ToastProvider';
import { turnJobPhase } from '../components/Game/waitFeedback';
import { useAdvanceLatchStore } from './advanceLatch';
import {
  advanceAnchorFor,
  advanceLifecycleFor,
  describeAdvanceFailure,
  isAdvanceResultAlreadyApplied,
  markAdvanceFailure,
  resolveAdvanceAttempt,
  type AdvanceFailure,
  type AdvanceFailureKind,
  type PendingAdvance,
} from './advanceAttempt';
import { restoreCheckpointBranch } from './restoreCheckpoint';

export interface UseWorldAdvanceOptions {
  publishEventDetails: (details: any[]) => void;
  applyCheckpointRegions: (changedRegions: any[] | undefined) => void;
  setPausedReader: React.Dispatch<React.SetStateAction<any>>;
  restorePausedReader: (game: any) => Promise<void>;
  applyRunCompletion: (outcome: RunCompletionOutcome) => Promise<void>;
  pausedReader: any;
  handleTimelineOpen: () => Promise<void>;
  resetForRewind: () => void;
  setGameEnding: React.Dispatch<React.SetStateAction<GameEnding | null>>;
  setNationalCrisis: React.Dispatch<React.SetStateAction<any>>;
  activeSimulationIdRef: React.MutableRefObject<string | undefined>;
  setIsProcessingTurn: React.Dispatch<React.SetStateAction<boolean>>;
  setTurnProgress: React.Dispatch<React.SetStateAction<string>>;
  /** Fase esplicita del job, separata da SSE e dagli ack locali. */
  setTurnJobPhase: React.Dispatch<React.SetStateAction<string | null>>;
  /** Task C: avvertenza persistente, italiana e riprovabile. */
  setAdvanceFailure: React.Dispatch<React.SetStateAction<AdvanceFailure | null>>;
}

export interface WorldAdvance {
  handleTimeSkip: (days: number) => Promise<void>;
  handleRewindConfirmed: () => Promise<void>;
  handleRestoreCheckpoint: (simulationId: string) => Promise<void>;
  handleContinueFrom: (simulationId: string) => Promise<void>;
  handleIntervene: () => Promise<void>;
  /** Riprova il salto con la stessa identità, oppure riallinea dopo un HTTP riuscito. */
  handleAdvanceRetry: () => Promise<void>;
}

export function useWorldAdvance({
  publishEventDetails,
  applyCheckpointRegions,
  setPausedReader,
  restorePausedReader,
  applyRunCompletion,
  pausedReader,
  handleTimelineOpen,
  resetForRewind,
  setGameEnding,
  setNationalCrisis,
  activeSimulationIdRef,
  setIsProcessingTurn,
  setTurnProgress,
  setTurnJobPhase,
  setAdvanceFailure,
}: UseWorldAdvanceOptions): WorldAdvance {
  const { loading, setLoading } = useUIStore();
  const { notify } = useToast();
  // Task C: il tentativo in corso sopravvive ai render. Finché l'esito è
  // ignoto la chiave e i giorni non cambiano; solo un `failed` del server li
  // libera. Vive in memoria: un reload non riusa una chiave di un'altra vita.
  const pendingAdvanceRef = useRef<PendingAdvance | null>(null);
  const lastFailureKindRef = useRef<AdvanceFailureKind | null>(null);
  // Task C round 1 — la vita della partita è la generazione dello snapshot:
  // cambia solo quando la partita viene sostituita esplicitamente. Un
  // avanzamento normale (o la sua SSE) non la tocca, quindi il tentativo
  // ignoto resta valido anche se data/turno/revisione si muovono.
  const snapshotGeneration = useSimulationStore((state) => state.snapshotGeneration);
  /**
   * Spegne i flag di lavoro **solo** se li possiede questa operazione. Lo
   * stato di proprietà vive nel modulo (`advanceLatch`) perché la schermata
   * può essere smontata e rimontata mentre una risposta è ancora in volo.
   */
  const releaseAdvanceLatch = (id: number) => {
    if (!useAdvanceLatchStore.getState().release(id)) return;
    setTurnJobPhase(null);
    setLoading(false);
    setIsProcessingTurn(false);
  };
  useEffect(() => {
    // Load, restore, rewind o cambio partita: il tentativo della vita
    // precedente non appartiene più a questa e non deve auto-ripartire. Un
    // tentativo già ricreato con la generazione nuova (es. «Continua» che
    // ripristina e salta subito) va invece conservato.
    const generation = useSimulationStore.getState().snapshotGeneration;
    const lifecycle = advanceLifecycleFor(useGameStore.getState().currentGame, generation);
    const current = pendingAdvanceRef.current;
    if (!current || current.lifecycle !== lifecycle) {
      pendingAdvanceRef.current = null;
      lastFailureKindRef.current = null;
      setAdvanceFailure(null);
    }
    // La nuova fotografia non eredita lo spinner della partita abbandonata:
    // i flag accesi da un'operazione della vita precedente si spengono qui,
    // senza aspettare che la sua richiesta appesa risponda.
    if (useAdvanceLatchStore.getState().releaseForForeignLifecycle(lifecycle)) {
      setTurnJobPhase(null);
      setLoading(false);
      setIsProcessingTurn(false);
    }
  }, [snapshotGeneration, setAdvanceFailure]);
  // ARMY-MOVE P3: le proposte elaborate sono una fotografia del turno; le
  // azzera qui, nello stesso punto in cui si rilegge la coda autorevole.
  const clearSuggestions = useActionsStore((state) => state.clearSuggestions);
  const {
    currentGame, currentWorld, setCurrentGame, setCurrentWorld,
    setPendingActions, addHistory, setHistory,
  } = useGameStore();

  const handleTimeSkip = async (days: number) => {
    if (!currentGame) return;
    // §9.3/§9.2: un run in pausa possiede il turno. Un nuovo salto è rifiutato
    // finché il giocatore non decide sul checkpoint mostrato.
    if (pausedReader || currentGame.pausedSimulation?.simulationId) {
      // Un refresh può arrivare prima della ricostruzione del lettore: il run
      // server è comunque autorevole e va riaperto, mai aggirato con un salto.
      if (!pausedReader) await restorePausedReader(currentGame);
      setTurnProgress('⏸ Un evento attende la tua decisione: Continua o Intervieni prima di avanzare di nuovo.');
      setTimeout(() => setTurnProgress(''), 5000);
      return;
    }

    // Task C: identità esatta del tentativo. Un esito ignoto conserva chiave,
    // giorni e job accettato finché la partita non viene sostituita
    // esplicitamente: data/turno/revisione possono avanzare (SSE) senza
    // creare una seconda chiave o un secondo salto.
    const anchor = advanceAnchorFor(currentGame);
    const lifecycle = advanceLifecycleFor(currentGame, useSimulationStore.getState().snapshotGeneration);
    const freshKey = typeof crypto?.randomUUID === 'function'
      ? crypto.randomUUID()
      : `jump-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const { attempt } = resolveAdvanceAttempt({
      pending: pendingAdvanceRef.current,
      lifecycle,
      anchor,
      requestedDays: days,
      freshKey,
    });
    pendingAdvanceRef.current = attempt;
    lastFailureKindRef.current = null;
    setAdvanceFailure(null);

    // Task C round 2: questa operazione possiede i flag che sta accendendo.
    const latch = useAdvanceLatchStore.getState().claim(lifecycle);
    setLoading(true);
    setIsProcessingTurn(true);
    setTurnProgress('Avvio della simulazione…');
    // P1A: nuova operazione → nessuna fase del job precedente resta a schermo.
    setTurnJobPhase(null);
    // F06 µ2: token di generazione — game switch e restore invalidano questa risposta.
    const commandToken = useSimulationStore.getState().beginCommand();
    // Distingue «il server ha accettato e risposto» da «esito ignoto»: dopo un
    // successo HTTP non si rigenera mai un salto, nemmeno se il refresh fallisce.
    let acceptedOnServer = false;

    try {
      const result = await gameApi.timeSkip(currentGame.id, attempt.days, attempt.key, ({ status }) => {
        // F06 µ2: una risposta vecchia (o di un'altra partita) non aggiorna la
        // vista nuova. Lo stato del job vive in uno stato separato: non
        // sostituisce la narrazione SSE né l'ack locale di Intervieni.
        if (useSimulationStore.getState().isStale(commandToken)) return;
        if (useGameStore.getState().currentGame?.id !== currentGame.id) return;
        setTurnJobPhase(turnJobPhase(status));
      }, {
        // Tentativo già accettato: si interroga quel job, senza una nuova POST.
        knownJobId: attempt.jobId,
        onJobAccepted: (jobId) => {
          if (useSimulationStore.getState().isStale(commandToken)) return;
          const pending = pendingAdvanceRef.current;
          // Il job accettato appartiene all'identità del tentativo corrente.
          if (pending && pending.key === attempt.key) pendingAdvanceRef.current = { ...pending, jobId };
        },
      });
      // F06 passo 3: guardia all’applicazione per risposte vecchie — un game
      // switch o un restore avvenuti durante l’attesa scartano la risposta.
      if (useSimulationStore.getState().isStale(commandToken)) return;
      // Da qui il server ha accettato: un errore successivo non è un nuovo salto.
      acceptedOnServer = true;

      // Task C round 1 — se la SSE (o un completamento tardivo) ha già portato
      // la partita a questo turno, il risultato non va riapplicato: si rilegge
      // la partita canonica senza duplicare cronaca né regredire data/turno.
      const liveGame = useGameStore.getState().currentGame;
      const alreadyApplied = isAdvanceResultAlreadyApplied(result, liveGame || currentGame);

      // F06 µ2: l’esito va allo stesso reducer di SSE e polling.
      const sim = useSimulationStore.getState();
      if (!alreadyApplied && result.type === 'world_advanced' && result.revision) {
        const details = result.result?.eventDetails || [];
        for (const detail of details) {
          sim.dispatch({ scope: 'timeline', worldRevision: result.revision, sequence: result.revision, eventId: detail.id, payload: { event: { id: detail.id, date: detail.date, headline: detail.headline, detail: detail.detail, source: detail.source, ...(detail.regionIds?.length ? { regionIds: detail.regionIds } : {}) }, changedRegions: [] } });
        }
        publishEventDetails(details);
        if (!result.result?.eventDetails?.length && result.simulationId) {
          sim.dispatch({ scope: 'timeline', worldRevision: result.revision, sequence: result.revision, eventId: result.simulationId, payload: { event: { id: result.simulationId, date: result.result?.periodEnd || '', headline: result.result?.narration || 'Periodo', source: 'world' }, changedRegions: [] } });
        }
      }
      if (!alreadyApplied && result.type === 'actions_processed' && result.revision) {
        const details = (result.actions || []).flatMap(a => a.result?.eventDetails || []);
        for (const detail of details) {
          sim.dispatch({ scope: 'timeline', worldRevision: result.revision, sequence: result.revision, eventId: detail.id, payload: { event: { id: detail.id, date: detail.date, headline: detail.headline, detail: detail.detail, source: detail.source, ...(detail.regionIds?.length ? { regionIds: detail.regionIds } : {}) }, changedRegions: [] } });
        }
        publishEventDetails(details);
      }
      if (!alreadyApplied && result.type === 'awaiting_next' && result.event) {
        sim.dispatch({ scope: 'timeline', worldRevision: result.revision, sequence: result.revision, eventId: result.event.id, payload: { event: { id: result.event.id, date: result.event.date, headline: result.event.headline, detail: result.event.detail, source: result.event.source, ...(result.event.regionIds?.length ? { regionIds: result.event.regionIds } : {}) }, awaitingNext: { remaining: result.remaining ?? 0, destination: result.destination }, checkpointId: result.checkpointId, changedRegions: result.changedRegions } });
      }

      if (alreadyApplied) {
        // Nessuna mutazione locale: il refetch autorevole sotto è l'unica
        // verità. Un checkpoint già applicato viene riaperto dalla sua pausa.
        setTurnProgress('Salto già applicato: sincronizzazione in corso…');
      } else if (result.type === 'actions_processed') {
        for (const action of result.actions || []) {
          if (action.result) {
            addHistory({
              turn: action.result.turn,
              action: action.text,
              result: action.result.narration,
              events: action.result.events,
              eventDetails: action.result.eventDetails,
              // DECISION-IMPACT: effetto misurabile già attribuito dal motore.
              settlement: action.result.settlement,
              outcomeStatus: action.result.outcome?.status,
              periodStart: action.result.periodStart,
              periodEnd: action.result.periodEnd,
            });
          }
        }

        const lastAction = result.actions?.[result.actions.length - 1];
        if (lastAction?.result) {
          setCurrentGame(prev => prev ? {
            ...prev,
            currentTurn: (lastAction.result as any).turn + 1,
            currentDate: (lastAction.result as any).periodEnd,
          } : prev);
        }
      } else if (result.type === 'world_advanced' && result.result) {
        addHistory({
          turn: result.result.turn,
          action: attempt.days <= 0 ? 'Fino al prossimo evento importante' : 'Salto temporale',
          result: result.result.narration,
          events: result.result.events,
          eventDetails: result.result.eventDetails,
          periodStart: result.result.periodStart,
          periodEnd: result.result.periodEnd,
        });
        setCurrentGame(prev => prev ? {
          ...prev,
          currentTurn: result.newTurn!,
          currentDate: result.newDate!,
        } : prev);
      } else if (result.type === 'intervened') {
        // A new diplomatic note may close the very first checkpoint. HTTP is
        // authoritative even when the terminal SSE was missed.
        await applyRunCompletion({
          type: result.type,
          simulationId: result.simulationId || '',
          gameId: currentGame.id,
          actions: result.actions,
          result: result.result,
          newDate: result.newDate ?? result.result?.periodEnd ?? currentGame.currentDate ?? '',
          newTurn: result.newTurn ?? currentGame.currentTurn,
        });
        publishEventDetails(result.result?.eventDetails || []);
      } else if (result.type === 'no_event_found') {
        // Nessun checkpoint è stato creato: la UI conserva data, mappa,
        // cronaca e coda e comunica soltanto l'esito della ricerca.
        setTurnProgress(`Nessun evento importante fino al ${result.searchedUntil || 'limite di ricerca'}.`);
      } else if (result.type === 'awaiting_next') {
        // §9.3: il salto fisso si è fermato al checkpoint del primo evento.
        // Il resto del periodo NON è svelato e attende la conferma esplicita.
        // Un retry idempotente non riporta l'evento: riconcilia dal server.
        if (result.event) {
          setPausedReader({
            simulationId: result.simulationId!,
            event: result.event,
            remaining: result.remaining ?? 0,
            destination: result.destination ?? '',
            checkpointId: result.checkpointId,
            revision: result.revision,
            disclosedEvents: [result.event],
          });
          setCurrentGame(prev => prev ? { ...prev, currentDate: result.newDate!, currentTurn: result.newTurn! } : prev);
          applyCheckpointRegions(result.changedRegions);
        } else {
          const refreshed = await gameApi.get(currentGame.id);
          setCurrentGame(refreshed);
          await restorePausedReader(refreshed);
        }
      } else if (result.type === 'simulation_replayed') {
        // Un retry HTTP ha già prodotto questo checkpoint: non aggiungere una
        // seconda storia; il refetch autorevole sotto riallinea UI e mappa.
        setTurnProgress('Checkpoint già elaborato: sincronizzazione in corso…');
      } else if (result.type === 'date_advanced') {
        const startDate = currentGame.currentDate || '1951-01-01';
        addHistory({
          turn: currentGame.currentTurn,
          action: `⏭️ Salto temporale`,
          result: `Avanzato di ${attempt.days} giorni`,
          periodStart: startDate,
          periodEnd: result.newDate,
        });

        setCurrentGame(prev => prev ? {
          ...prev,
          currentTurn: result.newTurn!,
          currentDate: result.newDate,
        } : prev);
      }

      // HTTP, SSE e polling possono arrivare in ordine diverso: la coda
      // persistita è l'unica sorgente di verità dopo un salto.
      try {
        const authoritativeQueue = await gameApi.getPendingActions(currentGame.id);
        setPendingActions(authoritativeQueue.pendingActions || []);
        // ARMY-MOVE P3: chiuso il turno, le proposte elaborate valgono zero —
        // erano costruite sulla fotografia precedente e si rigenerano soltanto
        // su richiesta («Elabora proposte»). `no_event_found` non ha committato
        // nulla e le conserva.
        if (shouldResetSuggestions(result.type)) clearSuggestions();

        // Il checkpoint server è autorevole anche per la mappa: HTTP e SSE
        // possono arrivare in ordini diversi o lo stream può essere perso.
        const authoritativeGame = await gameApi.get(currentGame.id);
        setCurrentGame(authoritativeGame);
        // The complete snapshot includes names, geometry and newly added regions;
        // a whitelist merge against the pre-turn world silently discarded them.
        if (authoritativeGame.world) setCurrentWorld(authoritativeGame.world);
        // Un checkpoint già applicato dalla SSE non ha bisogno di una seconda
        // narrazione, ma la sua pausa canonica va comunque riaperta.
        if (alreadyApplied && result.type === 'awaiting_next') await restorePausedReader(authoritativeGame);
        // Anche senza SSE, il polling finale deve rendere subito visibili nuove
        // riunioni e badge diplomatici nati dagli eventi appena committati.
        await Promise.all([
          handleTimelineOpen(),
          useChatStore.getState().refreshChats(),
        ]);
      } catch (refreshError) {
        // Il salto è già registrato sul server: nessuna nuova chiave, nessuna
        // ripetizione del comando. Solo una rilettura della partita.
        console.error('Time-skip refresh failed:', refreshError);
        pendingAdvanceRef.current = { ...(pendingAdvanceRef.current || attempt), status: 'released' };
        lastFailureKindRef.current = 'sync';
        setAdvanceFailure(describeAdvanceFailure(refreshError, { sync: true }));
        return;
      }

      // Esito noto e partita riallineata: il tentativo è chiuso.
      pendingAdvanceRef.current = null;
      lastFailureKindRef.current = null;
      setAdvanceFailure(null);
    } catch (e: any) {
      console.error('Time-skip failed:', e);
      if (acceptedOnServer) {
        // HTTP riuscito, applicazione/refresh falliti: non è un nuovo salto.
        pendingAdvanceRef.current = { ...(pendingAdvanceRef.current || attempt), status: 'released' };
        lastFailureKindRef.current = 'sync';
        setAdvanceFailure(describeAdvanceFailure(e, { sync: true }));
        return;
      }
      // Solo un job dichiarato `failed` libera la chiave; 5xx, timeout e 409 la
      // conservano (il tentativo può essere già stato accettato dal server).
      pendingAdvanceRef.current = markAdvanceFailure(pendingAdvanceRef.current, e);
      const failure = describeAdvanceFailure(e);
      lastFailureKindRef.current = failure.kind;
      setAdvanceFailure(failure);
      // Se il client è rimasto indietro (tab in background, refresh o SSE
      // perso), il 409 non è un errore da mostrare come fallimento generico:
      // riconciliamo e riapriamo il checkpoint decisionale, senza aggirarlo.
      if (e?.status === 409) {
        try {
          const refreshed = await gameApi.get(currentGame.id);
          // Task C round 1 — una risposta di ripristino arrivata dopo un game
          // switch/restore non appartiene più alla vista corrente.
          if (useSimulationStore.getState().isStale(commandToken)) return;
          if (useGameStore.getState().currentGame?.id !== currentGame.id) return;
          setCurrentGame(refreshed);
          await restorePausedReader(refreshed);
          // Il client era indietro: il turno è già committato lato server, la
          // fotografia delle proposte è superata come in un avanzamento normale.
          clearSuggestions();
          if (refreshed.pausedSimulation?.simulationId) {
            // Pausa canonica riconciliata: nessuna chiave nuova, nessun bypass.
            pendingAdvanceRef.current = null;
            lastFailureKindRef.current = null;
            setAdvanceFailure(null);
          }
        } catch (reconcileError) {
          console.error('Unable to reconcile paused simulation:', reconcileError);
        }
      }
    } finally {
      // Task C round 2: la fase e i flag si spengono perché sono **di questa**
      // operazione, non perché il comando è ancora corrente. Con la guardia
      // secca sul token, una sostituzione della partita (load/restore/rewind/
      // uscita al menu) lasciava spinner e busy accesi per sempre; ed è
      // comunque il proprietario a decidere: un'avanzata più nuova non viene
      // spenta da questa risposta vecchia.
      releaseAdvanceLatch(latch);
    }
  };

  /**
   * Task C — «Riprova» dalla HUD.
   *  - esito ignoto/fallimento confermato → stesso salto (la chiave dipende
   *    dallo stato del tentativo: `pending` la conserva, `released` la rinnova);
   *  - HTTP riuscito ma partita non riallineata → sola rilettura, mai un POST.
   */
  const handleAdvanceRetry = async () => {
    if (!currentGame || loading) return;
    if (lastFailureKindRef.current === 'sync') {
      // Stessa proprietà dei flag anche per la sola rilettura: se un game
      // switch invalida il token, il `finally` deve comunque spegnere il
      // proprio busy.
      const syncLatch = useAdvanceLatchStore.getState().claim(
        advanceLifecycleFor(currentGame, useSimulationStore.getState().snapshotGeneration),
      );
      setLoading(true);
      // Epoch del tentativo di sincronizzazione: un game switch/restore
      // sopraggiunto non applica più questa risposta alla vista nuova.
      const token = useSimulationStore.getState().beginCommand();
      try {
        const authoritativeGame = await gameApi.get(currentGame.id);
        if (useSimulationStore.getState().isStale(token)) return;
        if (useGameStore.getState().currentGame?.id !== currentGame.id) return;
        setCurrentGame(authoritativeGame);
        if (authoritativeGame.world) setCurrentWorld(authoritativeGame.world);
        await restorePausedReader(authoritativeGame);
        await handleTimelineOpen();
        await useChatStore.getState().refreshChats();
        pendingAdvanceRef.current = null;
        lastFailureKindRef.current = null;
        setAdvanceFailure(null);
      } catch (retryError) {
        console.error('Advance resync failed:', retryError);
        if (useSimulationStore.getState().isStale(token)) return;
        setAdvanceFailure(describeAdvanceFailure(retryError, { sync: true }));
      } finally {
        releaseAdvanceLatch(syncLatch);
      }
      return;
    }
    // Task C round 1 — niente auto-avvio da un'avvertenza obsoleta: se il
    // tentativo non appartiene più a questa vita della partita (restore,
    // rewind, load, switch), si dimentica e si ferma qui.
    const lifecycle = advanceLifecycleFor(currentGame, useSimulationStore.getState().snapshotGeneration);
    const pending = pendingAdvanceRef.current;
    if (!pending || pending.lifecycle !== lifecycle) {
      pendingAdvanceRef.current = null;
      lastFailureKindRef.current = null;
      setAdvanceFailure(null);
      return;
    }
    await handleTimeSkip(pending.days);
  };

  const handleRewindConfirmed = async () => {
    if (!currentGame || loading) return;
    setLoading(true);
    try {
      await gameApi.rewind(currentGame.id);
      const updatedGame = await gameApi.get(currentGame.id);
      // Task C round 1 — un rewind esplicito è un fence: il tentativo ignoto
      // della fotografia precedente non vale più in questa.
      useSimulationStore.getState().fenceSnapshot();
      setCurrentGame(updatedGame);
      // La mossa annullata riporta il mondo indietro: la fotografia su cui
      // erano costruite le proposte non è più quella.
      clearSuggestions();
      // Il turno annullato cancella anche il collasso: si torna a giocare.
      setGameEnding(null);
      setNationalCrisis(null);

      if (updatedGame.world && currentWorld) {
        const newRegions = { ...currentWorld.regions };
        const gameRegions = Array.isArray(updatedGame.world.regions)
          ? updatedGame.world.regions
          : Object.values(updatedGame.world.regions);
        gameRegions.forEach((r: any) => {
          if (newRegions[r.id]) {
            newRegions[r.id] = {
              ...newRegions[r.id],
              owner: r.owner,
              color: r.color,
              population: r.population,
              militaryPower: r.militaryPower,
              gdp: r.gdp,
            };
          }
        });
        setCurrentWorld({ ...currentWorld, regions: newRegions });
      }

      // Un rewind non è una mossa e non deve lasciare tracce nella cronaca.
      resetForRewind();
      setHistory(useGameStore.getState().history.filter(
        item => item.turn < (Number(updatedGame.currentTurn) || 1),
      ));
      setPausedReader(null);
      activeSimulationIdRef.current = undefined;
      await handleTimelineOpen();
    } catch (e) {
      console.error('Rewind failed:', e);
      notify('Impossibile annullare la mossa: lo snapshot è disponibile dopo la prima mossa giocata.', 'error');
    }

    setLoading(false);
  };

  // Ripristino esplicito del checkpoint che ha prodotto un evento timeline.
  const handleRestoreCheckpoint = async (simulationId: string) => {
    if (!currentGame || loading) return;
    const game = currentGame;
    setLoading(true);
    try {
      // A5: l'ordine vive in `restoreCheckpointBranch` — commit del ramo, poi
      // reset completo della cronaca (anteprime e bollettino compresi) e solo
      // dopo la ricarica. Su un fallimento la cronaca corrente resta intatta.
      const outcome = await restoreCheckpointBranch({
        restore: () => gameApi.restoreSimulationCheckpoint(game.id, simulationId),
        loadCanonical: () => gameApi.get(game.id),
        commitCanonical: (updatedGame, restored) => {
          setCurrentGame(updatedGame);
          // Il ripristino sostituisce la fotografia del mondo: le proposte del
          // ramo abbandonato non descrivono più nulla.
          clearSuggestions();
          // F06 µ2: il restore apre un ramo nuovo — reset canonico del client con
          // il suo anchor, e invalidazione di TUTTI i comandi in volo (chat,
          // advisor, coda, preflight — non soltanto il polling della cronaca).
          const rawRegions = Array.isArray(updatedGame.world.regions)
            ? updatedGame.world.regions
            : Object.values(updatedGame.world.regions || {});
          useSimulationStore.getState().branchReplace({
            gameId: game.id,
            branchId: restored.branchId || 'unknown',
            anchor: restored.anchor
              ? { checkpointId: restored.anchor.checkpointId, revision: restored.anchor.revision }
              : { revision: restored.revision },
            snapshot: {
              date: restored.newDate,
              mapRegions: Object.fromEntries((rawRegions as any[]).map((region: any) => [region.id, { owner: region.owner, color: region.color, objects: region.objects || [] }])),
              pendingActions: [],
              history: [],
              news: [],
              chats: [],
            },
          });
          useSimulationStore.getState().invalidateCommand();
        },
        // Lo stesso reset del rewind: righe, anteprime, coda del bollettino e
        // archivio caldo non devono appartenere al ramo abbandonato.
        resetFeed: resetForRewind,
        warmBranch: async (updatedGame) => {
          // §9.3: il checkpoint ripristinato può appartenere a un run in pausa.
          await restorePausedReader(updatedGame);
          if (updatedGame.world && currentWorld) {
            const regions = { ...currentWorld.regions };
            const serverRegions = Array.isArray(updatedGame.world.regions)
              ? updatedGame.world.regions
              : Object.values(updatedGame.world.regions);
            for (const region of serverRegions as any[]) {
              if (regions[region.id]) regions[region.id] = {
                ...regions[region.id],
                owner: region.owner,
                color: region.color,
                population: region.population,
                militaryPower: region.militaryPower,
                gdp: region.gdp,
                objects: region.objects ?? regions[region.id].objects,
              };
            }
            setCurrentWorld({ ...currentWorld, regions });
          }
        },
        reloadArchive: () => handleTimelineOpen(),
        recordHistory: (restored) => addHistory({
          turn: restored.newTurn,
          action: '⏪ Ripristino checkpoint',
          result: `Ripristinato checkpoint ${restored.checkpointId} del run ${restored.simulationId}.`,
          periodEnd: restored.newDate,
        }),
      });
      if (outcome.status === 'failed') {
        console.error('Checkpoint restore failed:', outcome.error);
      }
    } finally {
      setLoading(false);
    }
  };

  // Continua da un evento: ripristina il checkpoint del run e lancia subito
  // il prossimo salto canonico (fino al prossimo evento importante).
  const handleContinueFrom = async (simulationId: string) => {
    if (!currentGame || loading) return;
    await handleRestoreCheckpoint(simulationId);
    // F06 passo 5: «Continua» procede soltanto dopo una risposta restore
    // valida con il suo nuovo anchor: senza ramo nuovo e checkpoint di origine
    // non c'è un futuro legittimo da continuare.
    const canonical = useSimulationStore.getState().state;
    if (!canonical || canonical.branchId === 'unknown' || !canonical.reader?.checkpointId) return;
    await handleTimeSkip(0);
  };

  // Intervene — ferma lo stream dopo l'ultimo evento già pubblicato
  const handleIntervene = async () => {
    if (!currentGame) return;
    try {
      await gameApi.intervene(currentGame.id, activeSimulationIdRef.current);
      setTurnProgress('⏸ Intervieni: arresto dopo l\'evento corrente…');
    } catch (e) {
      console.error('Intervene failed:', e);
    }
  };

  return {
    handleTimeSkip,
    handleRewindConfirmed,
    handleRestoreCheckpoint,
    handleContinueFrom,
    handleIntervene,
    handleAdvanceRetry,
  };
}
