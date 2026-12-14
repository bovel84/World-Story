import { describe, expect, it } from 'vitest';
import { parseSimulationResponse } from '../src/prompts/simulation/parse';

it('publishes the final frontier change even without a narrative mapChange', async () => {
  const { territorialPatches } = await import('../src/game/territorial-patches');
  const province = { id: 'a', name: 'Alfa', owner: 'A', color: '#113355', status: 'active',
    population: 2, gdp: 1, militaryPower: 1, objects: [], borders: [] } as const;
  const previous = new Map([['a', { ...province, objects: [], borders: [] }]]);
  const now = new Map([['a', { ...province, owner: 'B', status: 'occupied' as const, objects: [], borders: [],
    occupation: { sovereignId: 'A', sovereignColor: province.color } }]]);
  expect(territorialPatches(previous, now)).toEqual([expect.objectContaining({ id: 'a', owner: 'B', status: 'occupied' })]);
  expect(territorialPatches(now, previous)[0]).toMatchObject({ owner: 'A', occupation: null });
  expect(territorialPatches(previous, previous)).toEqual([]);
});

describe('territorial effects are not interchangeable', () => {
  for (const [type, effect] of [['occupy', 'occupy'], ['capture_region', 'occupy'], ['annex', 'annex'], ['liberate', 'liberate']]) {
    it(type, () => {
      const result = parseSimulationResponse(JSON.stringify({ events: [{ headline: 'Evento', date: '1951-01-02',
        mapChanges: [{ type, regionId: 'r', newOwner: 'B' }] }] }));
      expect(result.events[0].mapChanges?.[0]).toMatchObject({ type: 'transfer', territorialEffect: effect });
    });
  }
  it('national annexation needs an explicit sovereign; a missing identifier is never guessed', () => {
    const change = { type: 'annex_polity', newOwner: 'A' };
    const result = parseSimulationResponse(JSON.stringify({ events: [{ headline: 'Accordo', date: '1951-01-02',
      mapChanges: [change, { ...change, previousSovereignId: 'B' }] }] }));
    expect(result.events[0].mapChanges).toEqual([expect.objectContaining({ ...change, previousSovereignId: 'B' })]);
  });
});
