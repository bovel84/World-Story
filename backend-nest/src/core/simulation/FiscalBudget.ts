/**
 * World Story — Bilancio ordinario canonico
 * =========================================
 * Il conto nazionale di `WorldStateEngine` pubblica le **entrate primarie**
 * (tasse e gettito ordinario) e le **spese primarie**. Il mese fiscale reale
 * aggiunge due voci già autorizzate dal motore:
 *
 *   - i ricavi delle risorse naturali (giacimenti, alla loro resa effettiva);
 *   - gli interessi passivi sul debito (titoli + scoperto di cassa).
 *
 * Prima di questo modulo il tick materiale le sommava per conto proprio e
 * **scalava due volte** i ricavi naturali (`(saldo + ricavi) × periodo`),
 * mentre le letture (Dossier, Consiglio, cronologia) mostravano solo il saldo
 * primario: tick e schermo raccontavano due nazioni diverse.
 *
 * Qui c'è **una sola** espressione, pura e deterministica:
 *
 *     entrate totali = entrate primarie + ricavi extra (mese)
 *     spese totali   = spese primarie + interessi (mese)
 *     saldo mensile  = entrate totali − spese totali
 *     saldo periodo  = saldo mensile × giorni/30
 *
 * Il prorata si applica **una volta**, dopo aver composto le voci. Un conto già
 * proiettato porta `ordinaryBudget` con le voci primarie: riproiettarlo non
 * somma di nuovo extra e interessi (vedi `ordinaryBudgetInputs`).
 *
 * Questo modulo non legge stock, DB o LLM: riceve i numeri già misurati dal
 * chiamante. Gli interessi annui arrivano da `annualDebtServiceMld(stock)` e i
 * ricavi extra da `naturalResourceRevenueMonthly(effectiveEndowment)`.
 */

import type { NationalAccount } from './WorldStateEngine';
import type { NaturalEndowment } from './MilitaryIndustry';

export interface OrdinaryBudget {
  /** Entrate ordinarie del mese (prima dei ricavi naturali/extra). */
  primaryRevenue: number;
  /** Ricavi extra già autorizzati dal motore (risorse naturali), al mese. */
  extraRevenue: number;
  /** Entrate totali del mese = primarie + extra. */
  totalRevenue: number;
  /** Spese ordinarie del mese (prima degli interessi). */
  primaryExpenses: number;
  /** Interessi passivi del mese (titoli + scoperto). */
  interest: number;
  /** Spese totali del mese = primarie + interessi. */
  totalExpenses: number;
  /** Saldo del mese intero. */
  monthlyBalance: number;
  /** Giorni effettivamente simulati (0 se la durata non è valida). */
  days: number;
  /** Quota di mese applicata: `days / 30`. */
  monthFraction: number;
  /** Entrate del periodo (prorata una sola volta). */
  periodRevenue: number;
  /** Spese del periodo (prorata una sola volta). */
  periodExpenses: number;
  /** Saldo del periodo: entrate − spese, sullo stesso prorata. */
  periodBalance: number;
}

export interface OrdinaryBudgetInput {
  monthlyRevenue?: number;
  monthlyExpenses?: number;
  /** Ricavi extra **mensili**, già alla resa effettiva del giacimento. */
  extraRevenue?: number;
  /** Interessi passivi **annui** (mld). Il mese è `annualDebtService / 12`. */
  annualDebtService?: number;
  /** Giorni del periodo. Assente/NaN/negativo ⇒ 0 (mese composto, periodo fermo). */
  days?: number;
}

const round6 = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;
const finiteNonNegative = (value: unknown): number => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

/**
 * Ricavi mensili dei giacimenti **alle stesse rese del tick materiale**.
 * L'endowment è già quello effettivo (silo/esaurimento) quando il chiamante lo
 * conosce; senza registro vale la dotazione naturale, come nella semina.
 */
export function naturalResourceRevenueMonthly(endowment: NaturalEndowment = {}): number {
  const oil = finiteNonNegative(endowment.oil);
  const gas = finiteNonNegative(endowment.gas);
  const gold = finiteNonNegative(endowment.gold);
  const diamonds = finiteNonNegative(endowment.diamonds);
  const copper = finiteNonNegative(endowment.copper);
  const iron = finiteNonNegative(endowment.iron);
  return round6(oil * 0.5 + gas * 0.4 + gold * 0.2 + diamonds * 0.2 + copper * 0.12 + iron * 0.1);
}

/** Compone il mese e applica il prorata una sola volta. */
export function ordinaryFiscalBudget(input: OrdinaryBudgetInput = {}): OrdinaryBudget {
  const primaryRevenue = round6(finiteNonNegative(input.monthlyRevenue));
  const primaryExpenses = round6(finiteNonNegative(input.monthlyExpenses));
  const extraRevenue = round6(finiteNonNegative(input.extraRevenue));
  const interest = round6(finiteNonNegative(input.annualDebtService) / 12);
  const totalRevenue = round6(primaryRevenue + extraRevenue);
  const totalExpenses = round6(primaryExpenses + interest);
  const monthlyBalance = round6(totalRevenue - totalExpenses);
  const rawDays = Number(input.days);
  const days = Number.isFinite(rawDays) && rawDays > 0 ? rawDays : 0;
  const monthFraction = days / 30;
  const periodRevenue = round6(totalRevenue * monthFraction);
  const periodExpenses = round6(totalExpenses * monthFraction);
  const periodBalance = round6(periodRevenue - periodExpenses);
  return {
    primaryRevenue, extraRevenue, totalRevenue,
    primaryExpenses, interest, totalExpenses,
    monthlyBalance,
    days, monthFraction, periodRevenue, periodExpenses, periodBalance,
  };
}

/**
 * Voci primarie di un conto, **anche se già proiettato**. Un conto proiettato
 * pubblica i totali in `monthlyRevenue/monthlyExpenses`; riusarli come base
 * sommerebbe una seconda volta extra e interessi. Il metadata `ordinaryBudget`
 * conserva le voci primarie, quindi è la sola base da riusare.
 */
export function ordinaryBudgetInputs(account: NationalAccount): { monthlyRevenue: number; monthlyExpenses: number } {
  const projected = account.ordinaryBudget;
  if (projected
    && Number.isFinite(projected.primaryRevenue)
    && Number.isFinite(projected.primaryExpenses)) {
    return { monthlyRevenue: projected.primaryRevenue, monthlyExpenses: projected.primaryExpenses };
  }
  return { monthlyRevenue: account.monthlyRevenue, monthlyExpenses: account.monthlyExpenses };
}

/**
 * Proietta il conto in lettura: `monthlyRevenue/monthlyExpenses/monthlyBalance`
 * diventano i **totali** del mese, con le voci primarie conservate nel
 * metadata. È pura: non legge stock, non scrive, non chiama il motore.
 */
export function withOrdinaryBudget<T extends NationalAccount>(
  account: T,
  input: { extraRevenue?: number; annualDebtService?: number; days?: number } = {},
): T & { ordinaryBudget: OrdinaryBudget } {
  const base = ordinaryBudgetInputs(account);
  const budget = ordinaryFiscalBudget({
    ...base,
    extraRevenue: input.extraRevenue,
    annualDebtService: input.annualDebtService,
    days: input.days ?? 30,
  });
  return {
    ...account,
    monthlyRevenue: budget.totalRevenue,
    monthlyExpenses: budget.totalExpenses,
    monthlyBalance: budget.monthlyBalance,
    ordinaryBudget: budget,
  };
}
