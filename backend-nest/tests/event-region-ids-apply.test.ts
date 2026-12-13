/**
 * B2 — audit del percorso **reale** di applicazione: il luogo di un evento.
 *
 * Il contratto pubblica `regionIds?: string[]` solo quando il motore ha mutato
 * davvero quelle regioni applicando la `mapChanges` **di quell'evento**
 * (`applyMapChanges` → regioni mutate). Non è il nome grezzo proposto dal
 * modello, non è la geografia dedotta dal testo e non è il diff del lotto:
 * un evento senza effetti, uno respinto dal motore, uno su un luogo
 * inesistente o uno che ripete un cambio già in essere restano senza campo.
 *
 * Verifica su SQLite isolato:
 *  - i quattro esiti del percorso applicativo (luogo inesistente, rifiutato,
 *    no-op, bersaglio valido);
 *  - la SSE dell'evento committato (`jump_event`) contro il diff del lotto
 *    (`changedRegions`) e contro l'anteprima di auto-jump (`streaming`);
 *  - la rilettura pausa/replay, confinata a partita, run e periodo.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const TEST_DB = path.join(os.tmpdir(), `world-story-event-region-ids-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

const WORLD_ID = 'erid_world';
const PLAYER_REGION = `${WORLD_ID}_A`;
const OTHER_REGION = `${WORLD_ID}_B`;

let db: any;
let gameRepository: any;
let worldRepository: any;
let registry: any;
let gamesRouter: any;

interface ProposedEvent {
  headline: string;
  description: string;
  date: string;
  mapChanges: any[];
  regionIds?: string[];
}

/** Eventi del periodo: un solo bersaglio canonico valido, il primo. */
const EVENTS: ProposedEvent[] = [
  {
    headline: 'Beta cambia bandiera',
    description: 'Beta passa sotto il controllo del governo nazionale.',
    date: '1951-01-05',
    mapChanges: [{ type: 'transfer', regionName: 'Beta', newOwner: 'POL' }],
  },
  {
    headline: 'Riforma senza geografia',
    description: 'Una riforma interna, nessuna regione toccata.',
    date: '1951-01-09',
    mapChanges: [],
    // Il modello può scrivere qualunque chiave: questa non è una prova del
    // motore e non deve arrivare a nessun client, né in anteprima né a commit.
    regionIds: ['REGIONE-INVENTATA'],
  },
  {
    headline: 'Mossa su un luogo inesistente',
    description: 'Il modello propone un trasferimento su Atlantide.',
    date: '1951-01-13',
    mapChanges: [{ type: 'transfer', regionName: 'Atlantide', newOwner: 'POL' }],
  },
  {
    headline: 'Opera che il motore rifiuta',
    description: 'Una struttura che non appartiene alle categorie ammesse.',
    date: '1951-01-17',
    mapChanges: [{ type: 'build_facility', regionName: 'Beta', feature: { type: 'city', name: 'Città di prova' } }],
  },
  {
    headline: 'Cambio già in essere',
    description: 'Beta è già del governo nazionale: nessuna mutazione.',
    date: '1951-01-21',
    mapChanges: [{ type: 'transfer', regionName: 'Beta', newOwner: 'POL' }],
  },
];

/** Eventi proposti dal provider nel run corrente. */
let jumpEvents: ProposedEvent[] = EVENTS;

const stubProvider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate(mechanic: string) {
    if (mechanic === 'converter') return { content: JSON.stringify({ type: 'action', text: 'ordine di prova' }) };
    return { content: JSON.stringify({ type: 'develop', description: '', priority: 1 }) };
  },
  async stream(mechanic: string, _system: string, _user: string, onToken: (chars: number) => void) {
    if (mechanic !== 'jump') throw new Error(`meccanica inattesa: ${mechanic}`);
    const content = JSON.stringify({
      events: jumpEvents,
      narration: 'Il periodo scorre con una sola svolta territoriale.',
      voided: [],
      startChat: [],
      relationshipChanges: [],
      actionOutcomes: [],
      worldChanges: { regionOwners: {}, regionColors: {} },
    });
    onToken(content.length);
    return { content };
  },
  clearCache() {},
};

