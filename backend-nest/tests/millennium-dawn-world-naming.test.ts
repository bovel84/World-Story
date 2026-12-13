/**
 * B2 — Nomi canonici del mondo e legame con la provenienza
 * ========================================================
 * Il registro di scenario (`map-identity.json`) vale **solo** per un mondo che
 * è nato con la proiezione storica, e la prova non è il nome: è la
 * testimonianza d'apertura scritta in `world_regions.metadata` (preset, data,
 * versione). Questi test usano un database SQLite temporaneo reale e il preset
 * `millennium_dawn` reale:
 *
 *  1. con provenienza completa i nomi canonici valgono in sessione
 *     (`getRelationshipNames`, alias del resolver, `ensureChat`) e nel DTO
 *     (`world.polityNames`, `regions[].polityName`), anche per una polity di
 *     una sola provincia;
 *  2. un salvataggio vecchio con lo stesso `template_id` e la stessa data ma
 *     senza testimonianza resta **identico**: nessun rename retroattivo,
 *     nessun owner mutato, nessun alias inventato;
 *  3. autorità dinamiche e codici sconosciuti conservano i nomi reali; i codici
 *     ritirati (MNE) non vengono etichettati come lo Stato che li assorbe;
 *  4. la creazione diretta di una partita rifiuta un territorio non giocabile
 *     (Timor Est/UNTAET) su un mondo proiettato, prima di ogni job;
 *  5. un salvataggio/ripristino non cambia i nomi: la provenienza appartiene al
 *     mondo, non allo stato serializzato della partita.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const TEST_DB = path.join(os.tmpdir(), `world-story-b2-naming-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

// La generazione fresca usa il router reale con un modello stub: nessuna rete.
// Serve a provare che la testimonianza d'apertura venga davvero SCRITTA dalla
// generazione e non soltanto letta su un fixture costruito a mano.
const llm = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../src/llm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/llm')>();
  const stub = {
    generate: (_mechanic: string, _system: string, user: string) => {
      llm.calls += 1;
      const codes = [...user.matchAll(/^([A-Z]{3}):/gm)].map(match => match[1]);
      const countries: Record<string, unknown> = {};
      for (const code of codes) {
        countries[code] = {
          population: 20_000_000, gdp: 40, military: 40,
          ideology: 'repubblica', allies: [], enemies: [], status: 'regional',
        };
      }
      return Promise.resolve({ content: JSON.stringify({ countries }) });
    },
    clearCache: () => undefined,
  };
  return { ...actual, getLLMRouter: () => stub };
});

const PRESET = 'millennium_dawn';
const AS_OF = '2000-01-01';
const WITNESS = { preset_id: PRESET, as_of: AS_OF, schema_version: 1 };
const WITNESS_METADATA = { opening_identity: WITNESS };

const WORLD = 'b2-witnessed-world';
const LEGACY = 'b2-legacy-world';

const RFY = 'Repubblica Federale di Jugoslavia';
const ANTILLES = 'Antille Olandesi';
const SWAZILAND = 'Swaziland';
const TIMOR = 'Timor Est (Amministrazione transitoria delle Nazioni Unite)';
const DYNAMIC = 'Lega Balcanica';

const witnessedRegions = [
  // Nazione con più province: nessuna di esse è il nome nazionale.
  { id: `${WORLD}_SRB1`, name: 'Serbia', owner: 'SRB', flag: 'SRB', metadata: WITNESS_METADATA },
  { id: `${WORLD}_MNE1`, name: 'Montenegro', owner: 'SRB', flag: 'MNE', metadata: WITNESS_METADATA },
  // Nazione di UNA sola provincia: il nome della regione è la provincia.
  { id: `${WORLD}_CUW1`, name: 'Curaçao', owner: 'ANT', flag: 'CUW', metadata: WITNESS_METADATA },
  // Nome moderno del registro diversi dal nome del 2000.
  { id: `${WORLD}_SWZ1`, name: 'Eswatini', owner: 'SWZ', flag: 'SWZ', metadata: WITNESS_METADATA },
  // Territorio presente ma non giocabile alla data.
  { id: `${WORLD}_TLS1`, name: 'Timor Est', owner: 'TLS', flag: 'TLS', metadata: WITNESS_METADATA },
  // Autorità dinamica reale: nessun registro la descrive.
  { id: `${WORLD}_BLK1`, name: DYNAMIC, owner: 'BLK', flag: 'BLK', metadata: WITNESS_METADATA },
];

// Mondo generato PRIMA della proiezione: stesso preset e stessa data, ma
// nessuna testimonianza d'apertura e con MNE come owner realmente distinto.
const legacyRegions = [
  { id: `${LEGACY}_SRB`, name: 'Serbia', owner: 'SRB', flag: 'SRB' },
  { id: `${LEGACY}_MNE`, name: 'Repubblica del Montenegro', owner: 'MNE', flag: 'MNE' },
];

const stubProvider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate() { return { content: '{}' }; },
  async stream(_mechanic: string, _system: string, _user: string, onToken: (chars: number) => void) {
    onToken(1);
    return { content: '{}' };
  },
  clearCache() {},
};

let db: any;
let registry: any;
let gamesRouter: any;
let worldRepository: any;
let relationshipRepository: any;
let witnessedGameId: string;
let legacyGameId: string;

beforeAll(async () => {
  const dbModule = await import('../src/database');
  db = dbModule.default;
  dbModule.initDatabase();
  const repos = await import('../src/repositories');
  worldRepository = repos.worldRepository;
  relationshipRepository = repos.relationshipRepository;

  worldRepository.createWithRegions(
    { id: WORLD, name: 'Mondo proiettato 2000', startDate: AS_OF, basePrompt: 'Test', templateId: PRESET },
    witnessedRegions,
  );
  relationshipRepository.initForWorld(WORLD, [
    { from: 'SRB', to: 'ANT', type: 'ally' },
    { from: 'SRB', to: 'SWZ', type: 'hostile' },
    { from: 'SRB', to: 'TLS', type: 'ally' },
    { from: 'BLK', to: 'SRB', type: 'ally' },
  ]);

  worldRepository.createWithRegions(
    { id: LEGACY, name: 'Mondo legacy dello stesso preset', startDate: AS_OF, basePrompt: 'Test', templateId: PRESET },
    legacyRegions,
  );
  relationshipRepository.initForWorld(LEGACY, [
    { from: 'SRB', to: 'MNE', type: 'hostile' },
  ]);

  const registryModule = await import('../src/session-registry');
  registryModule.initSessionRegistry(stubProvider);
  registry = registryModule.getSessionRegistry();
  gamesRouter = (await import('../src/routes/games.routes')).gamesRouter;

  // Giocatore = autorità dinamica, così i nomi canonici SRB/ANT sono verificati
  // dal percorso di risoluzione (non perché coincidono con il giocatore).
  witnessedGameId = registry.createSession(WORLD, 'Presidente', `${WORLD}_BLK1`, '#123456').gameId;
  legacyGameId = registry.createSession(LEGACY, 'Presidente', `${LEGACY}_SRB`, '#654321').gameId;
});

afterAll(() => {
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TEST_DB + suffix, { force: true });
  } catch { /* best effort */ }
});

