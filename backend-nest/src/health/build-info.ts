/**
 * Q02 µ3 / Task A — Informazioni di build/versione per health.
 * =========================================================
 * Espone build ID (backend e frontend), schema dati e `modelVersion` dei
 * cataloghi dichiarati, **senza mai includere segreti** (token proprietario,
 * chiavi LLM, percorsi sensibili).
 *
 * Sorgenti, tutte innocue e deterministiche:
 *  - build ID/data backend: la **ricevuta dell'artefatto**
 *    `dist/build-receipt.json`, scritta dal build accanto al codice compilato.
 *    L'ambiente (`WORLD_STORY_BUILD_ID`) resta solo un ripiego legacy quando
 *    la ricevuta non esiste: un env in disaccordo con l'artefatto non vince.
 *    Una ricevuta malformata o una data non valida diventa `unknown`, mai un
 *    allineamento dichiarato senza prova.
 *  - build ID frontend: il manifest della build **servita**
 *    (`frontend/dist/build-manifest.json`), poi il vecchio `build-id.txt`,
 *    poi l'handle esplicito `WORLD_STORY_FRONTEND_BUILD_ID`. Il backend non
 *    deduce mai il proprio ID dalla cartella del frontend.
 *  - schema: versione dello snapshot economico (costante di dominio) + stato
 *    reale del database (`PRAGMA user_version`, numero di tabelle).
 *  - modelVersion: `id@version` dei cataloghi presenti in `data/presets`.
 *
 * Contratto: `build.backend`/`build.frontend` restano le stringhe leggibili dai
 * client esistenti (`frontend` può essere `null`). Date, fonte e verdetto di
 * allineamento vivono nel blocco additivo `artifacts`.
 */
import fs from 'node:fs';
import path from 'node:path';
import db from '../database';
import { ownerAuthMode, type OwnerAuthMode } from '../security/owner-guard';

/** Versione dello snapshot economico (open_pax_economy). */
export const ECONOMY_SNAPSHOT_VERSION = 1;

const MAX_BUILD_ID_LENGTH = 128;

/** Schema delle ricevute/manifest scritti dai build (Task A). */
export const BUILD_SCHEMA_VERSION = 1;

/** ID che non identificano un artefatto: mai una prova di allineamento. */
const NONIDENTIFYING_BUILD_IDS = new Set(['dev', 'unknown']);

export type BuildSource = 'artifact' | 'manifest' | 'legacy' | 'unknown';
export type BuildMatch = 'match' | 'mismatch' | 'unknown';
/** Stesso ID sorgente, indipendentemente dalla data (build indipendenti). */
export type BuildSourceMatch = 'same' | 'different' | 'unknown';
export type BuildArtifactKind = 'backend' | 'frontend';

export interface BuildIdentity {
  /** ID normalizzato, oppure `null` quando non esiste una prova leggibile. */
  id: string | null;
  /** Data UTC ISO dell'artefatto, oppure `null` se non dichiarata/valida. */
  builtAt: string | null;
  source: BuildSource;
}

export interface BuildArtifacts {
  backend: BuildIdentity;
  frontend: BuildIdentity;
  /** Risponde a una domanda diversa da `match`: stesso ID, anche se le build sono separate. */
  sameSource: BuildSourceMatch;
  match: BuildMatch;
}

export interface CatalogModelVersion {
  id: string;
  version: number;
  mode: string;
  declaration: string;
}

export interface BuildInfo {
  status: 'ok';
  timestamp: string;
  build: { backend: string; frontend: string | null };
  artifacts: BuildArtifacts;
  schema: { economySnapshot: number; database: { userVersion: number; tables: number } };
  modelVersions: CatalogModelVersion[];
  auth: OwnerAuthMode;
  api: { base: '/api'; sameOrigin: true };
}

function firstExisting(candidates: string[]): string | null {
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) return candidate;
    } catch {
      /* percorso non leggibile: si prova il successivo */
    }
  }
  return null;
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** ID build: stringa non vuota, senza caratteri di controllo, entro un limite. */
export function normalizeBuildId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_BUILD_ID_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Un ID è identificante solo se non è un segnaposto (`dev`/`unknown`).
 * Il valore resta visibile per compatibilità, ma non può provare un match.
 */
export function isIdentifyingBuildId(value: unknown): value is string {
  const id = normalizeBuildId(value);
  return id !== null && !NONIDENTIFYING_BUILD_IDS.has(id.toLowerCase());
}

