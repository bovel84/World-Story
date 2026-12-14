/**
 * Smoke §9.3 — wiring delle rotte del playback «un evento alla volta».
 * Verifica il contratto HTTP end-to-end con router Express e stub LLM:
 * /time-skip → awaiting_next, /simulations/:runId/next → run_completed,
 * /intervene in pausa, conflitto 409 simulation_paused su nuovo salto.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { CRISIS_RECOVERY_RATE, CRISIS_WATCH_RATE } from '../src/core/simulation/NationCrisis';
import { daysBetween } from '../src/core/simulation/calendar';
import os from 'os';
import path from 'path';
import fs from 'fs';

const TEST_DB = path.join(os.tmpdir(), `world-story-routes93-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

let db: any;
let gameRepository: any;
let worldRepository: any;
let initSessionRegistry: any;
let getSessionRegistry: any;
let gamesRouter: any;

const WORLD_ID = 'routes93_world';
let diplomaticContacts: any[] = [];

const stubProvider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate(mechanic: string, _system?: string, prompt?: string) {
    // Percorso preferito del bootstrap: stima del giocatore valida.
    if (typeof prompt === 'string' && prompt.includes('"fallback"')) {
      const { section, fallback, anchors } = JSON.parse(prompt);
      if (section === 'economy') return { content: JSON.stringify({ economy: { ...fallback, debtRatioPct: 30 } }) };
      if (section === 'national-state' && fallback.population == null) {
        return { content: JSON.stringify({ ...fallback, population: Math.max(1, Math.round((anchors?.mapPopulation ?? 1) * 0.6)) }) };
      }
      return { content: JSON.stringify(fallback) };
    }
    if (mechanic === 'converter') {
      return { content: JSON.stringify({ type: 'action', text: 'Действие игрока' }) };
    }
    if (mechanic === 'jump') {
      return { content: JSON.stringify({
        events: [
          { headline: 'Evento alpha', description: diplomaticContacts.length ? 'La Polonia interpella la Germania Ovest (ФРГ) per un negoziato.' : 'Prima svolta.', date: '1951-01-20', mapChanges: [] },
          { headline: 'Evento beta', description: diplomaticContacts.length ? 'La Polonia invita la Germania Ovest (ФРГ) a un secondo vertice.' : 'Seconda svolta.', date: '1951-02-10', mapChanges: [] },
        ],
        narration: 'Periodo completo.',
        voided: [], startChat: diplomaticContacts, worldChanges: { regionOwners: {}, regionColors: {} },
      }) };
    }
    return { content: JSON.stringify({ type: 'develop', description: 'x', priority: 5 }) };
  },
  async stream(mechanic: string, system: string, user: string, onToken: any, options?: any) {
    const r = await this.generate(mechanic, system, user, options);
    onToken(r.content.length);
    return r;
  },
  clearCache() {},
};

/** Invoca un handler del router con req/res minimi e cattura la risposta. */
function callRoute(method: string, url: string, body?: any, headers?: Record<string, string>) {
  return new Promise<any>((resolve, reject) => {
    // Il router è montato sotto /games: lavora con percorsi relativi.
    const pathPart = (url.replace(/^\/games/, '') || '/');
    const [, queryPart] = url.split('?');
    const req: any = {
      method, url, params: {}, body: body || {},
      get: (name: string) => headers?.[name.toLowerCase()],
      query: Object.fromEntries(new URLSearchParams(queryPart || '')),
    };
    const res: any = {
      statusCode: 200,
      body: undefined,
      status(code: number) { this.statusCode = code; return this; },
      set(_name: string, _value: string) { return this; },
      json(payload: any) { this.body = payload; resolve({ status: this.statusCode, body: payload }); return this; },
    };
    const stack = (gamesRouter as any).stack.filter((layer: any) =>
      layer.route && layer.route.methods[method.toLowerCase()]
    );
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

/** POST /games non attende più il Dossier: qui si aspetta la fine del bootstrap. */
async function awaitBootstrap(gameId: string): Promise<any> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const res = await callRoute('GET', `/games/${gameId}/bootstrap-status`);
    if (res.status === 200 && res.body.status !== 'initializing') return res.body;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error(`bootstrap non concluso per ${gameId}`);
}

beforeAll(async () => {
  const dbModule = await import('../src/database');
  db = dbModule.default;
  dbModule.initDatabase();
  const repos = await import('../src/repositories');
  worldRepository = repos.worldRepository;
  gameRepository = repos.gameRepository;
  const registryModule = await import('../src/session-registry');
  initSessionRegistry = registryModule.initSessionRegistry;
  getSessionRegistry = registryModule.getSessionRegistry;
  const routes = await import('../src/routes/games.routes');
  gamesRouter = routes.gamesRouter;

  worldRepository.createWithRegions(
    { id: WORLD_ID, name: 'Routes93', description: '', startDate: '1951-01-01', basePrompt: 'Lore', historicalAccuracy: 0.8 },
    [
      { id: `${WORLD_ID}_DEU`, name: 'ФРГ', color: '#FF0000', owner: 'DEU', population: 5000000, gdp: 200, militaryPower: 300, flag: 'DEU' },
      { id: `${WORLD_ID}_POL`, name: 'Польша', color: '#00FF00', owner: 'POL', population: 3000000, gdp: 100, militaryPower: 100, flag: 'POL' },
    ]
  );
  initSessionRegistry(stubProvider);
});

afterAll(() => {
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const f = TEST_DB + suffix;
      if (fs.existsSync(f)) fs.rmSync(f);
    }
  } catch { /* tmp */ }
});

