/**
 * Identità della bundle e stato di allineamento con l'API (Task A).
 * =================================================================
 * La bundle porta con sé ID e data UTC iniettati da Vite
 * (`__WORLD_STORY_BUILD__`, sorgente `WORLD_STORY_BUILD_ID` /
 * `WORLD_STORY_BUILD_TIME`). Questo modulo li normalizza e confronta con
 * `/api/health`, senza mai inventare un allineamento:
 *
 *   - `match`     bundle e frontend servito coincidono **e** il backend
 *                 dichiara una ricevuta/manifest che lo prova;
 *   - `mismatch`  gli ID divergono (bundle vecchia in cache, deploy misto);
 *   - `unknown`   campi assenti, legacy o artefatto senza prova;
 *   - `offline`   nessuna risposta dall'API.
 *
 * È un modulo puro: nessuna fetch, nessun DOM. Il componente lo usa; i test
 * possono passargli payload arbitrari.
 */

export type BuildAlignment = 'match' | 'mismatch' | 'unknown' | 'offline';
export type BuildSourceMatch = 'same' | 'different' | 'unknown';

export interface EmbeddedBuild {
  /** ID della bundle aperta nel browser; `'unknown'` se non dichiarato. */
  id: string;
  /** Data UTC ISO della bundle; `null` se assente o non valida. */
  builtAt: string | null;
}

export interface ApiBuildSummary {
  backend: string | null;
  backendAt: string | null;
  frontend: string | null;
  frontendAt: string | null;
}

export interface BuildStatusView {
  frontend: EmbeddedBuild;
  api: ApiBuildSummary | null;
  alignment: BuildAlignment;
  label: string;
  detail: string;
}

interface HealthSummary {
  api: ApiBuildSummary;
  artifactMatch: 'match' | 'mismatch' | 'unknown';
  sourceMatch: BuildSourceMatch;
  backendSource: string | null;
  frontendSource: string | null;
  hasBuild: boolean;
}

declare const __WORLD_STORY_BUILD__: unknown;

const MAX_BUILD_ID_LENGTH = 128;
const NONIDENTIFYING_BUILD_IDS = new Set(['dev', 'unknown']);

function normalizeId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_BUILD_ID_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

/** `dev`/`unknown` sono segnaposto: visibili, ma non identificano un artefatto. */
function isIdentifyingId(value: string | null): value is string {
  return value !== null && !NONIDENTIFYING_BUILD_IDS.has(value.toLowerCase());
}

