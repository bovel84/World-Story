/**
 * World Story — pausa del client e run che l'ha prodotta
 * =====================================================
 * La pausa mostrata dal client (`game.pausedSimulation`) descrive **un run di
 * un gioco**. Quando il server chiude quel run, la pausa non è più vera: se
 * resta nello store, `handleTimeSkip` la scambia per un checkpoint ancora da
 * decidere e rifiuta il salto successivo prima ancora della POST. Il difetto è
 * di stato logico, non di presentazione: qui c'è l'unica definizione di
 * «questa pausa appartiene a quel run, in quel gioco».
 */
import type { Game } from '../types';
import { useGameStore } from '../stores';

/** Stati del run che non ammettono più una decisione. In questi casi la
 *  pausa pubblicata dal server non è più vera e va riconciliata, mai attesa. */
const CLOSED_SIMULATION_RUN_STATUSES = new Set([
  'completed', 'no_event', 'failed', 'intervened', 'interrupted', 'paused_budget', 'game_over',
]);

/** Il run è chiuso? Solo gli stati terminali lo confermano: `running` e
 *  `awaiting_next` restano una pausa valida, che non si può indovinare. */
export function isClosedSimulationRunStatus(status: string | null | undefined): boolean {
  return !!status && CLOSED_SIMULATION_RUN_STATUSES.has(status);
}

/** L'esito di un terminale appartiene alla partita aperta? Senza `gameId`
 *  esplicito non si applica nulla: nessun ref né timing fa da identità. */
export function completionAppliesToGame(
  game: Game | null | undefined,
  gameId: string | null | undefined,
): boolean {
  return !!game && !!gameId && game.id === gameId;
}

/** La pausa del gioco è ancora quella del run indicato? Un run di un'altra
 *  partita o un altro run della stessa partita non corrisponde. */
export function pauseMatchesRun(
  game: Game | null | undefined,
  gameId: string | null | undefined,
  simulationId: string | null | undefined,
): boolean {
  if (!game || !simulationId) return false;
  if (gameId && game.id !== gameId) return false;
  return game.pausedSimulation?.simulationId === simulationId;
}

/**
 * Un terminale esterno (polling del run) ha chiuso il lettore ma la pausa
 * chiusa resterebbe sul gioco: si azzera **solo** quella del run esatto, senza
 * toccare la pausa di un altro run né quella di un'altra partita.
 * Restituisce `true` quando la pausa è stata davvero rimossa.
 */
export function clearPausedRun(gameId: string | null | undefined, simulationId: string | null | undefined): boolean {
  if (!gameId || !simulationId) return false;
  const { currentGame, setCurrentGame } = useGameStore.getState();
  if (!pauseMatchesRun(currentGame, gameId, simulationId)) return false;
  setCurrentGame(prev => (
    pauseMatchesRun(prev, gameId, simulationId)
      ? { ...prev!, pausedSimulation: null }
      : prev
  ));
  return true;
}
