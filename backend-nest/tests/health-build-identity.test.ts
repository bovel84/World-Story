/**
 * Identità di build degli artefatti (Task A).
 * ==========================================
 * La verifica nasce da un difetto reale: `/api/health` riportava
 * `backend: "dev"` anche quando il processo eseguiva una release compilata,
 * perché l'ID veniva letto solo dall'ambiente di lancio. Qui si fissa il
 * contratto:
 *   - la ricevuta scritta accanto all'artefatto (`dist/build-receipt.json`) è
 *     la fonte autorevole del proprio ID e della propria data UTC;
 *   - un `WORLD_STORY_BUILD_ID` in ambiente non può smentire l'artefatto;
 *   - ricevuta assente = eredità leggibile (`WORLD_STORY_BUILD_ID` o `dev`);
 *   - ricevuta malformata o data non valida = `unknown`, mai un allineamento
 *     dichiarato senza prova;
 *   - `build.backend`/`build.frontend` restano stringhe leggibili dai vecchi
 *     client; date e mismatch vivono in `artifacts`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const dbPath = path.join(os.tmpdir(), `ws-build-identity-${process.pid}-${Date.now()}.db`);
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-build-identity-'));
const previousDb = process.env.OPEN_PAX_DB_PATH;

let mod: typeof import('../src/health/build-info');

function writeJson(name: string, value: unknown): string {
  const file = path.join(workDir, name);
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
}

function writeText(name: string, value: string): string {
  const file = path.join(workDir, name);
  fs.writeFileSync(file, value);
  return file;
}

function missing(name: string): string {
  return path.join(workDir, name);
}

/** Ambiente minimo: nessun override implicito del processo di test. */
function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return { ...overrides } as NodeJS.ProcessEnv;
}

beforeAll(async () => {
  process.env.OPEN_PAX_DB_PATH = dbPath;
  const { initDatabase } = await import('../src/database');
  initDatabase();
  mod = await import('../src/health/build-info');
});

afterAll(() => {
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) fs.rmSync(file, { force: true });
  fs.rmSync(workDir, { recursive: true, force: true });
  if (previousDb === undefined) delete process.env.OPEN_PAX_DB_PATH;
  else process.env.OPEN_PAX_DB_PATH = previousDb;
});