describe('Rotte HTTP del playback scaglionato (§9.3)', () => {
  it('GET partita: annessione senza cambio di controllore sostituisce la bandiera dello scenario', async () => {
    const { gameId, session, ready } = getSessionRegistry().createSession(WORLD_ID, 'Presidente', WORLD_ID + '_DEU');
    await ready;
    const id = WORLD_ID + '_POL';
    const getRegion = async () => (await callRoute('GET', '/games/' + gameId)).body.world.regions.find((p: any) => p.id === id);
    session.applyMapChanges([{ type: 'transfer', territorialEffect: 'occupy', regionId: id, newOwner: 'DEU' }]);
    session.syncRegionsToDB();
    const occupied = await getRegion();
    expect(occupied).toMatchObject({ owner: 'DEU', flag: 'POL', occupation: { sovereignId: 'POL' } });
    // The ruler's label, never the occupied province's name ("Польша").
    expect(occupied.occupation.sovereignName).toBeTruthy();
    expect(occupied.occupation.sovereignName).not.toBe('Польша');
    session.applyMapChanges([{ type: 'annex_polity', previousSovereignId: 'POL', newOwner: 'DEU' }]);
    session.syncRegionsToDB();
    expect(await getRegion()).toMatchObject({ owner: 'DEU', flag: 'DEU', occupation: null });
  });

  it('una polity multi-provincia senza voce nel registro ha un nome leggibile senza riscrivere il mondo', async () => {
    const sample = 'routes93_polity_name';
    worldRepository.createWithRegions({ id: sample, name: 'Mappa storica', startDate: '1936-01-01' }, [
      { id: `${sample}_a`, name: 'Nicosia', owner: 'CYP', flag: 'CYP', population: 500_000, gdp: 4, militaryPower: 1 },
      { id: `${sample}_b`, name: 'Limassol', owner: 'CYP', flag: 'CYP', population: 400_000, gdp: 4, militaryPower: 1 },
    ]);
    const { gameId, ready } = getSessionRegistry().createSession(sample, 'Presidente', `${sample}_a`);
    await ready;
    const game = await callRoute('GET', `/games/${gameId}`);
    expect(game.status).toBe(200);
    expect(game.body.world.polityNames).toBeUndefined();
    expect(game.body.world.regions.map(({ name, owner, polityName }: any) => ({ name, owner, polityName }))).toEqual([
      { name: 'Nicosia', owner: 'CYP', polityName: 'Cipro' },
      { name: 'Limassol', owner: 'CYP', polityName: 'Cipro' },
    ]);
  });

  it('chiude il salto al contatto e impedisce di proseguire nel futuro senza un nuovo salto', async () => {
    diplomaticContacts = [
      { participants: ['POL'], eventHeadline: 'Evento alpha', topic: 'Chiediamo garanzie sulla frontiera.', kind: 'negotiation' },
      { participants: ['POL'], eventHeadline: 'Evento beta', topic: 'Proponiamo il secondo vertice.', kind: 'summit' },
      { participants: ['POL'], eventHeadline: 'Evento assente', topic: 'Questa nota non deve esistere.', kind: 'ultimatum' },
    ];
    try {
      const { gameId, session } = getSessionRegistry().createSession(WORLD_ID, 'ФРГ', `${WORLD_ID}_DEU`, '#FF0000');
      const broadcasts: any[] = [];
      session.setSSEBroadcaster((type: string, data: any) => broadcasts.push({ type, data }));
      const skip = await callRoute('POST', `/games/${gameId}/time-skip`, { jump_days: 90 });
      expect(skip.body).toMatchObject({ type: 'intervened', newDate: '1951-01-20' });
      expect(session.getPausedRunInfo()).toBeNull();
      const chats = session.getChats();
      expect(chats).toHaveLength(1);
      expect(session.getChatMessages(chats[0].id).map((m: any) => m.content))
        .toEqual(['Chiediamo garanzie sulla frontiera.']);
      expect(session.getChatMessages(chats[0].id)[0].gameDate).toBe('1951-01-20');
      expect(broadcasts.filter(e => e.type === 'chat_message')).toHaveLength(1);
      const refused = await callRoute('POST', `/games/${gameId}/simulations/${skip.body.simulationId}/next`);
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('simulation_not_paused');
      expect(session.getCurrentDate()).toBe('1951-01-20');
      expect(session.getChats(true)).toHaveLength(1);
      expect(broadcasts.filter(e => e.type === 'turn_complete')).toEqual([
        expect.objectContaining({ data: expect.objectContaining({ intervened: true, newDate: '1951-01-20' }) }),
      ]);
      const messages = session.getChats(true).flatMap((c: any) => session.getChatMessages(c.id));
      expect(messages.filter((m: any) => m.content === 'Chiediamo garanzie sulla frontiera.')).toHaveLength(1);
      expect(messages.some((m: any) => m.content.includes('non deve esistere'))).toBe(false);
      expect(broadcasts.filter(e => e.type === 'chat_message')).toHaveLength(1);
    } finally { diplomaticContacts = []; }
  });

  it('time-skip → awaiting_next → next → run_completed; 409 su nuovo salto in pausa', async () => {
    const created = await callRoute('POST', '/games', { world_id: WORLD_ID, player_name: 'Player', player_region_id: `${WORLD_ID}_DEU` });
    const gameId = created.body.game_id || created.body.game?.id || created.body.id;
    await awaitBootstrap(gameId);

    // Registra un ordine: nessun tempo passa (G04).
    const queued = await callRoute('POST', `/games/${gameId}/actions/queue`, { text: 'Direttiva di prova' });
    expect(queued.status).toBe(200);

    // Salto fisso di 90 giorni con due eventi: si ferma al primo checkpoint.
    const skip = await callRoute('POST', `/games/${gameId}/time-skip`, { jump_days: 90 });
    expect(skip.body.type).toBe('awaiting_next');
    expect(skip.body.event.headline).toBe('Evento alpha');
    expect(skip.body.remaining).toBe(1);
    expect(skip.body.destination).toBe('1951-04-01');
    const runId = skip.body.simulationId;

    // Il run è in pausa: un nuovo salto è un conflitto esplicito (§9.2).
    const conflict = await callRoute('POST', `/games/${gameId}/time-skip`, { jump_days: 30 });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('simulation_paused');

    // «Continua»: secondo evento, sempre in pausa (destinazione non raggiunta).
    const second = await callRoute('POST', `/games/${gameId}/simulations/${runId}/next`);
    expect(second.body.type).toBe('awaiting_next');
    expect(second.body.event.headline).toBe('Evento beta');
    expect(second.body.remaining).toBe(0);

    // Ultimo «Continua»: avanzamento a destinazione e chiusura.
    const done = await callRoute('POST', `/games/${gameId}/simulations/${runId}/next`);
    expect(done.body.type).toBe('run_completed');
    expect(done.body.newDate).toBe('1951-04-01');
    expect(done.body.actions).toHaveLength(1);
    expect(done.body.actions[0].result.events).toContain('Evento alpha');

    // Il run chiuso non accetta più «Continua».
    const stale = await callRoute('POST', `/games/${gameId}/simulations/${runId}/next`);
    expect(stale.status).toBe(409);

    // GET /games/:id espone lo stato del playback (null a run chiuso).
    const game = await callRoute('GET', `/games/${gameId}`);
    expect(game.body.pausedSimulation).toBeNull();
  });

  /**
   * PLAYBACK-CRISIS-LEG — scenario controllato della segnalazione:
   *   periodStart 1951-01-01 · crisi iniziale 55 giorni
   *   evento 1 1951-01-20 · evento 2 1951-02-10 · destinazione 1951-04-01
   * La regola attesa è quella del motore (`CRISIS_WATCH_RATE` / recupero /
   * criticità piena), calcolata sul livello osservato a ogni passo.
   */
  const CRISIS_LEG_DAYS = { first: 19, second: 21, final: 50 };

  function seedCrisis57(gameId: string, repos: any, insolvency = 55) {
    repos.gameRepository.saveCrisisState({
      gameId,
      criticalDays: { revolt: 0, insolvency, invasion: 0 },
      episodes: { revolt: 0, insolvency: 1, invasion: 0 },
      overall: 'critical',
      ending: null,
      updatedTurn: 1,
      updatedDate: '1951-01-01',
    });
  }

  function crisisStepper(session: any) {
    const levelOf = () => session.getCrisis().state.risks
      .find((risk: any) => risk.dimension === 'insolvency').level as 'critical' | 'watch' | 'calm';
    return (days: number, span: number, level = levelOf()) => level === 'critical'
      ? days + span
      : level === 'watch'
        ? days + Math.round(span * CRISIS_WATCH_RATE)
        : Math.max(0, days - Math.round(span * CRISIS_RECOVERY_RATE));
  }

  it('playback scaglionato: il tratto finale porta la crisi alla destinazione', async () => {
    const created = await callRoute('POST', '/games', { world_id: WORLD_ID, player_name: 'Player', player_region_id: `${WORLD_ID}_DEU` });
    const gameId = created.body.game_id || created.body.game?.id || created.body.id;
    await awaitBootstrap(gameId);
    const repos = await import('../src/repositories');
    seedCrisis57(gameId, repos);
    const session = getSessionRegistry().getSession(gameId);
    const step = crisisStepper(session);

    await callRoute('POST', `/games/${gameId}/actions/queue`, { text: 'Direttiva di prova' });
    const skip = await callRoute('POST', `/games/${gameId}/time-skip`, { jump_days: 90 });
    expect(skip.body.type).toBe('awaiting_next');
    // Primo evento al 1951-01-20: 19 giorni simulati e già contabilizzati nel
    // checkpoint mostrato al giocatore (il pericolo si vede prima del collasso).
    const afterFirst = repos.gameRepository.getCrisisState(gameId)!;
    const expectedFirst = step(55, CRISIS_LEG_DAYS.first);
    expect(afterFirst.updatedDate).toBe('1951-01-20');
    expect(afterFirst.criticalDays.insolvency).toBe(expectedFirst);

    const second = await callRoute('POST', `/games/${gameId}/simulations/${skip.body.simulationId}/next`);
    expect(second.body.type).toBe('awaiting_next');
    // Secondo passo (1951-01-20 → 1951-02-10): altri 21 giorni, stessa regola.
    const afterSecond = repos.gameRepository.getCrisisState(gameId)!;
    const expectedSecond = step(expectedFirst, CRISIS_LEG_DAYS.second);
    expect(afterSecond.updatedDate).toBe('1951-02-10');
    expect(afterSecond.criticalDays.insolvency).toBe(expectedSecond);

    // Completion: il tratto 1951-02-10 → 1951-04-01 non è tempo morto.
    const done = await callRoute('POST', `/games/${gameId}/simulations/${skip.body.simulationId}/next`);
    expect(done.body.type).toBe('run_completed');
    expect(done.body.newDate).toBe('1951-04-01');
    const afterCompletion = repos.gameRepository.getCrisisState(gameId)!;
    expect(afterCompletion.updatedDate).toBe('1951-04-01');
    expect(afterCompletion.criticalDays.insolvency).toBe(step(expectedSecond, CRISIS_LEG_DAYS.final));
    // Crisi ed economia sono alla stessa data: stesso orologio simulato.
    expect(session.getCurrentDate()).toBe('1951-04-01');
    expect(daysBetween('1951-02-10', '1951-04-01')).toBe(CRISIS_LEG_DAYS.final);
    expect(daysBetween('1951-01-01', '1951-01-20')).toBe(CRISIS_LEG_DAYS.first);
    expect(daysBetween('1951-01-20', '1951-02-10')).toBe(CRISIS_LEG_DAYS.second);
  });

  it('playback scaglionato: «Intervieni» non simula il tempo fino alla destinazione', async () => {
    const created = await callRoute('POST', '/games', { world_id: WORLD_ID, player_name: 'Player', player_region_id: `${WORLD_ID}_DEU` });
    const gameId = created.body.game_id || created.body.game?.id || created.body.id;
    await awaitBootstrap(gameId);
    const repos = await import('../src/repositories');
    seedCrisis57(gameId, repos);
    const session = getSessionRegistry().getSession(gameId);
    const step = crisisStepper(session);

    await callRoute('POST', `/games/${gameId}/actions/queue`, { text: 'Direttiva di prova' });
    const skip = await callRoute('POST', `/games/${gameId}/time-skip`, { jump_days: 90 });
    expect(skip.body.type).toBe('awaiting_next');
    const expectedFirst = step(55, CRISIS_LEG_DAYS.first);
    const second = await callRoute('POST', `/games/${gameId}/simulations/${skip.body.simulationId}/next`);
    expect(second.body.type).toBe('awaiting_next');
    const expectedSecond = step(expectedFirst, CRISIS_LEG_DAYS.second);

    const outcome = await callRoute('POST', `/games/${gameId}/intervene`, {
      simulationId: skip.body.simulationId, eventId: second.body.event.id, revision: second.body.revision,
    });
    expect(outcome.body.type).toBe('intervened');
    expect(outcome.body.newDate).toBe('1951-02-10');
    const after = repos.gameRepository.getCrisisState(gameId)!;
    expect(after.updatedDate).toBe('1951-02-10');
    expect(after.criticalDays.insolvency).toBe(expectedSecond);
    expect(after.updatedDate).not.toBe('1951-04-01');
    expect(session.getCurrentDate()).toBe('1951-02-10');
  });

  it('intervene in pausa chiude il run al checkpoint mostrato', async () => {
    const created = await callRoute('POST', '/games', { world_id: WORLD_ID, player_name: 'Player', player_region_id: `${WORLD_ID}_DEU` });
    const gameId = created.body.game_id || created.body.game?.id || created.body.id;
    await awaitBootstrap(gameId);
    await callRoute('POST', `/games/${gameId}/actions/queue`, { text: 'Direttiva da interrompere' });

    const skip = await callRoute('POST', `/games/${gameId}/time-skip`, { jump_days: 90 });
    expect(skip.body.type).toBe('awaiting_next');
    expect(skip.body.checkpointId).toEqual(expect.any(String));
    expect(skip.body.revision).toEqual(expect.any(Number));
    const runId = skip.body.simulationId;

    // G22: un controllo riferito a una pagina superata non può chiudere il
    // run. Intervene è ancorato a simulationId + eventId + revisione.
    const stale = await callRoute('POST', `/games/${gameId}/intervene`, {
      simulationId: runId, eventId: 'evento-non-corrente', revision: skip.body.revision,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('stale_checkpoint');
    const unanchored = await callRoute('POST', `/games/${gameId}/intervene`, { simulationId: runId });
    expect(unanchored.status).toBe(409);
    expect(unanchored.body.code).toBe('checkpoint_anchor_required');

    const outcome = await callRoute('POST', `/games/${gameId}/intervene`, {
      simulationId: runId, eventId: skip.body.event.id, revision: skip.body.revision,
    });
    expect(outcome.status).toBe(200);
    expect(outcome.body.intervened).toBe(true);
    expect(outcome.body.type).toBe('intervened');
    expect(outcome.body.newDate).toBe('1951-01-20');
    expect(outcome.body.actions[0].result.events).toContain('Evento alpha');
    expect(outcome.body.actions[0].result.events).not.toContain('Evento beta');

    // Dopo Intervene il tempo riprende a essere comandabile dal giocatore.
    const game = await callRoute('GET', `/games/${gameId}`);
    expect(game.body.pausedSimulation).toBeNull();
  });
});
/**
 * BOOTSTRAP-ASYNC — POST /games non attende più il Dossier nazionale: la
 * partita nasce subito, il client fa polling su /bootstrap-status, e un
 * fallimento del profilo NON cancella la partita.
 */
describe('BOOTSTRAP-ASYNC — creazione partita non bloccante', () => {
  it('A/B: LLM indisponibile → 200 initializing, poi ready con provenienza deterministica', async () => {
    const failing = { ...stubProvider, async generate() { throw new Error('llm offline'); } };
    initSessionRegistry(failing);
    const created = await callRoute('POST', '/games', { world_id: WORLD_ID, player_name: 'Player', player_region_id: `${WORLD_ID}_DEU` });
    expect(created.status).toBe(200);
    expect(created.body.game_id).toBeTruthy();
    expect(created.body.bootstrap_status).toBe('initializing');

    expect((await awaitBootstrap(created.body.game_id)).status).toBe('ready');
    expect((await callRoute('GET', `/games/${created.body.game_id}`)).status).toBe(200);
    const national = await callRoute('GET', `/games/${created.body.game_id}/national-state`);
    expect(national.status).toBe(200);
    expect(national.body.initialProfile.provenance.sections['national-state'].source).toBe('fallback-deterministico');
    initSessionRegistry(stubProvider);
  });

  it('C: bootstrap riuscito → initializing poi ready, e GET /games/:id torna a rispondere', async () => {
    initSessionRegistry(stubProvider);
    const created = await callRoute('POST', '/games', { world_id: WORLD_ID, player_name: 'Player', player_region_id: `${WORLD_ID}_POL` });
    expect(created.body.bootstrap_status).toBe('initializing');
    const ready = await awaitBootstrap(created.body.game_id);
    expect(ready.status).toBe('ready');
    const game = await callRoute('GET', `/games/${created.body.game_id}`);
    expect(game.status).toBe(200);
  });

  it('D: GET /games/:id durante initializing → 425 con bootstrap_status', async () => {
    // Provider lento: il bootstrap resta `initializing` nella finestra osservata.
    const slow = {
      ...stubProvider,
      async generate(mechanic: string, system?: string, prompt?: string) {
        if (typeof prompt === 'string' && prompt.includes('"fallback"')) await new Promise(resolve => setTimeout(resolve, 60));
        return stubProvider.generate(mechanic, system, prompt);
      },
    };
    initSessionRegistry(slow);
    const created = await callRoute('POST', '/games', { world_id: WORLD_ID, player_name: 'Player', player_region_id: `${WORLD_ID}_POL` });
    const gate = await callRoute('GET', `/games/${created.body.game_id}`);
    expect(gate.status).toBe(425);
    expect(gate.body.bootstrap_status).toBe('initializing');
    await awaitBootstrap(created.body.game_id);
    initSessionRegistry(stubProvider);
  });

  it('E: mondo/regione inesistenti falliscono subito, senza creare partite', async () => {
    initSessionRegistry(stubProvider);
    const badWorld = await callRoute('POST', '/games', { world_id: 'no_such_world', player_name: 'P', player_region_id: 'x' });
    expect(badWorld.status).toBe(404);
    expect(badWorld.body.game_id).toBeUndefined();
    const badRegion = await callRoute('POST', '/games', { world_id: WORLD_ID, player_name: 'P', player_region_id: 'no_such_region' });
    expect(badRegion.status).toBe(404);
    expect(badRegion.body.game_id).toBeUndefined();
  });

  it('F: anche senza un ripiego valido il fallimento resta sanitizzato dopo il riavvio', async () => {
    const invalidWorld = `${WORLD_ID}_invalid`;
    const invalidRegion = `${invalidWorld}_AAA`;
    worldRepository.createWithRegions({ id: invalidWorld, name: 'Mondo incoerente', startDate: '1951-01-01' }, [
      { id: invalidRegion, name: 'Regione incoerente', owner: 'AAA', population: 1_000_000, gdp: 5, militaryPower: -1, objects: [] },
    ]);
    initSessionRegistry({ ...stubProvider, async generate() { throw new Error('llm offline'); } });
    const created = await callRoute('POST', '/games', { world_id: invalidWorld, player_name: 'Player', player_region_id: invalidRegion });
    expect(created.status).toBe(200);
    const failed = await awaitBootstrap(created.body.game_id);
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/profilo deterministico del motore non è valido/i);
    expect(failed.error).not.toMatch(/partita non creata|llm offline|node_modules|\/Users\//);
    expect(gameRepository.findById(created.body.game_id)).toBeTruthy();

    // Riavvio del server: registro nuovo, stati del bootstrap solo in memoria persi.
    initSessionRegistry(stubProvider);
    const persisted = await callRoute('GET', `/games/${created.body.game_id}/bootstrap-status`);
    expect(persisted.body.status).toBe('failed');
    expect(persisted.body.error).toBe(failed.error);
    // Mai una partita giocabile con i default dopo il riavvio.
    const gate = await callRoute('GET', `/games/${created.body.game_id}`);
    expect(gate.status).toBe(409);
    expect(gate.body.bootstrap_status).toBe('failed');

    // Il client può riprovare: la stessa creazione dalla UI funziona e il nuovo
    // bootstrap completa regolarmente.
    const retried = await callRoute('POST', '/games', { world_id: WORLD_ID, player_name: 'Player', player_region_id: `${WORLD_ID}_POL` });
    expect(retried.status).toBe(200);
    expect(retried.body.game_id).not.toBe(created.body.game_id);
    const ready = await awaitBootstrap(retried.body.game_id);
    expect(ready.status).toBe('ready');
  });

  it('G: un initializing persistito senza job in memoria è un fallimento interrotto, non ready', async () => {
    gameRepository.create({ id: 'bs-interrupted', worldId: WORLD_ID, currentTurn: 1, maxTurns: 100, status: 'playing' });
    gameRepository.setBootstrapState('bs-interrupted', 'initializing');
    initSessionRegistry(stubProvider);
    const status = await callRoute('GET', '/games/bs-interrupted/bootstrap-status');
    expect(status.body.status).toBe('failed');
    expect(status.body.error).toMatch(/riavvio/i);
    expect((await callRoute('GET', '/games/bs-interrupted')).status).toBe(409);
  });

  it('H: una riga legacy senza stato di bootstrap continua a valere ready', async () => {
    gameRepository.create({ id: 'bs-legacy', worldId: WORLD_ID, currentTurn: 3, maxTurns: 100, status: 'playing' });
    initSessionRegistry(stubProvider);
    const status = await callRoute('GET', '/games/bs-legacy/bootstrap-status');
    expect(status.body.status).toBe('ready');
  });
});
/**
 * PLAYBACK-INTERMEDIATE-OVER — l'esito terminale del playback deve arrivare al
 * client così com'è. Prima della correzione un salto chiuso dentro il playback
 * cadeva nel ramo `world_advanced` (narrazione e data `undefined`) perché
 * `respondTimeSkipResult` conosceva solo l'array, `paused` e il turno normale.
 */
describe('PLAYBACK-INTERMEDIATE-OVER — mappatura HTTP dell’esito del playback', () => {
  it('un salto chiuso dal collasso risponde con l’esito del playback, non con world_advanced', async () => {
    const { respondTimeSkipResult } = await import('../src/routes/games/helpers');
    const responses: any[] = [];
    const res: any = { json: (body: any) => { responses.push(body); return res; } };
    const session: any = { id: 'game_x' };

    const closeResult = {
      paused: false,
      type: 'game_over',
      simulationId: 'run_1',
      newDate: '1951-01-20',
      newTurn: 2,
      result: { turn: 1, narration: 'La nazione è caduta', events: [], periodStart: '1951-01-01', periodEnd: '1951-01-20' },
    };
    respondTimeSkipResult(res, session, closeResult, '1951-01-01', 90);
    expect(responses).toHaveLength(1);
    // Verbatim: stessa forma di `POST /simulations/:runId/next`, mai persa.
    expect(responses[0]).toBe(closeResult);
    expect(responses[0].type).toBe('game_over');
    expect(responses[0].newDate).toBe('1951-01-20');

    // Anche le altre chiusure del playback conservano il proprio esito.
    for (const type of ['paused_budget', 'intervened']) {
      respondTimeSkipResult(res, session, { ...closeResult, type }, '1951-01-01', 90);
      expect(responses.at(-1).type).toBe(type);
    }

    // I contratti storici (array di ordini, run in pausa, turno normale) sono
    // coperti dai test sopra: qui conta che la chiusura del playback non venga
    // mai degradata a `world_advanced`.
    expect(responses.some((body: any) => body.type === 'world_advanced')).toBe(false);
  });
});

describe('Dossier Nazionale — provenienza del profilo iniziale (C9)', () => {
  it('GET /games/:id/national-state espone initialProfileProvenance, calcolata dallo stesso profilo', async () => {
    const created = await callRoute('POST', '/games', { world_id: WORLD_ID, player_name: 'Player', player_region_id: `${WORLD_ID}_DEU` });
    const gameId = created.body.game_id || created.body.game?.id || created.body.id;
    await awaitBootstrap(gameId);
    const res = await callRoute('GET', `/games/${gameId}/national-state`);
    expect(res.status).toBe(200);
    // La chiave esiste sempre nel payload del Dossier (null quando è tutto
    // stimato): il client può distinguere «nessuna sezione deterministica».
    expect(Object.prototype.hasOwnProperty.call(res.body, 'initialProfileProvenance')).toBe(true);
    const session = getSessionRegistry().getSessionOrThrow(gameId);
    const { describeCountryProfileProvenance } = await import('../src/core/simulation/CountryInitialProfile');
    expect(res.body.initialProfileProvenance)
      .toBe(describeCountryProfileProvenance(session.getCountryInitialProfile()));
  });
});
