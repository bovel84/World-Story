/**
 * Cibo: la magnitudine decide l'allarme (C5)
 * ==========================================
 *
 * Difetto misurato (fix/situazioni-iniziali-uguali, Task 6/C5): il Giappone
 * della misura ha 4,98 mesi di scorte e un saldo alimentare di −0,37 al mese,
 * cioè 44,3 mesi prima dell'esaurimento. Il predicato del Task 2 guardava il
 * **segno** del saldo (`coverage < 2 && saldo < 0`, ma anche solo saldo < 0) e
 * produceva `food-coverage` importanza 3, «Scorte alimentari sotto soglia»,
 * «cibo per 5 mesi» e 6 punti di disagio in crisi. L'India (1,83 mesi, −9,55,
 * 6,18 mesi a esaurimento) ha un deficit serio e deve continuare ad allarmare.
 *
 * Regola: un deficit di produzione è un allarme quando il tempo che resta non
 * basta più a intervenire (esaurimento entro un anno), non quando il saldo ha
 * il segno meno. Titolo, testo, importanza, disagio e pressione citano la
 * magnitudine misurata; senza la misura del tempo resta il segno, come prima.
 */
import { describe, expect, it } from 'vitest';
import { buildVerifiedWorldSnapshot, type VerifiedWorldSnapshot } from '../src/core/government/VerifiedWorldSnapshot';
import { advisorBriefingSentences, buildRealitySignals } from '../src/core/government/RealitySignals';
import { assessCrisis, type CrisisInput } from '../src/core/simulation/NationCrisis';
import { generatePressures, type PressureSnapshot } from '../src/core/simulation/PeacetimePressures';
import { foodCoverageLine, measuredOutcomeLines } from '../src/core/government/GovernmentSituations';
import { evaluateFoodShortage } from '../src/core/simulation/FoodShortage';

interface Numbers {
  /** Scorte alimentari del motore (indice). */
  stock: number;
  /** Fabbisogno alimentare mensile del motore (indice). */
  need: number;
  /** Saldo alimentare mensile (produzione − consumo). */
  balance: number | null;
}

function world({ stock, need, balance }: Numbers, extra: { previous?: VerifiedWorldSnapshot | null } = {}): VerifiedWorldSnapshot {
  return buildVerifiedWorldSnapshot({
    gameData: {
      id: 'food-magnitude', playerPolityId: 'JPN', playerPolityName: 'Giappone',
      currentDate: '1951-04-01', currentTurn: 3,
      world: { regions: { home: { id: 'home', name: 'Tokyo', owner: 'JPN', coastal: true, objects: [] } } },
      worldState: {
        accounts: { JPN: { population: 84_000_000, monthlyBalance: 1, nominalGdpUsdBillions: 160, debtRatioPct: 20, debtServicePct: 3 } },
        resources: { stock: { money: 5, food: stock }, needs: { food: need } },
        arsenal: { units: {} },
      },
      relationships: {}, ongoingProcesses: [],
    },
    commitments: [], operationalRows: [],
    ...(balance !== null ? { foodMonthlyBalance: balance } : {}),
    previousSnapshot: extra.previous ?? null,
  });
}

// I numeri della misura: Giappone 4,98 mesi / −0,37 al mese → 44,3 a esaurimento;
// India 1,83 / −9,55 → 6,18. Le scorte sono derivate perché la corsa a
// esaurimento sia quella misurata (`scorte / |saldo|`).
const JAPAN: Numbers = { stock: 44.3 * 0.37, need: 44.3 * 0.37 / 4.98, balance: -0.37 };
const INDIA: Numbers = { stock: 6.18 * 9.55, need: 6.18 * 9.55 / 1.83, balance: -9.55 };
const SHORT: Numbers = { stock: 0.45, need: 1.5, balance: -3 };

const foodSignal = (snapshot: VerifiedWorldSnapshot) =>
  buildRealitySignals(snapshot).find(signal => signal.key === 'food-coverage');