describe('ricevuta backend', () => {
  it('preferisce la ricevuta dell’artefatto a un ID dichiarato in ambiente', () => {
    const receipt = writeJson('backend-artifact.json', {
      artifact: 'backend',
      schemaVersion: 1,
      id: 'artifact-a',
      builtAt: '2026-12-13T10:20:30Z',
    });

    const identity = mod.backendIdentity(
      env({ WORLD_STORY_BUILD_ID: 'env-b', WORLD_STORY_BUILD_RECEIPT: receipt }),
    );

    expect(identity).toEqual({
      id: 'artifact-a',
      builtAt: '2026-12-13T10:20:30.000Z',
      source: 'artifact',
    });
  });

  it('senza ricevuta conserva il percorso legacy (env, poi dev)', () => {
    expect(
      mod.backendIdentity(env({ WORLD_STORY_BUILD_ID: 'env-legacy' }), missing('no-receipt.json')),
    ).toEqual({ id: 'env-legacy', builtAt: null, source: 'legacy' });

    expect(mod.backendIdentity(env(), missing('no-receipt.json'))).toEqual({
      id: 'dev',
      builtAt: null,
      source: 'legacy',
    });
  });

  it('una ricevuta malformata diventa unknown, non "dev" né l’ID in ambiente', () => {
    for (const [name, raw] of [
      ['broken-json.json', '{not json'],
      ['wrong-shape.json', JSON.stringify({ id: 42, builtAt: '2026-12-13T10:00:00Z' })],
      ['missing-id.json', JSON.stringify({ builtAt: '2026-12-13T10:00:00Z' })],
      ['array.json', JSON.stringify(['artifact-a'])],
    ] as const) {
      const receipt = writeText(name, raw);
      expect(
        mod.backendIdentity(env({ WORLD_STORY_BUILD_ID: 'env-shadow' }), receipt),
        name,
      ).toEqual({ id: null, builtAt: null, source: 'unknown' });
    }
  });

  it('rifiuta una data non valida invece di fingersi datata', () => {
    const receipt = writeJson('bad-date.json', {
      artifact: 'backend',
      schemaVersion: 1,
      id: 'artifact-a',
      builtAt: 'not-a-date',
    });
    expect(mod.backendIdentity(env(), receipt)).toEqual({ id: null, builtAt: null, source: 'unknown' });
    expect(
      mod.parseBuildReceipt(
        JSON.stringify({ artifact: 'backend', schemaVersion: 1, id: 'a', builtAt: 'not-a-date' }),
        { artifact: 'backend' },
      ),
    ).toBeNull();
    expect(
      mod.parseBuildReceipt(
        '{"artifact":"backend","schemaVersion":1,"id":"a","builtAt":"2026-12-13"}',
        { artifact: 'backend' },
      ),
    ).toEqual({
      id: 'a',
      builtAt: '2026-12-13T00:00:00.000Z',
    });
  });

  it('valida tipo e schema dell’artefatto, non solo id/data', () => {
    const base = { id: 'artifact-a', builtAt: '2026-12-13T10:20:30Z' };
    expect(mod.parseBuildReceipt(JSON.stringify({ ...base }), { artifact: 'backend' })).toBeNull();
    expect(
      mod.parseBuildReceipt(
        JSON.stringify({ artifact: 'frontend', schemaVersion: 1, ...base }),
        { artifact: 'backend' },
      ),
    ).toBeNull();
    expect(
      mod.parseBuildReceipt(
        JSON.stringify({ artifact: 'backend', schemaVersion: 2, ...base }),
        { artifact: 'backend', schemaVersion: 1 },
      ),
    ).toBeNull();

    const wrongKind = writeJson('wrong-kind.json', { artifact: 'frontend', schemaVersion: 1, ...base });
    expect(mod.backendIdentity(env({ WORLD_STORY_BUILD_ID: 'env-shadow' }), wrongKind)).toEqual({
      id: null,
      builtAt: null,
      source: 'unknown',
    });
  });

  it('un handle esplicito ma assente è unknown, non un finto “dev”', () => {
    const identity = mod.backendIdentity(
      env({ WORLD_STORY_BUILD_RECEIPT: missing('missing-explicit.json'), WORLD_STORY_BUILD_ID: 'env' }),
    );
    expect(identity).toEqual({ id: null, builtAt: null, source: 'unknown' });
  });
});

describe('identità frontend servita', () => {
  it('preferisce il manifest dell’artefatto servito al vecchio build-id.txt e all’ambiente', () => {
    const manifest = writeJson('frontend-manifest.json', {
      artifact: 'frontend',
      schemaVersion: 1,
      id: 'artifact-a',
      builtAt: '2026-12-13T10:20:30Z',
    });
    const legacy = writeText('frontend-build-id.txt', 'legacy-file\n');

    const identity = mod.frontendIdentity(
      env({ WORLD_STORY_FRONTEND_BUILD_ID: 'env-c' }),
      { manifestPath: manifest, legacyFile: legacy },
    );

    expect(identity).toEqual({
      id: 'artifact-a',
      builtAt: '2026-12-13T10:20:30.000Z',
      source: 'manifest',
    });
  });

  it('un manifest malformato ricade sul build-id.txt legacy, con data assente', () => {
    const manifest = writeText('frontend-broken.json', '{oops');
    const legacy = writeText('frontend-legacy.txt', 'legacy-sha\n');
    expect(
      mod.frontendIdentity(env(), { manifestPath: manifest, legacyFile: legacy }),
    ).toEqual({ id: 'legacy-sha', builtAt: null, source: 'legacy' });
  });

  it('un manifest esplicito malformato o di tipo errato è unknown, senza ripieghi silenziosi', () => {
    const wrongKind = writeJson('frontend-wrong-kind.json', {
      artifact: 'backend',
      schemaVersion: 1,
      id: 'artifact-a',
      builtAt: '2026-12-13T10:20:30Z',
    });
    expect(
      mod.frontendIdentity(env({ WORLD_STORY_FRONTEND_MANIFEST: wrongKind, WORLD_STORY_FRONTEND_BUILD_ID: 'env-fe' })),
    ).toEqual({ id: null, builtAt: null, source: 'unknown' });

    expect(
      mod.frontendIdentity(env({
        WORLD_STORY_FRONTEND_MANIFEST: missing('frontend-explicit-missing.json'),
        WORLD_STORY_FRONTEND_BUILD_ID: 'env-fe',
      })),
    ).toEqual({ id: 'env-fe', builtAt: null, source: 'legacy' });
  });

  it('senza artefatto locale accetta l’handle esplicito, altrimenti unknown', () => {
    expect(
      mod.frontendIdentity(env({ WORLD_STORY_FRONTEND_BUILD_ID: 'env-fe' }), {
        manifestPath: missing('frontend-missing.json'),
        legacyFile: missing('frontend-missing.txt'),
      }),
    ).toEqual({ id: 'env-fe', builtAt: null, source: 'legacy' });

    expect(
      mod.frontendIdentity(env(), {
        manifestPath: missing('frontend-missing.json'),
        legacyFile: missing('frontend-missing.txt'),
      }),
    ).toEqual({ id: null, builtAt: null, source: 'unknown' });
  });
});

