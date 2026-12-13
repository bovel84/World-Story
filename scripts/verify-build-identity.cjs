#!/usr/bin/env node
'use strict';
/**
 * Verifica isolata dell'identità di build su HTTP (Task A).
 * =======================================================
 * Presuppone artefatti già costruiti con `npm run build`. Avvia il backend
 * compilato su una porta libera e un **database temporaneo** (mai il DB live),
 * con `WORLD_STORY_BUILD_ID` deliberatamente diverso dalla ricevuta, e prova:
 *
 *   1. `/api/health` riporta l'ID della ricevuta, non quello dell'ambiente;
 *   2. il frontend servito viene dal manifest della bundle, con la stessa data;
 *   3. `artifacts.match === 'match'` e `sameSource === 'same'`;
 *   4. `/build-id.txt` e il materiale `__WORLD_STORY_BUILD__` esatto (ID **e**
 *      data) sono nel bundle JS servito;
 *   5. il manifest è servito senza cache e ricaricabile (reload coerente);
 *   6. `/api/health` resta pubblico anche con un owner token configurato,
 *      mentre gli endpoint protetti continuano a richiederlo.
 *
 * Isolamento: owner token usa-e-getta, variabili dei provider LLM rimosse
 * dall'ambiente del figlio, `.env` reale non caricato. Nessun deploy, nessuna
 * scrittura fuori dalla temp dir. Su fallimento gli artefatti di verifica
 * (DB, log, manifest alternativo) vengono **conservati** per la diagnosi.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const backendDir = path.join(root, 'backend-nest');
const backendReceiptFile = path.join(backendDir, 'dist', 'build-receipt.json');
const frontendManifestFile = path.join(root, 'frontend', 'dist', 'build-manifest.json');
const frontendBuildIdFile = path.join(root, 'frontend', 'dist', 'build-id.txt');

/** Variabili che potrebbero far parlare il backend con un provider reale. */
const PROVIDER_ENV_PREFIXES = [
  'LLM_',
  'OPENAI_',
  'ANTHROPIC_',
  'DEEPSEEK_',
  'GEMINI_',
  'GOOGLE_',
  'MISTRAL_',
  'GROQ_',
  'AZURE_',
  'TOGETHER_',
  'OPENROUTER_',
  'WORLD_STORY_LLM',
];

const OWNER_TOKEN_HEADER = 'x-owner-token';

function fail(message, detail) {
  console.error(`[verify] FAIL: ${message}`);
  if (detail !== undefined) console.error(typeof detail === 'string' ? detail : JSON.stringify(detail, null, 2));
  process.exitCode = 1;
  throw new Error(message);
}

function readJson(file) {
  if (!fs.existsSync(file)) fail(`artefatto mancante: ${path.relative(root, file)} (eseguire npm run build)`);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`artefatto illeggibile: ${path.relative(root, file)}`, String(error && error.message));
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : null;
      server.close(() => (port ? resolve(port) : reject(new Error('porta non assegnata'))));
    });
  });
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 90_000;
  let last = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) fail(`backend terminato prima del readiness (exit ${child.exitCode})`);
    try {
      const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(3000) });
      if (response.ok) {
        last = await response.json();
        if (last && last.status === 'ok') return last;
      }
    } catch {
      /* non ancora pronto */
    }
    await sleep(500);
  }
  fail('readiness scaduto: /api/health non ha risposto status ok', last);
}

/**
 * Ambiente del backend di verifica: nessun provider reale, nessuna identità
 * live, owner token casuale (mai quello di produzione).
 */
