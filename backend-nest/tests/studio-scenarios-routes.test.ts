/**
 * Studio scenari — ogni scenario pubblico è modificabile, archiviabile e
 * ripristinabile. Le scritture creano revisioni nell'archivio temporaneo: la
 * cartella distribuita `data/presets/<id>` non cambia mai.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import AdmZip from 'adm-zip';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-studio-routes-'));
process.env.OPEN_PAX_DB_PATH = path.join(temp, 'world.db');
process.env.WORLD_STORY_SCENARIO_ARCHIVE = path.join(temp, 'archive');

const CUSTOM = 'studio_prova_custom';
let db: typeof import('../src/database').default;
let routers: any[];
let PRESETS_DIR: string;
const shipped = new Map<string, string>();

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  routers = [(await import('../src/routes/templates.routes')).templatesRouter, (await import('../src/routes/presets.routes')).presetsRouter];
  PRESETS_DIR = (await import('../src/utils/preset-loader')).PRESETS_DIR;
  for (const id of ['europa_1914', 'millennium_dawn']) {
    shipped.set(id, fs.readFileSync(path.join(PRESETS_DIR, id, 'preset.json'), 'utf8'));
  }
});
afterAll(() => {
  db?.close();
  fs.rmSync(path.join(PRESETS_DIR, CUSTOM), { recursive: true, force: true });
  fs.rmSync(temp, { recursive: true, force: true });
});

async function call(method: string, url: string, body?: unknown): Promise<{ status: number; body: any; raw?: Buffer }> {
  const [pathname, search = ''] = url.split('?');
  for (const router of routers) {
    for (const layer of router.stack) {
      const route = layer.route;
      if (!route?.methods[method.toLowerCase()]) continue;
      const names: string[] = [];
      const pattern = new RegExp(`^${route.path.replace(/:([A-Za-z]+)/g, (_: string, name: string) => { names.push(name); return '([^/]+)'; })}$`);
      const match = pattern.exec(pathname);
      if (!match) continue;
      const params = Object.fromEntries(names.map((name, index) => [name, decodeURIComponent(match[index + 1])]));
      return await new Promise(resolve => {
        const res: any = {
          statusCode: 200,
          headers: {} as Record<string, string>,
          status(code: number) { this.statusCode = code; return this; },
          setHeader(name: string, value: string) { this.headers[name] = value; },
          json(payload: unknown) { resolve({ status: this.statusCode, body: payload }); return this; },
          send(payload: Buffer) { resolve({ status: this.statusCode, body: null, raw: payload }); return this; },
          sendFile() { resolve({ status: this.statusCode, body: null }); },
        };
        const req: any = { method, params, body, query: Object.fromEntries(new URLSearchParams(search)), headers: {} };
        const handlers = route.stack.map((item: any) => item.handle);
        // L'eventuale parser raw del body (import) è già sostituito dal Buffer.
        Promise.resolve(handlers[handlers.length - 1](req, res, (error?: unknown) => { if (error) throw error; }));
      });
    }
  }
  throw new Error(`Rotta assente: ${method} ${url}`);
}

const studioList = async () => (await call('GET', '/?studio=1')).body.templates as any[];
const publicList = async () => (await call('GET', '/')).body.templates as any[];
const publication = (id: string) => db.prepare('SELECT baseline_revision_id b, active_revision_id a, archived FROM scenario_publications WHERE scenario_id = ?').get(id) as
  { b: string | null; a: string; archived: number } | undefined;
const zip = (files: Record<string, string>) => {
  const archive = new AdmZip();
  for (const [name, content] of Object.entries(files)) archive.addFile(name, Buffer.from(content));
  return archive.toBuffer();
};

describe('Studio scenari — modifiche come revisioni', () => {
  it('modifica uno scenario di serie senza toccare il pacchetto distribuito', async () => {
    const before = (await call('GET', '/europa_1914/edit')).body;
    const saved = await call('PUT', '/europa_1914', { ...before, name: 'Europa 1914 — Variante', simulation_rules: 'Regole di casa.' });
    expect(saved.status).toBe(200);
    expect(fs.readFileSync(path.join(PRESETS_DIR, 'europa_1914', 'preset.json'), 'utf8')).toBe(shipped.get('europa_1914'));
    const entry = publication('europa_1914')!;
    expect(entry.b).toBeTruthy();
    expect(entry.a).not.toBe(entry.b);
    expect((await call('GET', '/europa_1914')).body.name).toBe('Europa 1914 — Variante');
    expect((await call('GET', '/europa_1914/edit')).body.simulation_rules).toBe('Regole di casa.');
    const row = (await studioList()).find(item => item.id === 'europa_1914');
    expect(row).toMatchObject({ archived: false, canRestoreOriginal: true });
    const exported = await call('GET', '/europa_1914/export');
    expect(new AdmZip(exported.raw!).readAsText('rules.md')).toContain('Regole di casa.');
  });

  it('un salvataggio non valido o superato non cambia la versione attiva', async () => {
    const active = publication('europa_1914')!.a;
    const current = (await call('GET', '/europa_1914/edit')).body;
    expect((await call('PUT', '/europa_1914', { ...current, base_prompt: '' })).status).toBe(400);
    expect((await call('PUT', '/europa_1914', { ...current, name: 'Superata', expected_revision_id: 'non-attuale' })).status).toBe(409);
    expect(publication('europa_1914')!.a).toBe(active);
  });

  it('archivia, ripristina e torna alla versione originale', async () => {
    expect((await call('PATCH', '/europa_1914/publication', { action: 'archive' })).status).toBe(200);
    expect((await publicList()).some(item => item.id === 'europa_1914')).toBe(false);
    expect((await studioList()).find(item => item.id === 'europa_1914')?.archived).toBe(true);
    expect((await call('GET', '/europa_1914')).status).toBe(404);
    expect((await call('GET', '/europa_1914/edit')).status).toBe(200);
    expect((await call('PATCH', '/europa_1914/publication', { action: 'restore' })).status).toBe(200);
    expect((await publicList()).some(item => item.id === 'europa_1914')).toBe(true);
    expect((await call('PATCH', '/europa_1914/publication', { action: 'original' })).status).toBe(200);
    const entry = publication('europa_1914')!;
    expect(entry.a).toBe(entry.b);
    expect((await call('GET', '/europa_1914')).body.name).toBe(JSON.parse(shipped.get('europa_1914')!).name);
    expect((await call('PATCH', '/europa_1914/publication', { action: 'delete' })).status).toBe(400);
  });

  it('Millennium Dawn cambia data solo come variante alternativa esplicita', async () => {
    const current = (await call('GET', '/millennium_dawn/edit')).body;
    const refused = await call('PUT', '/millennium_dawn', { ...current, start_date: '2001-01-01' });
    expect(refused.status).toBe(400);
    expect(publication('millennium_dawn')?.a ?? null).toBe(publication('millennium_dawn')?.b ?? null);
    const accepted = await call('PUT', '/millennium_dawn', { ...current, start_date: '2001-01-01', identity_variant: 'alternative' });
    expect(accepted.status).toBe(200);
    const detail = (await call('GET', '/millennium_dawn')).body;
    expect(detail.start_date).toBe('2001-01-01');
    expect(detail.map_registry).toBeUndefined();
    expect(fs.readFileSync(path.join(PRESETS_DIR, 'millennium_dawn', 'preset.json'), 'utf8')).toBe(shipped.get('millennium_dawn'));
    expect((await call('PATCH', '/millennium_dawn/publication', { action: 'original' })).status).toBe(200);
    expect((await call('GET', '/millennium_dawn')).body.map_registry?.as_of).toBe('2000-01-01');
  });

  it('un primo salvataggio non valido non congela nulla e il nuovo tentativo riesce', async () => {
    expect(publication('mondo_1936')).toBeUndefined();
    const current = (await call('GET', '/mondo_1936/edit')).body;
    expect(current.revisionId).toBeNull();
    expect((await call('PUT', '/mondo_1936', { ...current, base_prompt: '', expected_revision_id: null })).status).toBe(400);
    expect(publication('mondo_1936')).toBeUndefined();
    const retry = await call('PUT', '/mondo_1936', { ...current, name: 'Mondo 1936 — rivisto', expected_revision_id: null });
    expect(retry.status).toBe(200);
    expect(publication('mondo_1936')!.a).not.toBe(publication('mondo_1936')!.b);
  });

  it('un ZIP che sostituisce uno scenario strict senza catalogo viene rifiutato', async () => {
    const exported = new AdmZip((await call('GET', '/realism_test_world/export')).raw!);
    const before = publication('realism_test_world')?.a ?? null;
    const partial = zip({ 'preset.json': exported.readAsText('preset.json') });
    const refused = await call('POST', '/import?overwrite=1', partial);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/catalogo/i);
    expect(publication('realism_test_world')?.a ?? null).toBe(before);
  });

  it('una modifica dei soli testi conserva catalogo strict e mappa del pacchetto', async () => {
    const current = (await call('GET', '/realism_test_world/edit')).body;
    expect((await call('PUT', '/realism_test_world', { ...current, lore: 'Nuovo dossier.' })).status).toBe(200);
    const report = (await call('GET', '/realism_test_world/scenario')).body;
    expect(report).toMatchObject({ hasCatalog: true, report: { ok: true, errors: [] } });
    expect((await call('GET', '/realism_test_world/edit')).body.map_geojson?.type).toBe('FeatureCollection');
  });

  it('nuovi scenari e importazioni ZIP diventano revisioni; nessun ID duplicato', async () => {
    const base = { id: CUSTOM, name: 'Prova', start_date: '1990-01-01', base_prompt: 'Premessa di prova sufficientemente lunga.', country_codes: ['ITA', 'FRA'] };
    expect((await call('POST', '/', base)).status).toBe(201);
    expect((await call('POST', '/', base)).status).toBe(409);
    expect((await call('POST', '/', { ...base, id: 'europa_1914' })).status).toBe(409);
    expect(fs.existsSync(path.join(PRESETS_DIR, CUSTOM))).toBe(false);
    expect((await publicList()).some(item => item.id === CUSTOM)).toBe(true);

    const first = publication(CUSTOM)!.a;
    const preset = JSON.stringify({ ...base, name: 'Prova importata' });
    expect((await call('POST', '/import', zip({ 'preset.json': preset }))).status).toBe(409);
    expect((await call('POST', '/import', zip({ 'preset.json': '{' }))).status).toBe(400);
    expect(publication(CUSTOM)!.a).toBe(first);
    const imported = await call('POST', '/import?overwrite=1', zip({ 'preset.json': preset, 'rules.md': 'Regole importate.' }));
    expect(imported.status).toBe(201);
    expect(publication(CUSTOM)!.a).not.toBe(first);
    expect((await call('GET', `/${CUSTOM}/edit`)).body).toMatchObject({ name: 'Prova importata', simulation_rules: 'Regole importate.' });
    expect(fs.existsSync(path.join(PRESETS_DIR, CUSTOM))).toBe(false);
  });
});