/** Invoca un handler del router con req/res minimi e cattura la risposta. */
function callRoute(method: string, url: string) {
  return new Promise<any>((resolve, reject) => {
    const pathPart = url.replace(/^\/games/, '') || '/';
    const req: any = {
      method, url, params: {}, body: {},
      get: () => undefined,
      query: Object.fromEntries(new URLSearchParams(url.split('?')[1] || '')),
    };
    const res: any = {
      statusCode: 200,
      body: undefined,
      status(code: number) { this.statusCode = code; return this; },
      set() { return this; },
      json(payload: any) { this.body = payload; resolve({ status: this.statusCode, body: payload }); return this; },
    };
    const stack = (gamesRouter as any).stack.filter((layer: any) =>
      layer.route && layer.route.methods[method.toLowerCase()]);
    for (const layer of stack) {
      const routePath: string = layer.route.path;
      const names = [...routePath.matchAll(/:([^/]+)/g)].map(m => m[1]);
      const pattern = new RegExp('^' + routePath.replace(/:[^/]+/g, '([^/]+)').replace(/\//g, '\\/') + '$');
      const groups = pathPart.match(pattern);
      if (!groups) continue;
      names.forEach((name, index) => { req.params[name] = decodeURIComponent(groups[index + 1]); });
      layer.route.stack[0].handle(req, res, (err: any) => err ? reject(err) : reject(new Error('next() called')));
      return;
    }
    reject(new Error(`Route not found: ${method} ${pathPart}`));
  });
}

beforeAll(async () => {
  const dbModule = await import('../src/database');
  db = dbModule.default;
  dbModule.initDatabase();
  const repos = await import('../src/repositories');
  gameRepository = repos.gameRepository;
  worldRepository = repos.worldRepository;
  const registryModule = await import('../src/session-registry');
  registryModule.initSessionRegistry(stubProvider);
  registry = registryModule.getSessionRegistry();
  gamesRouter = (await import('../src/routes/games.routes')).gamesRouter;

  worldRepository.createWithRegions(
    {
      id: WORLD_ID, name: 'Event Region Ids', description: '', startDate: '1951-01-01',
      basePrompt: 'Fixture', historicalAccuracy: 0.8,
    },
    [
      {
        id: PLAYER_REGION, name: 'Alfa', color: '#FF0000', owner: 'POL',
        population: 5_000_000, gdp: 200, militaryPower: 100, flag: 'POL',
      },
      {
        id: OTHER_REGION, name: 'Beta', color: '#00FF00', owner: 'FRA',
        population: 3_000_000, gdp: 100, militaryPower: 60, flag: 'FRA',
      },
    ],
  );
});

afterAll(() => {
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const file = `${TEST_DB}${suffix}`;
      if (fs.existsSync(file)) fs.rmSync(file);
    }
  } catch { /* fixture temporanea */ }
});

function outboxPayloads(gameId: string): any[] {
  return db.prepare('SELECT payload FROM simulation_outbox WHERE game_id = ? ORDER BY sequence ASC')
    .all(gameId)
    .map((row: any) => JSON.parse(row.payload));
}