function captureResponse() {
  let response: { status: number; body: any } | undefined;
  const res = {
    statusCode: 200,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: unknown) { response = { status: this.statusCode, body: payload }; return this; },
  };
  return {
    res,
    read() { if (!response) throw new Error('La route non ha risposto'); return response; },
  };
}

const getStateDto = (gameId: string) => {
  const layer = gamesRouter.stack.find((item: any) =>
    item.route?.path === '/:id' && item.route.methods.get && item.route.stack?.length === 1);
  if (!layer) throw new Error('GET /games/:id non trovata');
  const recorder = captureResponse();
  layer.route.stack[0].handle({ method: 'GET', params: { id: gameId }, headers: {} }, recorder.res);
  return recorder.read();
};

const postCreateGame = async (body: Record<string, unknown>) => {
  const layer = gamesRouter.stack.find((item: any) =>
    item.route?.path === '/' && item.route.methods.post);
  if (!layer) throw new Error('POST /games non trovata');
  const recorder = captureResponse();
  await layer.route.stack[0].handle({ method: 'POST', params: {}, body, headers: {} }, recorder.res);
  return recorder.read();
};

function regionsIn(dto: ReturnType<typeof getStateDto>) {
  const rows = dto.body.world.regions as Array<{ id: string; owner: string; polityName?: string }>;
  return new Map(rows.map(region => [region.id, region]));
}

