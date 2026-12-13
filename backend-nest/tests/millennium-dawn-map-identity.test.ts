/**
 * B1 — Identità geografica del 1° gennaio 2000 (Millennium Dawn)
 * ==============================================================
 * La mappa `pax_modern_provinces` è una fotografia moderna: contiene Kosovo,
 * Montenegro, Sud Sudan, Timor Est, Eswatini, la Macedonia del Nord e le isole
 * delle Antille Olandesi già separate. Il preset `millennium_dawn` deve
 * proiettare QUELLE feature alla geografia politica del 1° gennaio 2000 **senza
 * toccare i codici né le geometrie delle province**: l'owner storico è separato
 * dal codice della provincia.
 *
 * Questi test fissano il contratto di B1 e sono deliberatamente verificati sui
 * dati REALI del preset (224 entità della mappa, 4475 province), non su fixture
 * sintetiche. La generazione HTTP usa la stessa proiezione pura, così elenco,
 * raccomandazioni e mondo generato non possono divergere.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const TEST_DB = path.join(os.tmpdir(), `world-story-md-identity-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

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

import { loadPreset } from '../src/utils/preset-loader';
import { loadNativeMap } from '../src/utils/native-maps';
import { mapPolitiesForPreset } from '../src/utils/map-polities';
import {
  loadScenarioMapIdentity,
  buildScenarioMapPlan,
  projectScenarioFeatures,
  scenarioPolityName,
} from '../src/scenario/identity';

const PRESET_ID = 'millennium_dawn';
const AS_OF = '2000-01-01';
const RETIRED: Record<string, string> = {
  KOS: 'SRB',
  MNE: 'SRB',
  SDS: 'SDN',
  SSD: 'SDN',
  CUW: 'ANT',
  SXM: 'ANT',
  MAF: 'FRA',
};

/** Codici delle feature della mappa reale (properties.code), per provincia. */
function realMap(): { features: any[]; mapCodes: string[]; ownerCodes: string[]; ownerCounts: Map<string, number> } {
  const preset = loadPreset(PRESET_ID)!;
  const map = loadNativeMap(preset.map_base)!;
  const features = (map.features ?? []) as any[];
  const mapCodes = features.map(feature => String(feature?.properties?.code ?? '')).filter(Boolean);
  const ownerCounts = new Map<string, number>();
  for (const feature of features) {
    const props = feature?.properties ?? {};
    const code = String(props.code ?? '').trim();
    const parent = String(props.country ?? '').trim();
    const owner = parent && parent !== code ? parent : code;
    if (owner) ownerCounts.set(owner, (ownerCounts.get(owner) ?? 0) + 1);
  }
  return { features, mapCodes, ownerCodes: [...ownerCounts.keys()].sort(), ownerCounts };
}

function fakeResponse() {
  const response: any = {
    statusCode: 200,
    body: undefined,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: any) { this.body = payload; return this; },
  };
  return response;
}

let templatesRouter: any;
let worldsRouter: any;
let db: any;

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  templatesRouter = (await import('../src/routes/templates.routes')).templatesRouter;
  worldsRouter = (await import('../src/routes/worlds.routes')).worldsRouter;
});

afterAll(() => {
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TEST_DB + suffix, { force: true });
  } catch { /* best effort */ }
});

/** Invoca GET /templates/:id del router reale: nessun server HTTP. */
function getTemplate(id: string): { status: number; body: any } {
  const layer = templatesRouter.stack.find(
    (item: any) => item.route?.path === '/:id' && item.route.methods.get,
  );
  if (!layer) throw new Error('route GET /templates/:id mancante');
  const res = fakeResponse();
  layer.route.stack[0].handle({ method: 'GET', params: { id }, headers: {} }, res);
  return { status: res.statusCode, body: res.body };
}

/** Invoca POST /worlds/generate con `sync: true`. */
async function postGenerate(body: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const layer = worldsRouter.stack.find(
    (item: any) => item.route?.path === '/generate' && item.route.methods.post,
  );
  if (!layer) throw new Error('route POST /worlds/generate mancante');
  const res = fakeResponse();
  const req: any = { method: 'POST', url: '/generate', originalUrl: '/generate', body, headers: {} };
  await layer.route.stack[0].handle(req, res, (error?: unknown) => { if (error) throw error; });
  return { status: res.statusCode, body: res.body };
}

