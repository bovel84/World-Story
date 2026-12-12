/**
 * L'allarme cibo guarda la PRODUZIONE, non solo le scorte
 * ======================================================
 *
 * Difetto misurato (fix/situazioni-iniziali-uguali, Task 2): la copertura è
 * `scorte / fabbisogno` e ignora il raccolto. Le scorte iniziali sono una
 * quota dei mesi di riserva della classe di sviluppo (1,5 mesi per il reddito
 * medio-basso), quindi quasi ogni paese partiva con `food-coverage` — anche
 * quelli che producono quanto consumano. Germania 1914: 1,1 mesi, come una
 * carestia.
 *
 * Regola (Task 6/C5, la magnitudine): un paese che produce almeno quanto consuma
 * non è in emergenza solo perché tiene poche settimane di magazzino. Resta un
 * allarme quando la copertura è critica (< 0,5 mesi: margine nullo), quando le
 * scorte calano sotto i due mesi, oppure quando la produzione non copre il
 * consumo **e** il tempo che resta non basta a intervenire (`monthsToEmpty` <
 * 12 mesi). Senza la misura del tempo vale il segno del saldo, come prima;
 * senza il fatto sul saldo (motore che non lo fornisce) vale la soglia storica
 * dei due mesi.
 */
import { describe, expect, it } from 'vitest';
import { buildVerifiedWorldSnapshot, type VerifiedWorldSnapshot } from '../src/core/government/VerifiedWorldSnapshot';
import { advisorBriefingSentences, buildRealitySignals } from '../src/core/government/RealitySignals';
import {
  advanceStock, foodMonthlyBalance, foodProduction, normalizeStock,
  type ResourceStock,
} from '../src/core/simulation/MaterialEconomy';
import { evaluateFoodShortage, isSignificantDecline } from '../src/core/simulation/FoodShortage';
import type { NationalAccount } from '../src/core/simulation/WorldStateEngine';
import type { NaturalEndowment } from '../src/core/simulation/MilitaryIndustry';

type Options = {
  /** Copertura misurata in mesi (fatto del motore passato allo snapshot). */
  coverage: number;
  /** Saldo alimentare mensile del motore; `undefined` = motore che non lo fornisce. */
  monthlyBalance?: number | null;
  /** Scorte alimentari della fotografia (per misurare il calo). */
  food?: number;
  /** Mesi a esaurimento misurati dal motore (magnitudine dell'allarme). */
  monthsToEmpty?: number;
  turn?: number;
  date?: string;
  previous?: VerifiedWorldSnapshot | null;
};

function world(options: Options): VerifiedWorldSnapshot {
  return buildVerifiedWorldSnapshot({
    gameData: {
      id: 'food-production', playerPolityId: 'DEU', playerPolityName: 'Germania',
      currentDate: options.date ?? '1914-08-01',
      currentTurn: options.turn ?? 1,
      world: { regions: { home: { id: 'home', name: 'Berlino', owner: 'DEU', coastal: false, objects: [] } } },
      worldState: {
        accounts: {
          DEU: {
            population: 67_000_000, monthlyBalance: 1, nominalGdpUsdBillions: 300,
            debtRatioPct: 30, debtServicePct: 4,
          },
        },
        resources: { stock: { money: 10, food: options.food ?? 8.4 }, needs: { food: 7 } },
        arsenal: { units: {} },
      },
      relationships: {},
      ongoingProcesses: [],
    },
    commitments: [], operationalRows: [],
    foodCoverageMonths: options.coverage,
    ...(options.monthlyBalance !== undefined ? { foodMonthlyBalance: options.monthlyBalance } : {}),
    ...(options.monthsToEmpty !== undefined ? { foodMonthsToEmpty: options.monthsToEmpty } : {}),
    previousSnapshot: options.previous ?? null,
  });
}

const foodSignal = (snapshot: VerifiedWorldSnapshot) =>
  buildRealitySignals(snapshot).find(signal => signal.key === 'food-coverage');