/** Data UTC ISO, oppure `null` se assente o non interpretabile. */
export function normalizeBuiltAt(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

export interface BuildReceiptExpectation {
  artifact: BuildArtifactKind;
  schemaVersion?: number;
}

/**
 * Ricevuta/manifest: JSON con tipo, schema, `id` e `builtAt` validi. Accetta
 * testo o valore già parsato; qualunque forma inattesa restituisce `null`
 * (mai un throw).
 *
 * Il tipo è obbligatorio: una ricevuta backend non può essere scambiata per un
 * manifest frontend (o viceversa) solo perché ha id/data plausibili.
 */
export function parseBuildReceipt(
  raw: unknown,
  expected: BuildReceiptExpectation = { artifact: 'backend', schemaVersion: BUILD_SCHEMA_VERSION },
): { id: string; builtAt: string } | null {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.artifact !== expected.artifact) return null;
  if (record.schemaVersion !== (expected.schemaVersion ?? BUILD_SCHEMA_VERSION)) return null;
  const id = normalizeBuildId(record.id);
  const builtAt = normalizeBuiltAt(record.builtAt);
  if (!id || !builtAt) return null;
  return { id, builtAt };
}

/**
 * Percorsi candidati del frontend **servito** (stesso processo o copia locale).
 * In esecuzione compilata `__dirname` è `backend-nest/dist/health`; in test è
 * `backend-nest/src/health`: entrambi i percorsi restano innocui.
 */
function frontendCandidates(fileName: string): string[] {
  return [
    path.resolve(__dirname, '../../frontend/dist', fileName),
    path.resolve(__dirname, '../../../frontend/dist', fileName),
    path.resolve(process.cwd(), 'frontend/dist', fileName),
    path.resolve(process.cwd(), '../frontend/dist', fileName),
  ];
}

function readFirstText(files: string[]): string | null {
  const file = firstExisting(files);
  return file ? readText(file) : null;
}

/**
 * Identità del backend che sta eseguendo questo codice.
 *
 * Precedenza: ricevuta dell'artefatto → ripiego legacy env/`dev`.
 * Un handle esplicito (`WORLD_STORY_BUILD_RECEIPT`) puntato a un file assente
 * è un errore di composizione dell'artefatto: `unknown`, non un finto `dev`.
 */
export function backendIdentity(
  env: NodeJS.ProcessEnv = process.env,
  receiptPath?: string,
): BuildIdentity {
  const explicit = (env.WORLD_STORY_BUILD_RECEIPT ?? '').trim();
  const file = receiptPath ?? (explicit
    ? path.resolve(explicit)
    : path.resolve(__dirname, '../build-receipt.json'));

  const text = readText(file);
  if (text !== null) {
    const receipt = parseBuildReceipt(text, { artifact: 'backend' });
    return receipt
      ? { ...receipt, source: 'artifact' }
      : { id: null, builtAt: null, source: 'unknown' };
  }

  // Handle richiesto esplicitamente ma assente: nessuna prova, nessun ripiego.
  if (!receiptPath && explicit) return { id: null, builtAt: null, source: 'unknown' };

  return {
    id: normalizeBuildId(env.WORLD_STORY_BUILD_ID) ?? 'dev',
    builtAt: normalizeBuiltAt(env.WORLD_STORY_BUILD_TIME),
    source: 'legacy',
  };
}

/**
 * Identità del frontend che il backend serve (o che l'operatore dichiara).
 *
 * Precedenza: manifest dell'artefatto → vecchio `build-id.txt` → handle env.
 * Un manifest malformato non viene spacciato per valido: si prova il ripiego
 * legacy e, se non c'è, la fonte resta `unknown`.
 */
export function frontendIdentity(
  env: NodeJS.ProcessEnv = process.env,
  options: { manifestPath?: string; legacyFile?: string } = {},
): BuildIdentity {
  // Handle espliciti di deployment/test: se dichiarati, sono l'unica fonte
  // locale (non si ricade silenziosamente su una dist altrui o più vecchia).
  const declaredManifest = (env.WORLD_STORY_FRONTEND_MANIFEST ?? '').trim();
  const declaredLegacy = (env.WORLD_STORY_FRONTEND_BUILD_ID_FILE ?? '').trim();
  const manifestFiles = options.manifestPath
    ? [options.manifestPath]
    : declaredManifest
      ? [path.resolve(declaredManifest)]
      : frontendCandidates('build-manifest.json');
  const legacyFiles = options.legacyFile
    ? [options.legacyFile]
    : declaredLegacy
      ? [path.resolve(declaredLegacy)]
      : declaredManifest
        // Handle esplicito dichiarato: niente ripiego silenzioso su una dist
        // locale che potrebbe essere vecchia (deploy separato).
        ? []
        : frontendCandidates('build-id.txt');

  const manifestText = readFirstText(manifestFiles);
  if (manifestText !== null) {
    const manifest = parseBuildReceipt(manifestText, { artifact: 'frontend' });
    if (manifest) return { ...manifest, source: 'manifest' };
    // Handle esplicito presente ma malformato: nessun ripiego silenzioso su
    // una dist/ID diversi da quelli che l'operatore voleva pubblicare.
    if (!options.manifestPath && declaredManifest) {
      return { id: null, builtAt: null, source: 'unknown' };
    }
  }

  const legacyText = readFirstText(legacyFiles);
  const legacyId = normalizeBuildId(legacyText);
  if (legacyId) {
    return {
      id: legacyId,
      builtAt: normalizeBuiltAt(env.WORLD_STORY_FRONTEND_BUILD_TIME),
      source: 'legacy',
    };
  }

  const envId = normalizeBuildId(env.WORLD_STORY_FRONTEND_BUILD_ID);
  if (envId) {
    return {
      id: envId,
      builtAt: normalizeBuiltAt(env.WORLD_STORY_FRONTEND_BUILD_TIME),
      source: 'legacy',
    };
  }

  return { id: null, builtAt: null, source: 'unknown' };
}