describe('B2 — provenienza esplicita, nessun indovinello dal nome', () => {
  it('applica il registro solo con preset, data e versione concordi', async () => {
    const { resolveWorldNaming } = await import('../src/scenario/world-naming');
    const correct = resolveWorldNaming({ templateId: PRESET, startDate: AS_OF, witness: WITNESS });
    expect(correct?.canonicalName('SRB')).toBe(RFY);
    // Codice ritirato: nessun nome canonico, nessuna confusione con RFY.
    expect(correct?.canonicalName('MNE')).toBeNull();
    expect(correct?.isRetired('MNE')).toBe(true);
    // Codice sconosciuto/dinamico: nessun nome inventato.
    expect(correct?.canonicalName('BLK')).toBeNull();
    expect(correct?.canonicalName('ZZZ')).toBeNull();

    // Una prova mancante o incoerente non apre il registro.
    expect(resolveWorldNaming({ templateId: PRESET, startDate: AS_OF, witness: null })).toBeNull();
    expect(resolveWorldNaming({ templateId: PRESET, startDate: '2001-01-01', witness: WITNESS })).toBeNull();
    expect(resolveWorldNaming({ templateId: 'altro_preset', startDate: AS_OF, witness: WITNESS })).toBeNull();
    expect(resolveWorldNaming({ templateId: PRESET, startDate: AS_OF, witness: { ...WITNESS, schema_version: 99 } })).toBeNull();
    expect(resolveWorldNaming({ templateId: PRESET, startDate: AS_OF, witness: { ...WITNESS, as_of: '1999-01-01' } })).toBeNull();
  });

  it('la creazione diretta rifiuta TLS non giocabile, prima di creare la partita', async () => {
    const { NotPlayablePolityError } = await import('../src/scenario/world-naming');
    expect(() => registry.createSession(WORLD, 'Presidente', `${WORLD}_TLS1`, '#000000'))
      .toThrow(NotPlayablePolityError);

    const response = await postCreateGame({
      worldId: WORLD,
      playerName: 'Presidente',
      playerRegionId: `${WORLD}_TLS1`,
    });
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ code: 'not_playable', as_of: AS_OF, polity_id: 'TLS' });
    // Nessuna partita è nata per quel territorio.
    const created = db.prepare('SELECT COUNT(*) AS n FROM games WHERE world_id = ?').get(WORLD) as { n: number };
    expect(created.n).toBe(1); // solo witnessedGameId: il rifiuto non crea righe
  });
});

describe('B2 — nomi canonici in sessione e nel DTO', () => {
  it('getRelationshipNames e world.polityNames coincidono', () => {
    const session = registry.getSession(witnessedGameId);
    const relationshipNames = session.getRelationshipNames();
    expect(relationshipNames).toMatchObject({
      SRB: RFY,
      ANT: ANTILLES,
      SWZ: SWAZILAND,
      TLS: TIMOR,
      BLK: DYNAMIC,
    });

    const dto = getStateDto(witnessedGameId);
    expect(dto.status).toBe(200);
    expect(dto.body.world.polityNames).toMatchObject({
      SRB: RFY,
      ANT: ANTILLES,
      SWZ: SWAZILAND,
      TLS: TIMOR,
      BLK: DYNAMIC,
    });
    for (const code of ['SRB', 'ANT', 'SWZ', 'TLS', 'BLK']) {
      expect(dto.body.world.polityNames[code]).toBe(relationshipNames[code]);
    }

    const regions = regionsIn(dto);
    expect(regions.get(`${WORLD}_CUW1`)).toMatchObject({ polityName: ANTILLES, owner: 'ANT' });
    expect(regions.get(`${WORLD}_SWZ1`)?.polityName).toBe(SWAZILAND);
    expect(regions.get(`${WORLD}_SRB1`)?.polityName).toBe(RFY);
    expect(regions.get(`${WORLD}_BLK1`)?.polityName).toBe(DYNAMIC);
    expect(regions.get(`${WORLD}_MNE1`)?.owner).toBe('SRB');
    const storedOwners = db.prepare('SELECT id, owner FROM world_regions WHERE world_id = ? ORDER BY id').all(WORLD) as Array<{ id: string; owner: string }>;
    expect(storedOwners).toEqual(expect.arrayContaining([
      { id: `${WORLD}_MNE1`, owner: 'SRB' },
      { id: `${WORLD}_CUW1`, owner: 'ANT' },
      { id: `${WORLD}_BLK1`, owner: 'BLK' },
    ]));
  });

  it('ensureChat risolve il nome canonico nel codice corretto', () => {
    const session = registry.getSession(witnessedGameId);
    const chat = session.ensureChat([RFY], { subject: 'Vertice', origin: 'player' });
    expect(chat.participants.map((participant: any) => participant.id)).toEqual(['BLK', 'SRB']);
    expect(chat.participants.find((participant: any) => participant.id === 'SRB')?.name).toBe(RFY);

    const antillesChat = session.ensureChat([ANTILLES], { subject: 'Mare', origin: 'player' });
    expect(antillesChat.participants.map((participant: any) => participant.id)).toEqual(['BLK', 'ANT']);
    expect(antillesChat.participants.find((participant: any) => participant.id === 'ANT')?.name).toBe(ANTILLES);
  });

  it('salvataggio e ripristino non cambiano i nomi: la provenienza è del mondo', () => {
    const session = registry.getSession(witnessedGameId);
    const saved = session.save('checkpoint B2');
    expect(session.getRelationshipNames().SRB).toBe(RFY);
    const row = db.prepare('SELECT data, content_hash FROM saves WHERE id = ?').get(saved.saveId) as any;
    session.loadFromSave(JSON.parse(row.data), row.content_hash);
    expect(session.getRelationshipNames()).toMatchObject({ SRB: RFY, ANT: ANTILLES, TLS: TIMOR });
  });
});

