/**
 * Test del rimborso volontario del debito del Tesoro (Task B — P1 Consiglio).
 * Verifica il contratto **puro** del preventivo e dell'applicazione:
 *
 *  - preventivo = minimo fra tetto dell'atto (1,00 mld), 5% della cassa
 *    positiva e 1% dei titoli eleggibili, per difetto al centesimo, minimo 0,01;
 *  - finanziato **solo** da cassa positiva: nessun nuovo titolo, nessuno
 *    scoperto, nessun addebito oltre la cassa reale;
 *  - ordine deterministico di rimborso: cedola maggiore, poi scadenza, poi id;
 *  - lordo (titoli + scoperto) che scende dell'importo, netto della cassa
 *    positiva che **non** cambia, risparmio annuo misurato sullo stesso stock;
 *  - stock di ingresso mai mutato, né in caso di successo né di rifiuto;
 *  - rifiuto con codice stabile e nessuno stock restituito: mai un
 *    ridimensionamento automatico dell'importo.
 */
import { describe, it, expect } from 'vitest';
import {
  applyTreasuryDebtRetirement,
  quoteTreasuryDebtRetirement,
} from '../src/core/simulation/TreasuryDebtRetirement';
import {
  debtOf, netDebtOf, type ResourceStock,
} from '../src/core/simulation/MaterialEconomy';
import type { SovereignDebt } from '../src/core/simulation/SovereignDebt';

function tranche(overrides: Partial<SovereignDebt> = {}): SovereignDebt {
  return {
    id: 'debt-1', label: 'Titolo 10 anni', principal: 100, annualRatePct: 3,
    issuedDate: '2024-01-01', maturityDate: '2034-01-01', termYears: 10,
    ...overrides,
  };
}

function stock(overrides: Partial<ResourceStock> = {}): ResourceStock {
  return {
    money: 10, debts: [], food: 100, clothing: 100, weapons: 100, fuel: 100,
    research: 0, technologies: [], ...overrides,
  };
}

/** Il caso della scheda: cassa 22,92 mld e 1.249,14 mld di titoli. */
function goldenStock(): ResourceStock {
  return stock({
    money: 22.92,
    debts: [
      tranche({ id: 'debt-a', principal: 900, annualRatePct: 4.5, maturityDate: '2012-01-01' }),
      tranche({ id: 'debt-b', label: 'Titolo 15 anni', principal: 349.14, annualRatePct: 2, maturityDate: '2015-01-01', termYears: 15 }),
    ],
  });
}

const snapshot = (value: unknown) => JSON.parse(JSON.stringify(value));

