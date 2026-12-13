import { describe, expect, it } from 'vitest';
import { buildCountryInitialProfile, countryProfileRegions, generateCountryInitialProfile, militaryValidationReason, validateCountryInitialProfile } from '../src/core/simulation/CountryInitialProfile';
import { naturalResourceRevenueMonthly, withOrdinaryBudget } from '../src/core/simulation/FiscalBudget';
import { annualDebtServiceMld, debtOf, seedStock } from '../src/core/simulation/MaterialEconomy';
import { naturalResourcesFor } from '../src/core/simulation/MilitaryIndustry';
import { WorldStateEngine, type WorldStateRegion } from '../src/core/simulation/WorldStateEngine';

const date = '2000-01-01';
const population = 62_825_532;
const policy = 'italy-millennium-2000-v1' as const;
const regions = (): WorldStateRegion[] => [{
  id: 'province-it', owner: 'ITA', population, gdp: 1146, militaryPower: 95, coastal: true,
  objects: [{ type: 'factory', level: 44 }, { type: 'university', level: 12 }, { type: 'port', level: 10 }],
}];

const optionsFor = (map: WorldStateRegion[], scoped = true) => {
  const profile = buildCountryInitialProfile({ polityId: 'ITA', startDate: date, regions: map, openingPolicy: scoped ? policy : undefined });
  if (scoped) {
    const input = { polityId: 'ITA', startDate: date, regions: map, openingPolicy: policy };
    expect(militaryValidationReason(profile.military, input, profile.population)).toBeNull();
    expect(validateCountryInitialProfile(profile, input)).not.toBeNull();
  }
  return { startDate: date, modernFacts: false, initialProfiles: { ITA: profile } };
};

function observedOpening(map: WorldStateRegion[] = regions()) {
  const options = optionsFor(map);
  const account = WorldStateEngine.accounts(map, options).ITA;
  const endowment = naturalResourcesFor('ITA');
  const stock = seedStock(account, endowment, date, options.initialProfiles.ITA.economy.treasuryUsdBillions);
  return { account: withOrdinaryBudget(account, {
    extraRevenue: naturalResourceRevenueMonthly(endowment), annualDebtService: annualDebtServiceMld(stock),
  }), stock };
}

describe('Millennium Dawn — baseline Italia 2000', () => {
  it('conserva la riproduzione legacy: +42.531 abitanti e crescita intorno al 6% annuo', () => {
    const map = regions();
    const tick = WorldStateEngine.advance(map, 31, optionsFor(map, false));
    expect(Math.round(tick.accounts.ITA.population - population)).toBe(42_531);
    expect(tick.accounts.ITA.annualGrowthRate).toBeGreaterThan(0.055);
  });

  it('parte dalle cifre richieste, con bilancio mensile già comprensivo di extra e interessi', () => {
    const { account, stock } = observedOpening();
    expect(account).toMatchObject({ population, nominalGdpUsdBillions: 1146, gdpPerCapitaUsd: 18241, debtBurdenPct: 109 });
    expect(stock.money).toBe(22.92);
    expect(debtOf(stock)).toBe(1249.14);
    expect(account.monthlyRevenue).toBeCloseTo(9.88, 6);
    expect(account.monthlyExpenses).toBeCloseTo(6.25, 6);
    expect(account.monthlyBalance).toBeCloseTo(3.63, 6);
    expect(account.ordinaryBudget.extraRevenue).toBeGreaterThan(0);
    expect(account.ordinaryBudget.interest).toBeGreaterThan(0);
  });

  it('non chiede al modello la sezione economia e non gli permette di sovrascriverla', async () => {
    const input = { polityId: 'ITA', startDate: date, regions: regions(), openingPolicy: policy };
    const seen: string[] = [];
    const result = await generateCountryInitialProfile(input, async (_system, prompt) => {
      const request = JSON.parse(prompt);
      seen.push(request.section);
      return JSON.stringify({ ...request.fallback, population: 99_000_000,
        economy: { nominalGdpUsdBillions: 999, monthlyRevenue: 1, monthlyExpenses: 1 } });
    }, { requireEstimate: true });
    expect(seen).toEqual(['national-state', 'military-resources']);
    expect(result.population).toBe(population);
    expect(result.economy).toEqual(buildCountryInitialProfile(input).economy);
    expect(result.provenance.sections?.economy?.source).toBe('preset-calibrato');
  });

  it('distribuisce il totale esplicito, non un nuovo totale per provincia', () => {
    const [main] = regions();
    const map = [{ ...main, population: 40_000_000 }, { ...main, id: 'another', population: 17_000_000 },
      { ...main, id: 'other', owner: 'FRA', population: 5_000_000 }];
    const opening = countryProfileRegions(map, date, { ITA: population });
    expect(opening[0].population + opening[1].population).toBe(population);
    expect(opening[2].population).toBe(5_000_000);
    expect(map[0].population).toBe(40_000_000);
  });

  it('cresce poche migliaia per mese e 0,1–0,2% di PIL; i giorni si compongono', () => {
    const map = regions();
    const options = optionsFor(map);
    const start = WorldStateEngine.accounts(map, options).ITA;
    const jan = WorldStateEngine.advance(map, 31, options).accounts.ITA;
    const feb = WorldStateEngine.advance(map, 29, options).accounts.ITA;
    for (const [before, after] of [[start, jan], [jan, feb]]) {
      expect(after.population - before.population).toBeGreaterThan(1_500);
      expect(after.population - before.population).toBeLessThan(5_000);
      const monthlyGrowth = after.nominalGdpUsdBillions / before.nominalGdpUsdBillions - 1;
      expect(monthlyGrowth).toBeGreaterThanOrEqual(0.001);
      expect(monthlyGrowth).toBeLessThanOrEqual(0.002);
      expect(after.annualGrowthRate).toBeCloseTo(0.018, 6);
    }
    const whole = WorldStateEngine.advance(regions(), 60, options).accounts.ITA;
    expect(feb.population).toBeCloseTo(whole.population, 4);
    expect(feb.nominalGdpUsdBillions).toBeCloseTo(whole.nominalGdpUsdBillions, 8);
  });

  it('non si attiva fuori data e non neutralizza investimenti o scelte fiscali', () => {
    const map = regions();
    const options = optionsFor(map);
    const opening = WorldStateEngine.accounts(map, options).ITA;
    const legacy = WorldStateEngine.accounts(map, { ...options, startDate: '2000-02-01' }).ITA;
    expect(legacy.annualGrowthRate).toBeGreaterThan(0.055);
    const higherTax = WorldStateEngine.accounts(map, { ...options, taxRateByPolity: { ITA: 40 } }).ITA;
    expect(higherTax.annualGrowthRate).toBeLessThan(opening.annualGrowthRate);
    map[0].objects!.push({ type: 'factory', level: 2 });
    expect(WorldStateEngine.accounts(map, options).ITA.annualGrowthRate).toBeGreaterThan(opening.annualGrowthRate);
  });
});
