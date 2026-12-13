'use strict';
/**
 * Metadati di build condivisi (Task A).
 * =====================================
 * Un solo modo di risolvere ID e data UTC per backend e frontend:
 *   - `WORLD_STORY_BUILD_ID` dichiarato (CI / build locale) prevale;
 *   - altrimenti short SHA di git, altrimenti `dev`;
 *   - `WORLD_STORY_BUILD_TIME` dichiarato (ISO) prevale, altrimenti «adesso».
 *
 * La stessa data viene passata a entrambe le build dal root `npm run build`,
 * così due artefatti dello stesso giro condividono la ricevuta temporale.
 * Le funzioni sono pure rispetto all'ambiente ricevuto: i test possono
 * dichiarare ID e data senza dipendere dall'orologio.
 */
const { execFileSync } = require('node:child_process');

const MAX_ID_LENGTH = 128;
const NONIDENTIFYING_BUILD_IDS = new Set(['dev', 'unknown']);

function normalizeBuildId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ID_LENGTH) return null;
  // Nessun carattere di controllo: l'ID finisce in JSON e in una pagina.
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

function isIdentifyingBuildId(value) {
  const id = normalizeBuildId(value);
  return id !== null && !NONIDENTIFYING_BUILD_IDS.has(id.toLowerCase());
}

function normalizeBuiltAt(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString();
}

function gitShortSha() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || null;
  } catch {
    return null;
  }
}

function resolveBuildMetadata(env = process.env, now = () => new Date()) {
  // Un ID dichiarato ma non identificante (`dev`/`unknown`) non è una release:
  // si prova lo short SHA, così un artefatto reale non nasce con un segnaposto.
  const declared = isIdentifyingBuildId(env.WORLD_STORY_BUILD_ID)
    ? normalizeBuildId(env.WORLD_STORY_BUILD_ID)
    : null;
  const id = declared || normalizeBuildId(gitShortSha()) || 'dev';
  const builtAt = normalizeBuiltAt(env.WORLD_STORY_BUILD_TIME) || now().toISOString();
  return { id, builtAt };
}

module.exports = {
  MAX_ID_LENGTH,
  NONIDENTIFYING_BUILD_IDS,
  normalizeBuildId,
  isIdentifyingBuildId,
  normalizeBuiltAt,
  resolveBuildMetadata,
};
