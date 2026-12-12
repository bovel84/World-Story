/**
 * C8 — Limite di concorrenza ai bootstrap del Dossier nazionale.
 *
 * Misura 2026-12-07: ogni `POST /games` avviava subito la stima del profilo,
 * senza coda. Con più partite create insieme il provider si saturava e i
 * profili fallivano per timeout/429, non per i dati. La coda deve anche
 * rispettare la finestra del client (`BOOTSTRAP_TIMEOUT_MS = 120_000` in
 * `frontend/src/components/Game/CountryStage.tsx`): chi non può partire in
 * tempo riceve un errore onesto, non una richiesta appesa.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BootstrapBusyError, BootstrapQueue, BOOTSTRAP_CONCURRENCY, BOOTSTRAP_MAX_WAIT_MS, CLIENT_BOOTSTRAP_WINDOW_MS,
  BOOTSTRAP_SYNC_INIT_FLOOR_MS, BOOTSTRAP_TYPICAL_SYNC_INIT_MS, BOOTSTRAP_WINDOW_EXHAUSTED_MESSAGE, bootstrapWindowBelow, bootstrapWindowExhausted,
} from '../src/game/BootstrapQueue';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe('BootstrapQueue — semaforo FIFO con scadenza dell attesa', () => {
  it('non supera la concorrenza configurata e serve in ordine', async () => {
    const queue = new BootstrapQueue(2, 10_000);
    let running = 0;
    let maxRunning = 0;
    const order: number[] = [];
    const job = (index: number, ms: number) => async () => {
      running += 1; maxRunning = Math.max(maxRunning, running);
      await delay(ms);
      running -= 1; order.push(index);
      return index;
    };
    const results = await Promise.all([0, 1, 2, 3].map(index => queue.run(job(index, 15 + index * 5))));
    expect(results).toEqual([0, 1, 2, 3]);
    expect(maxRunning).toBe(2);
    expect(queue.running).toBe(0);
    expect(queue.queued).toBe(0);
  });

  it('rifiuta subito un job che non può partire entro la finestra, senza eseguirlo', async () => {
    const queue = new BootstrapQueue(1, 25);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let queuedRan = false;
    const first = queue.run(async () => { await gate; return 'first'; });
    const startedAt = Date.now();
    const queued = queue.run(async () => { queuedRan = true; return 'second'; }, startedAt);
    await expect(queued).rejects.toBeInstanceOf(BootstrapBusyError);
    expect(queuedRan).toBe(false);
    expect(queue.queued).toBe(0);
    release();
    await expect(first).resolves.toBe('first');
  });

  it('un job creato già oltre la finestra è rifiutato immediatamente', async () => {
    const queue = new BootstrapQueue(1, 30);
    const startedAt = Date.now() - 1_000;
    await expect(queue.run(async () => 'late', startedAt)).rejects.toBeInstanceOf(BootstrapBusyError);
  });

  it('la finestra di attesa resta dentro quella del client', () => {
    expect(BOOTSTRAP_MAX_WAIT_MS).toBeLessThan(CLIENT_BOOTSTRAP_WINDOW_MS);
    expect(CLIENT_BOOTSTRAP_WINDOW_MS - BOOTSTRAP_MAX_WAIT_MS).toBeGreaterThanOrEqual(5_000);
    expect(BOOTSTRAP_CONCURRENCY).toBeGreaterThanOrEqual(1);
    expect(BOOTSTRAP_CONCURRENCY).toBeLessThanOrEqual(2);
  });
});

describe('R2 — il pavimento di init sincrono (idratazione + passata deterministica)', () => {
  it('un job il cui slot si apre senza tempo per l’init non parte', async () => {
    // Finestra piena (112 s) ma slot concesso quando ne restano ~20 s: il
    // lavoro sincrono **tipico** (25 s) sfonderebbe i 120 s del client.
    const queue = new BootstrapQueue(2, BOOTSTRAP_MAX_WAIT_MS);
    let ran = false;
    const startedAt = Date.now() - (BOOTSTRAP_MAX_WAIT_MS - 20_000);
    await expect(queue.run(async () => { ran = true; return 'late'; }, startedAt, BOOTSTRAP_SYNC_INIT_FLOOR_MS))
      .rejects.toBeInstanceOf(BootstrapBusyError);
    expect(ran).toBe(false);
    expect(queue.running).toBe(0);
    expect(queue.queued).toBe(0);
  });

  it('review finale (item 4) — con il tempo del lavoro tipico lo slot si apre', async () => {
    // Ruling: il pavimento è il tempo **tipico** di idratazione (25 s), non il
    // massimo misurato (48 s). Con 35 s residui un job parte: il caso peggiore
    // resta coperto dal ricontrollo della finestra prima della stima.
    const queue = new BootstrapQueue(2, BOOTSTRAP_MAX_WAIT_MS);
    const startedAt = Date.now() - (BOOTSTRAP_MAX_WAIT_MS - 35_000);
    await expect(queue.run(async () => 'on-time', startedAt, BOOTSTRAP_SYNC_INIT_FLOOR_MS)).resolves.toBe('on-time');
  });

  it('quando lo slot si libera tardi, il pavimento è ricontrollato prima di partire', async () => {
    vi.useFakeTimers();
    try {
      const queue = new BootstrapQueue(1, 100_000);
      const startedAt = Date.now();
      let release!: () => void;
      const first = queue.run(async () => {
        await new Promise<void>(resolve => { release = resolve; });
        return 'first';
      }, startedAt);
      await vi.advanceTimersByTimeAsync(0);
      let queuedRan = false;
      const queued = queue.run(async () => { queuedRan = true; return 'second'; }, startedAt, 60_000);
      // Il primo job tiene lo slot per 41 s: al secondo ne restano 59 s, sotto
      // il pavimento di 60 s. Non deve partire.
      await vi.advanceTimersByTimeAsync(41_000);
      release();
      await expect(queued).rejects.toThrow(BOOTSTRAP_WINDOW_EXHAUSTED_MESSAGE);
      expect(queuedRan).toBe(false);
      await expect(first).resolves.toBe('first');
    } finally {
      vi.useRealTimers();
    }
  });

  it('un pavimento 0 non blocca le finestre ridotte (test/diagnostica)', () => {
    // Il pavimento deriva dal lavoro tipico misurato (25 s), non dal massimo
    // (48 s): resta sotto i 30 s e sotto la finestra di attesa.
    expect(BOOTSTRAP_SYNC_INIT_FLOOR_MS).toBeGreaterThanOrEqual(BOOTSTRAP_TYPICAL_SYNC_INIT_MS);
    expect(BOOTSTRAP_SYNC_INIT_FLOOR_MS).toBeLessThan(48_000);
    expect(BOOTSTRAP_SYNC_INIT_FLOOR_MS).toBeLessThan(BOOTSTRAP_MAX_WAIT_MS);
    expect(bootstrapWindowBelow(1_000_000, 0, 0)).toBe(false);
    expect(bootstrapWindowBelow(40_000, 50_000, 0)).toBe(true);
    expect(bootstrapWindowExhausted(undefined)).toBe(false);
    expect(bootstrapWindowExhausted(9_999, 10_000)).toBe(true);
    expect(bootstrapWindowExhausted(10_001, 10_000)).toBe(false);
  });

  it('initialize rifiuta il job quando la finestra non basta più al mondo', async () => {
    // Il controllo è PRIMA di qualunque lettura del mondo: nessun DB toccato.
    const { SessionBootstrapService } = await import('../src/game/SessionBootstrapService');
    const { worldRepository } = await import('../src/repositories/world.repository');
    const read = vi.spyOn(worldRepository, 'findById');
    try {
      const service = new SessionBootstrapService({ gameId: 'g', worldId: 'w' } as never);
      await expect(service.initialize('region', 'Nome', '#fff', undefined, true, {
        profileDeadlineAt: Date.now() + 1_000,
        syncInitFloorMs: BOOTSTRAP_SYNC_INIT_FLOOR_MS,
      })).rejects.toBeInstanceOf(BootstrapBusyError);
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });
});

describe('BootstrapQueue — il budget del profilo è tagliato dal tempo di coda', () => {
  const DEADLINE_MS = 20_000;
  it('una completion appesa fallisce al tetto esterno, non al timeout di sezione di 35 s', async () => {
    vi.useFakeTimers();
    try {
      const { generateCountryInitialProfile } = await import('../src/core/simulation/CountryInitialProfile');
      const spec = {
        polityId: 'BIH', startDate: '2000-01-01',
        regions: [{ id: 'BIH', owner: 'BIH', population: 3_750_000, gdp: 10, militaryPower: 20, coastal: false, objects: [] }],
      };
      const pending = generateCountryInitialProfile(spec as never, async () => new Promise<string>(() => {}), {
        requireEstimate: true,
        deadlineAt: Date.now() + DEADLINE_MS,
      });
      let outcome: 'pending' | 'rejected' = 'pending';
      pending.catch(() => { outcome = 'rejected'; });
      await vi.advanceTimersByTimeAsync(DEADLINE_MS + 500);
      expect(outcome).toBe('rejected');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('SessionRegistry — bootstrap concorrenti (C8)', () => {
  const FILE = path.join(os.tmpdir(), `world-story-bootstrap-queue-${process.pid}-${Date.now()}.db`);
  process.env.OPEN_PAX_DB_PATH = FILE;
  const WORLD = 'queue-world';
  const REGION = 'queue-world-BIH';

  let db: any;
  let registryModule: any;
  let initSessionRegistry: any;

  const profileReply = (prompt: string) => {
    const { section, fallback, anchors } = JSON.parse(prompt);
    if (section === 'economy') return JSON.stringify({ economy: { ...fallback, debtRatioPct: 40 } });
    if (section === 'national-state') {
      return JSON.stringify({ ...fallback, population: Math.max(1, Math.round((anchors?.mapPopulation ?? 1) * 0.6)) });
    }
    return JSON.stringify(fallback);
  };

  const trackingProvider = (delayMs: number, sectionsOnly = false) => {
    const state = { running: 0, max: 0, calls: 0 };
    return {
      state,
      consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
      async generate(_mechanic: string, _system: string, prompt: string) {
        const isSection = typeof prompt === 'string' && prompt.includes('"fallback"');
        if (sectionsOnly && !isSection) return { content: '{}' };
        state.calls += 1;
        state.running += 1; state.max = Math.max(state.max, state.running);
        try {
          await delay(delayMs);
          return { content: isSection ? profileReply(prompt) : '' };
        } finally { state.running -= 1; }
      },
      clearCache() {},
    };
  };

  beforeAll(async () => {
    const database = await import('../src/database');
    db = database.default;
    database.initDatabase();
    const { worldRepository } = await import('../src/repositories/world.repository');
    worldRepository.createWithRegions({ id: WORLD, name: '2000', startDate: '2000-01-01' }, [
      { id: REGION, name: 'Bosnia', color: '#112233', owner: 'BIH', population: 3_750_000, gdp: 10, militaryPower: 20, objects: [], flag: 'BIH' },
    ]);
    registryModule = await import('../src/session-registry');
    initSessionRegistry = registryModule.initSessionRegistry;
  });

  afterAll(() => {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(FILE + suffix, { force: true });
  });

  it('tre creazioni simultanee non superano due sezioni LLM concorrenti e completano', async () => {
    const provider = trackingProvider(20, true);
    const registry = initSessionRegistry(provider as never);
    const created = [0, 1, 2].map(() => registry.createSession(WORLD, '', REGION, '#112233', undefined, true));
    await expect(Promise.all(created.map(c => c.ready))).resolves.toHaveLength(3);
    expect(provider.state.max).toBeLessThanOrEqual(2);
    for (const game of created) expect(registry.getBootstrapStatus(game.gameId)?.status).toBe('ready');
  });

  it('R2 — la finestra del bootstrap si conta dal POST, non dopo la lettura sincrona del mondo', async () => {
    const { GameSession } = await import('../src/game-session');
    const { worldRepository } = await import('../src/repositories/world.repository');
    const realFindById = worldRepository.findById;
    // Lettura lenta del mondo: se `createSession` la esegue prima di fissare
    // l'istante di partenza, la scadenza del profilo slitta di quel tempo e la
    // partita può superare la finestra del client (rimisura: 164 s).
    const slowRead = vi.spyOn(worldRepository, 'findById').mockImplementation((id: string) => {
      const until = Date.now() + 1_500;
      while (Date.now() < until) { /* idratazione sincrona del mondo */ }
      return realFindById(id);
    });
    const options: any[] = [];
    const initialize = vi.spyOn(GameSession.prototype, 'initialize')
      .mockImplementation(async (...args: any[]) => { options.push(args[5]); return 'ok'; });
    const registry = initSessionRegistry(trackingProvider(10, true) as never);
    try {
      const before = Date.now();
      const created = registry.createSession(WORLD, '', REGION, '#112233', undefined, true);
      await created.ready;
      // Il mondo intero non si legge sul percorso del POST: lo carica il
      // bootstrap, dentro la finestra già avviata.
      expect(slowRead).not.toHaveBeenCalled();
      const deadlineAt = options[0]?.profileDeadlineAt;
      expect(typeof deadlineAt).toBe('number');
      expect(deadlineAt).toBeGreaterThanOrEqual(before + BOOTSTRAP_MAX_WAIT_MS - 500);
      expect(deadlineAt).toBeLessThanOrEqual(before + BOOTSTRAP_MAX_WAIT_MS + 500);
    } finally {
      initialize.mockRestore();
      slowRead.mockRestore();
    }
  });

  it('una coda piena oltre la finestra fallisce subito con un errore leggibile', async () => {
    // Finestra ridotta per provare il comportamento senza attendere 112 s reali.
    const queue = new BootstrapQueue(1, 40);
    const provider = trackingProvider(150, true);
    const registry = initSessionRegistry(provider as never, queue);
    const first = registry.createSession(WORLD, '', REGION, '#112233', undefined, true);
    await delay(10);
    const queued = registry.createSession(WORLD, '', REGION, '#112233', undefined, true);
    // Due messaggi onesti per lo stesso esito («nessuno slot entro la
    // finestra»): coda piena all'ingresso o finestra già spesa quando lo slot
    // si libera. Con una finestra di 40 ms sotto carico la seconda è frequente.
    await expect(queued.ready).rejects.toThrow(/coda dei profili|finestra di attesa/i);
    expect(registry.getBootstrapStatus(queued.gameId)?.status).toBe('failed');
    // La partita rifiutata non è caricabile né pronta con i default, e la
    // sessione incompleta non resta appesa nella mappa dei bootstrap.
    expect(registry.getSession(queued.gameId)).toBeNull();
    expect((registry as any).bootstrapSessions.has(queued.gameId)).toBe(false);
    await expect(first.ready).resolves.toBeTruthy();
    expect(registry.getBootstrapStatus(first.gameId)?.status).toBe('ready');
  });

  it('review finale (fix mirato 1) — una partita legacy senza ALCUN profilo (turn 182) resta caricabile', async () => {
    // Misura 2026-12-08 sul DB vivo: 184 partite non-strict con un paese
    // giocabile non hanno nemmeno una riga di profilo — sono state create
    // **prima** che `game_country_initial_profiles` esistesse (78 con
    // current_turn > 1, la più avanzata al turn 2299). L'euristica del primo
    // fix le bocciava tutte: senza profili non c'è nessun bootstrap fallito, è
    // il profilo deterministico della partita legacy e si carica come prima.
    const gameId = 'legacy-no-profiles-game';
    db.prepare("INSERT INTO games (id, world_id, current_turn, current_date, economy_mode) VALUES (?, ?, 182, '2000-01-01', 'legacy')").run(gameId, WORLD);
    db.prepare("INSERT INTO players (id, game_id, name, region_id, color, polity_id) VALUES (?, ?, 'Bosnia', ?, '#112233', 'BIH')").run('p-no-profiles', gameId, REGION);
    const registry = initSessionRegistry(trackingProvider(10, true) as never);
    expect(registry.getBootstrapStatus(gameId)).toBeNull();
    expect(registry.getSession(gameId)).not.toBeNull();
  });

  it('review finale (fix mirato 1) — profili per ALTRE politie ma non per quella del giocatore: fallita prima del fix', async () => {
    // Misura 2026-12-08 sul DB vivo: 31 partite hanno fino a 223 profili (tutte
    // le altre politie) e nessuno per il paese del giocatore, sempre al turn 1:
    // il bootstrap è morto **dopo** la scrittura dei profili e prima di quello
    // del giocatore. Questo è il fallimento non registrato che il fix diagnostica.
    const { countryInitialProfiles } = await import('../src/repositories/country-initial-profile.repository');
    const { buildCountryInitialProfile } = await import('../src/core/simulation/CountryInitialProfile');
    const { worldRepository } = await import('../src/repositories/world.repository');
    const regions = worldRepository.getRegions(WORLD);
    const gameId = 'legacy-other-profiles-game';
    db.prepare("INSERT INTO games (id, world_id, current_turn, current_date, economy_mode) VALUES (?, ?, 1, '2000-01-01', 'legacy')").run(gameId, WORLD);
    db.prepare("INSERT INTO players (id, game_id, name, region_id, color, polity_id) VALUES (?, ?, 'Bosnia', ?, '#112233', 'BIH')").run('p-other-profiles', gameId, REGION);
    countryInitialProfiles.insertOnce(gameId, { ...buildCountryInitialProfile({ polityId: 'BIH', startDate: '2000-01-01', regions }), polityId: 'FRA' });
    const status = initSessionRegistry(trackingProvider(10, true) as never).getBootstrapStatus(gameId);
    expect(status?.status).toBe('failed');
    expect(status?.status === 'failed' ? status.error : '').toMatch(/non è mai stato salvato|non è giocabile/i);
    expect(initSessionRegistry(trackingProvider(10, true) as never).getSession(gameId)).toBeNull();
  });

  it('review finale (fix mirato 1) — la lettura del giocatore è deterministica: il primo iscritto, non l’ordine dell’indice', async () => {
    // `getPlayers` non aveva ORDER BY: con un indice su `game_id` (o dopo un
    // ANALYZE) l'ordine poteva cambiare, e con più righe la diagnosi avrebbe
    // guardato una polity diversa da quella del giocatore.
    const { gameRepository } = await import('../src/repositories/game.repository');
    db.exec('CREATE INDEX IF NOT EXISTS idx_test_players_game_polity ON players(game_id, polity_id)');
    const gameId = 'legacy-multi-player-order';
    db.prepare("INSERT INTO games (id, world_id, current_turn, current_date, economy_mode) VALUES (?, ?, 1, '2000-01-01', 'legacy')").run(gameId, WORLD);
    db.prepare("INSERT INTO players (id, game_id, name, region_id, color, polity_id) VALUES (?, ?, 'Zeta', ?, '#112233', 'ZZZ')").run('p-player-z', gameId, REGION);
    db.prepare("INSERT INTO players (id, game_id, name, region_id, color, polity_id) VALUES (?, ?, 'Alfa', ?, '#112233', 'AAA')").run('p-player-a', gameId, REGION);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(gameRepository.getPlayers(gameId).map(p => p.polityId)).toEqual(['ZZZ', 'AAA']);
    }
  });

  it('review finale (item 3, fix mirato) — una partita legacy con il profilo del giocatore, o `strict`, resta caricabile', async () => {
    const { countryInitialProfiles } = await import('../src/repositories/country-initial-profile.repository');
    const { buildCountryInitialProfile } = await import('../src/core/simulation/CountryInitialProfile');
    const { worldRepository } = await import('../src/repositories/world.repository');
    const regions = worldRepository.getRegions(WORLD);
    const withProfile = 'legacy-profile-game';
    db.prepare("INSERT INTO games (id, world_id, current_turn, current_date, economy_mode) VALUES (?, ?, 1, '2000-01-01', 'legacy')").run(withProfile, WORLD);
    db.prepare("INSERT INTO players (id, game_id, name, region_id, color, polity_id) VALUES (?, ?, 'Bosnia', ?, '#112233', 'BIH')").run('p-profile', withProfile, REGION);
    countryInitialProfiles.insertOnce(withProfile, buildCountryInitialProfile({ polityId: 'BIH', startDate: '2000-01-01', regions }));
    const withProfileStatus = initSessionRegistry(trackingProvider(10, true) as never).getBootstrapStatus(withProfile);
    expect(withProfileStatus).toBeNull();
    // `strict`: gli inventari sono autorati, il profilo LLM non è previsto.
    const strictGame = 'legacy-strict-game';
    db.prepare("INSERT INTO games (id, world_id, current_turn, current_date, economy_mode) VALUES (?, ?, 1, '2000-01-01', 'strict')").run(strictGame, WORLD);
    db.prepare("INSERT INTO players (id, game_id, name, region_id, color, polity_id) VALUES (?, ?, 'Bosnia', ?, '#112233', 'BIH')").run('p-strict', strictGame, REGION);
    expect(initSessionRegistry(trackingProvider(10, true) as never).getBootstrapStatus(strictGame)).toBeNull();
  });
});
