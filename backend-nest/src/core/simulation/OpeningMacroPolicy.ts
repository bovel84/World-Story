import { naturalResourceRevenueMonthly } from './FiscalBudget';
import { naturalResourcesFor } from './MilitaryIndustry';
import { seedInheritedDebt } from './MaterialEconomy';
import { annualInterestMld } from './SovereignDebt';
import type { CountryInitialProfile } from './CountryInitialProfile';

// Calibrazione di gameplay esplicitamente richiesta dalla prova del 13/12,
// non serie statistica storica. Usare l'ID salvato nel profilo per non alterare
// mondi legacy, profili già materializzati o replay nati con altri parametri.
export const ITALY_MILLENNIUM_OPENING = 'italy-millennium-2000-v1' as const;
export type OpeningMacroPolicyId = typeof ITALY_MILLENNIUM_OPENING;

const ITALY = Object.freeze({
  id: ITALY_MILLENNIUM_OPENING,
  presetId: 'millennium_dawn',
  mapIdentityVersion: 1,
  startDate: '2000-01-01',
  polityId: 'ITA',
  population: 62_825_532,
  /** Stock iniziali / scala di PIL nominale ANNUO, in mld USD. */
  nominalGdpUsdBillions: 1_146,
  treasuryUsdBillions: 22.92,
  debtRatioPct: 109,
  /** Totali del mese fiscale convenzionale (30 giorni), in mld USD/mese. */
  totalMonthlyRevenue: 9.88,
  totalMonthlyExpenses: 6.25,
  /** Frazioni annue da comporre sui giorni effettivi/365, non incrementi mensili. */
  annualPopulationGrowth: 0.0006,
  annualOutputGrowth: 0.018,
});

export function openingPolicyForScenario(
  identity?: { presetId: string; asOf: string; schemaVersion: number } | null,
): OpeningMacroPolicyId | undefined {
  return identity?.presetId === ITALY.presetId && identity.asOf === ITALY.startDate
    && identity.schemaVersion === ITALY.mapIdentityVersion ? ITALY.id : undefined;
}

export function openingMacroPolicy(input?: { openingPolicy?: unknown; polityId: string; startDate: string } | null) {
  return input?.openingPolicy === ITALY.id && input.polityId === ITALY.polityId && input.startDate === ITALY.startDate
    ? ITALY : null;
}

export function calibratedOpeningEconomy(policy: typeof ITALY): CountryInitialProfile['economy'] {
  const { polityId, nominalGdpUsdBillions, debtRatioPct, treasuryUsdBillions } = policy;
  const inheritedPrincipalMld = nominalGdpUsdBillions * debtRatioPct / 100;
  const interestMonthly = annualInterestMld(seedInheritedDebt(inheritedPrincipalMld, policy.startDate, debtRatioPct)) / 12;
  const rentsMonthly = naturalResourceRevenueMonthly(naturalResourcesFor(polityId));
  // Il profilo alimenta le voci PRIMARIE. FiscalBudget aggiunge rendite da
  // risorse e interessi misurati dal magazzino una sola volta, sia nel Dossier
  // sia nei tick. I totali iniziali sopra non sono valori da ripetere a ogni
  // turno: PIL, tassazione, risorse e titoli effettivi possono cambiare.
  const monthlyRevenue = policy.totalMonthlyRevenue - rentsMonthly;
  return {
    nominalGdpUsdBillions, debtRatioPct, treasuryUsdBillions,
    taxRatePct: monthlyRevenue * 1200 / nominalGdpUsdBillions,
    monthlyRevenue,
    monthlyExpenses: policy.totalMonthlyExpenses - interestMonthly,
  };
}
