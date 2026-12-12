/**
 * C12 — Aperture non-template: «dati insufficienti» solo quando i dati
 * mancano davvero.
 *
 * Misura 2026-12-07: BRA non aveva segnali, cibo 2,13 e un disavanzo di
 * −0,825 mld (cassa 15,9 mesi) ma l'apertura diceva «il quadro disponibile non
 * basta per giudicare la solidità della nostra posizione», come se i dati non
 * ci fossero. Il ramo positivo richiedeva `monthlyBalance >= 0`.
 *
 * Ora un paese senza segnali ma con misure reali riceve un'apertura «stabile»
 * (o «margine stretto») con i suoi numeri; la frase d'incertezza resta per i
 * dati davvero mancanti. Il testo diplomatico nomina la controparte quando la
 * conosce.
 */
import { describe, expect, it } from 'vitest';
import { buildVerifiedWorldSnapshot } from '../src/core/government/VerifiedWorldSnapshot';
import { advisorBriefingSentences, buildRealitySignals } from '../src/core/government/RealitySignals';

type Options = {
  balance?: number | null;
  treasury?: number | null;
  food?: number;
  /** Saldo alimentare mensile del motore: distingue carestia da scorta bassa. */
  foodBalance?: number;
  relationships?: Record<string, Record<string, string>>;
  polityNames?: Record<string, string>;
};

function snapshot(options: Options = {}) {
  const account: Record<string, unknown> = {
    population: 170_000_000, socialTension: 20, stability: 60, nominalGdpUsdBillions: 1_000,
    debtRatioPct: 40, debtServicePct: 5,
  };
  if (options.balance !== null) account.monthlyBalance = options.balance ?? -0.825;
  const stock: Record<string, number> = { food: options.food ?? 2.13, weapons: 1 };
  // `treasury: null` significa cassa **non misurata**, non zero.
  if (options.treasury !== null) stock.money = options.treasury ?? 13.1;
  return buildVerifiedWorldSnapshot({
    gameData: {
      id: 'c12', playerPolityId: 'BRA', playerPolityName: 'Brasile', currentDate: '2000-06-01', currentTurn: 3,
      world: { regions: { home: { id: 'home', name: 'Brasilia', owner: 'BRA', coastal: true, objects: [] } } },
      worldState: {
        accounts: { BRA: account },
        resources: { stock, needs: { food: 1 } },
        arsenal: { units: {} },
      },
      relationships: options.relationships ?? {},
      polityNames: options.polityNames,
      ongoingProcesses: [],
    },
    commitments: [], operationalRows: [], foodCoverageMonths: options.food ?? 2.13,
    ...(options.foodBalance !== undefined ? { foodMonthlyBalance: options.foodBalance } : {}),
  });
}

describe('C12 — apertura del Consigliere', () => {
  it('un disavanzo sostenibile con scorte reali non è «dati insufficienti»', () => {
    const s = snapshot();
    expect(buildRealitySignals(s)).toEqual([]);
    const briefing = advisorBriefingSentences(s);
    expect(briefing).not.toContain('non basta');
    expect(briefing).toContain('2,1 mesi');
    // I numeri sono quelli misurati: disavanzo e cassa, non un template.
    expect(briefing).toContain('0,83');
    expect(briefing).toContain('13,1');
  });

  it('un margine stretto resta misurato: si dice, non si tace come se i dati mancassero', () => {
    // Sei mesi di cassa su un disavanzo mensile: nessun segnale (la soglia è
    // tre mesi) ma nemmeno un margine da dichiarare stabile.
    const s = snapshot({ balance: -1, treasury: 6, food: 2.13 });
    expect(buildRealitySignals(s)).toEqual([]);
    const briefing = advisorBriefingSentences(s);
    expect(briefing).not.toContain('non basta');
    expect(briefing).toContain('6 mesi');
    expect(briefing).toContain('2,1 mesi');
  });

  it('senza le misure l’incertezza resta dichiarata', () => {
    const s = snapshot({ balance: null });
    const briefing = advisorBriefingSentences(s);
    expect(briefing).toContain('non basta');
  });

  it('una copertura sotto i due mesi non diventa «nessuna urgenza», nemmeno con il saldo in pareggio', () => {
    // Round 1 — il saldo alimentare positivo spegne il segnale (non è carestia),
    // ma un mese di scorte resta poco: la frase «nessuna urgenza» era falsa.
    const s = snapshot({ balance: 0.5, food: 1, foodBalance: 0.5 });
    expect(buildRealitySignals(s)).toEqual([]);
    const briefing = advisorBriefingSentences(s);
    expect(briefing).not.toContain('nessuna urgenza');
    expect(briefing).toContain('copertura alimentare è bassa');
    expect(briefing).toContain('1 mese');
    expect(briefing).toContain('0,5');
  });

  it('la cassa oltre due anni non stampa un numero di mesi assurdo', () => {
    const s = snapshot({ balance: -0.5, treasury: 6000 });
    const briefing = advisorBriefingSentences(s);
    expect(briefing).toContain('oltre due anni');
    expect(briefing).not.toContain('12000');
  });

  it('senza la cassa il margine non si giudica: si dice che la cassa non è misurata', () => {
    const s = snapshot({ balance: -0.825, treasury: null });
    const briefing = advisorBriefingSentences(s);
    expect(briefing).toContain('cassa non è misurata');
    expect(briefing).not.toContain('margine stretto');
    expect(briefing).toContain('0,83');
  });

  it('il testo diplomatico nomina la controparte ostile', () => {
    const s = snapshot({ relationships: { BRA: { DZA: 'hostile' } }, polityNames: { DZA: 'Algeria' } });
    expect(buildRealitySignals(s).map(signal => signal.domain)).toContain('diplomacy');
    expect(advisorBriefingSentences(s)).toContain('Algeria');
  });

  it('senza il nome leggibile non stampa il codice della polity', () => {
    const s = snapshot({ relationships: { BRA: { DZA: 'hostile' } } });
    expect(advisorBriefingSentences(s)).not.toContain('DZA');
    // Forma anonima: il rapporto resta un fatto, il codice interno no.
    expect(advisorBriefingSentences(s)).toContain('rapporti ostili rendono delicata');
  });
});
