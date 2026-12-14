import { test, expect } from 'playwright/test';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const fixture = fileURLToPath(new URL('../real-backend/control-fixture.cjs', import.meta.url));
const cwd = fileURLToPath(new URL('../../backend-nest/', import.meta.url));

test('SQLite reale: riapertura, arrivo e ritorno al checkpoint occupato', async ({ browser }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-control-'));
  const db = path.join(dir, 'fixture.db');
  const env = { ...process.env, OPEN_PAX_DB_PATH: db, WORLD_STORY_SCENARIO_ARCHIVE: db + '.scenario-revisions' };
  let server;
  try {
    const stdout = execFileSync(process.execPath, [fixture, 'seed'], { cwd, env, timeout: 90000, encoding: 'utf8' });
    const data = JSON.parse(stdout.split('FIXTURE:').pop());
    server = fork(fixture, ['serve'], { cwd, env, silent: true });
    server.stdout.resume();
    server.stderr.on('data', chunk => process.stderr.write(chunk));
    const { port } = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Fixture startup timed out')), 60000);
      server.once('exit', () => { clearTimeout(timeout); reject(new Error('Fixture exited early')); });
      server.once('message', address => { clearTimeout(timeout); resolve(address); });
    });
    expect(port).toBeGreaterThan(1024);
    expect(port).not.toBe(8000);
    const origin = 'http://127.0.0.1:' + port;
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      try {
        await page.route('**/*', route => new URL(route.request().url()).origin === origin
          ? route.continue() : route.abort());
        for (const phase of ['opening', 'middle', 'end', 'middle']) {
          await page.goto(origin);
          const card = page.locator('[data-landing-save-card="' + data[phase] + '"]');
          await card.locator('.landing-save-play').click();
          await expect(page.locator('.game-shell')).toBeVisible();
          const response = await page.request.get(origin + '/api/games/' + data.gameId);
          expect(response.ok()).toBe(true);
          const regions = (await response.json()).world.regions;
          const province = Object.values(regions).find(r => r.id === 'testcontrol_3');
          const counter = page.locator('[data-unit-id="' + data.unitId + '"]');
          if (phase === 'opening') {
            expect(province.owner).toBe('AUT');
            await expect(page.locator('.maplibregl-canvas')).toBeVisible();
            await expect(counter).toHaveCount(0);
            continue;
          }
          expect(province.owner).toBe('ITA');
          expect(province.occupation?.sovereignId ?? null).toBe(phase === 'middle' ? 'AUT' : null);
          expect(province.flag).toBe(phase === 'middle' ? 'AUT' : 'ITA');
          await expect(counter).toHaveAttribute('data-unit-region', phase === 'middle' ? 'testcontrol_1' : 'testcontrol_2');
          await expect(counter).toHaveAttribute('data-unit-moving', String(phase === 'middle'));
          await expect(page.locator('.openpax-country-label[data-owner="AUT"]')).toHaveCount(phase === 'middle' ? 1 : 0);
        }
      } finally {
        await page.close();
      }
    }
  } finally {
    if (server && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
