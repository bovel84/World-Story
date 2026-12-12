/**
 * Task 3b — Bilancio ordinario canonico
 * ====================================
 * Un solo calcolo per il mese fiscale: entrate primarie + ricavi extra,
 * spese primarie + interessi, prorata **una volta** sui giorni. Il tick
 * materiale e le letture (Dossier, Consiglio, cronologia) devono usare la
 * stessa espressione: nessun ricavo scalato due volte, nessun interesse
 * dimenticato, nessuno scoperto contato due volte.
 */
import { describe, expect, it } from 'vitest';
import {
  advanceStock, annualDebtServiceMld, debtOf, netDebtOf, type ResourceStock,
} from '../src/core/simulation/MaterialEconomy';
import {
  naturalResourceRevenueMonthly, ordinaryFiscalBudget, withOrdinaryBudget,
} from '../src/core/simulation/FiscalBudget';
import type { NationalAccount } from '../src/core/simulation/WorldStateEngine';

function account(overrides: Partial<NationalAccount> = {}): NationalAccount {
  return {
    polityId: 'ITA', provinces: 3, population: 57_000_000, gdp: 500, militaryPower: 300,
    factories: 4, ports: 2, universities: 3, forces: 6, mobilized: 0,
    monthlyRevenue: 40, monthlyExpenses: 41, monthlyBalance: -1, annualGrowthRate: 0.02,
    stability: 60, defenceBurdenPct: 2.4, warEffort: 30, socialTension: 20,
    nominalGdpUsdBillions: 1146, gdpPerCapitaUsd: 20_000, government: 'Repubblica',
    ...overrides,
  };
}

function stock(overrides: Partial<ResourceStock> = {}): ResourceStock {
  return { money: 10, debts: [], food: 100, clothing: 100, weapons: 100, fuel: 100, research: 0, technologies: [], ...overrides };
}

/** Portafoglio della prova: 1.249,14 mld di lordo, 0,20 mld/mese di interessi. */
const acceptanceDebts = [
  { id: 'debt-a', label: 'Titolo A', principal: 100, annualRatePct: 2.4,
    issuedDate: '2000-01-01', maturityDate: '2010-01-01', termYears: 10 },
  { id: 'debt-b', label: 'Titolo B', principal: 1_149.14, annualRatePct: 0,
    issuedDate: '2000-01-01', maturityDate: '2010-01-01', termYears: 10 },
];