describe('TreasuryDebtRetirement — preventivo', () => {
  it('propone il minimo fra tetto dell’atto, 5% di cassa e 1% dei titoli', () => {
    const quote = quoteTreasuryDebtRetirement(goldenStock());
    expect(quote).not.toBeNull();
    expect(quote!.hardCapMld).toBe(1);
    expect(quote!.cashCapMld).toBe(1.14); // 5% di 22,92 = 1,146 → per difetto
    expect(quote!.principalCapMld).toBe(12.49); // 1% di 1.249,14 = 12,4914 → per difetto
    expect(quote!.eligiblePrincipalMld).toBe(1249.14);
    expect(quote!.amountMld).toBe(1);
  });

  it('scende alla cassa disponibile quando è poca', () => {
    const quote = quoteTreasuryDebtRetirement(stock({
      money: 10,
      debts: [tranche({ id: 'debt-a', principal: 1249.14, annualRatePct: 4 })],
    }));
    expect(quote).not.toBeNull();
    expect(quote!.cashCapMld).toBe(0.5);
    expect(quote!.amountMld).toBe(0.5);
    expect(quote!.cashAfterMld).toBe(9.5);
    expect(quote!.grossDebtAfterMld).toBe(1248.64);
    // Il netto della cassa positiva è lo stesso prima e dopo: si sposta la
    // composizione, non la ricchezza netta.
    expect(quote!.netDebtBeforeMld).toBe(quote!.netDebtAfterMld);
  });

  it('scende al capitale disponibile quando il portafoglio è piccolo', () => {
    const quote = quoteTreasuryDebtRetirement(stock({
      money: 500,
      debts: [tranche({ id: 'debt-a', principal: 40, annualRatePct: 3 })],
    }));
    expect(quote).not.toBeNull();
    expect(quote!.principalCapMld).toBe(0.4); // 1% di 40
    expect(quote!.amountMld).toBe(0.4);
  });

  it('arrotonda per difetto al centesimo, mai per eccesso', () => {
    const input = stock({
      money: 12.99, // 5% = 0,6495 → 0,64 (il tetto di 1,00 non morde)
      debts: [tranche({ id: 'debt-a', principal: 1249.14, annualRatePct: 4 })],
    });
    const quote = quoteTreasuryDebtRetirement(input);
    expect(quote).not.toBeNull();
    expect(quote!.amountMld).toBe(0.64);
    const result = applyTreasuryDebtRetirement(input, 0.64);
    if (!result.ok) throw new Error(`rifiutato: ${result.error}`);
    expect(result.stock.money).toBeCloseTo(12.35, 10);
    expect(debtOf(result.stock)).toBe(1248.5);
  });

  it('non propone nulla senza titoli, senza cassa o sotto il centesimo', () => {
    expect(quoteTreasuryDebtRetirement(stock({ money: 22.92, debts: [] }))).toBeNull();
    expect(quoteTreasuryDebtRetirement(stock({ money: 0, debts: [tranche()] }))).toBeNull();
    expect(quoteTreasuryDebtRetirement(stock({ money: -5, debts: [tranche()] }))).toBeNull();
    // 5% di 0,019 = 0,00095: sotto il centesimo minimo.
    expect(quoteTreasuryDebtRetirement(stock({ money: 0.019, debts: [tranche()] }))).toBeNull();
    // Titoli tutti a capitale nullo: niente da rimborsare.
    expect(quoteTreasuryDebtRetirement(stock({
      money: 50, debts: [tranche({ principal: 0 })],
    }))).toBeNull();
  });

  it('non propone nulla su stock o portafoglio malformati', () => {
    const good = goldenStock();
    expect(quoteTreasuryDebtRetirement(null as unknown as ResourceStock)).toBeNull();
    expect(quoteTreasuryDebtRetirement({ ...good, money: Number.NaN })).toBeNull();
    expect(quoteTreasuryDebtRetirement({ ...good, money: '22.92' as unknown as number })).toBeNull();
    expect(quoteTreasuryDebtRetirement({ ...good, money: 1e12 })).toBeNull();
    expect(quoteTreasuryDebtRetirement({ ...good, debts: 'niente' as unknown as SovereignDebt[] })).toBeNull();
    // id duplicato: non si sa quale titolo si sta rimborsando.
    expect(quoteTreasuryDebtRetirement(stock({
      money: 50, debts: [tranche({ id: 'x' }), tranche({ id: 'x', principal: 50 })],
    }))).toBeNull();
    // tasso non finito o fuori scala.
    expect(quoteTreasuryDebtRetirement(stock({
      money: 50, debts: [tranche({ annualRatePct: Number.POSITIVE_INFINITY })],
    }))).toBeNull();
    expect(quoteTreasuryDebtRetirement(stock({
      money: 50, debts: [tranche({ annualRatePct: 5000 })],
    }))).toBeNull();
    // capitale negativo, fuori scala o non alla precisione del motore.
    expect(quoteTreasuryDebtRetirement(stock({
      money: 50, debts: [tranche({ principal: -1 })],
    }))).toBeNull();
    expect(quoteTreasuryDebtRetirement(stock({
      money: 50, debts: [tranche({ principal: 1e12 })],
    }))).toBeNull();
    expect(quoteTreasuryDebtRetirement(stock({
      money: 50, debts: [tranche({ principal: 1.2345 })],
    }))).toBeNull();
  });

  it('dichiara gli stessi numeri che l’applicazione produce', () => {
    const input = goldenStock();
    const quote = quoteTreasuryDebtRetirement(input);
    const result = applyTreasuryDebtRetirement(input, quote!.amountMld);
    if (!result.ok) throw new Error(`rifiutato: ${result.error}`);
    expect(result.cashBeforeMld).toBe(quote!.cashBeforeMld);
    expect(result.cashAfterMld).toBe(quote!.cashAfterMld);
    expect(result.grossDebtBeforeMld).toBe(quote!.grossDebtBeforeMld);
    expect(result.grossDebtAfterMld).toBe(quote!.grossDebtAfterMld);
    expect(result.netDebtBeforeMld).toBe(quote!.netDebtBeforeMld);
    expect(result.netDebtAfterMld).toBe(quote!.netDebtAfterMld);
    expect(result.annualInterestBeforeMld).toBe(quote!.annualInterestBeforeMld);
    expect(result.annualInterestAfterMld).toBe(quote!.annualInterestAfterMld);
    expect(result.annualSavingMld).toBe(quote!.annualSavingMld);
    expect(result.retired).toEqual(quote!.retired);
  });
});

