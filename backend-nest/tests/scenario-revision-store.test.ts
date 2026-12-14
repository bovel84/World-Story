import { afterAll, beforeAll, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-scenario-revision-'));
process.env.OPEN_PAX_DB_PATH = path.join(temp, 'world.db');
process.env.WORLD_STORY_SCENARIO_ARCHIVE = path.join(temp, 'archive');

let db: typeof import('../src/database').default;
let store: typeof import('../src/scenario/revision-store');
let worlds: typeof import('../src/repositories/world.repository').worldRepository;
beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  worlds = (await import('../src/repositories/world.repository')).worldRepository;
});
afterAll(() => {
  db?.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

it('staging, pubblicazione e archiviazione non sostituiscono il pacchetto di un mondo esistente', async () => {
  store = await import('../src/scenario/revision-store');
  const id = 'periodo_di_prova';
  const stage = (lore: string) => store.stageScenarioRevision(id, dir => {
    fs.writeFileSync(path.join(dir, 'preset.json'), JSON.stringify({ id, lore }));
  });
  const a = stage('prima');
  expect(store.scenarioPublication(id)).toBeNull();
  store.publishScenarioRevision(a, { baseline: a, expectedActiveRevisionId: null });
  worlds.create({ id: 'legacy-world', name: 'Legacy', templateId: id });
  worlds.create({ id: 'versioned-world', name: 'Con revisione', templateId: id, scenarioRevisionId: a.id });

  const b = stage('seconda');
  expect(store.scenarioPublication(id)?.activeRevisionId).toBe(a.id);
  store.publishScenarioRevision(b, { expectedActiveRevisionId: a.id });
  expect(store.scenarioPublication(id)?.activeRevisionId).toBe(b.id);
  expect(worlds.scenarioRevisionId('legacy-world')).toBeNull();
  expect(worlds.scenarioRevisionId('versioned-world')).toBe(a.id);
  const old = store.scenarioRevision(a.id);
  expect(JSON.parse(fs.readFileSync(path.join(old!.directory, 'preset.json'), 'utf8')).lore).toBe('prima');

  store.setScenarioArchived(id, true);
  expect(store.scenarioPublication(id)?.archived).toBe(true);
  expect(fs.existsSync(b.directory)).toBe(true);
  store.setScenarioArchived(id, false);
  store.restoreScenarioBaseline(id);
  expect(store.scenarioPublication(id)).toMatchObject({ baselineRevisionId: a.id, activeRevisionId: a.id, archived: false });
  expect(fs.existsSync(b.directory)).toBe(true);
});

it('un publish superato o un binding di un altro scenario non sposta il puntatore', async () => {
  store = await import('../src/scenario/revision-store');
  const stage = (id: string) => store.stageScenarioRevision(id, dir => {
    fs.writeFileSync(path.join(dir, 'preset.json'), JSON.stringify({ id }));
  });
  const initial = stage('concorrenza');
  store.publishScenarioRevision(initial, { expectedActiveRevisionId: null });
  const latest = stage('concorrenza');
  store.publishScenarioRevision(latest, { expectedActiveRevisionId: initial.id });
  const obsolete = stage('concorrenza');
  expect(() => store.publishScenarioRevision(obsolete, { expectedActiveRevisionId: initial.id })).toThrow(/versione/i);
  expect(store.scenarioPublication('concorrenza')?.activeRevisionId).toBe(latest.id);
  expect(() => worlds.create({ id: 'wrong-scenario', name: 'Errato', templateId: 'altra_mappa', scenarioRevisionId: latest.id })).toThrow(/revisione/i);
  expect(worlds.findMeta('wrong-scenario')).toBeNull();
});

it('uno staging fallito non pubblica, non registra revisioni e pulisce solo la cartella temporanea', async () => {
  store = await import('../src/scenario/revision-store');
  expect(() => store.stageScenarioRevision('fallimento', () => { throw new Error('invalido'); })).toThrow('invalido');
  expect(store.scenarioPublication('fallimento')).toBeNull();
  expect(fs.readdirSync(path.join(temp, 'archive')).some(name => name.startsWith('.stage-'))).toBe(false);
  expect(() => store.stageScenarioRevision('../fuori', () => undefined)).toThrow(/id/i);
});
