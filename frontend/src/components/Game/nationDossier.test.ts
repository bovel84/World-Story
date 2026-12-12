import { describe, expect, it } from 'vitest';
import type { Region } from '../../types';
import { financeBalance, hasNationalFinance, normalizeResources, summarizeNationalAssets } from './nationDossier';

const region = (id: string, objects: string[] = []): Region => ({
  id,
  name: id,
  color: '#123456',
  owner: 'USA',
  population: 10,
  gdp: 4,
  militaryPower: 0,
  objects: objects.map((type, index) => ({ id: `${id}-${index}`, type } as any)),
  borders: [],
  status: 'normal' as Region['status'],
  metadata: {},
});

describe('nationDossier (G5-A)', () => {
  it('usa il conto nazionale quando il motore pubblica una capacità', () => {
    const assets = summarizeNationalAssets([region('a', ['factory', 'port'])], {
      provinces: 12, population: 99, nominalGdpUsdBillions: 88,
      factories: 7, ports: 3, universities: 2, forces: 5,
    });
    expect(assets).toMatchObject({ provinces: 12, population: 99, gdpBillions: 88, factories: 7, ports: 3, universities: 2, forces: 5 });
  });

  it('usa solo la mappa autorevole come fallback, senza stimare risorse', () => {
    const assets = summarizeNationalAssets([
      region('a', ['factory', 'city', 'army']),
      region('b', ['factory', 'port', 'capital', 'battalion', 'university']),
    ]);
    expect(assets).toEqual({
      provinces: 2, population: 20, gdpBillions: 8, factories: 2, ports: 1, universities: 1, forces: 2, cities: 2,
      baseFactories: 0, basePorts: 0, baseUniversities: 0, baseForces: 0, capacitySources: undefined,
    });
  });

  it('espone la quota di disponibilità che deriva dal profilo del paese', () => {
    const assets = summarizeNationalAssets([region('a', ['factory'])], {
      factories: 6, ports: 2, universities: 3, forces: 4,
      capacityBase: { factories: 5, ports: 2, universities: 3, forces: 4 },
      capacitySources: 'PIL 20 mld, 2,7 milioni di abitanti, 4 province costiere',
    });
    expect(assets.baseFactories).toBe(5);
    expect(assets.basePorts).toBe(2);
    expect(assets.baseUniversities).toBe(3);
    expect(assets.baseForces).toBe(4);
    expect(assets.capacitySources).toContain('PIL 20 mld');
    // Conteggio assente: nessuna base inventata dal client.
    expect(summarizeNationalAssets([]).baseFactories).toBe(0);
    expect(summarizeNationalAssets([]).capacitySources).toBeUndefined();
  });

  it('riconosce le voci finanziarie pubblicate e rispetta il saldo dichiarato', () => {
    expect(hasNationalFinance({ monthlyRevenue: 0 })).toBe(true);
    expect(financeBalance({ monthlyRevenue: 8, monthlyExpenses: 3 })).toBe(5);
    expect(financeBalance({ monthlyRevenue: 8, monthlyExpenses: 3, monthlyBalance: -1 })).toBe(-1);
    expect(hasNationalFinance({})).toBe(false);
  });

  it('legge la tesoreria dal magazzino annidato: mai zero per un valore annidato', () => {
    const flat = normalizeResources({
      stock: { money: 185.85, food: 20.87, clothing: 12, weapons: 160, fuel: 90, research: 40, technologies: ['ferrovie'] },
      natural: [{ kind: 'diamonds' }],
      market: [{ kind: 'diamonds' }],
      debt: 4.2, creditLimit: 49.92, creditHeadroom: 45.72,
      debts: [{ id: 'debt-1', label: 'Titolo 10 anni', principal: 4.2, annualRatePct: 3.1, issuedDate: '1951-01-01', maturityDate: '1961-01-01', termYears: 10 }],
      overdraft: 0, annualInterest: 0.13, averageMaturityYears: 10, debtRatioPct: 18.6, marketRatePct: 3.1,
      modifiers: { stability: -12 },
    });
    expect(flat).toMatchObject({ money: 185.85, food: 20.87, clothing: 12, weapons: 160, fuel: 90, research: 40, debt: 4.2, creditLimit: 49.92, creditHeadroom: 45.72 });
    expect(flat?.technologies).toEqual(['ferrovie']);
    expect(flat?.natural).toHaveLength(1);
    expect(flat?.debts).toHaveLength(1);
    expect(flat?.debtRatioPct).toBe(18.6);
    expect(flat?.annualInterest).toBe(0.13);
    expect(flat?.averageMaturityYears).toBe(10);
    expect(flat?.modifiers).toEqual({ stability: -12 });
  });

  it('accetta anche la forma già piatta e ignora i valori non numerici', () => {
    const flat = normalizeResources({ money: 10, food: 'x', weapons: null, natural: 'no' });
    expect(flat?.money).toBe(10);
    expect(flat?.food).toBeUndefined();
    expect(flat?.weapons).toBeUndefined();
    expect(flat?.natural).toBeUndefined();
    expect(normalizeResources(null)).toBeNull();
    expect(normalizeResources('x')).toBeNull();
  });

  it('conserva il debito netto/lordo e le voci del bilancio ordinario', () => {
    // Review 3b: il Dossier legge il netto e le voci del bilancio da
    // `resources`, non dal conto: se la normalizzazione li scarta, il Dossier
    // non può mostrare né il netto né gli extra/interessi.
    const flat = normalizeResources({
      stock: { money: 22.31 },
      debt: 1249.14, debtGross: 1249.14, debtNet: 1226.83,
      budget: {
        primaryRevenue: 40, extraRevenue: 0.59, totalRevenue: 40.59,
        primaryExpenses: 41, interest: 0.2, totalExpenses: 41.2, monthlyBalance: -0.61,
      },
    });
    expect(flat?.debt).toBe(1249.14);
    expect(flat?.debtGross).toBe(1249.14);
    expect(flat?.debtNet).toBe(1226.83);
    expect(flat?.budget).toEqual({
      primaryRevenue: 40, extraRevenue: 0.59, totalRevenue: 40.59,
      primaryExpenses: 41, interest: 0.2, totalExpenses: 41.2, monthlyBalance: -0.61,
    });
  });

  it('non trasforma booleani, liste o stringhe vuote in zero', () => {
    // `Number(false)`, `Number([])` e `Number('   ')` valgono 0: coercizione
    // che inventerebbe una tesoreria azzerata, un debito estinto o un bilancio
    // a zero. Sono accettati solo numeri finiti e stringhe numeriche non vuote;
    // le stringhe numeriche con spazi attorno restano leggibili.
    const flat = normalizeResources({
      stock: { money: false, food: [], clothing: '   ', weapons: true, fuel: '', research: ' 150 ' },
      debt: false, debtGross: [], debtNet: ' 1226.83 ',
      debts: [{ id: 'debt-1', label: 'Titolo', principal: 4.2 }],
      budget: {
        primaryRevenue: false, extraRevenue: '0.59', totalRevenue: ' ',
        primaryExpenses: [], interest: null, totalExpenses: '41.2', monthlyBalance: '',
      },
    });
    expect(flat?.money).toBeUndefined();
    expect(flat?.food).toBeUndefined();
    expect(flat?.clothing).toBeUndefined();
    expect(flat?.weapons).toBeUndefined();
    expect(flat?.fuel).toBeUndefined();
    expect(flat?.research).toBe(150);
    expect(flat?.debt).toBeUndefined();
    expect(flat?.debtGross).toBeUndefined();
    expect(flat?.debtNet).toBe(1_226.83);
    expect(flat?.debts).toHaveLength(1);
    // Nessuno zero riempito: restano solo le due voci davvero numeriche.
    expect(flat?.budget).toEqual({ extraRevenue: 0.59, totalExpenses: 41.2 });
  });

  it('non inventa zeri per netto o voci di bilancio mancanti o non finite', () => {
    const missing = normalizeResources({ stock: { money: 1 }, debt: 5, debtNet: 'x' });
    expect(missing?.debtNet).toBeUndefined();
    expect(missing?.debtGross).toBeUndefined();
    expect(missing?.budget).toBeUndefined();
    // Una sola voce valida: si conserva quella, senza completare l’altra a 0.
    const partial = normalizeResources({ budget: { extraRevenue: 0.59, interest: 'n/a' } });
    expect(partial?.budget).toEqual({ extraRevenue: 0.59 });
  });
});