describe('B1 — registro scenario: audit completo delle 224 entità', () => {
  it('esiste, dichiara la data e copre OGNI codice della mappa reale', () => {
    const identity = loadScenarioMapIdentity(PRESET_ID);
    expect(identity, 'map-identity.json mancante').not.toBeNull();
    expect(identity!.asOf).toBe(AS_OF);
    expect(identity!.mapSource).toBe('pax_modern_provinces');

    const { mapCodes, ownerCodes } = realMap();
    expect(mapCodes).toHaveLength(4475);
    expect(ownerCodes).toHaveLength(224);
    const audited = new Set(Object.keys(identity!.entities));
    const missing = ownerCodes.filter(code => !audited.has(code));
    expect(missing, `entità non auditate: ${missing.join(', ')}`).toEqual([]);
    // Oltre alle feature: l'entità ANT e l'alias ISO SSD della sigla mappa SDS.
    expect(new Set([...audited].filter(code => !ownerCodes.includes(code)))).toEqual(new Set(['ANT', 'SSD']));
  });

  it('ogni caso non banale dichiara una prova; niente correzioni locali speculative', () => {
    const identity = loadScenarioMapIdentity(PRESET_ID)!;
    for (const [code, entity] of Object.entries(identity.entities)) {
      expect(entity.name?.trim().length, code).toBeGreaterThan(0);
      expect(String(entity.nameSource ?? '').trim().length, `${code}: fonte del nome mancante`).toBeGreaterThan(0);
      if (entity.disposition && entity.disposition !== 'kept') {
        expect(String(entity.evidence ?? '').trim().length, `${code}: prova mancante`).toBeGreaterThan(20);
      }
      if (entity.playable === false) {
        expect(String(entity.evidence ?? '').trim().length, `${code}: prova mancante`).toBeGreaterThan(20);
      }
    }
    for (const merge of identity.merges) {
      expect(String(merge.evidence ?? '').trim().length, `${merge.from}→${merge.to}`).toBeGreaterThan(20);
    }
  });

  it('fusioni dichiarate: KOS/MNE→SRB, SDS→SDN, CUW/SXM→ANT, MAF→FRA', () => {
    const identity = loadScenarioMapIdentity(PRESET_ID)!;
    const merges = Object.fromEntries(identity.merges.map(merge => [merge.from, merge.to]));
    expect(merges).toMatchObject(RETIRED);
    // Kosovo: nota di amministrazione UNMIK, non indipendenza.
    const kosovo = identity.merges.find(merge => merge.from === 'KOS')!;
    expect(`${kosovo.note ?? ''} ${kosovo.evidence}`).toMatch(/UNMIK/);
    expect(kosovo.note ?? '').not.toMatch(/indipendente|independent/i);
  });
});