describe('allineamento dichiarato solo con prova', () => {
  const artifact = { id: 'a', builtAt: '2026-12-13T10:00:00.000Z', source: 'artifact' as const };
  const manifest = { id: 'a', builtAt: '2026-12-13T10:00:00.000Z', source: 'manifest' as const };
  const legacy = { id: 'a', builtAt: null, source: 'legacy' as const };

  it('artefatti con stesso ID e stessa data sono allineati; ID diversi sono disallineati', () => {
    expect(mod.buildMatch(artifact, manifest)).toBe('match');
    expect(mod.buildSourceMatch(artifact, manifest)).toBe('same');
    expect(mod.buildMatch(artifact, { ...manifest, id: 'b' })).toBe('mismatch');
    expect(mod.buildSourceMatch(artifact, { ...manifest, id: 'b' })).toBe('different');
  });

  it('stesso ID ma build indipendenti (date diverse) non è «allineato»', () => {
    const independent = { ...manifest, builtAt: '2026-12-13T11:00:00.000Z' };
    expect(mod.buildMatch(artifact, independent)).toBe('unknown');
    expect(mod.buildSourceMatch(artifact, independent)).toBe('same');
  });

  it('senza date non si dichiara né allineamento né disallineamento', () => {
    expect(mod.buildMatch({ ...artifact, builtAt: null }, { ...manifest, builtAt: null })).toBe('unknown');
    expect(mod.buildMatch({ ...artifact, builtAt: null }, manifest)).toBe('unknown');
    expect(mod.buildMatch(artifact, { ...manifest, builtAt: null })).toBe('unknown');
  });

  it('un ID sentinella («dev»/«unknown») non è un’identità e non può allineare', () => {
    for (const id of ['dev', 'unknown', 'DEV', 'Unknown']) {
      expect(mod.buildMatch({ ...artifact, id }, { ...manifest, id }), id).toBe('unknown');
      expect(mod.buildSourceMatch({ ...artifact, id }, { ...manifest, id }), id).toBe('unknown');
    }
  });

  it('le fonti legacy non provano l’allineamento', () => {
    expect(mod.buildMatch(legacy, manifest)).toBe('unknown');
    expect(mod.buildMatch(artifact, legacy)).toBe('unknown');
    expect(mod.buildMatch(legacy, legacy)).toBe('unknown');
    expect(mod.buildMatch({ ...artifact, id: null }, manifest)).toBe('unknown');
  });
});