describe('B2 — mondi legacy: nessun rename retroattivo', () => {
  it('lo stesso preset senza testimonianza conserva i nomi persistiti (MNE resta MNE)', () => {
    const session = registry.getSession(legacyGameId);
    expect(session.getRelationshipNames()).toEqual({
      SRB: 'Serbia',
      MNE: 'Repubblica del Montenegro',
    });
    // Il nome canonico non è un alias ricercabile in un mondo non proiettato.
    expect(() => session.ensureChat([RFY], { subject: 'Anacronismo' })).toThrow(/Polity not found/);

    const dto = getStateDto(legacyGameId);
    expect(dto.body.world.polityNames).toBeUndefined();
    const regions = regionsIn(dto);
    expect(regions.get(`${LEGACY}_SRB`)?.polityName).toBe('Serbia');
    expect(regions.get(`${LEGACY}_MNE`)).toMatchObject({ polityName: 'Repubblica del Montenegro', owner: 'MNE' });
  });
});

describe('B2 — la generazione fresca scrive la provenienza', () => {
  it('POST /worlds/generate (2000, ITA) persiste la testimonianza e la lettura la usa', async () => {
    const worldsRouter = (await import('../src/routes/worlds.routes')).worldsRouter;
    const layer = worldsRouter.stack.find((item: any) =>
      item.route?.path === '/generate' && item.route.methods.post);
    const handle = layer?.route?.stack[0]?.handle;
    if (!handle) throw new Error('POST /worlds/generate mancante');
    const recorder = captureResponse();
    await handle(
      { method: 'POST', body: { templateId: PRESET, playerCountryCode: 'ITA', sync: true }, headers: {} } as unknown as Parameters<typeof handle>[0],
      recorder.res as unknown as Parameters<typeof handle>[1],
      (error?: unknown) => { if (error) throw error; },
    );
    const generated = recorder.read();
    expect(generated.status).toBe(200);
    const worldId = generated.body.worldId as string;

    // La prova è stata scritta dal generatore, non dal fixture.
    const opening = worldRepository.openingIdentity(worldId);
    expect(opening).toMatchObject({ templateId: PRESET, startDate: AS_OF, witness: WITNESS });
    const written = db.prepare(
      'SELECT metadata FROM world_regions WHERE world_id = ? ORDER BY id LIMIT 1',
    ).get(worldId) as { metadata: string };
    expect(JSON.parse(written.metadata).opening_identity).toEqual(WITNESS);

    // E la lettura di una partita nata da quel mondo produce i nomi canonici
    // anche per una polity di una sola provincia (Antille Olandesi).
    const gameId = registry.createSession(worldId, 'Presidente', generated.body.regionIds.ITA, '#000000').gameId;
    const dto = getStateDto(gameId);
    expect(dto.body.world.polityNames.SRB).toBe(RFY);
    expect(dto.body.world.polityNames.ANT).toBe(ANTILLES);
    const timor = db.prepare(
      "SELECT id FROM world_regions WHERE world_id = ? AND owner = 'TLS' LIMIT 1",
    ).get(worldId) as { id: string } | undefined;
    // Il territorio non giocabile resta, ma la creazione diretta è rifiutata.
    expect(timor).toBeTruthy();
    expect(() => registry.createSession(worldId, 'Presidente', timor!.id, '#000000'))
      .toThrow(/non è giocabile/);
  }, 180_000);
});
