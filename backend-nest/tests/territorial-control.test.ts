import { describe, expect, it } from 'vitest';
import { parseSimulationResponse } from '../src/prompts/simulation/parse';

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
