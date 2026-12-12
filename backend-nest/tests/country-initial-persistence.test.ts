import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { HISTORICAL_BASELINE_SYSTEM } from '../src/core/government/HistoricalBaseline';
import { NPC_ESTIMATE_SYSTEM } from '../src/game/NpcInitialEstimateService';
const background = 'Gli accordi di Dayton del novembre 1995 posero fine alla guerra in Bosnia ed Erzegovina iniziata nel 1992. Sarajevo era stata al centro del conflitto; il nuovo ordinamento mantenne la Bosnia ed Erzegovina come Stato articolato nella Federazione di Bosnia ed Erzegovina e nella Republika Srpska. La ricostruzione delle istituzioni e il ritorno degli sfollati rimasero questioni centrali dopo la pace.';
const historyResponse = { content: JSON.stringify({ entries: [{ date: '1995-12-14', text: background, confidence: 'high' }] }) };
/** Risposta della stima NPC: parte dal profilo deterministico del prompt e
 * cambia solo la parte militare (più due formazioni e prontezza distinta). */
const npcReply = (prompt: string) => {
  const { requested } = JSON.parse(prompt) as { requested: Array<{ polityId: string; baselineMilitary: Record<string, unknown> }> };
  return { content: JSON.stringify({ estimates: requested.map(item => {
    const activePersonnel = Number(item.baselineMilitary.activePersonnel) || 0;
    const formations = Number(item.baselineMilitary.formations) || 0;
    const average = formations > 0 ? activePersonnel / formations : 0;
    const nextFormations = formations + 2;
    return { polityId: item.polityId, military: { ...item.baselineMilitary,
      formations: nextFormations, activePersonnel: Math.max(0, Math.round(average * nextFormations)), readinessPct: 77 } };
  }) }) };
};
/** Sezioni del profilo per le polity SINTETICHE del test: non avendo un
 * registro storico, la popolazione deve essere stimata dal modello (qui il
 * totale di mappa, che è l'unica ancora dichiarata). */
const syntheticProfileResponse = (prompt: string) => {
  const parsed = JSON.parse(prompt) as { section: string; fallback: any; anchors?: { mapPopulation?: number } };
  if (parsed.section === 'economy') return { content: JSON.stringify({ economy: { ...parsed.fallback, debtRatioPct: 40 } }) };
  if (parsed.section === 'national-state') return { content: JSON.stringify({
    population: parsed.anchors?.mapPopulation, society: parsed.fallback.society, infrastructure: parsed.fallback.infrastructure }) };
  return { content: JSON.stringify(parsed.fallback) };
};
const file = `/tmp/country-profile-persist-${process.pid}.db`;
process.env.OPEN_PAX_DB_PATH = file;
let db: any, registry: any, profiles: any;
let providerCalls = 0;
const profileResponse = (prompt: string) => {
  const { section, fallback } = JSON.parse(prompt) as { section: string; fallback: Record<string, unknown> };
  if (section === 'economy') return { content: JSON.stringify({ economy: { ...fallback, debtRatioPct: 40 } }) };
  return { content: JSON.stringify(fallback) };
};
const provider = { generate: async (_mechanic: string, system: string, prompt: string) => {
  providerCalls++;
  return system === HISTORICAL_BASELINE_SYSTEM ? historyResponse : profileResponse(prompt);
},
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 }, clearCache() {} };
beforeAll(async () => {
  const database = await import('../src/database'); db = database.default; database.initDatabase();
  const { worldRepository } = await import('../src/repositories/world.repository');
  worldRepository.createWithRegions({ id: 'profile-world', name: '2000', startDate: '2000-01-01' }, [
    { id: 'profile-BIH', name: 'Bosnia', color: '#112233', owner: 'BIH', population: 3_750_000, gdp: 10, militaryPower: 20, objects: [], flag: 'BIH' },
    { id: 'profile-USA', name: 'USA', color: '#445566', owner: 'USA', population: 282_000_000, gdp: 10000, militaryPower: 1000, objects: [], flag: 'USA' },
  ]);
  ({ countryInitialProfiles: profiles } = await import('../src/repositories/country-initial-profile.repository'));
  const m = await import('../src/session-registry'); registry = m.initSessionRegistry(provider as never);
});
afterAll(() => { db?.close(); for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true }); });
/** Mondo sintetico per l'ordinamento del bootstrap NPC: il giocatore confina
 * con BBB, mentre CCC è una controparte ostile registrata nel world. */