describe('allarme cibo: produzione e scorte insieme', () => {
  it('non allarma un paese con 1,2 mesi di scorte ma produzione che copre il consumo', () => {
    const signal = foodSignal(world({ coverage: 1.2, monthlyBalance: 0.4 }));
    expect(signal).toBeUndefined();
  });

  it('allarma quando la produzione non copre il consumo e il tempo stringe', () => {
    // 8,4 di scorte, saldo −3 al mese, fabbisogno 7: 2,8 mesi a esaurimento, non
    // un deficit di segno con anni davanti (C5, la magnitudine).
    const signal = foodSignal(world({ coverage: 1.2, monthlyBalance: -3 }));
    expect(signal).toBeDefined();
    expect(signal!.reason).toContain('la produzione non copre il consumo');
    // Unità leggibile per il modello: il saldo è mensile, non «/mese» appeso.
    expect(signal!.reason).toContain('saldo alimentare mensile: -3 (indice del motore)');
    expect(signal!.reason).toContain('a esaurimento in 2,8 mesi');
  });

  it('un deficit piccolo con scorte ampie non è una carestia', () => {
    // Il caso del Giappone: 5 mesi di scorte e 44 a esaurimento con −0,37/mese.
    expect(foodSignal(world({ coverage: 4.98, monthlyBalance: -0.37, food: 16.39 }))).toBeUndefined();
  });

  it('allarma quando le scorte calano anche con produzione in pareggio', () => {
    const previous = world({ coverage: 1.2, monthlyBalance: 0, food: 10, turn: 1, date: '1914-07-01' });
    const signal = foodSignal(world({ coverage: 1.2, monthlyBalance: 0, food: 8.4, turn: 2, date: '1914-08-01', previous }));
    expect(signal).toBeDefined();
    expect(signal!.reason).toContain('scorte in calo');
  });

  it('allarma con copertura critica (< 0,5 mesi) anche se la produzione è in pareggio', () => {
    const signal = foodSignal(world({ coverage: 0.4, monthlyBalance: 0 }));
    expect(signal).toBeDefined();
    expect(signal!.importance).toBe(3);
  });

  it('senza il saldo del motore conserva la soglia di sempre', () => {
    const signal = foodSignal(world({ coverage: 1.2 }));
    expect(signal).toBeDefined();
  });

  it('non allarma un paese ben rifornito solo perché le scorte calano un po’', () => {
    // Un calo di scorte non è una carestia per chi ha cinque mesi di magazzino:
    // il ramo «in calo» vale solo sotto i due mesi (baseline comunque assente
    // nei chiamanti di produzione, il collegamento è del Task 4).
    const previous = world({ coverage: 5.2, monthlyBalance: 0, food: 30, turn: 1, date: '1914-07-01' });
    const signal = foodSignal(world({
      coverage: 5, monthlyBalance: 0, food: 28, turn: 2, date: '1914-08-01', previous,
    }));
    expect(signal).toBeUndefined();
  });
});