describe('B1 — proiezione pura: stesse province, owner storico', () => {
  it('cambia solo l’owner: ogni properties.code e ogni geometria resta invariata', () => {
    const { features } = realMap();
    const identity = loadScenarioMapIdentity(PRESET_ID)!;
    const projected = projectScenarioFeatures(features, identity);
    expect(projected).toHaveLength(features.length);
    for (let index = 0; index < features.length; index += 1) {
      const before = features[index];
      const after = projected[index];
      expect(after.properties?.code).toBe(before.properties.code);
      expect(after.geometry).toBe(before.geometry);
      // Niente mutazione della sorgente.
      expect(before.properties.country).toBe(features[index].properties.country);
    }
    // Le province ritirate sono ora del loro owner storico.
    const byCode = new Map(projected.map(feature => [feature.properties?.code, feature.properties?.country]));
    expect(byCode.get('pax-731')).toBe('SRB'); // Kacanik (KOS)
    expect(byCode.get('pax-59')).toBe('SRB'); // Berane (MNE)
    expect(byCode.get('pax-667')).toBe('SDN'); // Wau (SDS)
    expect(byCode.get('pax-94')).toBe('ANT'); // Curacao
    expect(byCode.get('pax-765')).toBe('ANT'); // Sint Maarten
  });

  it('la proiezione è idempotente e non tocca una mappa senza registro', () => {
    const { features } = realMap();
    const identity = loadScenarioMapIdentity(PRESET_ID)!;
    const once = projectScenarioFeatures(features, identity);
    const twice = projectScenarioFeatures(once, identity);
    expect(twice.map(feature => feature.properties?.country))
      .toEqual(once.map(feature => feature.properties?.country));
    expect(projectScenarioFeatures(features, null)).toBe(features);
  });

  it('separa la mappa moderna dalle etichette dei luoghi verificate per il 2000', () => {
    const plan = buildScenarioMapPlan(loadPreset(PRESET_ID)!);
    const names = new Map(plan.features.map(f => [f.properties?.code, f.properties?.name]));
    expect(names.get('pax-74')).toBe('Togo');
    expect(names.get('pax-778')).toBe('Timor Est');
    expect(names.get('pax-1363')).toBe('Ginevra');
    expect(names.get('pax-1554')).toBe('Monaco di Baviera');
    const original = realMap().features.find(f => f.properties.code === 'pax-74');
    expect(original.properties.name).toBe('Togoland');
  });

  it('mantiene le capitali degli owner storici, non i capoluoghi delle province assorbite', () => {
    const plan = buildScenarioMapPlan(loadPreset(PRESET_ID)!);
    for (const [owner, capital] of [['SRB', 'pax-1140'], ['SDN', 'pax-4066']]) {
      const flags = plan.features.filter(f => f.properties?.country === owner && f.properties.is_capital === true);
      expect(flags.map(f => f.properties?.code), owner).toEqual([capital]);
    }
    const original = realMap().features.find(f => f.properties.code === 'pax-1263');
    expect(original.properties.is_capital).toBe(true);
  });

  it('non proietta il 2000 su una data o una mappa diversa da quelle del registro', () => {
    const preset = loadPreset(PRESET_ID)!;
    expect(() => buildScenarioMapPlan({ ...preset, start_date: '2026-01-01' })).toThrow(/registro/i);
    expect(() => buildScenarioMapPlan({ ...preset, map_base: 'standard' })).toThrow(/registro/i);
  });

  it('il piano usa la stessa sorgente del preset e preserva ogni provincia', () => {
    const preset = loadPreset(PRESET_ID)!;
    const plan = buildScenarioMapPlan(preset);
    expect(plan.source).toEqual({ kind: 'native', id: 'pax_modern_provinces' });
    expect(plan.features).toHaveLength(realMap().features.length);
    expect(plan.polities).toHaveLength(219); // 224 − 6 ritirate + 1 Antille Olandesi
    expect(preset.countries).toBeUndefined(); // nessuna seconda lista di nomi
    expect(plan.polities.find(p => p.code === 'ITA')).toMatchObject({ name: 'Repubblica Italiana', color: '#008C45' });
    expect(new Set(plan.features.map(feature => feature.properties!.code)).size)
      .toBe(new Set(realMap().mapCodes).size);
  });

  it('nessuna entità post-2000 resta una politia indipendente', () => {
    const plan = buildScenarioMapPlan(loadPreset(PRESET_ID)!);
    const codes = new Set(plan.polities.map(polity => polity.code));
    for (const retired of Object.keys(RETIRED)) expect(codes.has(retired), retired).toBe(false);
    expect(codes.has('ANT')).toBe(true);
    expect(plan.retired).toMatchObject(RETIRED);
    // SRB/SDN assorbono le province; FRA assorbe Saint-Martin.
    const owners = new Map<string, number>();
    for (const feature of plan.features) {
      const props = feature.properties ?? {};
      const owner = String(props.country || props.code);
      owners.set(owner, (owners.get(owner) ?? 0) + 1);
    }
    expect(owners.get('SRB')).toBe(51);
    expect(owners.get('SDN')).toBe(41);
    expect(owners.get('FRA')).toBe(104);
    expect(owners.get('ANT')).toBe(2);
  });

  it('Timor Est resta territorio presente ma non è selezionabile', () => {
    const plan = buildScenarioMapPlan(loadPreset(PRESET_ID)!);
    const timor = plan.polities.find(polity => polity.code === 'TLS');
    expect(timor, 'Timor Est perso: le province devono restare').toBeTruthy();
    expect(timor!.name).toContain('Amministrazione transitoria');
    expect(plan.playableCodes).not.toContain('TLS');
    expect(plan.nonPlayableCodes).toEqual(['ANT', 'TLS']);
    // Il territorio resta davvero sulla mappa.
    expect(plan.features.filter(feature => feature.properties!.country === 'TLS')).toHaveLength(2);
  });

  it('nomi ufficiali del 2000: ARE, TGO, SRB, SWZ, MKD', () => {
    const plan = buildScenarioMapPlan(loadPreset(PRESET_ID)!);
    const names = new Map(plan.polities.map(polity => [polity.code, polity.name]));
    expect(names.get('ARE')).toBe('Emirati Arabi Uniti');
    expect(names.get('TGO')).toBe('Togo');
    expect(names.get('SRB')).toBe('Repubblica Federale di Jugoslavia');
    expect(names.get('SWZ')).toBe('Swaziland');
    expect(names.get('MKD')).toBe('Repubblica di Macedonia');
    // Nessuna etichetta inglese/storica sbagliata fra le entità pubbliche.
    for (const name of names.values()) {
      expect(name).not.toBe('Eswatini');
      expect(name).not.toBe('North Macedonia');
      expect(name).not.toBe('East Timor');
      expect(name).not.toBe('N. Cyprus');
      expect(name).not.toBe('S. Sudan');
      expect(name).not.toBe('Togoland');
      expect(name).not.toBe('Stati Arabi Uniti');
    }
  });

  it('il registro è consumabile da una sessione tramite un codice', () => {
    expect(scenarioPolityName(PRESET_ID, 'SRB')).toBe('Repubblica Federale di Jugoslavia');
    expect(scenarioPolityName(PRESET_ID, 'TLS')).toContain('Amministrazione transitoria');
    // Un codice ritirato risolve al nome storico che assorbe le province.
    expect(scenarioPolityName(PRESET_ID, 'MNE')).toBe('Repubblica Federale di Jugoslavia');
    expect(scenarioPolityName(PRESET_ID, 'SSD')).toBe('Repubblica del Sudan');
    expect(scenarioPolityName(PRESET_ID, 'ZZZ')).toBeNull();
    expect(scenarioPolityName('modern_world_provinces', 'SRB')).toBeNull();
  });
});