function normalizeAt(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function embeddedValue(): unknown {
  try {
    // `typeof` è sicuro anche quando Vite non ha applicato il define (test, SSR).
    return typeof __WORLD_STORY_BUILD__ === 'undefined' ? undefined : __WORLD_STORY_BUILD__;
  } catch {
    return undefined;
  }
}

/** Normalizza i metadati incorporati; un valore assente resta `unknown`. */
export function embeddedBuild(value: unknown = embeddedValue()): EmbeddedBuild {
  const data = record(value);
  const id = normalizeId(data?.id);
  // Senza un ID valido l'intero blocco non è una prova: non si mostra una
  // data che sembrerebbe appartenere a un artefatto identificato.
  if (!id) return { id: 'unknown', builtAt: null };
  return { id, builtAt: normalizeAt(data?.builtAt) };
}

function summarize(payload: unknown): HealthSummary | null {
  const root = record(payload);
  if (!root) return null;
  const build = record(root.build);
  if (!build) return null;
  const artifacts = record(root.artifacts);
  const backendArtifact = record(artifacts?.backend);
  const frontendArtifact = record(artifacts?.frontend);
  const declaredMatch = artifacts?.match;
  const declaredSourceMatch = artifacts?.sameSource;
  return {
    api: {
      backend: normalizeId(build.backend),
      backendAt: normalizeAt(backendArtifact?.builtAt),
      frontend: normalizeId(build.frontend),
      frontendAt: normalizeAt(frontendArtifact?.builtAt),
    },
    artifactMatch: declaredMatch === 'match' || declaredMatch === 'mismatch' ? declaredMatch : 'unknown',
    sourceMatch:
      declaredSourceMatch === 'same' || declaredSourceMatch === 'different'
        ? declaredSourceMatch
        : 'unknown',
    backendSource: typeof backendArtifact?.source === 'string' ? backendArtifact.source : null,
    frontendSource: typeof frontendArtifact?.source === 'string' ? frontendArtifact.source : null,
    hasBuild: true,
  };
}

function unknownView(frontend: EmbeddedBuild, api: ApiBuildSummary | null, detail: string): BuildStatusView {
  return { frontend, api, alignment: 'unknown', label: 'non verificabile', detail };
}

/**
 * Confronta la bundle con `/api/health`.
 * `health === null` significa richiesta fallita (offline), non payload vuoto.
 */
export function buildStatus(frontend: EmbeddedBuild, health: unknown): BuildStatusView {
  if (health === null) {
    return {
      frontend,
      api: null,
      alignment: 'offline',
      label: 'API non raggiungibile',
      detail: 'Nessuna risposta da /api/health.',
    };
  }

  const summary = summarize(health);
  if (!summary) {
    return unknownView(frontend, null, 'L’API non pubblica dati di versione.');
  }

  const { api, artifactMatch, sourceMatch, backendSource, frontendSource } = summary;
  if (!isIdentifyingId(frontend.id)) {
    return unknownView(frontend, api, 'La bundle non dichiara una versione identificabile.');
  }
  if (!isIdentifyingId(api.backend)) {
    return unknownView(frontend, api, 'L’API non dichiara una versione identificabile.');
  }
  if (api.frontend === null) {
    return unknownView(frontend, api, 'L’API non dichiara il frontend servito.');
  }
  if (!isIdentifyingId(api.frontend)) {
    return unknownView(frontend, api, 'L’API dichiara il frontend servito con un ID non identificabile.');
  }

  // Un vecchio `build-id.txt` (o un env) non è una prova: né verde né rosso.
  // Senza un manifest frontend e una ricevuta backend l'esito resta ignoto.
  if (frontendSource !== 'manifest' || backendSource !== 'artifact') {
    return unknownView(
      frontend,
      api,
      'Manca una ricevuta/manifest che provi l’identità degli artefatti.',
    );
  }

  if (frontend.id !== api.frontend) {
    return {
      frontend,
      api,
      alignment: 'mismatch',
      label: 'disallineata',
      detail: `Interfaccia ${frontend.id}, API servita ${api.frontend}.`,
    };
  }

  if (sourceMatch === 'different' || artifactMatch === 'mismatch') {
    return {
      frontend,
      api,
      alignment: 'mismatch',
      label: 'disallineata',
      detail: `API: backend ${api.backend}, frontend ${api.frontend}.`,
    };
  }

  if (artifactMatch !== 'match' || sourceMatch !== 'same') {
    return unknownView(
      frontend,
      api,
      'Stessa sorgente, ma build diverse o data assente: non è la prova dello stesso artefatto.',
    );
  }

  // La data incorporata nella bundle deve coincidere con quella del manifest
  // servito: è la prova che il browser ha lo stesso artefatto del server.
  if (!frontend.builtAt || !api.frontendAt) {
    return unknownView(
      frontend,
      api,
      'Manca la data di build della bundle o del manifest servito.',
    );
  }
  if (frontend.builtAt !== api.frontendAt) {
    return {
      frontend,
      api,
      alignment: 'mismatch',
      label: 'disallineata',
      detail: `Stessa versione ${frontend.id}, ma date di build diverse: la bundle aperta non è quella servita.`,
    };
  }

  return {
    frontend,
    api,
    alignment: 'match',
    label: 'allineata',
    detail: 'Bundle e API provengono dallo stesso artefatto.',
  };
}

/** Data leggibile in UTC; `null` se assente o non valida. */
export function formatBuildDate(value: string | null): string | null {
  const iso = normalizeAt(value);
  if (!iso) return null;
  return `${new Date(iso).toLocaleString('it-IT', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  })} UTC`;
}
