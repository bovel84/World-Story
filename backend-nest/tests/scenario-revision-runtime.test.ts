import { afterAll, beforeAll, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-scenario-runtime-'));
process.env.OPEN_PAX_DB_PATH = path.join(temp, 'world.db');
process.env.WORLD_STORY_SCENARIO_ARCHIVE = path.join(temp, 'archive');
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

it('letture di partite e nuova generazione non condividono la revisione attiva', async () => {
  const { stageScenarioRevision, publishScenarioRevision, setScenarioArchived } = await import('../src/scenario/revision-store');
  const { resolveCatalogPackage, resolveWorldPackage, boundScenarioPreset } = await import('../src/scenario/package-binding');
  const { worldRepository } = await import('../src/repositories/world.repository');
  const id = 'mondo_editabile';
  const stage = (lore: string) => stageScenarioRevision(id, dir => {
    fs.writeFileSync(path.join(dir, 'preset.json'), JSON.stringify({
      id, name: 'Scenario', start_date: '2000-01-01', base_prompt: 'Introduzione', country_codes: ['ITA'],
    }));
    fs.writeFileSync(path.join(dir, 'rules.md'), lore);
  });
  const a = stage('Regole originali');
  const b = stage('Regole nuove');
  publishScenarioRevision(a, { baseline: a });
  worldRepository.create({ id: 'legacy', name: 'Prima', templateId: id });
  worldRepository.create({ id: 'frozen', name: 'Prima', templateId: id, scenarioRevisionId: a.id });
  publishScenarioRevision(b);
  worldRepository.create({ id: 'latest', name: 'Dopo', templateId: id, scenarioRevisionId: b.id });
  expect(resolveCatalogPackage(id)?.revisionId).toBe(b.id);
  for (const [world, rules] of [['legacy', 'Regole originali'], ['frozen', 'Regole originali'], ['latest', 'Regole nuove']]) {
    expect(boundScenarioPreset(resolveWorldPackage(world))?.simulation_rules).toBe(rules);
  }
  setScenarioArchived(id, true);
  expect(resolveCatalogPackage(id)).toBeNull();
  expect(resolveCatalogPackage(id, { includeArchived: true })?.revisionId).toBe(b.id);
  expect(boundScenarioPreset(resolveWorldPackage('frozen'))?.simulation_rules).toBe('Regole originali');
});

it('se un pacchetto agganciato al mondo è illeggibile non cade sulla versione attiva', async () => {
  const { stageScenarioRevision, publishScenarioRevision } = await import('../src/scenario/revision-store');
  const { resolveWorldPackage, boundScenarioPreset } = await import('../src/scenario/package-binding');
  const { worldRepository } = await import('../src/repositories/world.repository');
  const id = 'pacchetto_irraggiungibile';
  const make = () => stageScenarioRevision(id, dir => fs.writeFileSync(path.join(dir, 'preset.json'), JSON.stringify({
    id, name: 'Scenario', start_date: '2000-01-01', base_prompt: 'Introduzione', country_codes: ['ITA'],
  })));
  const old = make();
  worldRepository.create({ id: 'unavailable', name: 'Prima', templateId: id, scenarioRevisionId: old.id });
  publishScenarioRevision(make());
  fs.renameSync(path.join(old.directory, 'preset.json'), path.join(old.directory, 'unavailable.json'));
  expect(() => boundScenarioPreset(resolveWorldPackage('unavailable'))).toThrow(/revisione/i);
});
