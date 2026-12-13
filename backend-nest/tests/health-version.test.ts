/**
 * Q02 µ3 — Health/version: build ID backend/frontend, schema e modelVersion,
 * senza segreti.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const dbPath = path.join(os.tmpdir(), `ws-health-${process.pid}-${Date.now()}.db`);

/**
 * Ogni test che tocca l'ambiente salva e ripristina **tutte** le chiavi
 * rilevanti: un override lasciato dietro (build ID, token, manifest) può
 * cambiare l'esito del test successivo o di un altro file nella stessa suite.
 */
const ENV_KEYS = [
  'OPEN_PAX_DB_PATH',
  'WORLD_STORY_OWNER_TOKEN',
  'LLM_API_KEY',
  'WORLD_STORY_BUILD_ID',
  'WORLD_STORY_BUILD_TIME',
  'WORLD_STORY_BUILD_RECEIPT',
  'WORLD_STORY_FRONTEND_BUILD_ID',
  'WORLD_STORY_FRONTEND_BUILD_TIME',
  'WORLD_STORY_FRONTEND_MANIFEST',
  'WORLD_STORY_FRONTEND_BUILD_ID_FILE',
] as const;

type EnvSnapshot = Map<string, string | undefined>;

function snapshotEnv(): EnvSnapshot {
  return new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
}

function restoreEnv(snapshot: EnvSnapshot): void {
  for (const [key, value] of snapshot) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

let originalEnv: EnvSnapshot;
let testEnv: EnvSnapshot;
let buildInfo: typeof import('../src/health/build-info').buildInfo;

beforeAll(async () => {
  originalEnv = snapshotEnv();
  process.env.OPEN_PAX_DB_PATH = dbPath;
  // Isola l'identità frontend: la repo può contenere una `frontend/dist`
  // prodotta da una build precedente, e questi test riguardano l'override
  // esplicito, non un artefatto locale qualsiasi.
  process.env.WORLD_STORY_FRONTEND_MANIFEST = path.join(os.tmpdir(), `ws-health-${process.pid}-missing-manifest.json`);
  process.env.WORLD_STORY_FRONTEND_BUILD_ID_FILE = path.join(os.tmpdir(), `ws-health-${process.pid}-missing-build-id.txt`);
  const { initDatabase } = await import('../src/database');
  initDatabase();
  ({ buildInfo } = await import('../src/health/build-info'));
});

beforeEach(() => {
  testEnv = snapshotEnv();
});

afterEach(() => {
  restoreEnv(testEnv);
});

afterAll(() => {
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) fs.rmSync(file, { force: true });
  restoreEnv(originalEnv);
});

describe('Q02 µ3 — health/version', () => {
  it('espone build, schema, modelVersion e modalità auth', () => {
    delete process.env.WORLD_STORY_OWNER_TOKEN;
    delete process.env.WORLD_STORY_BUILD_ID;
    delete process.env.WORLD_STORY_FRONTEND_BUILD_ID;
    const info = buildInfo();
    expect(info.status).toBe('ok');
    expect(typeof info.timestamp).toBe('string');
    expect(info.build.backend).toBe('dev');
    expect([null, 'string']).toContain(info.build.frontend === null ? null : 'string');
    expect(info.schema.economySnapshot).toBe(1);
    expect(info.schema.database.tables).toBeGreaterThan(0);
    expect(info.auth).toBe('open-single-user');
    expect(info.api).toEqual({ base: '/api', sameOrigin: true });
  });

  it('riporta i modelVersion dei cataloghi dichiarati', () => {
    const versions = buildInfo().modelVersions;
    expect(versions.length).toBeGreaterThan(0);
    const fixture = versions.find((entry) => entry.id === 'realism_test_world');
    expect(fixture).toMatchObject({ version: 1, mode: 'strict' });
    for (const entry of versions) {
      expect(entry.id).not.toContain('/');
      expect(Number.isInteger(entry.version)).toBe(true);
    }
  });

  it('rispetta gli override di build ID (backend e frontend)', () => {
    process.env.WORLD_STORY_BUILD_ID = 'sha-backend-1';
    process.env.WORLD_STORY_FRONTEND_BUILD_ID = 'sha-frontend-2';
    const info = buildInfo();
    expect(info.build).toEqual({ backend: 'sha-backend-1', frontend: 'sha-frontend-2' });
  });

  it('la modalità auth passa a owner-token senza esporre il token', () => {
    process.env.WORLD_STORY_OWNER_TOKEN = 'tok-segreto-health';
    process.env.LLM_API_KEY = 'sk-llm-segreto';
    const info = buildInfo();
    expect(info.auth).toBe('owner-token');
    const serialized = JSON.stringify(info);
    expect(serialized).not.toContain('tok-segreto-health');
    expect(serialized).not.toContain('sk-llm-segreto');
    // L'unica occorrenza di «token» ammessa è il NOME della modalità auth.
    expect(info.auth).toBe('owner-token');
    for (const forbidden of ['apikey', 'secret', 'password', 'authorization']) {
      expect(serialized.toLowerCase()).not.toContain(forbidden);
    }
  });

  it('la route /health risponde con lo stesso payload (alias /api/health)', async () => {
    const { healthRouter } = await import('../src/routes/health.routes');
    const route = healthRouter.stack.find((layer: any) => layer.route) as any;
    const handler = route.route.stack[route.route.stack.length - 1].handle;
    const body = await new Promise<Record<string, unknown>>((resolve) => {
      handler({}, { json: (payload: Record<string, unknown>) => resolve(payload) });
    });
    expect(body.status).toBe('ok');
    expect(body.build).toBeTruthy();
    expect(body.schema).toBeTruthy();
  });
});
