/**
 * World Story — Fase 2: `useShellState`
 * ====================================
 * Lo stato di shell della partita — avanzamento turno e progresso, difficoltà
 * della nuova partita, modali (salvataggio, modello IA, conferme), progresso e
 * fase reale del loader di generazione del mondo — con i suoi effetti (reset del
 * modulo all'ingresso in partita, chiusura via evento globale, riconciliazione
 * dello store di simulazione).
 *
 * P1A: nessuna fase del loader nasce da un timer; il testo arriva dal server.
 *
 * Era un blocco di `useState`/`useEffect` sparso in `App.tsx`; qui è coeso.
 */
import { useEffect, useState } from 'react';
import type { SaveSummary } from '../components/Game/SavePickerModal';
import { useGameStore, useUIStore } from '../stores';
import { useSimulationStore } from '../stores/simulationRuntime';
import type { AdvanceFailure } from './advanceAttempt';

export interface ShellState {
  isProcessingTurn: boolean;
  setIsProcessingTurn: React.Dispatch<React.SetStateAction<boolean>>;
  turnProgress: string;
  setTurnProgress: React.Dispatch<React.SetStateAction<string>>;
  /** Fase esplicita del job di avanzamento, separata da SSE e ack locali. */
  turnJobPhase: string | null;
  setTurnJobPhase: React.Dispatch<React.SetStateAction<string | null>>;
  /** Task C: avvertenza persistente del salto (nessun timer di scomparsa). */
  advanceFailure: AdvanceFailure | null;
  setAdvanceFailure: React.Dispatch<React.SetStateAction<AdvanceFailure | null>>;
  difficulty: string;
  setDifficulty: React.Dispatch<React.SetStateAction<string>>;
  showSaveModal: boolean;
  setShowSaveModal: React.Dispatch<React.SetStateAction<boolean>>;
  showSavePicker: boolean;
  setShowSavePicker: React.Dispatch<React.SetStateAction<boolean>>;
  genProgress: number | null;
  setGenProgress: React.Dispatch<React.SetStateAction<number | null>>;
  /** Fase letterale del server per il loader; `null` = nessuna fase annunciata. */
  genPhaseText: string | null;
  setGenPhaseText: React.Dispatch<React.SetStateAction<string | null>>;
  showLLMSettings: boolean;
  setShowLLMSettings: React.Dispatch<React.SetStateAction<boolean>>;
  showRewindConfirm: boolean;
  setShowRewindConfirm: React.Dispatch<React.SetStateAction<boolean>>;
  showLoadSaveConfirm: SaveSummary | null;
  setShowLoadSaveConfirm: React.Dispatch<React.SetStateAction<SaveSummary | null>>;
}

export function useShellState(): ShellState {
  const { currentView, closeModule } = useUIStore();
  const currentGame = useGameStore((s) => s.currentGame);

  // Avanzamento turno: alimenta la HUD e l'overlay di elaborazione.
  const [isProcessingTurn, setIsProcessingTurn] = useState(false);
  const [turnProgress, setTurnProgress] = useState<string>('');
  // P1A: lo stato pubblico del job (queued/running/completed) è una fonte
  // indipendente. Non sostituisce la narrazione SSE né l'ack locale di
  // Intervieni, così i tre testi possono convivere senza latch globali.
  const [turnJobPhase, setTurnJobPhase] = useState<string | null>(null);
  // Task C: un errore del salto resta finché il giocatore non riprova o chiude:
  // nessun timer che lo faccia sparire (l'esito potrebbe essere ancora ignoto).
  const [advanceFailure, setAdvanceFailure] = useState<AdvanceFailure | null>(null);
  // Fase 2: difficoltà della nuova partita
  const [difficulty, setDifficulty] = useState<string>('normal');
  // Fase 6: modale di salvataggio (al posto di prompt()) e fasi del loader di generazione del mondo
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [showSavePicker, setShowSavePicker] = useState(false);
  // Avanzamento reale (0..1) della generazione del mondo, dal polling del job.
  // `null` = denominatore sconosciuto: il loader resta indeterminato.
  const [genProgress, setGenProgress] = useState<number | null>(null);
  // Fase letterale del server (generazione, Dossier, lettura stato).
  const [genPhaseText, setGenPhaseText] = useState<string | null>(null);
  // Menu di scelta del modello IA (landing + pannello di gioco)
  const [showLLMSettings, setShowLLMSettings] = useState(false);
  // Dialog di conferma per azioni distruttive
  const [showRewindConfirm, setShowRewindConfirm] = useState(false);
  const [showLoadSaveConfirm, setShowLoadSaveConfirm] = useState<SaveSummary | null>(null);

  // Task C: cambiare partita invalida l'avvertenza del salto precedente.
  useEffect(() => {
    setAdvanceFailure(null);
  }, [currentGame?.id]);

  // Task C: una pausa canonica è un esito noto — l'eventuale avvertenza di
  // esito ignoto non deve riapparire quando il lettore viene chiuso.
  useEffect(() => {
    if (currentGame?.pausedSimulation?.simulationId) setAdvanceFailure(null);
  }, [currentGame?.pausedSimulation?.simulationId]);

  // A ogni ingresso in partita la mappa è libera: Nazione si apre soltanto
  // dal suo modulo, sia su desktop sia su telefono.
  useEffect(() => {
    if (currentView !== 'game') return;
    closeModule();
  }, [currentView, closeModule]);

  // Chiusura pannello diplomazia (e altri moduli) via evento globale dal DeskContent
  useEffect(() => {
    if (currentView !== 'game') return;
    const handler = () => closeModule();
    window.addEventListener('ws:close-module', handler);
    return () => window.removeEventListener('ws:close-module', handler);
  }, [currentView, closeModule]);

  // P1A: nessuna rotazione di fasi a timer. Il loader riceve solo la fase
  // reale del server; un nuovo tentativo la azzera esplicitamente in
  // `CountryStage` prima di iniziare, senza cancellare una fase già arrivata.

  // F06 µ2: unico stato di riconciliazione — ogni partita caricata inizializza
  // il reducer con ramo e revisione canonica; lo scaricamento invalida i comandi.
  useEffect(() => {
    const sim = useSimulationStore.getState();
    if (currentGame) {
      if (!sim.state || sim.state.gameId !== currentGame.id) {
        sim.initGame(currentGame.id, currentGame.headBranchId || 'unknown', currentGame.worldRevision ?? 0);
      }
    } else if (sim.state) {
      useSimulationStore.getState().invalidateCommand();
    }
  }, [currentGame?.id, currentGame?.headBranchId]);

  return {
    isProcessingTurn, setIsProcessingTurn,
    turnProgress, setTurnProgress,
    turnJobPhase, setTurnJobPhase,
    advanceFailure, setAdvanceFailure,
    difficulty, setDifficulty,
    showSaveModal, setShowSaveModal,
    showSavePicker, setShowSavePicker,
    genProgress, setGenProgress,
    genPhaseText, setGenPhaseText,
    showLLMSettings, setShowLLMSettings,
    showRewindConfirm, setShowRewindConfirm,
    showLoadSaveConfirm, setShowLoadSaveConfirm,
  };
}