describe('FiscalBudget — un solo bilancio ordinario', () => {
  it('chiude il mese della prova: cassa 22,31, lordo fermo, netto 1.226,83', () => {
    const fiscal = account({ monthlyRevenue: 40, monthlyExpenses: 41 });
    // Giacimento: 1,18 × 0,5 = 0,59 mld/mese di ricavi naturali già autorizzati.
    const endowment = { oil: 1.18 };
    expect(naturalResourceRevenueMonthly(endowment)).toBeCloseTo(0.59, 9);

    const before = stock({ money: 22.92, debts: acceptanceDebts });
    expect(annualDebtServiceMld(before)).toBeCloseTo(2.4, 6);
    expect(debtOf(before)).toBeCloseTo(1_249.14, 6);
    expect(netDebtOf(before)).toBeCloseTo(1_226.22, 6);

    const budget = ordinaryFiscalBudget({
      monthlyRevenue: 40, monthlyExpenses: 41,
      extraRevenue: 0.59, annualDebtService: 2.4, days: 30,
    });
    expect(budget.primaryRevenue).toBeCloseTo(40, 9);
    expect(budget.extraRevenue).toBeCloseTo(0.59, 9);
    expect(budget.totalRevenue).toBeCloseTo(40.59, 9);
    expect(budget.primaryExpenses).toBeCloseTo(41, 9);
    expect(budget.interest).toBeCloseTo(0.2, 9);
    expect(budget.totalExpenses).toBeCloseTo(41.2, 9);
    expect(budget.monthlyBalance).toBeCloseTo(-0.61, 9);
    expect(budget.days).toBe(30);
    expect(budget.monthFraction).toBe(1);
    expect(budget.periodBalance).toBeCloseTo(-0.61, 9);

    const tick = advanceStock(before, fiscal, 30, endowment);
    expect(tick.stock.money).toBeCloseTo(22.31, 6);
    // Il lordo non emette titoli per un disavanzo già coperto dalla cassa.
    expect(debtOf(tick.stock)).toBeCloseTo(1_249.14, 6);
    // Il netto sale di 0,61: è il disavanzo pagato dalla cassa positiva.
    expect(netDebtOf(tick.stock)).toBeCloseTo(1_226.83, 6);
    expect(tick.budget.totalRevenue).toBeCloseTo(40.59, 9);
    expect(tick.budget.totalExpenses).toBeCloseTo(41.2, 9);
    expect(tick.interestPaid).toBeCloseTo(0.2, 9);
  });

  it('i sottoperiodi usano gli stessi flussi per i giorni, e la durata zero non muove nulla', () => {
    const fiscal = account({ monthlyRevenue: 40, monthlyExpenses: 41 });
    const before = stock({ money: 22.92, debts: acceptanceDebts });

    const half = advanceStock(before, fiscal, 15, { oil: 1.18 });
    expect(half.budget.monthFraction).toBeCloseTo(0.5, 12);
    expect(half.budget.periodBalance).toBeCloseTo(-0.305, 9);
    expect(half.stock.money).toBeCloseTo(22.615, 6);

    const zero = advanceStock(before, fiscal, 0, { oil: 1.18 });
    expect(zero.budget.periodBalance).toBe(0);
    expect(zero.stock.money).toBeCloseTo(22.92, 9);
  });

  it('dati non finiti o negativi non producono NaN e valgono zero', () => {
    const budget = ordinaryFiscalBudget({
      monthlyRevenue: Number.NaN, monthlyExpenses: -5,
      extraRevenue: Number.POSITIVE_INFINITY, annualDebtService: Number.NaN,
      days: Number.NaN,
    });
    expect(budget).toMatchObject({
      primaryRevenue: 0, primaryExpenses: 0, extraRevenue: 0, interest: 0,
      totalRevenue: 0, totalExpenses: 0, monthlyBalance: 0,
      days: 0, monthFraction: 0, periodRevenue: 0, periodExpenses: 0, periodBalance: 0,
    });

    const noDays = ordinaryFiscalBudget({ monthlyRevenue: 1, monthlyExpenses: 1.5, days: -3 });
    expect(noDays.monthlyBalance).toBeCloseTo(-0.5, 9);
    expect(noDays.periodBalance).toBe(0);
  });

  it('lo scoperto è debito una volta sola: il disavanzo aumenta il lordo, non emette titoli', () => {
    const before = stock({ money: -10, debts: [] });
    const interest = annualDebtServiceMld(before) / 12;
    const after = advanceStock(before, account({ monthlyRevenue: 30, monthlyExpenses: 31 }), 30);

    expect(interest).toBeCloseTo(0.0666667, 6);
    expect(after.stock.money).toBeCloseTo(-11 - interest, 6);
    expect(after.stock.debts).toHaveLength(0);
    // `debtOf` arrotonda al millesimo: lo scoperto è contato una volta sola.
    expect(debtOf(after.stock) - debtOf(before)).toBeCloseTo(1 + interest, 2);
    expect(netDebtOf(after.stock)).toBeCloseTo(debtOf(after.stock), 6);
  });

  it('un surplus riduce il netto mentre il lordo resta invariato', () => {
    const before = stock({ money: 10, debts: [acceptanceDebts[0]] });
    const after = advanceStock(before, account({ monthlyRevenue: 30, monthlyExpenses: 27 }), 30);

    expect(after.stock.money).toBeCloseTo(12.8, 6);
    expect(debtOf(after.stock)).toBeCloseTo(100, 6);
    expect(netDebtOf(after.stock)).toBeCloseTo(87.2, 6);
  });

  it('un conto già proiettato non somma due volte extra e interessi', () => {
    const base = account({ monthlyRevenue: 40, monthlyExpenses: 41 });
    const before = stock({ money: 22.92, debts: acceptanceDebts });
    const projected = withOrdinaryBudget(base, { extraRevenue: 0.59, annualDebtService: 2.4 });
    expect(projected.monthlyRevenue).toBeCloseTo(40.59, 9);
    expect(projected.monthlyExpenses).toBeCloseTo(41.2, 9);
    expect(projected.monthlyBalance).toBeCloseTo(-0.61, 9);

    const raw = advanceStock(before, base, 30, { oil: 1.18 });
    const again = advanceStock(before, projected, 30, { oil: 1.18 });
    expect(again.stock.money).toBeCloseTo(raw.stock.money, 9);
    expect(again.budget.extraRevenue).toBeCloseTo(0.59, 9);
    expect(again.stock.money).toBeCloseTo(22.31, 6);
  });
});