describe('segnale cibo: il tempo che resta, non il segno del saldo', () => {
  it('Giappone: 5 mesi di scorte e 44 mesi a esaurimento non sono una carestia', () => {
    expect(foodSignal(world(JAPAN))).toBeUndefined();
  });

  it('un deficit minuscolo con scorte ampie non fa scattare l’allarme', () => {
    // Il vecchio salto: saldo −0,01 con 5 mesi di magazzino → allarme urgente.
    expect(foodSignal(world({ stock: 15, need: 3, balance: -0.01 }))).toBeUndefined();
  });

  it('India: copertura sotto i due mesi e sei mesi a esaurimento allarmano, senza «sotto soglia»', () => {
    const signal = foodSignal(world(INDIA))!;
    expect(signal).toBeDefined();
    expect(signal.importance).toBe(2);
    expect(signal.title).toBe('Produzione alimentare sotto il consumo');
    expect(signal.reason).toContain('copertura alimentare 1,8 mesi');
    expect(signal.reason).toContain('saldo alimentare mensile: -9,55');
    expect(signal.reason).toContain('a esaurimento in 6,2 mesi');
  });

  it('un paese davvero a secco resta urgente', () => {
    const signal = foodSignal(world(SHORT))!;
    expect(signal).toBeDefined();
    expect(signal.importance).toBe(3);
    expect(signal.title).toBe('Scorte alimentari quasi esaurite');
    expect(signal.reason).toContain('a esaurimento in 4,5 giorni');
  });
});

describe('predicato unico: la magnitudine è un input, non una deduzione del chiamante', () => {
  it('senza il tempo a esaurimento il segno del saldo resta un allarme (comportamento di prima)', () => {
    const verdict = evaluateFoodShortage({ coverageMonths: 4.98, monthlyBalance: -0.37 });
    expect(verdict.shortage).toBe(true);
    expect(verdict.monthsToEmpty).toBeNull();
  });

  it('con il tempo a esaurimento decide la magnitudine', () => {
    expect(evaluateFoodShortage({ coverageMonths: 4.98, monthlyBalance: -0.37, monthsToEmpty: 44.3 }).shortage).toBe(false);
    expect(evaluateFoodShortage({ coverageMonths: 1.83, monthlyBalance: -9.55, monthsToEmpty: 6.18 }).shortage).toBe(true);
    expect(evaluateFoodShortage({ coverageMonths: 1.83, monthlyBalance: -9.55, monthsToEmpty: 6.18 }).monthsToEmpty).toBe(6.18);
  });
});

const crisisBase: CrisisInput = {
  stability: 60, socialTension: 30, annualGrowthRate: 0.02, monthlyBalance: 0.4,
  nominalGdpUsdBillions: 160, debtRatioPct: 30, debtServicePct: 6, baselineDebtRatioPct: 30,
  overdraftMld: 0, foodCoverageMonths: 4, taxRatePct: 12, militaryPower: 80,
  hostileNeighbours: [], atWar: false,
};
const revolt = (input: Partial<CrisisInput>) =>
  assessCrisis({ ...crisisBase, ...input }).risks.find(risk => risk.dimension === 'revolt')!;

describe('crisi: il disagio da fame segue la magnitudine', () => {
  it('Giappone: nessun disagio e nessun driver «cibo» con 44 mesi di scorte', () => {
    const japan = revolt({ foodCoverageMonths: 4.98, foodMonthlyBalance: -0.37, foodMonthsToEmpty: 44.3 });
    const noFood = revolt({ foodCoverageMonths: null });
    expect(japan.drivers.join(' ')).not.toMatch(/cibo|alimentare/);
    expect(japan.score).toBeCloseTo(noFood.score, 6);
  });

  it('India: driver con fatto e magnitudine, disagio moderato', () => {
    const india = revolt({ foodCoverageMonths: 1.83, foodMonthlyBalance: -9.55, foodMonthsToEmpty: 6.18 });
    const noFood = revolt({ foodCoverageMonths: null });
    expect(india.drivers).toContain('cibo per 1,8 mesi, esaurimento in 6,2 mesi');
    const delta = india.score - noFood.score;
    expect(delta).toBeGreaterThan(0);
    expect(delta).toBeLessThan(6);
  });

  it('un paese a secco paga il disagio pieno', () => {
    const short = revolt({ foodCoverageMonths: 0.4, foodMonthlyBalance: -3, foodMonthsToEmpty: 0.15 });
    expect(short.drivers.join(' ')).toContain('cibo per 12 giorni, esaurimento in 4,5 giorni');
    expect(short.score - revolt({ foodCoverageMonths: null }).score).toBeGreaterThan(15);
  });
});