function isolatedEnv({ dbPath, port, ownerToken, dotenvPath, extra = {} }) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (PROVIDER_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) delete env[key];
    if (/(^|_)API_KEY$/.test(key) || /(^|_)SECRET$/.test(key)) delete env[key];
  }
  for (const key of [
    'WORLD_STORY_BUILD_ID',
    'WORLD_STORY_BUILD_TIME',
    'WORLD_STORY_BUILD_RECEIPT',
    'WORLD_STORY_FRONTEND_BUILD_ID',
    'WORLD_STORY_FRONTEND_BUILD_TIME',
    'WORLD_STORY_FRONTEND_MANIFEST',
    'WORLD_STORY_FRONTEND_BUILD_ID_FILE',
    'WORLD_STORY_OWNER_TOKEN',
  ]) {
    delete env[key];
  }

  return {
    ...env,
    NODE_ENV: 'test',
    // `.env` reale non deve riportare chiavi/provider nel processo di verifica.
    DOTENV_CONFIG_PATH: dotenvPath,
    LLM_CONFIG_PATH: `${dotenvPath}.json`,
    LLM_PROVIDER: 'openai',
    LLM_BASE_URL: 'http://127.0.0.1:1/v1',
    OPEN_PAX_DB_PATH: dbPath,
    PORT: String(port),
    WORLD_STORY_OWNER_TOKEN: ownerToken,
    // L'ambiente di lancio è volutamente in disaccordo con l'artefatto: se
    // `/api/health` lo riportasse, la verifica fallirebbe (è il difetto originale).
    WORLD_STORY_BUILD_ID: 'env-must-lose',
    WORLD_STORY_FRONTEND_BUILD_ID: 'env-must-lose',
    ...extra,
  };
}

