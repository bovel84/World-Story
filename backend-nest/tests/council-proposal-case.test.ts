/**
 * Il criterio del tetto è una frase sul TETTO, non sull'importo proposto.
 * =====================================================================
 * `amountMld` e `maxAmountMld` sono due cose diverse nel contratto: il primo è
 * l'importo proposto, il secondo il tetto corrente. La scheda stampa il tetto da
 * `maxAmountMld`, quindi la spiegazione canonicale deve derivare dallo stesso
 * valore (il minimo dei tre limiti) e non dall'importo proposto. Oggi i due
 * coincidono nel preventivo del motore, ma la frase non deve dipendere da
 * quell'uguaglianza.
 */
import { describe, expect, it } from 'vitest';
import {
  buildTreasuryRetirementMeasure,
  treasuryCapExplanation,
} from '../src/core/government/CouncilProposalCase';
import type { TreasuryDebtRetirementQuote } from '../src/core/simulation/TreasuryDebtRetirement';

const BOUNDS = {
  hardCapMld: 1,
  cashCapMld: 1.14,
  principalCapMld: 12.49,
};

/** Preventivo completo in cui l'importo proposto è SOTTO il tetto. */
const QUOTE: TreasuryDebtRetirementQuote = {
  amountMld: 0.5,
  ...BOUNDS,
  eligiblePrincipalMld: 1249.14,
  cashBeforeMld: 22.92,
  cashAfterMld: 22.42,
  grossDebtBeforeMld: 1249.14,
  grossDebtAfterMld: 1248.64,
  netDebtBeforeMld: 1226.22,
  netDebtAfterMld: 1226.22,
  annualInterestBeforeMld: 0.2,
  annualInterestAfterMld: 0.175,
  annualSavingMld: 0.025,
  retired: [],
};

describe('criterio del tetto — derivato dal tetto, non dall’importo proposto', () => {
  it('stampa il minimo dei tre limiti', () => {
    expect(treasuryCapExplanation(BOUNDS)).toContain('Il tetto di 1,00 mld');
    expect(treasuryCapExplanation({ ...BOUNDS, hardCapMld: 2 })).toContain('Il tetto di 1,14 mld');
    expect(treasuryCapExplanation({ ...BOUNDS, cashCapMld: 0.5, principalCapMld: 12.49 }))
      .toContain('Il tetto di 0,50 mld');
  });

  it('riporta il 5% della cassa e l’1% dei titoli con i valori reali', () => {
    const text = treasuryCapExplanation(BOUNDS);
    expect(text).toContain('(1,14)');
    expect(text).toContain('(12,49)');
  });

  it('un tetto esplicito facoltativo prevale sul minimo dei limiti', () => {
    expect(treasuryCapExplanation(BOUNDS, 0.25)).toContain('Il tetto di 0,25 mld');
    expect(treasuryCapExplanation(BOUNDS, 0.25)).toContain('il 5% della cassa positiva (1,14)');
  });

  it('la misura pubblica il tetto in maxAmountMld e lo spiega dallo stesso valore', () => {
    const measure = buildTreasuryRetirementMeasure(QUOTE, '1951-01-01');
    expect(measure).not.toBeNull();
    expect(measure!.amountMld).toBe(0.5);
    expect(measure!.maxAmountMld).toBe(1);
    expect(measure!.maxExplanation).toContain('Il tetto di 1,00 mld');
    expect(measure!.maxExplanation).not.toContain('Il tetto di 0,50 mld');
  });
});
