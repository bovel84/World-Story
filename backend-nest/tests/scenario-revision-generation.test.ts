/**
 * Studio scenari — una nuova revisione vale per le nuove partite, mai per i
 * mondi già generati. Generazione reale (POST /worlds/generate, sync) sul
 * preset strict di prova, modello stub, SQLite e archivio temporanei.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-scenario-generation-'));
process.env.OPEN_PAX_DB_PATH = path.join(temp, 'world.db');
process.env.WORLD_STORY_SCENARIO_ARCHIVE = path.join(temp, 'archive');

vi.mock('../src/llm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/llm')>();
  const stub = {
    generate: (_mechanic: string, _system: string, user: string) => {
      const countries: Record<string, unknown> = {};
      for (const [, code] of user.matchAll(/^([A-Z]{3}):/gm)) {
        countries[code] = { population: 5_000_000, gdp: 30, military: 20, ideology: 'repubblica', allies: [], enemies: [], status: 'regional' };
      }
      return Promise.resolve({ content: JSON.stringify({ countries }) });
    },
    clearCache: () => undefined,
  };
  return { ...actual, getLLMRouter: () => stub };
});

const PRESET = 'realism_test_world';
let db: typeof import('../src/database').default;
beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
});
afterAll(() => {
  db?.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

async function generate(): Promise<{ status: number; body: any }> {
  const { worldsRouter } = await import('../src/routes/worlds.routes');
  const layer = (worldsRouter as any).stack.find((item: any) => item.route?.path === '/generate' && item.route.methods.post);
  let response: { status: number; body: any } | undefined;
  const res = {
    statusCode: 200,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { response = { status: this.statusCode, body }; return this; },
  };
  await layer.route.stack[0].handle({ method: 'POST', body: { templateId: PRESET, playerCountryCode: 'ALP', sync: true }, headers: {} }, res, () => undefined);
  if (!response) throw new Error('nessuna risposta');
  return response;
}

const worldRow = (id: string) => db.prepare('SELECT simulation_rules, catalog_fingerprint, scenario_revision_id FROM worlds WHERE id = ?').get(id) as
  { simulation_rules: string | null; catalog_fingerprint: string | null; scenario_revision_id: string | null };

it('la prima generazione congela la versione originale; le revisioni successive non toccano i mondi esistenti', async () => {
  const store = await import('../src/scenario/revision-store');
  const binding = await import('../src/scenario/package-binding');
  const { loadSimulationCatalog } = await import('../src/scenario/loader');
  const treasury = (dir: string) => loadSimulationCatalog(dir).catalog!.initialState.treasuries
    .find(item => item.id === 'acc_alpha_treasury')!.balanceMinorUnits;

  const first = await generate();
  expect(first.status).toBe(200);
  const original = worldRow(first.body.worldId);
  const publication = store.scenarioPublication(PRESET)!;
  expect(original.scenario_revision_id).toBe(publication.baselineRevisionId);
  expect(publication.activeRevisionId).toBe(publication.baselineRevisionId);

  // Revisione modificata: regole e un dato strict del catalogo.
  const edited = store.stageScenarioRevision(PRESET, dir => {
    fs.cpSync(store.scenarioRevision(publication.activeRevisionId)!.directory, dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'rules.md'), 'Regole modificate nello Studio.\n');
    const file = path.join(dir, 'simulation', 'initial-state.json');
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    state.treasuries.find((item: any) => item.id === 'acc_alpha_treasury').balanceMinorUnits = '2500000';
    fs.writeFileSync(file, JSON.stringify(state, null, 2));
  });
  store.publishScenarioRevision(edited, { expectedActiveRevisionId: publication.activeRevisionId });

  const second = await generate();
  expect(second.status).toBe(200);
  const updated = worldRow(second.body.worldId);
  expect(updated.scenario_revision_id).toBe(edited.id);
  expect(updated.simulation_rules).toContain('Regole modificate');
  expect(updated.catalog_fingerprint).not.toBe(original.catalog_fingerprint);
  expect(treasury(binding.scenarioDirectoryForWorld(second.body.worldId))).toBe('2500000');
  expect(treasury(binding.scenarioDirectoryForWorld(first.body.worldId))).toBe('1000000');
  expect(worldRow(first.body.worldId).simulation_rules).toBe(original.simulation_rules);

  // Modifica solo testuale: stessa impronta del catalogo, revisione distinta.
  const textOnly = store.stageScenarioRevision(PRESET, dir => {
    fs.cpSync(edited.directory, dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'rules.md'), 'Solo il testo cambia.\n');
  });
  store.publishScenarioRevision(textOnly, { expectedActiveRevisionId: edited.id });
  const third = await generate();
  const latest = worldRow(third.body.worldId);
  expect(latest.catalog_fingerprint).toBe(updated.catalog_fingerprint);
  expect(latest.scenario_revision_id).toBe(textOnly.id);
  expect(latest.simulation_rules).toContain('Solo il testo cambia');

  store.setScenarioArchived(PRESET, true);
  expect((await generate()).status).toBe(404);
  // L'archiviazione non rende illeggibile il pacchetto delle partite esistenti.
  expect(treasury(binding.scenarioDirectoryForWorld(second.body.worldId))).toBe('2500000');
}, 60_000);