describe('B1 — elenco e raccomandazioni (route template reale)', () => {
  it.each(['missing', 'malformed'])('con registro %s non serve né genera la mappa moderna', async damage => {
    const exists = fs.existsSync;
    const read = fs.readFileSync;
    const isRegistry = (filename: unknown) => typeof filename === 'string' && filename.endsWith('/millennium_dawn/map-identity.json');
    const existence = vi.spyOn(fs, 'existsSync').mockImplementation(filename => damage === 'missing' && isRegistry(filename) ? false : exists(filename));
    const reading = vi.spyOn(fs, 'readFileSync').mockImplementation(((filename: string, ...args: unknown[]) =>
      damage === 'malformed' && isRegistry(filename) ? '{' : (read as any)(filename, ...args)) as typeof read);
    try {
      expect(getTemplate(PRESET_ID)).toMatchObject({ status: 503, body: { code: 'scenario_identity_unavailable' } });
      const calls = llm.calls;
      expect(await postGenerate({ templateId: PRESET_ID, playerCountryCode: 'ITA', sync: true }))
        .toMatchObject({ status: 503, body: { code: 'scenario_identity_unavailable' } });
      expect(llm.calls).toBe(calls);
    } finally { reading.mockRestore(); existence.mockRestore(); }
  });

  it('nessuna nazione moderna fra i paesi e le raccomandazioni', () => {
    const { status, body } = getTemplate(PRESET_ID);
    expect(status).toBe(200);
    const codes = new Set(body.countries.map((country: any) => country.code));
    expect(body.countries).toHaveLength(219);
    for (const retired of Object.keys(RETIRED)) expect(codes.has(retired), retired).toBe(false);
    expect(codes.has('ITA')).toBe(true);
    expect(codes.has('SRB')).toBe(true);
    expect(codes.has('SDN')).toBe(true);
    expect(codes.has('TLS')).toBe(true);
    expect(body.recommended_codes).not.toContain('MNE');
    expect(body.recommended_codes).toContain('SRB');
    expect(body.recommended_codes).toContain('SDN');
    expect(body.recommended_codes).toContain('ITA');
    // `country_codes` legacy non deve riproporre un codice ritirato.
    expect(body.country_codes).not.toContain('MNE');
  });

  it('espone l’hook del registro per B2 (data, sorgente, ritirati, non giocabili)', () => {
    const { body } = getTemplate(PRESET_ID);
    expect(body.map_registry).toMatchObject({
      schema_version: 1,
      as_of: AS_OF,
      map_source: 'pax_modern_provinces',
      polity_count: 219,
      non_playable_codes: ['ANT', 'TLS'],
    });
    expect(body.map_registry.retired_codes).toMatchObject(RETIRED);
    expect(body.map_registry.registry).toBe('data/presets/millennium_dawn/map-identity.json');
  });

  it('gli altri preset restano identici al percorso precedente', () => {
    for (const id of ['modern_world_provinces', 'europa_1914', 'mondo_1936', 'pax_modern_provinces']) {
      const expected = mapPolitiesForPreset(loadPreset(id)!);
      const { body } = getTemplate(id);
      expect(body.countries, id).toEqual(expected);
      expect(body.map_registry, id).toBeUndefined();
    }
  });
});

