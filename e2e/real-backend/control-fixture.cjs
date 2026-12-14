// Executed in separate Node processes. No provider or production save needed.
const path = require('node:path');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const dbPath = process.env.OPEN_PAX_DB_PATH;
const folder = path.dirname(dbPath);
assert.equal(path.dirname(fs.realpathSync(folder)), fs.realpathSync(os.tmpdir()));
assert.match(path.basename(folder), /^ws-control-[\w-]+$/);
assert.equal(dbPath, path.join(folder, 'fixture.db'));
assert.equal(process.env.WORLD_STORY_SCENARIO_ARCHIVE, dbPath + '.scenario-revisions');
const load = name => require(path.resolve('dist', name));
const { initDatabase, default: db } = load('database');
initDatabase();
const { initSessionRegistry } = load('session-registry');
const registry = initSessionRegistry({
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  generate: async () => ({ content: '{}' }), clearCache() {},
});
const world = 'testcontrol';
const id = code => world + '_' + code;
async function seed() {
  const { worldRepository } = load('repositories');
  const provinces = ['Roma', 'Firenze', 'Bologna', 'Tirolo'].map((name, i) => {
    const owner = i === 3 ? 'AUT' : 'ITA';
    const west = 10 + i;
    return {
      id: id(i), name, color: i === 3 ? '#aa7766' : '#228844', owner, flag: owner,
      population: 5000000, gdp: 300, militaryPower: 50,
      borders: [i - 1, i + 1].filter(n => n >= 0 && n < 4).map(id),
      geojson: JSON.stringify({ type: 'Feature', properties: {}, geometry: { type: 'Polygon',
        coordinates: [[[west,44],[west+1,44],[west+1,45],[west,45],[west,44]]] } }),
      objects: i === 0 ? [{ id: 'listed', type: 'army', name: 'Esercito', level: 1 },
        { id: 'city', type: 'city', name: 'Milano', lat: 44.6, lng: 10.2 }] : [],
    };
  });
  worldRepository.createWithRegions({ id: world, name: 'Test controllo', description: '',
    startDate: '1940-01-01', basePrompt: 'Test', historicalAccuracy: 0.8 }, provinces);
  const { gameId, session, ready } = registry.createSession(world, 'Player', id(0), '#228844');
  await ready;
  const unit = session.militaryUnits().find(r => r.polityId === 'ITA' && r.regionId === id(0));
  assert.ok(unit);
  const save = name => session.save(name).saveId;
  const opening = save('Avvio');
  session.applyMapChanges([{ type: 'start_mobilization', regionId: id(0), cityName: 'Milano',
    feature: { id: 'event-unit', name: 'Aurora', type: 'battalion' } }]);
  assert.equal(session.getRegion(id(0)).objects.find(r => r.id === 'event-unit').lng, 10.2);
  assert.equal(session.unitAction({ action: 'transfer', unitId: unit.id, regionId: id(2) }).applied, true);
  const days = session.militaryUnits().find(r => r.id === unit.id).movement.daysPerHop;
  session.warFronts.advanceUnitMovements(days, '1940-01-31');
  const effect = (territorialEffect, newOwner) => session.applyMapChanges([
    { type: 'transfer', regionId: id(3), territorialEffect, newOwner },
  ]);
  effect('occupy', 'ITA');
  const middle = save('Prima tappa');
  effect('liberate', 'AUT');
  assert.equal(session.getRegion(id(3)).owner, 'AUT');
  session.warFronts.advanceUnitMovements(days, '1940-03-01');
  effect('occupy', 'ITA');
  session.applyMapChanges([{ type: 'annex_polity', previousSovereignId: 'AUT', newOwner: 'ITA' }]);
  session.syncRegionsToDB();
  const end = save('Arrivo');
  db.close();
  process.stdout.write('FIXTURE:' + JSON.stringify({ gameId, unitId: unit.id, opening, middle, end }) + '\n');
}
if (process.argv[2] === 'seed') {
  seed().catch(error => { console.error(error); process.exitCode = 1; });
} else {
  const express = require(require.resolve('express', { paths: [process.cwd()] }));
  const app = express();
  app.use(express.json());
  load('routes').registerRoutes(app);
  app.use(express.static(path.resolve('../frontend/dist')));
  const server = app.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
}
