import fs from 'node:fs';
import path from 'node:path';
import db from '../database';
import { PRESET_ID_RE, PRESETS_DIR, loadPreset, loadPresetFromDirectory, type PresetPackage } from '../utils/preset-loader';
import { publishScenarioRevision, scenarioPublication, scenarioRevision, stageScenarioRevision } from './revision-store';

export interface ScenarioPackageBinding {
  scenarioId: string;
  revisionId: string | null;
  directory: string;
}

export class ScenarioRevisionUnavailable extends Error {
  readonly code = 'scenario_revision_unavailable';
  constructor() { super('La revisione dello scenario non è disponibile.'); }
}

function binding(scenarioId: string, revisionId: string | null): ScenarioPackageBinding {
  if (!revisionId) return { scenarioId, revisionId: null, directory: path.join(PRESETS_DIR, scenarioId) };
  const revision = scenarioRevision(revisionId);
  if (!revision || revision.scenarioId !== scenarioId) throw new ScenarioRevisionUnavailable();
  return { scenarioId, revisionId, directory: revision.directory };
}

export function resolveCatalogPackage(scenarioId: string, { includeArchived = false } = {}): ScenarioPackageBinding | null {
  if (!PRESET_ID_RE.test(scenarioId)) return null;
  const entry = scenarioPublication(scenarioId);
  if (entry?.archived && !includeArchived) return null;
  if (!entry && !loadPreset(scenarioId)) return null;
  return binding(scenarioId, entry?.activeRevisionId ?? null);
}

export function resolveWorldPackage(worldId: string): ScenarioPackageBinding | null {
  const row = db.prepare('SELECT template_id, scenario_revision_id FROM worlds WHERE id = ?').get(worldId) as
    { template_id: string | null; scenario_revision_id: string | null } | undefined;
  if (!row?.template_id || !PRESET_ID_RE.test(row.template_id)) {
    if (row?.scenario_revision_id) throw new ScenarioRevisionUnavailable();
    return null;
  }
  return binding(row.template_id, row.scenario_revision_id ?? scenarioPublication(row.template_id)?.baselineRevisionId ?? null);
}

/** Cartella inesistente: i lettori del catalogo la trattano come «nessun catalogo». */
const MISSING_SCENARIO_DIRECTORY = path.join(PRESETS_DIR, '.scenario-non-disponibile');

/** Pacchetto del mondo; senza binding restituisce una cartella inesistente. */
export function scenarioDirectoryForWorld(worldId: string): string {
  return resolveWorldPackage(worldId)?.directory ?? MISSING_SCENARIO_DIRECTORY;
}

export function scenarioDirectoryForGame(gameId: string): string {
  const row = db.prepare('SELECT world_id FROM games WHERE id = ?').get(gameId) as { world_id: string } | undefined;
  return row ? scenarioDirectoryForWorld(row.world_id) : MISSING_SCENARIO_DIRECTORY;
}

export function boundScenarioPreset(source: ScenarioPackageBinding | null): PresetPackage | null {
  if (!source) return null;
  if (!source.revisionId) return loadPreset(source.scenarioId);
  const preset = loadPresetFromDirectory(source.directory);
  if (!preset || preset.id !== source.scenarioId) throw new ScenarioRevisionUnavailable();
  return preset;
}

/** Congela i file distribuiti prima che una generazione o una modifica vi si leghi. */
export function ensureOriginalScenarioRevision(source: ScenarioPackageBinding): ScenarioPackageBinding {
  if (source.revisionId) return source;
  const preset = boundScenarioPreset(source);
  if (!preset) throw new ScenarioRevisionUnavailable();
  const baseline = stageScenarioRevision(source.scenarioId, dir => {
    if (preset.source === 'preset') {
      fs.cpSync(source.directory, dir, { recursive: true, filter: file => {
        const stat = fs.lstatSync(file);
        return (stat.isFile() || stat.isDirectory()) && !path.basename(file).startsWith('.');
      } });
    } else {
      fs.writeFileSync(path.join(dir, 'preset.json'), JSON.stringify(preset, null, 2));
    }
  });
  const result = publishScenarioRevision(baseline, { baseline, expectedActiveRevisionId: null });
  return binding(source.scenarioId, result.activeRevisionId);
}
