#!/usr/bin/env node
'use strict';
/**
 * Build coordinata backend + frontend (Task A).
 * =============================================
 * ID e data UTC vengono risolti **una sola volta** e passati a entrambe le
 * build tramite l'ambiente dichiarato (`WORLD_STORY_BUILD_ID`,
 * `WORLD_STORY_BUILD_TIME`). Così la ricevuta del backend e il manifest della
 * bundle frontend descrivono lo stesso giro di build, non due orologi diversi.
 */
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { resolveBuildMetadata } = require('./lib/build-metadata.cjs');

const root = path.resolve(__dirname, '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const meta = resolveBuildMetadata(process.env);
const env = {
  ...process.env,
  WORLD_STORY_BUILD_ID: meta.id,
  WORLD_STORY_BUILD_TIME: meta.builtAt,
};

console.log(`[build] ID=${meta.id} builtAt=${meta.builtAt}`);

function run(script) {
  execFileSync(npm, ['run', script], { cwd: root, env, stdio: 'inherit' });
}

run('build:frontend');
run('build:backend');