describe('calo significativo: la tendenza pesa, il rumore no', () => {
  it('un calo dello 0,5% con produzione in pareggio non è una carenza', () => {
    const previous = world({ coverage: 1.5075, monthlyBalance: 0.4, food: 10, turn: 1, date: '1914-07-01' });
    const snapshot = world({
      coverage: 1.5, monthlyBalance: 0.4, food: 9.95, turn: 2, date: '1914-08-01', previous,
    });
    expect(foodSignal(snapshot)).toBeUndefined();
    const verdict = evaluateFoodShortage({
      coverageMonths: 1.5, monthlyBalance: 0.4,
      previous: { coverageMonths: 1.5075, stock: 10 }, stock: 9.95,
    });
    expect(verdict.declining).toBe(false);
    expect(verdict.shortage).toBe(false);
  });

  it('un calo del 10% sotto i due mesi allarma e dice la magnitudine', () => {
    const previous = world({ coverage: 1.6667, monthlyBalance: 0.4, food: 10, turn: 1, date: '1914-07-01' });
    const snapshot = world({
      coverage: 1.5, monthlyBalance: 0.4, food: 9, monthsToEmpty: 3.2,
      turn: 2, date: '1914-08-01', previous,
    });
    const signal = foodSignal(snapshot)!;
    expect(signal).toBeDefined();
    expect(signal.importance).toBe(3);
    expect(signal.reason).toContain('copertura alimentare 1,5 mesi');
    expect(signal.reason).toContain('scorte in calo sul rilevamento precedente');
    // Il tempo a esaurimento vive in `economy`: era letto dai `facts`, dove non
    // esiste, quindi il vincolo diceva sempre «è critica».
    expect(signal.reason).toContain('a esaurimento in 3,2 mesi');
    const briefing = advisorBriefingSentences(snapshot);
    expect(briefing).toContain('si esaurirebbero in 3,2 mesi');
    expect(briefing).not.toContain('è critica');
  });

  it('con otto mesi di scorte un calo non accende l’allarme né dice «è critica»', () => {
    const previous = world({ coverage: 8.4, monthlyBalance: 0.4, food: 20, turn: 1, date: '1914-07-01' });
    const snapshot = world({
      coverage: 8, monthlyBalance: 0.4, food: 19.2, turn: 2, date: '1914-08-01', previous,
    });
    expect(foodSignal(snapshot)).toBeUndefined();
    expect(advisorBriefingSentences(snapshot)).not.toContain('è critica');
  });

  it('la soglia del 5% vale sia sulle scorte sia sulla copertura', () => {
    expect(isSignificantDecline(10, 9.5)).toBe(true);
    expect(isSignificantDecline(10, 9.51)).toBe(false);
    expect(isSignificantDecline(1.5, 1.425)).toBe(true);
    expect(isSignificantDecline(1.5, 1.43)).toBe(false);
    // Un precedente non misurabile non inventa un calo.
    expect(isSignificantDecline(null, 1)).toBe(false);
    expect(isSignificantDecline(0, 0)).toBe(false);
    // Scorte e copertura sono due misure distinte: basta una delle due.
    const stockOnly = evaluateFoodShortage({
      coverageMonths: 1.5, monthlyBalance: 0.4,
      previous: { coverageMonths: 1.5, stock: 10 }, stock: 9,
    });
    expect(stockOnly.declining).toBe(true);
    expect(stockOnly.shortage).toBe(true);
    const coverageOnly = evaluateFoodShortage({
      coverageMonths: 1.5, monthlyBalance: 0.4,
      previous: { coverageMonths: 1.6667, stock: 10 }, stock: 10,
    });
    expect(coverageOnly.declining).toBe(true);
  });
});

describe('predicato unico di carenza alimentare', () => {
  const verdict = (coverage: number | null, monthlyBalance: number | null, declining = false) =>
    evaluateFoodShortage({ coverageMonths: coverage, monthlyBalance, declining });

  it('produzione in pareggio non è carenza, anche con poche settimane di scorte', () => {
    expect(verdict(1.2, 0.4).shortage).toBe(false);
    expect(verdict(1.5, 0).shortage).toBe(false);
  });

  it('la produzione che non copre il consumo è carenza', () => {
    const result = verdict(1.2, -0.3);
    expect(result.shortage).toBe(true);
    expect(result.productionDeficit).toBe(true);
  });

  it('la copertura critica è carenza anche con produzione in pareggio', () => {
    const result = verdict(0.4, 0);
    expect(result.shortage).toBe(true);
    expect(result.critical).toBe(true);
  });

  it('il calo di scorte pesa solo sotto i due mesi', () => {
    expect(verdict(1.5, 0, true).shortage).toBe(true);
    expect(verdict(5, 0, true).shortage).toBe(false);
  });

  it('senza saldo del motore vale la soglia storica sulla sola copertura', () => {
    const legacy = verdict(1.2, null);
    expect(legacy.shortage).toBe(true);
    expect(legacy.legacy).toBe(true);
    expect(verdict(5, null).shortage).toBe(false);
    expect(verdict(null, null).shortage).toBe(false);
  });
});

