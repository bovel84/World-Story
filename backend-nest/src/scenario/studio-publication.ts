/**
 * Studio scenari — pubblicazione validata.
 * ======================================
 * Ogni modifica dello Studio diventa una **nuova revisione** immutabile: il
 * pacchetto distribuito in `data/presets/<id>` non viene mai riscritto. Il
 * pacchetto in preparazione è validato per intero (preset, filoni, catalogo,
 * registro storico e mappa) PRIMA che il puntatore attivo si sposti; un errore
 * lascia la versione pubblicata invariata.
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadSimulationCatalog } from './loader';
import { buildScenarioMapPlan } from './identity';
import { validatePresetJson, loadPresetFromDirectory, PRESET_ID_RE, type PresetPackage } from '../utils/preset-loader';
import {
  boundScenarioPreset, ensureOriginalScenarioRevision, resolveCatalogPackage, type ScenarioPackageBinding,
} from './package-binding';
import {
  publishScenarioRevision, restoreScenarioBaseline, scenarioPublication, setScenarioArchived, stageScenarioRevision,
  type ScenarioPublication,
} from './revision-store';

export type StudioErrorCode = 'not_found' | 'exists' | 'stale' | 'invalid';

export class StudioScenarioError extends Error {
  constructor(readonly code: StudioErrorCode, message: string) {
    super(message);
    this.name = 'StudioScenarioError';
  }
}

export const STUDIO_ERROR_STATUS: Record<StudioErrorCode, number> = { not_found: 404, exists: 409, stale: 409, invalid: 400 };

/** Scenario corrente nello Studio (archiviati compresi), oppure null. */
export function studioScenario(id: string): { binding: ScenarioPackageBinding; preset: PresetPackage } | null {
  const binding = resolveCatalogPackage(id, { includeArchived: true });
  const preset = boundScenarioPreset(binding);
  return binding && preset ? { binding, preset } : null;
}

function copyPackage(from: string, to: string): void {
  fs.cpSync(from, to, {
    recursive: true,
    filter: file => {
      const stat = fs.lstatSync(file);
      return (stat.isFile() || stat.isDirectory()) && !path.basename(file).startsWith('.');
    },
  });
}

/** Stesse regole del gioco: un pacchetto che non si caricherebbe non viene pubblicato. */
function validatePackage(dir: string, id: string): void {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, 'preset.json'), 'utf8'));
  } catch {
    throw new StudioScenarioError('invalid', 'preset.json mancante o non valido.');
  }
  try {
    validatePresetJson(raw, 'preset.json');
  } catch (error: any) {
    throw new StudioScenarioError('invalid', error.message);
  }
  let preset: PresetPackage | null;
  try {
    preset = loadPresetFromDirectory(dir);
  } catch (error: any) {
    throw new StudioScenarioError('invalid', error.message);
  }
  if (!preset || preset.id !== id) throw new StudioScenarioError('invalid', 'Il pacchetto non è leggibile come scenario.');
  if (fs.existsSync(path.join(dir, 'simulation'))) {
    const { report } = loadSimulationCatalog(dir);
    if (report.errors.length) {
      const details = report.errors.slice(0, 5).map(issue => `${issue.path}: ${issue.message}`).join(' | ');
      throw new StudioScenarioError('invalid', `Catalogo di simulazione non valido: ${details}`);
    }
  }
  try {
    buildScenarioMapPlan(preset, dir);
  } catch (error: any) {
    throw new StudioScenarioError('invalid', `Mappa o registro storico non coerenti: ${error.message}`);
  }
}

export interface StudioWriteOptions {
  /** create: ID nuovo; update: parte dalla versione attiva; replace: pacchetto completo nuovo. */
  mode: 'create' | 'update' | 'replace';
  /** Revisione letta dall'editor (`null` = mai modificata). Assente: nessun controllo. */
  expectedRevisionId?: string | null;
}

export function publishStudioScenario(
  id: string,
  write: (dir: string, previous: PresetPackage | null) => void,
  options: StudioWriteOptions,
): PresetPackage {
  if (!PRESET_ID_RE.test(id)) throw new StudioScenarioError('invalid', 'ID scenario non valido.');
  const current = studioScenario(id);
  if (options.mode === 'create' && current) throw new StudioScenarioError('exists', 'Esiste già uno scenario con questo ID.');
  if (options.mode === 'update' && !current) throw new StudioScenarioError('not_found', 'Scenario non trovato.');
  if (options.expectedRevisionId !== undefined && (current?.binding.revisionId ?? null) !== options.expectedRevisionId) {
    throw new StudioScenarioError('stale', 'Lo scenario è stato modificato altrove. Riaprilo prima di salvare.');
  }
  // Bozza e validazione PRIMA di ogni cambiamento persistente: un errore non
  // congela l'originale e non sposta il puntatore (il nuovo tentativo resta valido).
  const revision = stageScenarioRevision(id, dir => {
    if (options.mode === 'update' && current) copyPackage(current.binding.directory, dir);
    write(dir, current?.preset ?? null);
    validatePackage(dir, id);
    if (options.mode === 'replace' && current
      && fs.existsSync(path.join(current.binding.directory, 'simulation'))
      && !fs.existsSync(path.join(dir, 'simulation'))) {
      throw new StudioScenarioError('invalid',
        'Lo scenario ha un catalogo di simulazione: il pacchetto importato deve includere la cartella simulation/.');
    }
  });
  // Prima modifica di uno scenario distribuito: solo ora si congela l'originale.
  const base = current ? ensureOriginalScenarioRevision(current.binding) : null;
  publishScenarioRevision(revision, base
    ? { expectedActiveRevisionId: base.revisionId }
    : { baseline: revision, expectedActiveRevisionId: null });
  return studioScenario(id)!.preset;
}

export type PublicationAction = 'archive' | 'restore' | 'original';

export function changeScenarioPublication(id: string, action: PublicationAction): ScenarioPublication {
  const current = studioScenario(id);
  if (!current) throw new StudioScenarioError('not_found', 'Scenario non trovato.');
  ensureOriginalScenarioRevision(current.binding);
  if (action === 'archive') return setScenarioArchived(id, true);
  if (action === 'restore') return setScenarioArchived(id, false);
  return restoreScenarioBaseline(id);
}

export function studioPublicationState(id: string): { archived: boolean; revisionId: string | null; canRestoreOriginal: boolean } {
  const entry = scenarioPublication(id);
  return {
    archived: entry?.archived ?? false,
    revisionId: entry?.activeRevisionId ?? null,
    canRestoreOriginal: Boolean(entry?.baselineRevisionId && entry.baselineRevisionId !== entry.activeRevisionId),
  };
}