describe('B2 — regionIds per evento applicato', () => {
  it('pubblica la regione solo per la mutazione applicata, non per il resto del lotto', async () => {
    const created = registry.createSession(WORLD_ID, 'Player', PLAYER_REGION);
    // Il bootstrap scrive lo stato iniziale della sessione: senza attenderlo il
    // primo salto può partire su un mondo a metà idratazione.
    await created.ready;
    const { gameId, session } = created;
    const dtoById = new Map<string, any>();
    const broadcasts: Array<{ type: string; data: any }> = [];
    session.setSSEBroadcaster((type: string, data: any) => broadcasts.push({ type, data }));

    const first = await session.processWorldAdvance(30) as any;
    expect(first).toMatchObject({ paused: true, type: 'awaiting_next' });
    expect(first.event.regionIds).toEqual([OTHER_REGION]);
    dtoById.set(first.event.id, first.event);

    // SSE dell'evento **committato**: il luogo provato dal motore viaggia sul
    // campo dell'evento, mentre `changedRegions` resta il diff del passo (e non
    // viene ricopiato dentro l'evento).
    const committedFirst = broadcasts.filter(message => message.type === 'jump_event'
      && message.data?.checkpoint === true);
    expect(committedFirst).toHaveLength(1);
    expect(committedFirst[0].data.streaming).toBe(false);
    expect(committedFirst[0].data.eventId).toBe(first.event.id);
    expect(committedFirst[0].data.event.regionIds).toEqual([OTHER_REGION]);
    expect(committedFirst[0].data.changedRegions).toEqual([
      expect.objectContaining({ id: OTHER_REGION }),
    ]);
    expect(committedFirst[0].data.event.changedRegions).toBeUndefined();

    // In questo percorso (salto fisso scaglionato) esistono solo eventi
    // committati: nessuna anteprima `streaming` può trasportare geografia.
    const jumpMessages = broadcasts.filter(message => message.type === 'jump_event');
    expect(jumpMessages.length).toBeGreaterThan(0);
    for (const message of jumpMessages) {
      expect(message.data.checkpoint).toBe(true);
      expect(message.data.streaming).toBe(false);
    }

    // Continua evento per evento: nessun altro evento del lotto ha una
    // mutazione applicata, quindi nessuno eredita la regione del primo.
    for (let index = 1; index < EVENTS.length; index += 1) {
      const step = await session.continueSimulation(first.simulationId) as any;
      expect(step).toMatchObject({ paused: true, type: 'awaiting_next' });
      dtoById.set(step.event.id, step.event);
    }
    // Ultimo «Continua»: il run porta il mondo a destinazione e si chiude.
    expect(await session.continueSimulation(first.simulationId))
      .toMatchObject({ type: 'run_completed' });
    expect(dtoById.size).toBe(EVENTS.length);
    for (const [id, event] of dtoById) {
      if (id === first.event.id) continue;
      expect({ id, ...('regionIds' in event ? { regionIds: event.regionIds } : {}) })
        .toEqual({ id });
    }

    // Ogni evento committato ha la sua SSE: solo il primo porta la prova, e
    // nemmeno quello con la geografia inventata dal modello la espone.
    const committedSteps = broadcasts.filter(message => message.type === 'jump_event'
      && message.data?.checkpoint === true);
    expect(committedSteps).toHaveLength(EVENTS.length);
    for (const step of committedSteps) {
      if (step.data.eventId === first.event.id) {
        expect(step.data.event.regionIds).toEqual([OTHER_REGION]);
        continue;
      }
      expect('regionIds' in step.data.event).toBe(false);
    }

    // Cronaca persistita: la prova resta nella riga dell'evento giusto e non
    // viene copiata sugli altri eventi dello stesso periodo.
    const persisted = gameRepository.getResultsByGame(gameId)
      .flatMap((row: any) => row.timelineEvents || []);
    const byHeadline = new Map<string, any>(persisted.map((event: any) => [event.headline, event] as const));
    expect(byHeadline.get('Beta cambia bandiera')?.regionIds).toEqual([OTHER_REGION]);
    for (const headline of ['Riforma senza geografia', 'Mossa su un luogo inesistente',
      'Opera che il motore rifiuta', 'Cambio già in essere']) {
      expect(byHeadline.has(headline)).toBe(true);
    }
    for (const event of persisted) {
      if (event.headline === 'Beta cambia bandiera') continue;
      expect('regionIds' in event).toBe(false);
    }

    // Outbox (SSE `world_event`): la stessa prova per evento, senza il diff
    // aggregato del lotto.
    const payloads = outboxPayloads(gameId);
    const payloadByHeadline = new Map(payloads.map(payload => [payload.headline, payload] as const));
    expect(payloadByHeadline.get('Beta cambia bandiera')?.regionIds).toEqual([OTHER_REGION]);
    for (const payload of payloads) {
      // Il contratto non trasporta il diff del lotto dentro l'evento.
      expect(payload.changedRegions).toBeUndefined();
      if (payload.headline === 'Beta cambia bandiera') continue;
      expect(payload.regionIds).toBeUndefined();
    }

    // Timeline paginata (turn_results): il lettore riceve lo stesso campo.
    const page = session.getTimelinePage(0, 50);
    const pageEvents = page.timeline.flatMap((entry: any) => entry.events);
    const pageById = new Map<string, any>(pageEvents.map((event: any) => [event.id, event] as const));
    expect(pageById.get(first.event.id)?.regionIds).toEqual([OTHER_REGION]);
    for (const event of pageEvents) {
      if (event.id === first.event.id) continue;
      expect('regionIds' in event).toBe(false);
    }

    // Replay/pausa: `simulation_events` non ha una colonna per la prova, ma la
    // read-side la recupera dall'evento omonimo persistito in `turn_results`.
    const runEvents = gameRepository.getSimulationEvents(gameId, first.simulationId);
    const replayRegionIds = gameRepository.getTimelineEventRegionIds(
      gameId, first.simulationId, runEvents,
    );
    expect(replayRegionIds[first.event.id]).toEqual([OTHER_REGION]);
    expect(Object.keys(replayRegionIds)).toEqual([first.event.id]);
    // Mappa a prototipo nullo: nessun id può scrivere su `Object.prototype`.
    expect(Object.getPrototypeOf(replayRegionIds)).toBeNull();

    const run = await callRoute('GET', `/games/${gameId}/simulations/${first.simulationId}`);
    expect(run.status).toBe(200);
    const replayFirst = run.body.events.find((event: any) => event.id === first.event.id);
    expect(replayFirst.regionIds).toEqual([OTHER_REGION]);
    for (const event of run.body.events) {
      if (event.id === first.event.id) continue;
      expect('regionIds' in event).toBe(false);
    }
  });

  it('copre il turno applicato in un solo checkpoint (percorso ordinario)', async () => {
    // Un solo evento proposto: nessun playback scaglionato, quindi la cronaca
    // nasce in `TurnPipelineService`. La prova geografica deve essere la stessa.
    jumpEvents = [{
      headline: 'Beta passa di mano',
      description: 'Beta passa sotto il controllo del governo nazionale.',
      date: '1951-01-05',
      mapChanges: [{ type: 'transfer', regionName: 'Beta', newOwner: 'POL' }],
    }];
    try {
      const created = registry.createSession(WORLD_ID, 'Player', PLAYER_REGION);
      await created.ready;
      const { gameId, session } = created;
      const result = await session.processWorldAdvance(30) as any;
      expect(result?.paused).toBeUndefined();

      const persisted = gameRepository.getResultsByGame(gameId)
        .flatMap((row: any) => row.timelineEvents || []);
      const applied = persisted.find((event: any) => event.headline === 'Beta passa di mano');
      expect(applied?.regionIds).toEqual([OTHER_REGION]);
      for (const event of persisted) {
        if (event === applied) continue;
        expect('regionIds' in event).toBe(false);
      }

      const payload = outboxPayloads(gameId)
        .find((entry: any) => entry.headline === 'Beta passa di mano');
      expect(payload?.regionIds).toEqual([OTHER_REGION]);

      // Rilettura: nel turno ordinario `turn_results.date` è la **fine** del
      // periodo, non la data dell'evento. Il periodo del run deve comprendere
      // quel valore, altrimenti la prova geografica sparirebbe in replay.
      const runId = (db.prepare('SELECT id FROM simulation_runs WHERE game_id = ? ORDER BY rowid DESC LIMIT 1')
        .get(gameId) as any).id;
      const replay = gameRepository.getTimelineEventRegionIds(
        gameId, runId, gameRepository.getSimulationEvents(gameId, runId),
      );
      expect(replay[applied.id]).toEqual([OTHER_REGION]);
      expect(Object.keys(replay)).toEqual([applied.id]);
    } finally {
      jumpEvents = EVENTS;
    }
  });

  it('le anteprime di auto-jump non trasportano geografia; il commit sì', async () => {
    jumpEvents = [{
      headline: 'Beta passa di mano',
      description: 'Beta passa sotto il controllo del governo nazionale.',
      date: '1951-01-05',
      mapChanges: [{ type: 'transfer', regionName: 'Beta', newOwner: 'POL' }],
      // Anche qui il modello prova a dettare il luogo: non deve viaggiare.
      regionIds: ['REGIONE-INVENTATA'],
    }];
    try {
      const created = registry.createSession(WORLD_ID, 'Player', PLAYER_REGION);
      await created.ready;
      const { gameId, session } = created;
      const broadcasts: Array<{ type: string; data: any }> = [];
      session.setSSEBroadcaster((type: string, data: any) => broadcasts.push({ type, data }));

      const result = await session.processWorldAdvance(0) as any;
      expect(result?.paused).toBeUndefined();

      // Auto-jump: l'evento è applicato mentre scorre, ma l'anteprima non è un
      // commit. Nessuna anteprima dichiara quindi un luogo — nemmeno quello
      // suggerito dal modello.
      const previews = broadcasts.filter(message => message.type === 'jump_event'
        && message.data?.streaming === true);
      expect(previews.length).toBeGreaterThan(0);
      for (const preview of previews) {
        expect(preview.data.checkpoint).toBe(false);
        expect('regionIds' in preview.data.event).toBe(false);
      }

      // Il canale per-evento committato (outbox → `world_event`) e la cronaca
      // portano invece la prova del motore, e solo quella.
      const payload = outboxPayloads(gameId)
        .find((entry: any) => entry.headline === 'Beta passa di mano');
      expect(payload?.regionIds).toEqual([OTHER_REGION]);
      const persisted = gameRepository.getResultsByGame(gameId)
        .flatMap((row: any) => row.timelineEvents || []);
      expect(persisted.find((event: any) => event.headline === 'Beta passa di mano')?.regionIds)
        .toEqual([OTHER_REGION]);
      expect(JSON.stringify({ broadcasts, persisted })).not.toContain('REGIONE-INVENTATA');
    } finally {
      jumpEvents = EVENTS;
    }
  });
});

