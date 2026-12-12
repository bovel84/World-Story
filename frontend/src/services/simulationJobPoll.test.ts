/**
 * Task C — l'attesa del job è limitata e distingue i fallimenti
 * ===============================================================
 * Il client non può restare appeso a un job che non finisce (bounded wait) e
 * non deve trattare un 5xx transitorio come se il salto fosse fallito: solo
 * `status: failed` è un fallimento confermato, con il `jobId` che lo identifica.
 */
import { describe, expect, it, vi } from 'vitest';
import { ApiError, SimulationJobFailedError, awaitSimulationJob } from './api';

function fakeClock() {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms: number) => { now += ms; },
  };
}

describe('awaitSimulationJob', () => {
  it('chiude l’attesa alla scadenza invece di restare appesa per sempre', async () => {
    const clock = fakeClock();
    const fetchJson = vi.fn(async () => ({ status: 'running' }));
    await expect(awaitSimulationJob('game-1', 'job-1', undefined, {
      ...clock,
      deadlineMs: 5_000,
      intervalMs: 1_000,
      fetchJson: fetchJson as any,
    })).rejects.toMatchObject({ status: 408 });
    // Nessun ciclo infinito: un tentativo iniziale e un massimo di uno per passo.
    expect(fetchJson.mock.calls.length).toBeLessThanOrEqual(7);
    expect(fetchJson.mock.calls.length).toBeGreaterThan(1);
  });

  it('un 502 transitorio durante il polling non abbandona il job', async () => {
    const clock = fakeClock();
    const fetchJson = vi.fn()
      .mockRejectedValueOnce(new ApiError(502, 'API Error: 502 - proxy'))
      .mockResolvedValueOnce({ status: 'completed' })
      .mockResolvedValueOnce({ type: 'world_advanced', newTurn: 2 });
    const result = await awaitSimulationJob('game-1', 'job-1', undefined, {
      ...clock, deadlineMs: 60_000, intervalMs: 1_000, fetchJson: fetchJson as any,
    });
    expect(result).toMatchObject({ type: 'world_advanced' });
    expect(fetchJson.mock.calls.map((call) => String(call[0]))).toEqual([
      '/games/game-1/simulation-jobs/job-1',
      '/games/game-1/simulation-jobs/job-1',
      '/games/game-1/simulation-jobs/job-1/result',
    ]);
  });

  it('solo `failed` è un fallimento confermato, con il jobId', async () => {
    const clock = fakeClock();
    const fetchJson = vi.fn(async () => ({ status: 'failed', error: 'provider down' }));
    const error = await awaitSimulationJob('game-1', 'job-9', undefined, {
      ...clock, deadlineMs: 60_000, intervalMs: 1_000, fetchJson: fetchJson as any,
    }).catch((reason) => reason);
    expect(error).toBeInstanceOf(SimulationJobFailedError);
    expect(error).toMatchObject({ jobId: 'job-9', status: 424 });
  });

  it('un timeout del client resta un esito ignoto, non un fallimento confermato', async () => {
    const clock = fakeClock();
    const fetchJson = vi.fn(async () => ({ status: 'running' }));
    const error = await awaitSimulationJob('game-1', 'job-1', undefined, {
      ...clock, deadlineMs: 2_000, intervalMs: 1_000, fetchJson: fetchJson as any,
    }).catch((reason) => reason);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).not.toBeInstanceOf(SimulationJobFailedError);
  });
});