const pressureBase: PressureSnapshot = {
  polityId: 'JPN', name: 'Giappone', turn: 3, date: '1951-04-01', seed: 'game-abc',
  atWar: false, stability: 60, socialTension: 20, annualGrowthRate: 0.02, deficitRatioPct: 0,
  debtRatioPct: 20, taxRatePct: 12, militaryPower: 80, provinces: 3, mobilized: 0,
  foodCoverageMonths: 5,
  neighbours: [{ polityId: 'KOR', name: 'Corea', militaryPower: 40, stance: 'neutral' }],
};
const harvest = (snapshot: PressureSnapshot) =>
  generatePressures(snapshot, { maxPressures: 4 }).find(pressure => pressure.template === 'harvest-failure');

describe('pressioni: «Carestia incombente» solo quando la fame è vicina', () => {
  it('Giappone: cinque mesi di scorte e 44 a esaurimento non producono la carestia', () => {
    expect(harvest({ ...pressureBase, foodCoverageMonths: 4.98, foodMonthlyBalance: -0.37, foodMonthsToEmpty: 44.3 })).toBeUndefined();
  });

  it('India: la pressione si apre, ma è fragilità degli approvvigionamenti e dice il saldo', () => {
    const pressure = harvest({ ...pressureBase, foodCoverageMonths: 1.83, foodMonthlyBalance: -9.55, foodMonthsToEmpty: 6.18 })!;
    expect(pressure).toBeDefined();
    expect(pressure.title).toBe('Approvvigionamenti alimentari sotto pressione');
    expect(pressure.detail).toContain('saldo -9,55 al mese');
    expect(pressure.detail).toContain('esaurimento in 6,2 mesi');
  });

  it('scorte quasi finite: la carestia resta, e il testo non incolpa il magazzino', () => {
    const pressure = harvest({ ...pressureBase, foodCoverageMonths: 0.4, foodMonthlyBalance: -3, foodMonthsToEmpty: 0.15 })!;
    expect(pressure.title).toBe('Carestia incombente');
    expect(pressure.detail).toContain('copre 12 giorni');
    expect(pressure.detail).toContain('esaurimento in 4,5 giorni');
  });

  it('il testo non inventa un saldo zero quando il motore non lo misura', () => {
    // Senza saldo vale la soglia storica (1,5 mesi < 2): la pressione si apre,
    // ma non può dire «saldo 0 al mese» — non è un fatto misurato.
    const pressure = harvest({ ...pressureBase, foodCoverageMonths: 1, foodMonthlyBalance: undefined })!;
    expect(pressure).toBeDefined();
    expect(pressure.detail).not.toContain('saldo 0');
    expect(pressure.detail).not.toContain('saldo');
  });
});

describe('situazioni: la copertura porta con sé la magnitudine', () => {
  const facts = {
    socialTension: 20, stability: 60, deficitRatioPct: 0, debtRatioPct: 20, taxRatePct: 12,
    militaryPower: 80, mobilized: 0, foodCoverageMonths: 1.83,
  };

  it('senza saldo e tempo all’esaurimento resta la copertura, come prima', () => {
    expect(foodCoverageLine(facts)).toBe('Copertura alimentare 1,8 mesi');
  });

  it('con i fatti del motore la riga dice saldo mensile ed esaurimento', () => {
    expect(foodCoverageLine({ ...facts, foodMonthlyBalance: -9.55, foodMonthsToEmpty: 6.18 }))
      .toBe('Copertura alimentare 1,8 mesi (saldo -9,55 al mese, esaurimento in 6,2 mesi)');
  });

  it('una copertura ignota non diventa zero', () => {
    expect(foodCoverageLine({ ...facts, foodCoverageMonths: null })).toBeNull();
  });

  it('una riga senza cifre («meno di un giorno») non si perde nel rapporto dell’atto', () => {
    const lines = measuredOutcomeLines({ ...facts, foodCoverageMonths: 0.02, foodMonthlyBalance: -3, foodMonthsToEmpty: 0.015 });
    expect(lines).toContain('Copertura alimentare meno di un giorno (saldo -3 al mese, esaurimento in meno di un giorno)');
  });
});

describe('briefing: il vincolo alimentare dice la magnitudine, non una soglia', () => {
  it('senza tempo a esaurimento il vincolo non afferma che la copertura è critica', () => {
    // Motore senza saldo né corsa: copertura 1,5 mesi, importanza 2.
    const snapshot = world({ stock: 1.5, need: 1, balance: null });
    const briefing = advisorBriefingSentences(snapshot);
    expect(briefing).not.toContain('è critica');
    expect(briefing).toContain('non è misurato');
  });

  it('una copertura davvero critica resta critica', () => {
    const snapshot = world({ stock: 0.3, need: 1, balance: null });
    expect(advisorBriefingSentences(snapshot)).toContain('è critica');
  });
});