describe('payload /api/health', () => {
  it('mantiene build.backend/frontend e aggiunge artefatti e mismatch', () => {
    const backendReceipt = writeJson('payload-backend.json', {
      artifact: 'backend',
      schemaVersion: 1,
      id: 'same-a',
      builtAt: '2026-12-13T10:00:00Z',
    });
    const frontendManifest = writeJson('payload-frontend.json', {
      artifact: 'frontend',
      schemaVersion: 1,
      id: 'same-a',
      builtAt: '2026-12-13T10:00:00Z',
    });

    const info = mod.buildInfo(
      env({
        WORLD_STORY_BUILD_RECEIPT: backendReceipt,
        WORLD_STORY_FRONTEND_MANIFEST: frontendManifest,
        WORLD_STORY_FRONTEND_BUILD_ID_FILE: missing('payload-legacy.txt'),
        WORLD_STORY_BUILD_ID: 'env-shadow',
        WORLD_STORY_FRONTEND_BUILD_ID: 'env-shadow',
      }),
    );

    expect(info.build).toEqual({ backend: 'same-a', frontend: 'same-a' });
    expect(info.artifacts.backend).toMatchObject({ id: 'same-a', source: 'artifact' });
    expect(info.artifacts.frontend).toMatchObject({ id: 'same-a', source: 'manifest' });
    expect(info.artifacts.sameSource).toBe('same');
    expect(info.artifacts.match).toBe('match');
    expect(info.status).toBe('ok');
  });

  it('build diverse sono dichiarate disallineate', () => {
    const backendReceipt = writeJson('mismatch-backend.json', {
      artifact: 'backend',
      schemaVersion: 1,
      id: 'server-a',
      builtAt: '2026-12-13T10:00:00Z',
    });
    const frontendManifest = writeJson('mismatch-frontend.json', {
      artifact: 'frontend',
      schemaVersion: 1,
      id: 'bundle-b',
      builtAt: '2026-12-13T09:00:00Z',
    });
    const info = mod.buildInfo(
      env({
        WORLD_STORY_BUILD_RECEIPT: backendReceipt,
        WORLD_STORY_FRONTEND_MANIFEST: frontendManifest,
        WORLD_STORY_FRONTEND_BUILD_ID_FILE: missing('mismatch-legacy.txt'),
      }),
    );
    expect(info.build).toEqual({ backend: 'server-a', frontend: 'bundle-b' });
    expect(info.artifacts.sameSource).toBe('different');
    expect(info.artifacts.match).toBe('mismatch');
  });

  it('campi assenti restano leggibili e non dichiarano allineamento', () => {
    const info = mod.buildInfo(
      env({
        WORLD_STORY_FRONTEND_MANIFEST: missing('absent-manifest.json'),
        WORLD_STORY_FRONTEND_BUILD_ID_FILE: missing('absent-legacy.txt'),
      }),
    );
    expect(info.build).toEqual({ backend: 'dev', frontend: null });
    expect(info.artifacts).toMatchObject({
      backend: { id: 'dev', source: 'legacy' },
      frontend: { source: 'unknown' },
      sameSource: 'unknown',
      match: 'unknown',
    });
    expect(typeof info.timestamp).toBe('string');
  });

  it('non espone percorsi o segreti (solo id, date, fonte)', () => {
    const backendReceipt = writeJson('secret-backend.json', {
      artifact: 'backend',
      schemaVersion: 1,
      id: 'artifact-a',
      builtAt: '2026-12-13T10:00:00Z',
      secret: 'non-deve-passare',
      path: '/Users/qualcuno/percorso/privato',
    });
    const info = mod.buildInfo(
      env({
        WORLD_STORY_BUILD_RECEIPT: backendReceipt,
        WORLD_STORY_FRONTEND_MANIFEST: missing('secret-frontend.json'),
        WORLD_STORY_FRONTEND_BUILD_ID_FILE: missing('secret-legacy.txt'),
      }),
    );
    const serialized = JSON.stringify(info.artifacts);
    expect(serialized).not.toContain('non-deve-passare');
    expect(serialized).not.toContain('/Users/qualcuno');
    expect(info.artifacts.backend).toEqual({
      id: 'artifact-a',
      builtAt: '2026-12-13T10:00:00.000Z',
      source: 'artifact',
    });
  });
});