/**
 * Stesso ID sorgente? È una domanda **separata** dall'allineamento: due build
 * indipendenti dello stesso commit hanno lo stesso ID ma date diverse.
 */
export function buildSourceMatch(backend: BuildIdentity, frontend: BuildIdentity): BuildSourceMatch {
  if (backend.source !== 'artifact' || frontend.source !== 'manifest') return 'unknown';
  if (!isIdentifyingBuildId(backend.id) || !isIdentifyingBuildId(frontend.id)) return 'unknown';
  return backend.id === frontend.id ? 'same' : 'different';
}

/**
 * Allineamento dichiarato **solo** quando entrambe le identità provengono da
 * un artefatto, gli ID sono identificanti e coincidono **e** le date UTC
 * coincidono: la data è la prova che si tratta dello stesso giro di build e
 * non di due build indipendenti dello stesso commit. Fonti legacy, date
 * assenti o ID sentinella (`dev`/`unknown`) non provano nulla.
 */
export function buildMatch(backend: BuildIdentity, frontend: BuildIdentity): BuildMatch {
  const sourceMatch = buildSourceMatch(backend, frontend);
  if (sourceMatch === 'different') return 'mismatch';
  if (sourceMatch !== 'same') return 'unknown';
  if (!backend.builtAt || !frontend.builtAt) return 'unknown';
  return backend.builtAt === frontend.builtAt ? 'match' : 'unknown';
}

/** @deprecated usare `backendIdentity`; mantenuto per i chiamanti esistenti. */
export function backendBuildId(env: NodeJS.ProcessEnv = process.env): string {
  return backendIdentity(env).id ?? 'unknown';
}

/** @deprecated usare `frontendIdentity`; mantenuto per i chiamanti esistenti. */
export function frontendBuildId(env: NodeJS.ProcessEnv = process.env): string | null {
  return frontendIdentity(env).id;
}

/** Cataloghi dichiarati, letti dai manifest (economici: nessun caricamento completo). */
export function catalogModelVersions(): CatalogModelVersion[] {
  const presetsDir = firstExisting([
    path.resolve(__dirname, '../../data/presets'),
    path.resolve(__dirname, '../../../data/presets'),
    path.resolve(process.cwd(), 'data/presets'),
    path.resolve(process.cwd(), 'backend-nest/data/presets'),
  ]);
  if (!presetsDir) return [];
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(presetsDir);
  } catch {
    return [];
  }
  const versions: CatalogModelVersion[] = [];
  for (const entry of entries.sort()) {
    const manifestPath = path.join(presetsDir, entry, 'simulation', 'manifest.json');
    try {
      if (!fs.existsSync(manifestPath)) continue;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
      if (typeof manifest.id !== 'string' || typeof manifest.version !== 'number') continue;
      versions.push({
        id: manifest.id,
        version: manifest.version,
        mode: typeof manifest.mode === 'string' ? manifest.mode : 'unknown',
        declaration: typeof manifest.declaration === 'string' ? manifest.declaration : 'unknown',
      });
    } catch {
      /* manifest illeggibile: non deve abbattere l'health */
    }
  }
  return versions;
}

function databaseSchema(): { userVersion: number; tables: number } {
  try {
    const userVersion = Number(db.pragma('user_version', { simple: true })) || 0;
    const row = db
      .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'")
      .get() as { n?: number } | undefined;
    return { userVersion, tables: Number(row?.n) || 0 };
  } catch {
    return { userVersion: 0, tables: 0 };
  }
}

export function buildInfo(env: NodeJS.ProcessEnv = process.env): BuildInfo {
  const backend = backendIdentity(env);
  const frontend = frontendIdentity(env);
  return {
    status: 'ok',
    timestamp: new Date().toISOString(),
    build: {
      backend: backend.id ?? 'unknown',
      frontend: frontend.id,
    },
    artifacts: {
      backend,
      frontend,
      sameSource: buildSourceMatch(backend, frontend),
      match: buildMatch(backend, frontend),
    },
    schema: { economySnapshot: ECONOMY_SNAPSHOT_VERSION, database: databaseSchema() },
    modelVersions: catalogModelVersions(),
    auth: ownerAuthMode(env),
    api: { base: '/api', sameOrigin: true },
  };
}