describe('B1 — selezione/generazione: stesso percorso, blocco prima del modello', () => {
  it.each(Object.keys(RETIRED))('POST con %s è rifiutato prima di job e modello', async code => {
    const before = llm.calls;
    const worldsBefore = db.prepare('SELECT COUNT(*) AS n FROM worlds').get().n;
    const res = await postGenerate({ templateId: PRESET_ID, playerCountryCode: code, sync: true });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('historic_merge');
    expect(res.body.belongs_to).toBe(RETIRED[code]);
    expect(String(res.body.error)).toContain(RETIRED[code]);
    expect(llm.calls).toBe(before);
    expect(db.prepare('SELECT COUNT(*) AS n FROM worlds').get().n).toBe(worldsBefore);
  });

  it('POST con TLS è rifiutato prima di job e modello (territorio non giocabile)', async () => {
    const before = llm.calls;
    const res = await postGenerate({ templateId: PRESET_ID, playerCountryCode: 'TLS', sync: true });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('not_playable');
    expect(llm.calls).toBe(before);
  });

  it('POST con codice inesistente è rifiutato prima del job, senza toccare il modello', async () => {
    const before = llm.calls;
    const res = await postGenerate({ templateId: PRESET_ID, playerCountryCode: 'ZZZ', sync: true });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('unknown_polity');
    expect(llm.calls).toBe(before);
  });

  it('POST con SRB genera il mondo con le 51 province e nessun MNE/KOS', async () => {
    const res = await postGenerate({ templateId: PRESET_ID, playerCountryCode: ' srb ', sync: true });
    expect(res.status).toBe(200);
    expect(res.body.error).toBeUndefined();
    const worldId = res.body.worldId as string;
    expect(res.body.regionIds.SRB).toBe(`${worldId}_pax-1140`);
    const { worldRepository } = await import('../src/repositories/world.repository');
    const anchors = worldRepository.regionFacts(worldId);
    expect(anchors.filter(region => region.country === 'SRB' && region.isCapital).map(region => region.id))
      .toEqual([`${worldId}_pax-1140`]);
    expect(anchors.filter(region => region.country === 'SDN' && region.isCapital).map(region => region.id))
      .toEqual([`${worldId}_pax-4066`]);
    const rows = db.prepare(
      "SELECT COALESCE(NULLIF(flag, ''), owner) AS code, COUNT(*) AS n FROM world_regions WHERE world_id = ? GROUP BY code",
    ).all(worldId) as Array<{ code: string; n: number }>;
    const byCode = new Map(rows.map(row => [row.code, row.n]));
    expect(byCode.get('SRB')).toBe(51);
    expect(byCode.has('MNE')).toBe(false);
    expect(byCode.has('KOS')).toBe(false);
    // La stessa proiezione ha prodotto anche SDN/FRA/ANT senza entità moderne.
    expect(byCode.has('SDS')).toBe(false);
    expect(byCode.get('SDN')).toBe(41);
    expect(byCode.get('FRA')).toBe(104);
    expect(byCode.get('ANT')).toBe(2);
    // Gli id delle province restano quelli della mappa: nessuna rinomina.
    const regionIds = db.prepare('SELECT id FROM world_regions WHERE world_id = ?')
      .all(worldId).map((row: { id: string }) => row.id);
    for (const province of ['pax-731' /* Kacanik, KOS */, 'pax-59' /* Berane, MNE */, 'pax-667' /* Wau, SDS */, 'pax-94' /* Curacao */]) {
      expect(regionIds, province).toContain(`${worldId}_${province}`);
    }
    // Hook del registro anche nel risultato di generazione (per B2).
    expect(res.body.map_registry).toMatchObject({ as_of: AS_OF, non_playable_codes: ['ANT', 'TLS'] });
  });
});