describe('saldo alimentare del motore', () => {
  const account = {
    population: 60_000_000, forces: 0, mobilized: 0, factories: 0, ports: 0,
    universities: 0, monthlyBalance: 0, gdpPerCapitaUsd: 30_000,
  } as unknown as NationalAccount;
  const endowment: NaturalEndowment = { fertile_land: 3, fisheries: 1 };

  it('usa la stessa produzione del tick materiale', () => {
    const stock: ResourceStock = normalizeStock({ food: 10 });
    const tick = advanceStock(stock, account, 30, endowment);
    // Stessa formula, stesso periodo (un mese): nessuna seconda contabilità.
    expect(foodMonthlyBalance(account, endowment, stock)).toBeCloseTo(tick.flow.food!, 10);
    expect(foodProduction(account, endowment, stock)).toBeGreaterThan(0);
  });

  it('resta null quando il fabbisogno non è misurabile', () => {
    expect(foodMonthlyBalance(undefined, endowment, normalizeStock({}))).toBeNull();
  });
});

/**
 * Round 2 — Il vincolo del briefing non può promettere un margine che non c'è:
 * ora che `monthsToEmpty` è vivo, la prima frase «il margine c'è» compariva
 * anche con 0,3 mesi di scorte e 1,8 giorni a esaurimento. Il margine si
 * afferma solo quando la corsa supera la soglia d'allarme (`monthsToEmpty`
 * ≥ un anno) **e** la copertura non è critica; altrimenti il vincolo dice la
 * corsa misurata con il tono che le compete.
 */
describe('briefing: il margine si afferma solo quando c’è', () => {
  it('una copertura critica con corsa misurata non dice che il margine c’è', () => {
    const snapshot = world({ coverage: 0.3, monthlyBalance: -3, monthsToEmpty: 0.06 });
    expect(foodSignal(snapshot)).toBeDefined();
    const briefing = advisorBriefingSentences(snapshot);
    expect(briefing).not.toContain("il margine c'è");
    expect(briefing).toContain('si esaurirebbero in 1,8 giorni');
    expect(briefing).toContain('è critica');
  });

  it('una corsa corta con copertura sopra il mese non promette margine', () => {
    // 3,2 mesi a esaurimento: il margine è stretto, non disponibile.
    const previous = world({ coverage: 1.6667, monthlyBalance: 0.4, food: 10, turn: 1, date: '1914-07-01' });
    const snapshot = world({
      coverage: 1.5, monthlyBalance: 0.4, food: 9, monthsToEmpty: 3.2,
      turn: 2, date: '1914-08-01', previous,
    });
    const briefing = advisorBriefingSentences(snapshot);
    expect(briefing).not.toContain("il margine c'è");
    expect(briefing).toContain('si esaurirebbero in 3,2 mesi');
    // La copertura non è critica: la frase critica non va usata a sproposito.
    expect(briefing).not.toContain('è critica');
  });

  it('con una corsa oltre l’anno il margine si può affermare', () => {
    // 1,5 mesi di scorte e 20 mesi a esaurimento: la scorta cala, ma c'è tempo.
    const previous = world({ coverage: 1.6667, monthlyBalance: -0.5, food: 11, turn: 1, date: '1914-07-01' });
    const snapshot = world({
      coverage: 1.5, monthlyBalance: -0.5, food: 10, monthsToEmpty: 20,
      turn: 2, date: '1914-08-01', previous,
    });
    expect(foodSignal(snapshot)).toBeDefined();
    const briefing = advisorBriefingSentences(snapshot);
    expect(briefing).toContain("il margine c'è");
    expect(briefing).toContain('si esaurirebbero in 20 mesi');
  });
});