const NPC_WORLD = 'npc-estimate-world';
const createNpcWorld = async () => {
  const { worldRepository } = await import('../src/repositories/world.repository');
  if (worldRepository.findById(NPC_WORLD)) return;
  worldRepository.createWithRegions({ id: NPC_WORLD, name: '1995', startDate: '1995-01-01' }, [
    { id: 'npw-home', name: 'Home', color: '#111111', owner: 'AAA', population: 2_000_000, gdp: 20, militaryPower: 20, objects: [], flag: 'AAA', borders: ['npw-north'] },
    { id: 'npw-north', name: 'North', color: '#222222', owner: 'BBB', population: 4_000_000, gdp: 30, militaryPower: 30, objects: [], flag: 'BBB', borders: ['npw-home'] },
    { id: 'npw-east', name: 'East', color: '#333333', owner: 'CCC', population: 3_000_000, gdp: 25, militaryPower: 25, objects: [], flag: 'CCC' },
  ]);
  const { relationshipRepository } = await import('../src/repositories/relationship.repository');
  relationshipRepository.initForWorld(NPC_WORLD, [{ from: 'AAA', to: 'CCC', type: 'hostile' }]);
};
describe('bootstrap canonical persistence', () => {
  it('a pending estimate cannot be reconstructed/read before the final profile is persisted', async () => {
    let release!: (result: { content: string }) => void;
    let started!: () => void;
    const profileStarted = new Promise<void>(resolve => { started = resolve; });
    const pausedProvider = { ...provider, generate: (_mechanic: string, system: string) => system === HISTORICAL_BASELINE_SYSTEM
      ? Promise.resolve(historyResponse) : new Promise<{ content: string }>(resolve => { release = resolve; started(); }) };
    const { initSessionRegistry } = await import('../src/session-registry');
    const pendingRegistry = initSessionRegistry(pausedProvider as never);
    const pending = pendingRegistry.createSession('profile-world', '', 'profile-BIH', '#112233', undefined, true);
    expect(pendingRegistry.getSession(pending.gameId)).toBeNull();
    expect(profiles.get(pending.gameId, 'BIH')).toBeNull();
    await profileStarted;
    release({ content: '{}' });
    await expect(pending.ready).rejects.toThrow(/profilo iniziale/i);
    expect(pendingRegistry.getSession(pending.gameId)).toBeNull();
    expect(profiles.get(pending.gameId, 'BIH')).toBeNull();
    // ASYNC BOOTSTRAP: la riga games resta, così la partita è diagnosticabile
    // e ritentabile; non è però caricabile finché il profilo non è pronto.
    expect(db.prepare('SELECT id FROM games WHERE id=?').get(pending.gameId)).toBeTruthy();
  });
  it('mock-only estimate once; reads/reload never generate; separate games bootstrap independently', async () => {
    const callsBefore = providerCalls;
    const first = registry.createSession('profile-world', 'ignored', 'profile-BIH', '#112233', undefined, true);
    await first.ready;
    // history + 3 sezioni sequenziali (economia, stato, militare).
    expect(providerCalls).toBe(callsBefore + 4);
    const saved = profiles.get(first.gameId, 'BIH');
    expect(saved.economy.nominalGdpUsdBillions).toBe(5.5);
    expect(profiles.get(first.gameId, 'USA').economy.debtRatioPct).toBe(55);
    for (let i = 0; i < 3; i++) first.session.getNationalAccounts();
    const { GameSession } = await import('../src/game-session');
    const rebuilt = new GameSession(first.gameId, 'profile-world', provider as never);
    const game = db.prepare('SELECT * FROM games WHERE id=?').get(first.gameId);
    rebuilt.reconstructFromDB({ currentTurn: game.current_turn, currentDate: game.current_date, players: [first.session.getPlayer()] });
    expect(profiles.get(first.gameId, 'BIH')).toEqual(saved);
    expect(providerCalls).toBe(callsBefore + 4);
    const second = registry.createSession('profile-world', 'ignored', 'profile-BIH', '#112233', undefined, true);
    await second.ready;
    expect(second.gameId).not.toBe(first.gameId);
    expect(providerCalls).toBe(callsBefore + 8);
    expect(profiles.get(second.gameId, 'BIH').economy).toEqual(saved.economy);
  });
  it('new Bosnia persists history before profile completion, reuses it on reads/reload, and makes no NPC calls', async () => {
    const calls: string[] = [];
    const maxTokens: Array<number | undefined> = [];
    let profileInput: { historicalBaseline: string } | undefined;
    const mock = { ...provider, generate: async (_mechanic: string, system: string, prompt: string, options: { singleAttempt?: boolean; maxTokens?: number }) => {
      if (system === HISTORICAL_BASELINE_SYSTEM) { calls.push('history'); return historyResponse; }
      calls.push('profile');
      expect(options.singleAttempt).toBe(true);
      maxTokens.push(options.maxTokens);
      const { section, historicalBaseline, fallback } = JSON.parse(prompt) as { section: string; historicalBaseline: string; fallback: any };
      profileInput = { historicalBaseline };
      const persisted = db.prepare("SELECT historical_background FROM game_polity_historical_baselines WHERE polity_id='BIH' ORDER BY rowid DESC LIMIT 1").get()?.historical_background;
      expect(persisted).toBe(historicalBaseline);
      if (section === 'economy') return { content: JSON.stringify({ economy: { ...fallback, debtRatioPct: 40 } }) };
      if (section === 'military-resources') return { content: JSON.stringify({ military: { ...fallback.military, readinessPct: 64 } }) };
      return { content: JSON.stringify(fallback) };
    } };
    const { initSessionRegistry } = await import('../src/session-registry');
    const localRegistry = initSessionRegistry(mock as never);
    const first = localRegistry.createSession('profile-world', '', 'profile-BIH', '#112233', undefined, true);
    await first.ready;
    expect(calls).toEqual(['history', 'profile', 'profile', 'profile']);
    // Budget iniziale per sezione, già adeguato a un modello reasoning.
    expect(maxTokens).toEqual([3_000, 3_000, 4_500]);
    expect(profileInput?.historicalBaseline).toBe(background);
    expect(profiles.get(first.gameId, 'BIH').military.readinessPct).toBe(64);
    expect(profiles.get(first.gameId, 'USA').provenance.source).not.toBe('llm-estimate');
    expect(await first.session.getHistoricalBaseline()).toBe(background);
    first.session.getNationalAccounts();
    const { GameSession } = await import('../src/game-session');
    const rebuilt = new GameSession(first.gameId, 'profile-world', mock as never);
    rebuilt.reconstructFromDB({ currentTurn: 1, currentDate: '2000-01-01', players: [first.session.getPlayer()] });
    expect(await rebuilt.getHistoricalBaseline()).toBe(background);
    expect(profiles.get(first.gameId, 'BIH').military.readinessPct).toBe(64);
    expect(calls).toEqual(['history', 'profile', 'profile', 'profile']);
  });
  it('bootstrap resources seed the national stock once and survive reload without new calls', async () => {
    const calls: string[] = [];
    const mock = { ...provider, generate: async (_mechanic: string, system: string, prompt: string) => {
      if (system === HISTORICAL_BASELINE_SYSTEM) { calls.push('history'); return historyResponse; }
      calls.push('profile');
      const { section, fallback } = JSON.parse(prompt) as { section: string; fallback: any };
      if (section === 'economy') return { content: JSON.stringify({ economy: { ...fallback, debtRatioPct: 40 } }) };
      if (section === 'military-resources') return { content: JSON.stringify({ military: fallback.military,
        resources: { food: 2, clothing: 1, weapons: 3, fuel: 1.5, research: 42, technologies: ['industria_tessile'] } }) };
      return { content: JSON.stringify(fallback) };
    } };
    const { initSessionRegistry } = await import('../src/session-registry');
    const localRegistry = initSessionRegistry(mock as never);
    const first = localRegistry.createSession('profile-world', '', 'profile-BIH', '#112233', undefined, true);
    await first.ready;
    expect(calls).toEqual(['history', 'profile', 'profile', 'profile']);
    const { resourceRepository } = await import('../src/repositories/resource.repository');
    const stock = resourceRepository.get(first.gameId, 'BIH').stock;
    // C2 — Cibo e vestiario: la stima del Dossier parte sopra una semina sottile
    // e può solo alzarla (un `food: 0` non seminerebbe zero: vedi
    // tests/military-stock-override.test.ts).
    expect(stock.food).toBeCloseTo(2, 3);
    expect(stock.clothing).toBeCloseTo(1, 3);
    // C2 — Armi: la semina strutturale dei reparti è 9,776; il «3» tondo del
    // Dossier (senza unità) non può scavalcare la scorta che l'allarme dei
    // rifornimenti misura davvero. Il valore è fissato, non solo «> 3»: se
    // tornasse a 3 la regressione sarebbe di nuovo silenziosa.
    expect(stock.weapons).toBeCloseTo(9.776, 3);
    // Carburante: 1,5 è la stima del Dossier, sopra la semina (che può solo
    // alzare, mai abbassare).
    expect(stock.fuel).toBeCloseTo(1.5, 3);
    expect(stock.research).toBe(42);
    expect(stock.technologies).toEqual(['industria_tessile']);
    const { GameSession } = await import('../src/game-session');
    const rebuilt = new GameSession(first.gameId, 'profile-world', mock as never);
    rebuilt.reconstructFromDB({ currentTurn: 1, currentDate: '2000-01-01', players: [first.session.getPlayer()] });
    expect(resourceRepository.get(first.gameId, 'BIH').stock).toEqual(stock);
    expect(calls).toEqual(['history', 'profile', 'profile', 'profile']);
  });
  it('an existing persisted baseline is reused without a history generation', async () => {
    const { gameRepository } = await import('../src/repositories/game.repository');
    const gameId = 'profile-cached-history';
    gameRepository.create({ id: gameId, worldId: 'profile-world', currentTurn: 1, maxTurns: 100, status: 'playing' });
    gameRepository.storePolityHistoricalBaseline(gameId, { polityId: 'BIH', countryName: 'Bosnia', startDate: '2000-01-01', historicalBackground: background, version: 2, generatedAt: new Date().toISOString() });
    const calls: string[] = [];
    const mock = { ...provider, generate: async (_mechanic: string, system: string, prompt: string) => {
      calls.push(system === HISTORICAL_BASELINE_SYSTEM ? 'history' : 'profile');
      const input = JSON.parse(prompt);
      expect(input.historicalBaseline).toBe(background);
      return profileResponse(prompt);
    } };
    const { GameSession } = await import('../src/game-session');
    const session = new GameSession(gameId, 'profile-world', mock as never);
    await session.initialize('profile-BIH', 'President', '#112233', undefined, true);
    expect(calls).toEqual(['profile', 'profile', 'profile']);
    expect(await session.getHistoricalBaseline()).toBe(background);
    expect(calls).toEqual(['profile', 'profile', 'profile']);
  });
  it('player profile failure persists no false profile and keeps the game row, not reloadable', async () => {
    const calls: string[] = [];
    const mock = { ...provider, generate: async (_mechanic: string, system: string) => {
      calls.push(system === HISTORICAL_BASELINE_SYSTEM ? 'history' : 'profile');
      throw new Error('mock provider unavailable');
    } };
    const { initSessionRegistry } = await import('../src/session-registry');
    const localRegistry = initSessionRegistry(mock as never);
    const first = localRegistry.createSession('profile-world', '', 'profile-BIH', '#112233', undefined, true);
    await expect(first.ready).rejects.toThrow(/profilo iniziale.*partita non creata/i);
    expect(calls).toEqual(['history', 'profile']);
    expect(profiles.get(first.gameId, 'BIH')).toBeNull();
    expect(localRegistry.getSession(first.gameId)).toBeNull();
    // La partita NON viene più cancellata da un fallimento del profilo LLM.
    expect(db.prepare('SELECT id FROM games WHERE id=?').get(first.gameId)).toBeTruthy();
  });
  it('removing all mapless units is a durable known empty registry, not a new bootstrap', async () => {
    const first = registry.createSession('profile-world', '', 'profile-BIH'); await first.ready;
    first.session.getArsenal();
    const store = (first.session as any).operationalStoreFor();
    expect(store.units().length).toBeGreaterThan(0);
    store.savePersonnel({ ...store.personnel(), activePersonnel: 0 });
    store.saveUnits([]);
    expect(first.session.getNationalAccounts().BIH.forces).toBe(0);
    const { GameSession } = await import('../src/game-session');
    const rebuilt = new GameSession(first.gameId, 'profile-world', provider as never);
    rebuilt.reconstructFromDB({ currentTurn: 1, currentDate: '2000-01-01', players: [first.session.getPlayer()] });
    expect((rebuilt as any).operationalStoreFor().units()).toEqual([]);
    expect(rebuilt.getNationalAccounts().BIH.forces).toBe(0);
    expect(rebuilt.getArsenal().manpower.activePersonnel).toBe(0);
    expect(profiles.get(first.gameId, 'BIH').military.formations).toBe(12);
  });
  it('snapshots include the canonical profile and restore it without a completion call', async () => {
    const first = registry.createSession('profile-world', '', 'profile-BIH'); await first.ready;
    const { saveId } = first.session.save('initial profile');
    const data = JSON.parse(db.prepare('SELECT data FROM saves WHERE id=?').get(saveId).data);
    expect(data.countryInitialProfiles.profiles).toHaveLength(2);
    const original = profiles.get(first.gameId, 'BIH');
    // Import/restore must restore the profile, not silently leave a different anchor.
    db.prepare('DELETE FROM game_country_initial_profiles WHERE game_id=?').run(first.gameId);
    const calls = providerCalls;
    first.session.loadFromSave(data);
    expect(profiles.get(first.gameId, 'BIH')).toEqual(original);
    expect(providerCalls).toBe(calls);
    expect((first.session as any).captureCheckpointData().countryInitialProfiles).toEqual(data.countryInitialProfiles);
  });
  it('applies the NPC estimate after the player profile and before seeding, preserving existing rows', async () => {
    await createNpcWorld();
    const { gameRepository } = await import('../src/repositories/game.repository');
    const { countryInitialProfiles } = await import('../src/repositories/country-initial-profile.repository');
    const { worldRepository } = await import('../src/repositories/world.repository');
    const { buildCountryInitialProfile } = await import('../src/core/simulation/CountryInitialProfile');
    const { resourceRepository } = await import('../src/repositories/resource.repository');
    const { GameSession } = await import('../src/game-session');

    const gameId = 'npc-estimate-order-game';
    gameRepository.create({ id: gameId, worldId: NPC_WORLD, currentTurn: 1, maxTurns: 100, status: 'playing' });
    const regions = worldRepository.getRegions(NPC_WORLD);
    // Riga già presente: `insertOnce` non deve riscriverla, nemmeno se un giorno
    // la polity fosse di nuovo un candidato.
    const preseeded = buildCountryInitialProfile({ polityId: 'CCC', startDate: '1995-01-01', regions });
    countryInitialProfiles.insertOnce(gameId, preseeded);

    const calls: string[] = [];
    const mock = { ...provider, generate: async (_mechanic: string, system: string, prompt: string) => {
      if (system === HISTORICAL_BASELINE_SYSTEM) { calls.push('history'); return historyResponse; }
      if (system === NPC_ESTIMATE_SYSTEM) { calls.push('npc'); return npcReply(prompt); }
      calls.push('profile');
      return syntheticProfileResponse(prompt);
    } };
    const session = new GameSession(gameId, NPC_WORLD, mock as never);
    await session.initialize('npw-home', 'Presidente', '#112233', undefined, true, { profileDeadlineAt: Date.now() + 60_000 });

    // Ordine vero del bootstrap: profilo del giocatore (priorità di budget),
    // poi UNA richiesta aggregata per gli NPC candidati.
    expect(calls).toEqual(['history', 'profile', 'profile', 'profile', 'npc']);
    const estimated = countryInitialProfiles.get(gameId, 'BBB');
    expect(estimated?.provenance.sections?.['military-resources']?.source).toBe('llm-estimate');
    expect(estimated?.military.readinessPct).toBe(77);
    const deterministic = buildCountryInitialProfile({ polityId: 'BBB', startDate: '1995-01-01', regions });
    expect(estimated?.military.formations).toBe(deterministic.military.formations + 2);
    // La difesa/bilancio authored resta quella del profilo di base.
    expect(estimated?.military.defenceBurdenPct).toBe(deterministic.military.defenceBurdenPct);
    expect(countryInitialProfiles.get(gameId, 'CCC')).toEqual(preseeded);

    // Il bootstrap ha già scritto le righe definitive: gli account che la
    // semina legge riflettono il profilo stimato, non quello deterministico.
    const account = session.getNationalAccounts().BBB;
    expect(account.capacityBase?.forces).toBe((estimated?.military.formations ?? 0) - (estimated?.mapBaseline.forces ?? 0));
    expect(account.capacityBase?.forces).toBeGreaterThan(deterministic.military.formations);
    expect(resourceRepository.get(gameId, 'AAA')).toBeTruthy();
  });

  it('an NPC estimate failure never turns a ready game into failed', async () => {
    await createNpcWorld();
    // Cache fredda: il test deve provare il fallimento del provider, non un
    // riuso lasciato dal test precedente nello stesso file.
    db.prepare('DELETE FROM game_npc_initial_estimates').run();
    const calls: string[] = [];
    const mock = { ...provider, generate: async (_mechanic: string, system: string, prompt: string) => {
      if (system === HISTORICAL_BASELINE_SYSTEM) { calls.push('history'); return historyResponse; }
      if (system === NPC_ESTIMATE_SYSTEM) { calls.push('npc'); throw new Error('mock NPC estimate unavailable'); }
      calls.push('profile');
      return syntheticProfileResponse(prompt);
    } };
    const { initSessionRegistry } = await import('../src/session-registry');
    const localRegistry = initSessionRegistry(mock as never);
    const created = localRegistry.createSession(NPC_WORLD, 'Presidente', 'npw-home', '#112233', undefined, true);
    await expect(created.ready).resolves.toBeTruthy();
    expect(calls).toEqual(['history', 'profile', 'profile', 'profile', 'npc']);
    expect(localRegistry.getBootstrapStatus(created.gameId)?.status).toBe('ready');
    const { countryInitialProfiles } = await import('../src/repositories/country-initial-profile.repository');
    const persisted = countryInitialProfiles.get(created.gameId, 'BBB');
    expect(persisted).not.toBeNull();
    expect(persisted?.provenance.sections?.['military-resources']?.source).toBe('fallback-deterministico');
    expect(countryInitialProfiles.get(created.gameId, 'AAA')).not.toBeNull();
  });

  it('a malformed persisted cache row is a miss, not a trusted estimate', async () => {
    await createNpcWorld();
    const { worldRepository } = await import('../src/repositories/world.repository');
    const { buildCountryInitialProfile, militaryEstimateConstraints } = await import('../src/core/simulation/CountryInitialProfile');
    const { npcEstimateKey } = await import('../src/core/simulation/NpcInitialProfiles');
    const { npcInitialEstimates } = await import('../src/repositories/npc-initial-estimate.repository');
    const { estimateNpcProfiles } = await import('../src/game/NpcInitialEstimateService');
    const regions = worldRepository.getRegions(NPC_WORLD);
    const input = { polityId: 'BBB', startDate: '1995-01-01', regions };
    const base = buildCountryInitialProfile(input);
    const basis = {
      polityId: 'BBB', countryName: 'Nord', startDate: '1995-01-01',
      context: 'Scenario sintetico', baseline: base,
      constraints: militaryEstimateConstraints(input, base.population),
    };
    const key = npcEstimateKey(basis);
    // Riga REALE nel DB con JSON illeggibile: `get` la scarta e il servizio
    // chiede al provider, senza promuovere il payload rotto.
    db.prepare(`INSERT INTO game_npc_initial_estimates(cache_key,military_json,updated_at)
      VALUES(?,?,?) ON CONFLICT(cache_key) DO UPDATE SET
      military_json=excluded.military_json, updated_at=excluded.updated_at`)
      .run(key, '{"military":', new Date().toISOString());
    expect(npcInitialEstimates.get(key)).toBeNull();
    let calls = 0;
    const result = await estimateNpcProfiles([{ base, input, basis }], {
      repository: npcInitialEstimates,
      complete: async () => { calls += 1; return JSON.stringify({ estimates: [] }); },
      deadlineAt: Date.now() + 60_000,
    });
    expect(calls).toBe(1);
    expect(result.get('BBB')).toEqual(base);
    db.prepare('DELETE FROM game_npc_initial_estimates WHERE cache_key=?').run(key);
  });

  it('a failed player profile writes no partial NPC rows and persists failed', async () => {
    await createNpcWorld();
    db.prepare('DELETE FROM game_npc_initial_estimates').run();
    // Il profilo del giocatore fallisce: nessuna riga NPC preparata in memoria
    // deve finire nel DB e la partita non può risultare `ready`.
    const mock = { ...provider, generate: async (_mechanic: string, system: string) => {
      if (system === HISTORICAL_BASELINE_SYSTEM) return historyResponse;
      throw new Error('mock player profile unavailable');
    } };
    const { initSessionRegistry } = await import('../src/session-registry');
    const localRegistry = initSessionRegistry(mock as never);
    const created = localRegistry.createSession(NPC_WORLD, 'Presidente', 'npw-home', '#112233', undefined, true);
    await expect(created.ready).rejects.toBeTruthy();
    const { countryInitialProfiles } = await import('../src/repositories/country-initial-profile.repository');
    expect(countryInitialProfiles.hasAny(created.gameId)).toBe(false);
    expect(localRegistry.getBootstrapStatus(created.gameId)?.status).toBe('failed');
  });

  it('strict and non-estimated creations never call the NPC provider', async () => {
    await createNpcWorld();
    const { gameRepository } = await import('../src/repositories/game.repository');
    const { countryInitialProfiles } = await import('../src/repositories/country-initial-profile.repository');
    const { GameSession } = await import('../src/game-session');
    const calls: string[] = [];
    const mock = { ...provider, generate: async () => { calls.push('provider'); throw new Error('must not be called'); } };

    const legacyId = 'npc-no-estimate-game';
    gameRepository.create({ id: legacyId, worldId: NPC_WORLD, currentTurn: 1, maxTurns: 100, status: 'playing' });
    const legacy = new GameSession(legacyId, NPC_WORLD, mock as never);
    await legacy.initialize('npw-home', 'Presidente', '#112233', undefined, false);
    expect(calls).toEqual([]);
    expect(countryInitialProfiles.get(legacyId, 'BBB')).not.toBeNull();

    const strictId = 'npc-strict-game';
    gameRepository.create({ id: strictId, worldId: NPC_WORLD, currentTurn: 1, maxTurns: 100, status: 'playing', economyMode: 'strict' });
    const strict = new GameSession(strictId, NPC_WORLD, mock as never);
    await strict.initialize('npw-home', 'Presidente', '#112233', undefined, true, { profileDeadlineAt: Date.now() + 60_000 });
    expect(calls).toEqual([]);
    expect(countryInitialProfiles.get(strictId, 'AAA')).toBeNull();
  });

  it('historical profile debt and initial treasury survive account/resource reload', async () => {
    const first = registry.createSession('profile-world', '', 'profile-USA'); await first.ready;
    const p = profiles.get(first.gameId, 'USA');
    const stock = db.prepare('SELECT * FROM game_resource_stocks WHERE game_id=? AND polity_id=?').get(first.gameId, 'USA');
    expect(stock).toBeTruthy();
    const { resourceRepository } = await import('../src/repositories/resource.repository');
    const material = resourceRepository.get(first.gameId, 'USA').stock;
    expect(material.money).toBeCloseTo(p.economy.treasuryUsdBillions);
    expect(material.debts.reduce((n: number, d: any) => n + d.principal, 0)).toBeCloseTo(10252 * .55);
    const a = first.session.getNationalAccounts().USA;
    expect(a.debtRatioPct).toBeCloseTo(55);
    expect(profiles.get(first.gameId, 'USA')).toEqual(p);
  });
});