describe('TreasuryDebtRetirement — applicazione', () => {
  it('cassa 22,92 e 1.249,14 di titoli: la misura da 1,00 dà i numeri della scheda', () => {
    const input = goldenStock();
    expect(debtOf(input)).toBe(1249.14);
    expect(netDebtOf(input)).toBe(1226.22);
    const result = applyTreasuryDebtRetirement(input, 1);
    if (!result.ok) throw new Error(`rifiutato: ${result.error}`);
    expect(result.amountMld).toBe(1);
    expect(result.stock.money).toBe(21.92);
    expect(debtOf(result.stock)).toBe(1248.14);
    expect(netDebtOf(result.stock)).toBe(1226.22);
    expect(result.cashBeforeMld).toBe(22.92);
    expect(result.cashAfterMld).toBe(21.92);
    expect(result.grossDebtBeforeMld).toBe(1249.14);
    expect(result.grossDebtAfterMld).toBe(1248.14);
    expect(result.netDebtBeforeMld).toBe(1226.22);
    expect(result.netDebtAfterMld).toBe(1226.22);
    // La cedola maggiore viene prima, come chiede il contratto.
    expect(result.retired).toHaveLength(1);
    expect(result.retired[0]).toMatchObject({
      id: 'debt-a', label: 'Titolo 10 anni', principalRetiredMld: 1, annualRatePct: 4.5,
    });
    // Risparmio annuo misurato sullo stesso stock: 1,00 × 4,5% = 0,045.
    expect(result.annualInterestBeforeMld).toBe(47.483);
    expect(result.annualInterestAfterMld).toBe(47.438);
    expect(result.annualSavingMld).toBe(0.045);
  });

  it('non muta lo stock di ingresso', () => {
    const input = goldenStock();
    const before = snapshot(input);
    const result = applyTreasuryDebtRetirement(input, 1);
    expect(result.ok).toBe(true);
    expect(input).toEqual(before);
    expect(debtOf(input)).toBe(1249.14);
    expect(input.money).toBe(22.92);
    if (!result.ok) throw new Error('atteso successo');
    // Il titolo toccato è un oggetto nuovo, quello intatto resta condiviso.
    expect(result.stock.debts[0]).not.toBe(input.debts[0]);
    expect(result.stock.debts[1]).toBe(input.debts[1]);
    expect(result.stock.debts[0].principal).toBe(899);
  });

  it('conserva gli altri saldi e la precisione della cassa', () => {
    const input = stock({
      money: 22.920001,
      debts: [tranche({ id: 'debt-a', principal: 900, annualRatePct: 4.5 })],
      food: 123.456789, clothing: 7.0005, weapons: 4, fuel: 9.125, research: 55,
      technologies: ['motorizzazione'],
    });
    const result = applyTreasuryDebtRetirement(input, 1);
    if (!result.ok) throw new Error(`rifiutato: ${result.error}`);
    // 1e-6 di cassa non deve sparire in un arrotondamento al centesimo.
    expect(result.stock.money).not.toBe(21.92);
    expect(result.stock.money).toBeCloseTo(21.920001, 12);
    expect(result.stock.food).toBe(123.456789);
    expect(result.stock.clothing).toBe(7.0005);
    expect(result.stock.weapons).toBe(4);
    expect(result.stock.fuel).toBe(9.125);
    expect(result.stock.research).toBe(55);
    expect(result.stock.technologies).toEqual(['motorizzazione']);
  });

  it('il lordo scende e il netto non cambia', () => {
    const input = stock({
      money: 40,
      debts: [
        tranche({ id: 'debt-a', principal: 300, annualRatePct: 5 }),
        tranche({ id: 'debt-b', principal: 200, annualRatePct: 1 }),
      ],
    });
    const result = applyTreasuryDebtRetirement(input, 1);
    if (!result.ok) throw new Error(`rifiutato: ${result.error}`);
    expect(result.grossDebtBeforeMld - result.grossDebtAfterMld).toBe(1);
    expect(result.netDebtAfterMld).toBe(result.netDebtBeforeMld);
    expect(result.cashBeforeMld - result.cashAfterMld).toBe(1);
    expect(result.annualSavingMld).toBe(0.05);
  });

  it('rimborsa prima la cedola più alta, poi la scadenza, poi l’id', () => {
    const input = stock({
      money: 100,
      debts: [
        tranche({ id: 'basso', principal: 50, annualRatePct: 2, maturityDate: '2010-01-01' }),
        tranche({ id: 'alto-tardi', principal: 50, annualRatePct: 5, maturityDate: '2030-01-01' }),
        tranche({ id: 'alto-presto-z', principal: 50, annualRatePct: 5, maturityDate: '2015-01-01' }),
        tranche({ id: 'alto-presto-a', principal: 50, annualRatePct: 5, maturityDate: '2015-01-01' }),
      ],
    });
    const quote = quoteTreasuryDebtRetirement(input);
    expect(quote).not.toBeNull();
    expect(quote!.amountMld).toBe(1);
    const result = applyTreasuryDebtRetirement(input, 1);
    if (!result.ok) throw new Error(`rifiutato: ${result.error}`);
    expect(result.retired.map(line => line.id)).toEqual(['alto-presto-a']);
    const after = new Map(result.stock.debts.map(debt => [debt.id, debt.principal]));
    expect(after.get('alto-presto-a')).toBe(49);
    expect(after.get('alto-presto-z')).toBe(50);
    expect(after.get('alto-tardi')).toBe(50);
    expect(after.get('basso')).toBe(50);
  });

  it('attraversa più titoli e rimuove quelli estinti', () => {
    const input = stock({
      money: 100,
      debts: [
        tranche({ id: 'debt-a', principal: 0.3, annualRatePct: 5, maturityDate: '2010-01-01' }),
        tranche({ id: 'debt-b', principal: 0.7, annualRatePct: 2, maturityDate: '2011-01-01' }),
      ],
    });
    const result = applyTreasuryDebtRetirement(input, 0.5);
    if (!result.ok) throw new Error(`rifiutato: ${result.error}`);
    expect(result.retired.map(line => [line.id, line.principalRetiredMld])).toEqual([
      ['debt-a', 0.3], ['debt-b', 0.2],
    ]);
    expect(result.stock.debts).toHaveLength(1);
    expect(result.stock.debts[0]).toMatchObject({ id: 'debt-b', principal: 0.5 });
    expect(debtOf(result.stock)).toBe(0.5);
  });

  it('estinguendo tutto il portafoglio non resta alcun titolo', () => {
    const input = stock({
      money: 100,
      debts: [
        tranche({ id: 'debt-a', principal: 0.5, annualRatePct: 5 }),
        tranche({ id: 'debt-b', principal: 0.5, annualRatePct: 2 }),
      ],
    });
    const result = applyTreasuryDebtRetirement(input, 1);
    if (!result.ok) throw new Error(`rifiutato: ${result.error}`);
    expect(result.stock.debts).toEqual([]);
    expect(debtOf(result.stock)).toBe(0);
    expect(result.annualInterestAfterMld).toBe(0);
    expect(result.annualSavingMld).toBe(result.annualInterestBeforeMld);
  });

  it('non accende nuovo debito né crea titoli', () => {
    const input = goldenStock();
    const result = applyTreasuryDebtRetirement(input, 1);
    if (!result.ok) throw new Error(`rifiutato: ${result.error}`);
    expect(result.stock.debts.length).toBeLessThanOrEqual(input.debts.length);
    const ids = new Set(input.debts.map(debt => debt.id));
    expect(result.stock.debts.every(debt => ids.has(debt.id))).toBe(true);
    expect(debtOf(result.stock)).toBe(debtOf(input) - 1);
  });

  it('rifiuta importi non validi, non al centesimo o oltre il tetto', () => {
    const input = stock({
      money: 100,
      debts: [tranche({ id: 'debt-a', principal: 1249.14, annualRatePct: 4 })],
    });
    const before = snapshot(input);
    // Sotto il minimo di 0,01 non esiste un atto: codice di importo non valido.
    for (const amount of [0, -1, 0.001, 0.005, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = applyTreasuryDebtRetirement(input, amount);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('atteso rifiuto');
      expect(result.error).toBe('amount_invalid');
      expect('stock' in result).toBe(false);
    }
    for (const amount of [0.015, 0.999, 1.005]) {
      const result = applyTreasuryDebtRetirement(input, amount);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('atteso rifiuto');
      expect(result.error).toBe('amount_not_cents');
    }
    const aboveCap = applyTreasuryDebtRetirement(input, 1.01);
    expect(aboveCap.ok).toBe(false);
    if (aboveCap.ok) throw new Error('atteso rifiuto');
    expect(aboveCap.error).toBe('amount_above_cap');
    expect(input).toEqual(before);
  });

  it('rifiuta se la cassa o il capitale reali non coprono: nessun ridimensionamento', () => {
    const poorCash = stock({
      money: 0.5,
      debts: [tranche({ id: 'debt-a', principal: 1249.14, annualRatePct: 4 })],
    });
    const beforeCash = snapshot(poorCash);
    const cashResult = applyTreasuryDebtRetirement(poorCash, 1);
    expect(cashResult.ok).toBe(false);
    if (cashResult.ok) throw new Error('atteso rifiuto');
    expect(cashResult.error).toBe('cash_insufficient');
    expect(poorCash).toEqual(beforeCash);

    const poorPrincipal = stock({
      money: 100,
      debts: [tranche({ id: 'debt-a', principal: 0.5, annualRatePct: 4 })],
    });
    const beforePrincipal = snapshot(poorPrincipal);
    const principalResult = applyTreasuryDebtRetirement(poorPrincipal, 1);
    expect(principalResult.ok).toBe(false);
    if (principalResult.ok) throw new Error('atteso rifiuto');
    expect(principalResult.error).toBe('principal_insufficient');
    expect(poorPrincipal).toEqual(beforePrincipal);

    // Cassa negativa: il rimborso non è finanziabile, nemmeno in parte.
    const negative = applyTreasuryDebtRetirement(stock({
      money: -5, debts: [tranche({ id: 'debt-a' })],
    }), 1);
    expect(negative.ok).toBe(false);
    if (negative.ok) throw new Error('atteso rifiuto');
    expect(negative.error).toBe('cash_insufficient');
  });

  it('rifiuta uno stock malformato con codice stabile, senza stock', () => {
    const badMoney = applyTreasuryDebtRetirement(
      { ...goldenStock(), money: Number.NaN }, 1,
    );
    expect(badMoney.ok).toBe(false);
    if (badMoney.ok) throw new Error('atteso rifiuto');
    expect(badMoney.error).toBe('stock_invalid');

    const badDebts = applyTreasuryDebtRetirement(
      { ...goldenStock(), debts: [tranche({ id: 'x' }), tranche({ id: 'x' })] }, 1,
    );
    expect(badDebts.ok).toBe(false);
    if (badDebts.ok) throw new Error('atteso rifiuto');
    expect(badDebts.error).toBe('debts_invalid');
    expect('stock' in badDebts).toBe(false);
  });
});

/**
 * Robustezza (round 1 di review): il motore è tipizzato `number`, ma i numeri
 * arrivano da salvataggi e chiamanti JS ostili. Un importo «1» stringa, `true`
 * o un `Number` boxed non è una firma del Tesoro; un centesimo non si ricava
 * con una tolleranza, e la copertura non gode di alcuno sconto: un atto da
 * 1,00 non può essere finanziato da 0,999999 di cassa.
 */
describe('TreasuryDebtRetirement — robustezza dell’importo', () => {
  const rich = () => stock({
    money: 100,
    debts: [tranche({ id: 'debt-a', principal: 1249.14, annualRatePct: 4 })],
  });

  it('non coercé importi ostili: solo un number esatto è una firma', () => {
    const input = rich();
    const before = snapshot(input);
    const hostile: unknown[] = [
      '1', new Number(1), true, { valueOf: () => 1 }, [1], '0.64', Symbol('1'),
    ];
    for (const amount of hostile) {
      const result = applyTreasuryDebtRetirement(input, amount as number);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error(`coercizione accettata: ${String(amount)}`);
      expect(result.error).toBe('amount_invalid');
      expect('stock' in result).toBe(false);
    }
    expect(input).toEqual(before);
  });

  it('ricava il centesimo esatto e rifiuta ciò che non lo è, senza arrotondare', () => {
    const input = rich();
    // 999.999 centesimi non sono 1,00: nessun arrotondamento al centesimo.
    for (const amount of [0.999999, 0.0100001, 0.30000000000000004, 0.0199999]) {
      const result = applyTreasuryDebtRetirement(input, amount);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error(`accettato non-centesimo: ${amount}`);
      expect(result.error).toBe('amount_not_cents');
    }
    // I centesimi veri passano (round-trip esatto, non tolleranza).
    for (const amount of [0.01, 0.07, 0.29, 0.64, 0.83, 1]) {
      const result = applyTreasuryDebtRetirement(input, amount);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(`rifiutato un centesimo vero: ${amount}`);
      expect(result.amountMld).toBe(amount);
    }
  });

  it('non concede micro-scoperto: cassa 0,999999 non finanzia 1,00', () => {
    const input = stock({
      money: 0.999999,
      debts: [tranche({ id: 'debt-a', principal: 1249.14, annualRatePct: 4 })],
    });
    const before = snapshot(input);
    for (const amount of [1, 0.999999]) {
      const result = applyTreasuryDebtRetirement(input, amount);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error(`scoperto creato: cassa ${result.stock.money}`);
      expect(result.error).toBe(amount === 1 ? 'cash_insufficient' : 'amount_not_cents');
      expect('stock' in result).toBe(false);
    }
    expect(input).toEqual(before);
    expect(input.money).toBe(0.999999);
  });

  it('pareggia la cassa esatta e conserva la precisione del residuo', () => {
    const exact = applyTreasuryDebtRetirement(stock({
      money: 1,
      debts: [tranche({ id: 'debt-a', principal: 900, annualRatePct: 4.5 })],
    }), 1);
    if (!exact.ok) throw new Error(`rifiutato: ${exact.error}`);
    expect(exact.stock.money).toBe(0);
    expect(exact.cashAfterMld).toBe(0);
    expect(exact.stock.money).toBeGreaterThanOrEqual(0);

    // 1e-6 di cassa in più resta, non viene arrotondato via né speso.
    const residual = applyTreasuryDebtRetirement(stock({
      money: 1.000001,
      debts: [tranche({ id: 'debt-a', principal: 900, annualRatePct: 4.5 })],
    }), 1);
    if (!residual.ok) throw new Error(`rifiutato: ${residual.error}`);
    expect(residual.stock.money).toBe(1.000001 - 1);
    expect(residual.stock.money).toBeCloseTo(0.000001, 12);
    expect(residual.cashAfterMld).toBe(residual.stock.money);
  });

  it('copre il capitale al centesimo realmente rimborsabile', () => {
    const justShort = applyTreasuryDebtRetirement(stock({
      money: 100, debts: [tranche({ id: 'debt-a', principal: 0.999, annualRatePct: 4 })],
    }), 1);
    expect(justShort.ok).toBe(false);
    if (justShort.ok) throw new Error('atteso rifiuto');
    expect(justShort.error).toBe('principal_insufficient');

    const enough = applyTreasuryDebtRetirement(stock({
      money: 100, debts: [tranche({ id: 'debt-a', principal: 1.001, annualRatePct: 4 })],
    }), 1);
    if (!enough.ok) throw new Error(`rifiutato: ${enough.error}`);
    expect(enough.stock.debts[0].principal).toBe(0.001);
    expect(debtOf(enough.stock)).toBe(0.001);
  });

  it('rifiuta un atto al centesimo che solo titoli sotto il centesimo comporrebbero', () => {
    const input = stock({
      money: 100,
      debts: [
        tranche({ id: 'debt-a', principal: 0.004, annualRatePct: 5 }),
        tranche({ id: 'debt-b', principal: 0.006, annualRatePct: 2 }),
      ],
    });
    const before = snapshot(input);
    const result = applyTreasuryDebtRetirement(input, 0.01);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('atteso rifiuto: la ricevuta sarebbe frazionaria');
    expect(result.error).toBe('principal_insufficient');
    expect('stock' in result).toBe(false);
    expect(input).toEqual(before);
    // Nemmeno il preventivo può proporre ciò che il settlement rifiuterebbe.
    expect(quoteTreasuryDebtRetirement(input)).toBeNull();
  });

  it('ricevuta: la somma dei titoli estinti è il debito, ogni riga al centesimo', () => {
    const input = stock({
      money: 100,
      debts: [
        tranche({ id: 'debt-a', principal: 0.105, annualRatePct: 5, maturityDate: '2010-01-01' }),
        tranche({ id: 'debt-b', principal: 0.105, annualRatePct: 2, maturityDate: '2011-01-01' }),
      ],
    });
    const result = applyTreasuryDebtRetirement(input, 0.2);
    if (!result.ok) throw new Error(`rifiutato: ${result.error}`);
    expect(result.retired).toEqual([
      { id: 'debt-a', label: 'Titolo 10 anni', principalRetiredMld: 0.1, annualRatePct: 5 },
      { id: 'debt-b', label: 'Titolo 10 anni', principalRetiredMld: 0.1, annualRatePct: 2 },
    ]);
    expect(debtOf(input)).toBe(0.21);
    expect(debtOf(result.stock)).toBe(0.01);
    expect(result.stock.debts.map(debt => [debt.id, debt.principal])).toEqual([
      ['debt-a', 0.005], ['debt-b', 0.005],
    ]);
  });

  it('ogni ricevuta è al centesimo e somma esattamente al debito dell’atto', () => {
    const cases: Array<[ResourceStock, number]> = [
      [goldenStock(), 1],
      [stock({ money: 12.99, debts: [tranche({ id: 'debt-a', principal: 1249.14, annualRatePct: 4 })] }), 0.64],
      [stock({
        money: 100,
        debts: [
          tranche({ id: 'debt-a', principal: 0.3, annualRatePct: 5, maturityDate: '2010-01-01' }),
          tranche({ id: 'debt-b', principal: 0.7, annualRatePct: 2, maturityDate: '2011-01-01' }),
        ],
      }), 0.5],
      [stock({
        money: 100,
        debts: [
          tranche({ id: 'debt-a', principal: 0.305, annualRatePct: 5 }),
          tranche({ id: 'debt-b', principal: 40, annualRatePct: 2 }),
        ],
      }), 0.3],
    ];
    for (const [input, amount] of cases) {
      const result = applyTreasuryDebtRetirement(input, amount);
      if (!result.ok) throw new Error(`rifiutato ${amount}: ${result.error}`);
      const mills = result.retired.reduce(
        (sum, line) => sum + Math.round(line.principalRetiredMld * 1000), 0,
      );
      expect(mills).toBe(Math.round(amount * 1000));
      for (const line of result.retired) {
        // Nessuna riga di ricevuta con frazioni di centesimo oltre il rumore.
        const cents = line.principalRetiredMld * 100;
        expect(Math.abs(cents - Math.round(cents))).toBeLessThanOrEqual(1e-6);
      }
      expect(result.annualSavingMld).toBeGreaterThanOrEqual(0);
      expect(result.stock.money).toBeGreaterThanOrEqual(0);
    }
  });

  it('non coercé nemmeno lo stock: cassa o capitale boxed/stringa sono invalidi', () => {
    const boxedMoney = applyTreasuryDebtRetirement(
      { ...rich(), money: new Number(100) as unknown as number }, 1,
    );
    expect(boxedMoney.ok).toBe(false);
    if (boxedMoney.ok) throw new Error('atteso rifiuto');
    expect(boxedMoney.error).toBe('stock_invalid');

    for (const principal of ['100', new Number(100), true]) {
      const bad = applyTreasuryDebtRetirement(
        stock({ money: 100, debts: [tranche({ id: 'debt-a', principal: principal as unknown as number })] }),
        1,
      );
      expect(bad.ok).toBe(false);
      if (bad.ok) throw new Error(`capitale ostile accettato: ${String(principal)}`);
      expect(bad.error).toBe('debts_invalid');
    }
  });
});
