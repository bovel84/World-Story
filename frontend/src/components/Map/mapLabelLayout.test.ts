import { describe, expect, it } from 'vitest';
import { layoutMapLabels, mapCityLabelBudget, mapLabelPadding, rectsOverlap, type MapLabelRect } from './mapLabelLayout';

const rect = (left: number, top: number, width: number, height: number): MapLabelRect => ({
  left, top, right: left + width, bottom: top + height,
});

describe('etichette mappa — collisioni su rettangoli reali', () => {
  it('riconosce sovrapposizioni includendo il padding richiesto', () => {
    expect(rectsOverlap(rect(0, 0, 10, 10), rect(10, 0, 10, 10))).toBe(true);
    expect(rectsOverlap(rect(0, 0, 10, 10), rect(10, 0, 10, 10), 0)).toBe(false);
    expect(rectsOverlap(rect(0, 0, 10, 10), rect(20, 20, 10, 10))).toBe(false);
  });

  it('unifica paesi e città: vince la priorità, la città soccombe senza alternative', () => {
    const result = layoutMapLabels({
      candidates: [
        { id: 'country-san-marino', priority: 4500, rect: rect(0, 0, 80, 14) },
        { id: 'city-firenze', priority: 1200, rect: rect(2, 2, 60, 14), countsTowardBudget: true },
        { id: 'city-ancona', priority: 1200, rect: rect(200, 200, 60, 14), countsTowardBudget: true },
      ],
      budget: 8,
    });
    expect(result.accepted.has('country-san-marino')).toBe(true);
    expect(result.accepted.has('city-firenze')).toBe(false);
    expect(result.accepted.has('city-ancona')).toBe(true);
    expect(result.suppressed).toContain('city-firenze');
  });

  it('protegge il pittogramma di unità e fronte, non il riquadro d’impatto da 44px', () => {
    const result = layoutMapLabels({
      candidates: [
        { id: 'city-trento', priority: 1200, rect: rect(4, 4, 60, 14), countsTowardBudget: true },
        { id: 'city-ancona', priority: 1200, rect: rect(200, 200, 60, 14), countsTowardBudget: true },
      ],
      obstacles: [rect(0, 0, 24, 18)],
      budget: 8,
    });
    expect(result.accepted.has('city-trento')).toBe(false);
    expect(result.accepted.has('city-ancona')).toBe(true);
  });

  it('una capitale o la città selezionata prova la posizione alternativa prima di tacere', () => {
    const result = layoutMapLabels({
      candidates: [
        { id: 'country', priority: 6000, rect: rect(0, 0, 80, 14) },
        {
          id: 'capital-firenze', priority: 5000, rect: rect(2, 2, 60, 14),
          alternates: [rect(2, 40, 60, 14)], countsTowardBudget: true,
        },
      ],
      budget: 8,
    });
    expect(result.accepted.get('capital-firenze')).toMatchObject({ alternateIndex: 1, rect: rect(2, 40, 60, 14) });
  });

  it('il budget limita le etichette non interattive a vista ampia, ma non le priorità esenti', () => {
    const candidates = Array.from({ length: 12 }, (_, index) => ({
      id: `city-${index}`, priority: 1000 - index, rect: rect(index * 100, 0, 60, 14),
      countsTowardBudget: index !== 0,
    }));
    const result = layoutMapLabels({ candidates, budget: 3 });
    // city-0 è esente (selezionata/capitale): entra comunque.
    expect(result.accepted.has('city-0')).toBe(true);
    expect(result.budgetUsed).toBe(3);
    expect(result.accepted.size).toBe(4);
  });

  it('è deterministico a parità di priorità', () => {
    const candidates = [
      { id: 'b', priority: 1, rect: rect(0, 0, 10, 10) },
      { id: 'a', priority: 1, rect: rect(5, 0, 10, 10) },
    ];
    expect(layoutMapLabels({ candidates, budget: 8 }).accepted.has('b')).toBe(true);
    expect(layoutMapLabels({ candidates, budget: 8 }).accepted.has('a')).toBe(false);
  });
});

describe('budget delle etichette a vista ampia', () => {
  it('mostra meno città a zoom mondo e più dettaglio avvicinandosi', () => {
    expect(mapCityLabelBudget(1)).toBeLessThan(mapCityLabelBudget(3));
    expect(mapCityLabelBudget(3)).toBeLessThan(mapCityLabelBudget(4));
    expect(mapCityLabelBudget(6)).toBeGreaterThan(mapCityLabelBudget(3));
  });

  it('su schermo compatto riduce il budget, senza azzerarlo', () => {
    expect(mapCityLabelBudget(3, true)).toBeLessThan(mapCityLabelBudget(3, false));
    expect(mapCityLabelBudget(3, true)).toBeGreaterThan(0);
  });
});

describe('spaziatura delle etichette', () => {
  it('a vista mondo lascia più aria ai nomi dei paesi, con adattamento compatto', () => {
    expect(mapLabelPadding(2)).toBeGreaterThan(mapLabelPadding(3.4));
    expect(mapLabelPadding(3.4)).toBeGreaterThanOrEqual(4);
    expect(mapLabelPadding(2, true)).toBeLessThan(mapLabelPadding(2, false));
    expect(mapLabelPadding(2, true)).toBeGreaterThanOrEqual(4);
    expect(mapLabelPadding(6)).toBe(4);
  });
});

describe('Prova del 13/12 — microstati e controlli', () => {
  it('San Marino non scrive il nome sopra l’Italia alla vista iniziale; Malta e Andorra sì', async () => {
    const { isMicrostateLabelHidden } = await import('./mapLabelLayout');
    expect(isMicrostateLabelHidden(0.007, 5)).toBe(true);
    expect(isMicrostateLabelHidden(0.007, 7.5)).toBe(false);
    expect(isMicrostateLabelHidden(0.032, 5)).toBe(false);
    expect(isMicrostateLabelHidden(0.05, 3)).toBe(false);
    expect(isMicrostateLabelHidden(0, 3)).toBe(false);
  });
});

describe('etichette parziali ai bordi mappa', () => {
  it('accetta solo etichette interamente dentro la mappa con margine', async () => {
    const { isLabelFullyInsideMap } = await import('./mapLabelLayout');
    const map = { left: 0, top: 0, right: 390, bottom: 700 };
    expect(isLabelFullyInsideMap({ left: 10, top: 10, right: 80, bottom: 24 }, map)).toBe(true);
    expect(isLabelFullyInsideMap({ left: 360, top: 10, right: 420, bottom: 24 }, map)).toBe(false);
    expect(isLabelFullyInsideMap({ left: -8, top: 10, right: 60, bottom: 24 }, map)).toBe(false);
  });
});
