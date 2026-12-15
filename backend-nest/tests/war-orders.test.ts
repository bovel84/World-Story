/**
 * Guerra offensiva — riconoscimento dell'atto di guerra e piano di schieramento.
 * Moduli puri: nessun DB, nessun LLM.
 */
import { describe, expect, it } from 'vitest';
import { extractWarTargets, planOffensive } from '../src/core/simulation/WarOrders';

describe('extractWarTargets — atto di guerra firmato', () => {
  it.each([
    ['Dichiariamo guerra alla Francia.', 'Francia'],
    ['Art. 1 Dichiarazione di guerra: l’Italia dichiara guerra all’Austria-Ungheria, con effetto immediato.', 'Austria-Ungheria'],
    ['Invadi Austria', 'Austria'],
    ['Attacchiamo la Serbia con tutte le forze disponibili', 'Serbia'],
    ['Offensiva contro il Regno di Grecia; mobilitazione generale.', 'Regno di Grecia'],
    ['Guerra contro la Bulgaria e occupazione di Sofia', 'Bulgaria'],
  ])('riconosce il bersaglio in «%s»', (text, target) => {
    expect(extractWarTargets(text)).toEqual([target]);
  });

  it.each([
    'Nessun ordine offensivo verso la Macedonia senza copertura del Tesoro',
    'Non dichiariamo guerra alla Francia',
    'Se la Serbia attacca, dichiareremo guerra alla Serbia',
    'Prepariamo un piano di invasione della Grecia',
    'Costruire una fabbrica a Milano',
    'Rafforziamo la difesa del confine con la Slovenia',
  ])('non trasforma in guerra «%s»', text => {
    expect(extractWarTargets(text)).toEqual([]);
  });
});

const regions = [
  { id: 'it-n', name: 'Nord Italia', owner: 'ITA', borders: ['it-c', 'fr-se', 'at-w'] },
  { id: 'it-c', name: 'Centro Italia', owner: 'ITA', borders: ['it-n', 'it-s'] },
  { id: 'it-s', name: 'Sud Italia', owner: 'ITA', borders: ['it-c'] },
  { id: 'fr-se', name: 'Provenza', owner: 'FRA', borders: ['it-n'] },
  { id: 'at-w', name: 'Tirolo', owner: 'AUT', borders: ['it-n'] },
  { id: 'gr', name: 'Grecia', owner: 'GRC', borders: [] },
];
const unit = (id: string, regionId: string, extra: Record<string, unknown> = {}) => ({
  id, name: `Brigata ${id}`, polityId: 'ITA', regionId, status: 'operational', frontId: null, ...extra,
});

describe('planOffensive — reparti verso il confine nemico', () => {
  it('manda i reparti alla provincia di confine e attacca chi è già lì', () => {
    const plan = planOffensive({
      playerId: 'ITA', targetId: 'FRA', regions,
      units: [unit('a', 'it-s'), unit('b', 'it-n'), unit('c', 'it-c')],
    });
    expect(plan.stagingRegionIds).toEqual(['it-n']);
    expect(plan.blockers).toEqual([]);
    expect(plan.assignments).toEqual([
      { unitId: 'a', unitName: 'Brigata a', fromRegionId: 'it-s', stagingRegionId: 'it-n', alreadyThere: false },
      { unitId: 'b', unitName: 'Brigata b', fromRegionId: 'it-n', stagingRegionId: 'it-n', alreadyThere: true },
      { unitId: 'c', unitName: 'Brigata c', fromRegionId: 'it-c', stagingRegionId: 'it-n', alreadyThere: false },
    ]);
  });

  it('non sposta reparti distrutti, in ritirata, in marcia, stranieri o già su un altro fronte', () => {
    const plan = planOffensive({
      playerId: 'ITA', targetId: 'FRA', regions,
      units: [
        unit('d', 'it-s', { status: 'destroyed' }),
        unit('r', 'it-s', { status: 'retreating' }),
        unit('m', 'it-s', { movement: { targetRegionId: 'it-c' } }),
        unit('f', 'it-s', { frontId: 'front-AUT' }),
        { ...unit('x', 'it-s'), polityId: 'FRA' },
      ],
    });
    expect(plan.assignments).toEqual([]);
    expect(plan.blockers).toEqual(['no_units']);
  });

  it('dichiara l’assenza di confine terrestre invece di inventare un fronte', () => {
    const plan = planOffensive({ playerId: 'ITA', targetId: 'GRC', regions, units: [unit('a', 'it-s')] });
    expect(plan.stagingRegionIds).toEqual([]);
    expect(plan.assignments).toEqual([]);
    expect(plan.blockers).toEqual(['no_border']);
  });
});