function embeddedMaterial(id, builtAt) {
  // Vite inietta `JSON.stringify({ id, builtAt })`: il materiale atteso è
  // l'oggetto completo, non il solo ID (che potrebbe comparire altrove).
  return JSON.stringify({ id, builtAt });
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * L'oggetto incorporato può essere minificato (virgolette/chiavi compatte):
 * si accetta la stessa coppia id+builtAt nello stesso oggetto letterale, ma
 * **non** la semplice presenza dell'ID altrove nel bundle.
 */
function embeddedMaterialPattern(id, builtAt) {
  const idLiteral = escapeRegExp(JSON.stringify(id));
  const atLiteral = escapeRegExp(JSON.stringify(builtAt));
  return new RegExp(
    `\\{[^{}]*["']?id["']?\\s*:\\s*${idLiteral}[^{}]*["']?builtAt["']?\\s*:\\s*${atLiteral}[^{}]*\\}`,
  );
}

async function main() {
  const receipt = readJson(backendReceiptFile);
  const manifest = readJson(frontendManifestFile);
  const legacyId = fs.existsSync(frontendBuildIdFile)
    ? fs.readFileSync(frontendBuildIdFile, 'utf8').trim()
    : null;

  if (!receipt.id || !receipt.builtAt) fail('ricevuta backend priva di id/builtAt', receipt);
  if (!manifest.id || !manifest.builtAt) fail('manifest frontend privo di id/builtAt', manifest);
  if (receipt.artifact !== 'backend') fail(`ricevuta backend con tipo errato: ${receipt.artifact}`, receipt);
  if (manifest.artifact !== 'frontend') fail(`manifest frontend con tipo errato: ${manifest.artifact}`, manifest);
  if (receipt.schemaVersion !== 1 || manifest.schemaVersion !== 1) {
    fail('schema artefatti inatteso (atteso 1)', { backend: receipt.schemaVersion, frontend: manifest.schemaVersion });
  }
  if (receipt.id !== manifest.id) fail(`ID artefatti diversi: backend=${receipt.id} frontend=${manifest.id}`);
  if (receipt.builtAt !== manifest.builtAt) {
    fail(`date artefatti diverse: backend=${receipt.builtAt} frontend=${manifest.builtAt}`);
  }
  if (legacyId !== receipt.id) fail(`build-id.txt=${legacyId} diverso dal manifest=${receipt.id}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-verify-build-'));
  const dbPath = path.join(tmpDir, 'verify.db');
  const dotenvPath = path.join(tmpDir, 'no-live.env');
  fs.writeFileSync(dotenvPath, '# verifica isolata: nessuna variabile live\n');
  const ownerToken = `verify-${crypto.randomBytes(18).toString('hex')}`;
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const env = isolatedEnv({ dbPath, port, ownerToken, dotenvPath });
  const child = spawn(process.execPath, [path.join(backendDir, 'dist', 'index.js')], {
    cwd: backendDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (chunk) => { logs += chunk.toString(); });
  child.stderr.on('data', (chunk) => { logs += chunk.toString(); });

  let succeeded = false;
  let mismatchDir = null;
  try {
    const health = await waitForHealth(baseUrl, child);

    const checks = [];
    const check = (name, actual, expected) => {
      const ok = JSON.stringify(actual) === JSON.stringify(expected);
      checks.push({ name, ok, actual, expected });
      if (!ok) fail(`${name}: atteso ${JSON.stringify(expected)}, ricevuto ${JSON.stringify(actual)}`);
    };

    check('health.build.backend = ricevuta (non env)', health.build?.backend, receipt.id);
    check('health.build.frontend = manifest servito', health.build?.frontend, manifest.id);
    check('artifacts.backend.source', health.artifacts?.backend?.source, 'artifact');
    check('artifacts.frontend.source', health.artifacts?.frontend?.source, 'manifest');
    check('artifacts.sameSource', health.artifacts?.sameSource, 'same');
    check('artifacts.match', health.artifacts?.match, 'match');
    check('artifacts.backend.builtAt', health.artifacts?.backend?.builtAt, receipt.builtAt);
    check('artifacts.frontend.builtAt', health.artifacts?.frontend?.builtAt, manifest.builtAt);
    check('health non espone il token usa-e-getta', JSON.stringify(health).includes(ownerToken), false);

    // Compatibilità endpoint: health resta pubblico, le API protette no.
    check('/api/health pubblico con owner token configurato', (await fetch(`${baseUrl}/api/health`)).status, 200);
    check(
      '/api/countries senza token → 403',
      (await fetch(`${baseUrl}/api/countries`)).status,
      403,
    );
    check(
      '/api/countries con owner token usa-e-getta → 200',
      (await fetch(`${baseUrl}/api/countries`, { headers: { [OWNER_TOKEN_HEADER]: ownerToken } })).status,
      200,
    );

    // Asset legacy + manifest: devono essere ricaricabili, non serviti da cache.
    const buildIdResponse = await fetch(`${baseUrl}/build-id.txt`);
    check('/build-id.txt servito', (await buildIdResponse.text()).trim(), manifest.id);
    const servedManifestResponse = await fetch(`${baseUrl}/build-manifest.json`);
    const servedManifest = await servedManifestResponse.json();
    check('build-manifest.json servito = artefatto', {
      id: servedManifest.id,
      builtAt: servedManifest.builtAt,
    }, { id: manifest.id, builtAt: manifest.builtAt });
    const manifestCache = (servedManifestResponse.headers.get('cache-control') || '').toLowerCase();
    check('build-manifest.json senza cache (reload)', /no-cache|no-store|max-age=0/.test(manifestCache), true);
    const buildIdCache = (buildIdResponse.headers.get('cache-control') || '').toLowerCase();
    check('build-id.txt senza cache (reload)', /no-cache|no-store|max-age=0/.test(buildIdCache), true);

    const htmlResponse = await fetch(`${baseUrl}/`);
    const html = await htmlResponse.text();
    const htmlCache = (htmlResponse.headers.get('cache-control') || '').toLowerCase();
    check('index.html senza cache (reload)', /no-cache|no-store|max-age=0/.test(htmlCache), true);
    const htmlScripts = [...html.matchAll(/<script[^>]+src="([^"]+\.js)"/g)].map((match) => match[1]);
    const preloads = [...html.matchAll(/<link[^>]+href="([^"]+\.js)"/g)].map((match) => match[1]);
    const localAssets = path.join(root, 'frontend', 'dist', 'assets');
    const assetScripts = fs.existsSync(localAssets)
      ? fs.readdirSync(localAssets).filter((file) => file.endsWith('.js')).map((file) => `/assets/${file}`)
      : [];
    const scripts = [...new Set([...htmlScripts, ...preloads, ...assetScripts])];
    if (scripts.length === 0) fail('index.html servito senza bundle JS');

    const expectedMaterial = embeddedMaterial(manifest.id, manifest.builtAt);
    const materialPattern = embeddedMaterialPattern(manifest.id, manifest.builtAt);
    let exactMaterial = false;
    for (const src of scripts) {
      const bundle = await (await fetch(`${baseUrl}${src.startsWith('/') ? '' : '/'}${src}`)).text();
      if (bundle.includes(expectedMaterial) || materialPattern.test(bundle)) {
        exactMaterial = true;
      }
    }
    check('materiale __WORLD_STORY_BUILD__ esatto (ID+data) nel bundle JS', exactMaterial, true);

    // Fase 2 — artefatti diversi: l'API deve dichiarare il mismatch, non
    // riportare un allineamento. Il backend resta la stessa ricevuta.
    mismatchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-verify-mismatch-'));
    const mismatchManifest = path.join(mismatchDir, 'build-manifest.json');
    fs.writeFileSync(
      mismatchManifest,
      `${JSON.stringify({ artifact: 'frontend', schemaVersion: 1, id: 'bundle-b', builtAt: manifest.builtAt })}\n`,
    );
    const altPort = await freePort();
    const altChild = spawn(process.execPath, [path.join(backendDir, 'dist', 'index.js')], {
      cwd: backendDir,
      env: isolatedEnv({
        dbPath: path.join(mismatchDir, 'verify.db'),
        port: altPort,
        ownerToken,
        dotenvPath: path.join(mismatchDir, 'no-live.env'),
        extra: { WORLD_STORY_FRONTEND_MANIFEST: mismatchManifest },
      }),
      stdio: 'ignore',
    });
    try {
      const altHealth = await waitForHealth(`http://127.0.0.1:${altPort}`, altChild);
      check('mismatch: build.frontend = manifest alternativo', altHealth.build?.frontend, 'bundle-b');
      check('mismatch: build.backend resta la ricevuta', altHealth.build?.backend, receipt.id);
      check('mismatch: artifacts.sameSource', altHealth.artifacts?.sameSource, 'different');
      check('mismatch: artifacts.match', altHealth.artifacts?.match, 'mismatch');
      check('mismatch: artifacts.frontend.source', altHealth.artifacts?.frontend?.source, 'manifest');
    } finally {
      if (altChild.exitCode === null) altChild.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (altChild.exitCode === null) altChild.kill('SIGKILL');
          resolve();
        }, 10_000);
        altChild.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }

    succeeded = true;
    console.log(JSON.stringify({
      ok: true,
      artifact: { id: receipt.id, builtAt: receipt.builtAt },
      served: { backend: health.build.backend, frontend: health.build.frontend, match: health.artifacts.match },
      isolation: { ownerToken: 'throwaway', providerEnv: 'stripped', dotenv: 'empty' },
      checks,
    }, null, 2));
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
        resolve();
      }, 10_000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });

    if (succeeded) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      if (mismatchDir) fs.rmSync(mismatchDir, { recursive: true, force: true });
    } else {
      // Conserva DB/log per la diagnosi: non cancellare la prova del fallimento.
      fs.writeFileSync(path.join(tmpDir, 'backend.log'), logs);
      console.error(`[verify] artefatti di verifica conservati: ${tmpDir}`);
      if (mismatchDir) console.error(`[verify] artefatti mismatch conservati: ${mismatchDir}`);
      console.error('[verify] log backend (coda):');
      console.error(logs.split('\n').slice(-40).join('\n'));
    }
  }
}

main().catch((error) => {
  console.error(`[verify] ${error && error.message ? error.message : error}`);
  process.exitCode = 1;
});
