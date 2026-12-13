#!/usr/bin/env node
'use strict';
/**
 * Scrive la ricevuta immutabile del backend compilato (Task A).
 * ============================================================
 * Eseguito dopo `tsc` da `backend-nest` (`npm run build`). La ricevuta vive
 * dentro `dist/`, accanto al codice che descrive: se il processo esegue quella
 * cartella, `/api/health` legge quella ricevuta e non l'ambiente di lancio.
 * Se `tsc` fallisce lo script non parte, quindi non può certificare un
 * artefatto che non esiste.
 */
const fs = require('node:fs');
const path = require('node:path');
const { resolveBuildMetadata } = require('./lib/build-metadata.cjs');

const distDir = path.resolve(__dirname, '..', 'backend-nest', 'dist');
const entry = path.join(distDir, 'index.js');

if (!fs.existsSync(entry)) {
  console.error(`[build] backend dist mancante: ${entry}`);
  process.exit(1);
}

const meta = resolveBuildMetadata(process.env);
const receipt = {
  artifact: 'backend',
  schemaVersion: 1,
  id: meta.id,
  builtAt: meta.builtAt,
};

fs.writeFileSync(path.join(distDir, 'build-receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);
// Compatibilità con il vecchio asset testuale (un ID per riga).
fs.writeFileSync(path.join(distDir, 'build-id.txt'), `${meta.id}\n`);
console.log(`[build] backend receipt: ${meta.id} @ ${meta.builtAt}`);
