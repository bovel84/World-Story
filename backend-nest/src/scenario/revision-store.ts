import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import db from '../database';
import { PRESET_ID_RE } from '../utils/preset-loader';

export interface ScenarioRevision {
  id: string;
  scenarioId: string;
  directory: string;
}

export interface ScenarioPublication {
  scenarioId: string;
  baselineRevisionId: string | null;
  activeRevisionId: string;
  archived: boolean;
}

const REVISION_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function revisionRoot(): string {
  // Accanto al database che le referenzia: ogni DB ha il proprio archivio.
  return path.resolve(process.env.WORLD_STORY_SCENARIO_ARCHIVE?.trim()
    || path.join(path.dirname(db.name), `${path.basename(db.name)}.scenario-revisions`));
}

function validateId(scenarioId: string): void {
  if (!PRESET_ID_RE.test(scenarioId)) throw new Error('ID scenario non valido.');
}

type PublicationRow = Omit<ScenarioPublication, 'archived'> & { archived: number };
const publicationFields = 'scenario_id scenarioId, baseline_revision_id baselineRevisionId, active_revision_id activeRevisionId, archived';
function publication(row: PublicationRow): ScenarioPublication {
  return { ...row, archived: row.archived === 1 };
}

export function scenarioPublication(scenarioId: string): ScenarioPublication | null {
  const row = db.prepare(`SELECT ${publicationFields} FROM scenario_publications WHERE scenario_id = ?`)
    .get(scenarioId) as PublicationRow | undefined;
  return row ? publication(row) : null;
}

export function listScenarioPublications(): ScenarioPublication[] {
  return (db.prepare(`SELECT ${publicationFields} FROM scenario_publications ORDER BY scenario_id`).all() as PublicationRow[])
    .map(publication);
}

export function scenarioRevision(id: string): ScenarioRevision | null {
  if (!REVISION_ID.test(id)) return null;
  const row = db.prepare('SELECT scenario_id FROM scenario_revisions WHERE id = ?').get(id) as { scenario_id: string } | undefined;
  if (!row) return null;
  return { id, scenarioId: row.scenario_id, directory: path.join(revisionRoot(), id) };
}

/** Il popolamento e la validazione chiamati qui devono terminare prima di rendere visibile il pacchetto. */
export function stageScenarioRevision(scenarioId: string, populate: (directory: string) => void): ScenarioRevision {
  validateId(scenarioId);
  const root = revisionRoot();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const staging = fs.mkdtempSync(path.join(root, '.stage-'));
  const id = randomUUID();
  const directory = path.join(root, id);
  try {
    populate(staging);
    const manifest = JSON.parse(fs.readFileSync(path.join(staging, 'preset.json'), 'utf8'));
    if (manifest?.id !== scenarioId) throw new Error('ID del pacchetto diverso dallo scenario.');
    fs.renameSync(staging, directory);
    // In caso di errore SQLite la directory resta non raggiungibile: non si
    // tenta di cancellare un pacchetto già rinominato come revisione.
    db.prepare('INSERT INTO scenario_revisions (id, scenario_id) VALUES (?, ?)').run(id, scenarioId);
    return { id, scenarioId, directory };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

export function publishScenarioRevision(revision: ScenarioRevision, options: {
  baseline?: ScenarioRevision;
  expectedActiveRevisionId?: string | null;
} = {}): ScenarioPublication {
  const { scenarioId, id } = revision;
  return db.transaction(() => {
    const stored = scenarioRevision(id);
    if (!stored || stored.scenarioId !== scenarioId || !fs.existsSync(path.join(stored.directory, 'preset.json'))) {
      throw new Error('Revisione dello scenario non disponibile.');
    }
    const current = scenarioPublication(scenarioId);
    if (options.expectedActiveRevisionId !== undefined
      && (current?.activeRevisionId ?? null) !== options.expectedActiveRevisionId) {
      throw new Error('La versione attiva è cambiata. Riapri lo scenario prima di pubblicare.');
    }
    db.prepare(`INSERT INTO scenario_publications (scenario_id, baseline_revision_id, active_revision_id)
                VALUES (?, ?, ?)
                ON CONFLICT (scenario_id) DO UPDATE SET active_revision_id = excluded.active_revision_id`)
      .run(scenarioId, current?.baselineRevisionId ?? options.baseline?.id ?? null, id);
    return scenarioPublication(scenarioId)!;
  })();
}

export function setScenarioArchived(scenarioId: string, archived: boolean): ScenarioPublication {
  if (!db.prepare('UPDATE scenario_publications SET archived = ? WHERE scenario_id = ?').run(archived ? 1 : 0, scenarioId).changes) {
    throw new Error('Scenario non presente nel registro di pubblicazione.');
  }
  return scenarioPublication(scenarioId)!;
}

export function restoreScenarioBaseline(scenarioId: string): ScenarioPublication {
  return db.transaction(() => {
    const current = scenarioPublication(scenarioId);
    const baseline = current?.baselineRevisionId ? scenarioRevision(current.baselineRevisionId) : null;
    if (!baseline || !fs.existsSync(path.join(baseline.directory, 'preset.json'))) {
      throw new Error('Versione originale non disponibile.');
    }
    db.prepare('UPDATE scenario_publications SET active_revision_id = baseline_revision_id WHERE scenario_id = ?').run(scenarioId);
    return scenarioPublication(scenarioId)!;
  })();
}
