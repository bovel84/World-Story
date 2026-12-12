/**
 * Coperture sotto il mese — C13
 * =============================
 *
 * Difetto misurato (fix/situazioni-iniziali-uguali, Task 6/C13): la copertura
 * dei rifornimenti dell'India è 0,047 mesi (1,4 giorni di carburante), ma
 * `formatGovernmentNumber(0.047, 'ratio')` arrotonda a un decimale e la prosa
 * del Governo dice «La copertura dei rifornimenti è 0 mesi». Il fatto misurato
 * mostra 0,047: la cifra perde proprio la precisione che conta nel caso
 * critico.
 *
 * Regola: sotto un mese la copertura si dice in giorni (0,4 mesi = 12 giorni);
 * sotto un giorno è «meno di un giorno». Da un mese in su resta «X mesi». Un
 * paese davvero a secco resta a «0 mesi»: lo zero vero non si nasconde.
 */
import { describe, expect, it } from 'vitest';
import { buildAgenda, type GovernmentAgendaInput } from '../src/core/government/GovernmentAgenda';
import { coverageFigure, formatCoverageMonths } from '../src/core/government/GovernmentNumberFormat';

const normal: GovernmentAgendaInput = {
  deficits: [], factions: [], reserves: [], currencyId: 'USD',
  budget: { balance: '30', unit: 'mld', effectiveTaxRatePct: 30 },
  debt: { ratioPct: 55, servicePct: 10 },
  cashFlow: { balancePct: 30 / 10252 * 100, balance: '30', unit: 'mld', revenuePct: 30 },
  defence: { burdenPct: 3, forces: 1_400_000, mobilized: 0, factionSatisfaction: 65 },
  education: { burdenPct: 4, universities: 120, socialTension: 30 },
  health: { socialBurdenPct: 8, population: 280_000_000, stability: 70 },
  buildable: [],
};

describe('coperture in mesi: sotto il mese si dice in giorni', () => {
  it('1,4 giorni non diventano «0 mesi»', () => {
    // India: 2 unità di carburante su un bisogno di 42,4 → 0,047 mesi.
    expect(formatCoverageMonths(0.047)).toBe('1,4 giorni');
    expect(formatCoverageMonths(0.4)).toBe('12 giorni');
    expect(formatCoverageMonths(0.02)).toBe('meno di un giorno');
  });

  it('sopra il mese resta la lettura in mesi e lo zero vero resta zero', () => {
    expect(formatCoverageMonths(1)).toBe('1 mese');
    expect(formatCoverageMonths(1.83)).toBe('1,8 mesi');
    expect(formatCoverageMonths(0.7)).toBe('21 giorni');
    expect(formatCoverageMonths(0)).toBe('0 mesi');
    expect(formatCoverageMonths(Number.NaN)).toBe('NaN');
  });

  it('la cifra per DTO usa la stessa unità della prosa', () => {
    expect(coverageFigure(0.047)).toEqual({ value: '1.4', unit: 'giorni' });
    expect(coverageFigure(0.4)).toEqual({ value: '12', unit: 'giorni' });
    expect(coverageFigure(3.76)).toEqual({ value: '3.8', unit: 'mesi' });
  });

  it('un solo giorno resta singolare e la cifra non contraddice la prosa', () => {
    // 0,034 mesi = 1,02 giorni → «1 giorno», non «1 giorni».
    expect(formatCoverageMonths(0.034)).toBe('1 giorno');
    expect(coverageFigure(0.034)).toEqual({ value: '1', unit: 'giorno' });
    // Sotto il giorno la prosa dice «meno di un giorno»: la cifra non può dire 0,1.
    expect(formatCoverageMonths(0.02)).toBe('meno di un giorno');
    expect(coverageFigure(0.02)).toEqual({ value: '<1', unit: 'giorno' });
  });
});

describe('la prosa della salienza militare cita la magnitudine', () => {
  it('una copertura di 1,4 giorni non è «0 mesi»', () => {
    const agenda = buildAgenda({ ...normal, salience: { supplyCoverageMonths: 0.047 } });
    const defence = agenda.voices.find(voice => voice.id === 'defence_condition');
    expect(defence).toBeDefined();
    expect(defence!.because).toContain('1,4 giorni');
    expect(defence!.because).not.toContain('0 mesi');
    const figure = defence!.figures.find(item => item.label === 'Copertura rifornimenti');
    expect(figure).toMatchObject({ value: '1.4', unit: 'giorni' });
  });

  it('sotto il giorno la cifra segue la prosa, non un decimale di giorno', () => {
    const agenda = buildAgenda({ ...normal, salience: { supplyCoverageMonths: 0.02 } });
    const defence = agenda.voices.find(voice => voice.id === 'defence_condition');
    expect(defence!.because).toContain('meno di un giorno');
    expect(defence!.figures.find(item => item.label === 'Copertura rifornimenti'))
      .toMatchObject({ value: '<1', unit: 'giorno' });
  });

  it('mezzo mese resta mezzo mese', () => {
    const agenda = buildAgenda({ ...normal, salience: { supplyCoverageMonths: 0.5 } });
    const defence = agenda.voices.find(voice => voice.id === 'defence_condition');
    expect(defence!.because).toContain('15 giorni');
    expect(defence!.figures.find(item => item.label === 'Copertura rifornimenti'))
      .toMatchObject({ value: '15', unit: 'giorni' });
  });
});