describe('B2 — la rilettura resta confinata a run, partita e periodo', () => {
  it('non attribuisce il luogo di un altro run, di un\'altra partita o fuori periodo', () => {
    const gameA = 'erid_replay_a';
    const gameB = 'erid_replay_b';
    gameRepository.create({ id: gameA, worldId: WORLD_ID });
    gameRepository.create({ id: gameB, worldId: WORLD_ID });
    const now = new Date().toISOString();
    const insertRun = db.prepare(`
      INSERT INTO simulation_runs (id, game_id, mode, status, start_date, target_date, checkpoint_date, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertRun.run('run-a1', gameA, 'fixed', 'completed', '1951-01-01', '1951-03-01', '1951-03-01', now);
    insertRun.run('run-a2', gameA, 'fixed', 'completed', '1951-01-01', '1951-03-01', '1951-03-01', now);

    const timelineEvent = (id: string, simulationId: string | undefined, regionIds?: unknown) => ({
      id,
      date: '1951-01-10',
      headline: id,
      detail: '',
      source: 'world' as const,
      ...(simulationId ? { simulationId } : {}),
      ...(regionIds !== undefined ? { regionIds } : {}),
    });

    // Run 1 della partita A: prova valida, id di prototipo e valori malformati.
    gameRepository.addTurnResult({
      id: 'tr-a1', gameId: gameA, turn: 2, narration: '', countryResponse: '',
      // Nel turno ordinario `date` è la fine del periodo: deve essere inclusa.
      date: '1951-03-01',
      timelineEvents: [
        timelineEvent('evt-shared', 'run-a1', [PLAYER_REGION]),
        timelineEvent('evt-a1', 'run-a1', [OTHER_REGION]),
        timelineEvent('evt-legacy', undefined, [OTHER_REGION]),
        timelineEvent('evt-sanitized', 'run-a1', ['reg-a', 7, '   ', 'reg-a']),
        timelineEvent('__proto__', 'run-a1', [PLAYER_REGION]),
      ],
    });
    // Stesso id evento, altro run della stessa partita: nessuna attribuzione.
    gameRepository.addTurnResult({
      id: 'tr-a2', gameId: gameA, turn: 3, narration: '', countryResponse: '',
      date: '1951-03-01',
      timelineEvents: [
        timelineEvent('evt-shared', 'run-a2', [OTHER_REGION]),
        timelineEvent('evt-a2', 'run-a2', [OTHER_REGION]),
      ],
    });
    // Stessa partita, fuori dal periodo del run.
    gameRepository.addTurnResult({
      id: 'tr-old', gameId: gameA, turn: 1, narration: '', countryResponse: '',
      date: '1950-12-01',
      timelineEvents: [timelineEvent('evt-outside', 'run-a1', [PLAYER_REGION])],
    });
    // Cronaca malformata nello stesso periodo: la rilettura resta valida
    // (nessuna eccezione) e non attribuisce nulla a quella riga.
    db.prepare(`INSERT INTO turn_results
      (id, game_id, turn, narration, country_response, events, timeline_events, date)
      VALUES (?, ?, ?, '', '', '[]', ?, '1951-02-01')`)
      .run('tr-corrupt', gameA, 4, '{non-json');
    // Altra partita con lo stesso id: il filtro `game_id` la esclude.
    gameRepository.addTurnResult({
      id: 'tr-b', gameId: gameB, turn: 1, narration: '', countryResponse: '',
      date: '1951-03-01',
      timelineEvents: [
        timelineEvent('evt-shared', 'run-a1', [OTHER_REGION]),
        timelineEvent('evt-b', 'run-a1', [OTHER_REGION]),
      ],
    });

    const found = gameRepository.getTimelineEventRegionIds(gameA, 'run-a1', [
      { id: 'evt-shared', date: '1951-01-10' },
      { id: 'evt-a1', date: '1951-01-10' },
      { id: 'evt-a2', date: '1951-01-10' },
      { id: 'evt-legacy', date: '1951-01-10' },
      { id: 'evt-sanitized', date: '1951-01-10' },
      { id: '__proto__', date: '1951-01-10' },
      // Senza data: non allarga il periodo del run.
      { id: 'evt-outside' },
      { id: 'evt-b', date: '1951-01-10' },
    ]);

    expect(found['evt-shared']).toEqual([PLAYER_REGION]);
    expect(found['evt-a1']).toEqual([OTHER_REGION]);
    expect(found['evt-a2']).toBeUndefined();
    expect(found['evt-legacy']).toBeUndefined();
    expect(found['evt-sanitized']).toEqual(['reg-a']);
    expect(found['evt-outside']).toBeUndefined();
    expect(found['evt-b']).toBeUndefined();
    // Map a prototipo nullo: `__proto__` resta una chiave propria e non tocca
    // il prototipo globale.
    expect(Object.getPrototypeOf(found)).toBeNull();
    expect(found['__proto__']).toEqual([PLAYER_REGION]);
    expect(Object.prototype.hasOwnProperty.call(found, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });

  it('senza estremi di data ricade sul solo simulationId, senza perdere la prova', () => {
    const gameId = 'erid_replay_ghost';
    gameRepository.create({ id: gameId, worldId: WORLD_ID });
    gameRepository.addTurnResult({
      id: 'tr-ghost', gameId, turn: 1, narration: '', countryResponse: '', date: '1951-05-05',
      timelineEvents: [{
        id: 'evt-ghost', date: '1951-05-05', headline: 'g', detail: '', source: 'world',
        simulationId: 'run-ghost', regionIds: [PLAYER_REGION],
      }],
    });
    // Nessuna riga `simulation_runs` e nessuna data richiesta: il periodo non è
    // calcolabile, quindi resta il filtro per run (corretto e prefiltrato).
    const found = gameRepository.getTimelineEventRegionIds(gameId, 'run-ghost', [{ id: 'evt-ghost' }]);
    expect(found['evt-ghost']).toEqual([PLAYER_REGION]);
    // Un run diverso non eredita la prova.
    const otherRun = gameRepository.getTimelineEventRegionIds(gameId, 'run-other', [{ id: 'evt-ghost' }]);
    expect(Object.keys(otherRun)).toEqual([]);
  });
});
