import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Q02 µ3 / Task A — Identità della bundle frontend.
 * ===============================================
 * La build incorpora nel bundle ID e data UTC (`__WORLD_STORY_BUILD__`) e
 * scrive accanto all'artefatto:
 *   - `dist/build-manifest.json` — `{ artifact, id, builtAt }` (fonte autorevole);
 *   - `dist/build-id.txt`       — solo ID, compatibile con client/probe legacy.
 *
 * Sorgente: `WORLD_STORY_BUILD_ID` / `WORLD_STORY_BUILD_TIME` dichiarati dal
 * root `npm run build` (stessi valori per backend e frontend), altrimenti short
 * SHA di git e l'istante della build. La data non viene mai dedotta a runtime.
 */
const require = createRequire(import.meta.url);
const { resolveBuildMetadata } = require('../scripts/lib/build-metadata.cjs') as {
  resolveBuildMetadata: (env?: NodeJS.ProcessEnv) => { id: string; builtAt: string };
};

const buildMeta = resolveBuildMetadata(process.env);

function buildIdPlugin(meta: { id: string; builtAt: string }): Plugin {
  let outDir = '';
  return {
    name: 'world-story-build-id',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      try {
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, 'build-id.txt'), `${meta.id}\n`);
        fs.writeFileSync(
          path.join(outDir, 'build-manifest.json'),
          `${JSON.stringify({ artifact: 'frontend', schemaVersion: 1, id: meta.id, builtAt: meta.builtAt }, null, 2)}\n`,
        );
      } catch {
        /* la build non deve fallire per l'identità di versione */
      }
    },
  };
}

export default defineConfig({
  // Valore letterale nel bundle: il pannello «Versione» legge la propria
  // identità anche quando il backend non è raggiungibile.
  define: {
    __WORLD_STORY_BUILD__: JSON.stringify(buildMeta),
  },
  plugins: [react(), buildIdPlugin(buildMeta)],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
});
