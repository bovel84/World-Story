/**
 * Task C — replay esatto prima del controllo «run attivo»
 * =======================================================
 * La rotta `POST /:id/simulation-jobs` controllava `hasActiveRun()` prima di
 * guardare la chiave di idempotenza: un client che aveva perso la risposta
 * della POST riceveva 409 anche se il suo job esisteva già, e non poteva
 * riprenderlo. Il replay della stessa chiave (stesso payload) è la risposta
 * esatta e non crea un secondo run; una chiave nuova con un run attivo resta
 * 409.
 *
 * DB temporaneo (mai quello vivo), sessione finta: la prova isola l'ordine
 * delle decisioni della rotta.
 */
import express from 'express';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const TEST_DB = path.join(os.tmpdir(), `world-story-jobs-replay-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

const fake = vi.hoisted(() => ({
  session: {
    hasActiveRun: () => true,
    getCurrentDate: () => '1951-01-01',
  },
}));

vi.mock('../src/session-registry', () => ({
  getSessionRegistry: () => ({
    getSessionOrThrow: () => fake.session,
    getSession: () => fake.session,
  }),
}));

let server: any;
let base = '';
let db: any;
let gameRepository: any;
let simulationJobService: any;
let existingJobId = '';

beforeAll(async () => {
  const database = await import('../src/database');
  database.initDatabase();
  db = database.default;
  // La prova non crea una partita completa: il job è la sola riga che serve.
  db.pragma('foreign_keys = OFF');
  ({ gameRepository } = await import('../src/repositories'));
  ({ simulationJobService } = await import('../src/jobs/SimulationJobService'));
  const { registerSimulationRoutes } = await import('../src/routes/games/simulations.routes');

  existingJobId = 'job-replay-1';
  gameRepository.createJob({
    id: existingJobId,
    gameId: 'game-replay',
    type: 'jump',
    payloadJson: JSON.stringify({ mode: 'fixed', jump_days: 30, periodStart: '1951-01-01' }),
    payloadHash: simulationJobService.hashPayload({ mode: 'fixed', jump_days: 30 }),
    idempotencyKey: 'key-replay-1',
  });

  const app = express();
  app.use(express.json());
  const router = express.Router();
  registerSimulationRoutes(router);
  app.use('/api/games', router);
  await new Promise<void>((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.rmSync(TEST_DB + suffix, { force: true }); } catch { /* già rimosso */ }
  }
});

const postJob = (body: any, key?: string) => fetch(`${base}/api/games/game-replay/simulation-jobs`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    ...(key ? { 'Idempotency-Key': key } : {}),
  },
  body: JSON.stringify(body),
});

describe('POST /simulation-jobs con una chiave già accettata', () => {
  it('risponde con il job esistente anche se la sessione dichiara un run attivo', async () => {
    const response = await postJob({ mode: 'fixed', jump_days: 30 }, 'key-replay-1');
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      type: 'job_replayed',
      jobId: existingJobId,
      replayed: true,
    });
    // Nessuna seconda riga: il replay non accoda nulla.
    const jobs = db.prepare('SELECT COUNT(*) AS n FROM simulation_jobs WHERE game_id = ?').get('game-replay');
    expect(Number(jobs.n)).toBe(1);
  });

  it('la stessa chiave con un payload diverso resta un conflitto esplicito', async () => {
    const response = await postJob({ mode: 'fixed', jump_days: 90 }, 'key-replay-1');
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe('idempotency_conflict');
    expect(body.jobId).toBe(existingJobId);
  });

  it('una chiave nuova con un run attivo resta 409 (nessun secondo run)', async () => {
    const response = await postJob({ mode: 'fixed', jump_days: 30 }, 'key-replay-2');
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe('simulation_in_progress');
    const jobs = db.prepare('SELECT COUNT(*) AS n FROM simulation_jobs WHERE game_id = ?').get('game-replay');
    expect(Number(jobs.n)).toBe(1);
  });
});
