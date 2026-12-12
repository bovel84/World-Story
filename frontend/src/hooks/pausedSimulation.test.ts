/**
 * La pausa del client è di **un run di un gioco**
 * ===============================================
 * Il terminale di un run chiude il lettore; la pausa resta nello store se
 * nessuno la riconcilia, e `handleTimeSkip` rifiuta il salto successivo prima
 * della POST: stallo permanente. Queste prove fissano il confine esatto:
 * gioco + run, mai un indizio di timing o un ref indovinato.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { useGameStore } from '../stores/gameStore';
import type { Game } from '../types';
import {
  clearPausedRun,
  completionAppliesToGame,
  isClosedSimulationRunStatus,
  pauseMatchesRun,
} from './pausedSimulation';

afterEach(() => useGameStore.getState().reset());

function setGame(id: string, simulationId?: string) {
  const game = {
    id,
    players: [],
    currentTurn: 2,
    currentDate: '1951-01-15',
    maxTurns: 12,
    status: 'playing',
    ...(simulationId
      ? {
        pausedSimulation: {
          simulationId,
          remaining: 0,
          destination: '1 febbraio 1951',
          date: '1951-01-15',
          turn: 2,
          incomplete: false,
        },
      }
      : {}),
  } as unknown as Game;
  useGameStore.getState().setCurrentGame(game);
  return game;
}

describe('pauseMatchesRun', () => {
  it('riconosce la pausa solo del run e del gioco esatti', () => {
    const game = setGame('game-1', 'run-1');
    expect(pauseMatchesRun(game, 'game-1', 'run-1')).toBe(true);
    expect(pauseMatchesRun(game, 'game-1', 'run-2')).toBe(false);
    expect(pauseMatchesRun(game, 'game-2', 'run-1')).toBe(false);
    expect(pauseMatchesRun({ ...game, pausedSimulation: null }, 'game-1', 'run-1')).toBe(false);
    expect(pauseMatchesRun(null, 'game-1', 'run-1')).toBe(false);
  });
});

describe('clearPausedRun', () => {
  it('azzera soltanto la pausa del run chiuso nella partita aperta', () => {
    setGame('game-1', 'run-1');
    expect(clearPausedRun('game-1', 'run-1')).toBe(true);
    expect(useGameStore.getState().currentGame?.pausedSimulation).toBeNull();
  });

  it('non tocca la pausa di un run più nuovo, di un altro gioco o senza identità', () => {
    setGame('game-1', 'run-1');
    expect(clearPausedRun('game-1', 'run-2')).toBe(false);
    expect(clearPausedRun('game-2', 'run-1')).toBe(false);
    expect(clearPausedRun('game-1', '')).toBe(false);
    expect(clearPausedRun('', 'run-1')).toBe(false);
    expect(useGameStore.getState().currentGame?.pausedSimulation?.simulationId).toBe('run-1');
  });

  it('una pausa assente non diventa mai una pausa nuova', () => {
    setGame('game-1');
    expect(clearPausedRun('game-1', 'run-1')).toBe(false);
    expect(useGameStore.getState().currentGame?.pausedSimulation).toBeUndefined();
  });
});

describe('isClosedSimulationRunStatus', () => {
  it('conferma solo gli stati che non ammettono più una decisione', () => {
    for (const status of ['completed', 'no_event', 'failed', 'intervened', 'interrupted', 'paused_budget', 'game_over']) {
      expect(isClosedSimulationRunStatus(status), status).toBe(true);
    }
    for (const status of ['running', 'awaiting_next', '', undefined, null]) {
      expect(isClosedSimulationRunStatus(status), String(status)).toBe(false);
    }
  });
});

describe('completionAppliesToGame', () => {
  it('applica un esito solo alla partita che l’ha prodotto', () => {
    const game = setGame('game-1', 'run-1');
    expect(completionAppliesToGame(game, 'game-1')).toBe(true);
    expect(completionAppliesToGame(game, 'game-2')).toBe(false);
    expect(completionAppliesToGame(game, undefined)).toBe(false);
    expect(completionAppliesToGame(null, 'game-1')).toBe(false);
  });
});
