import { describe, expect, it } from 'vitest';
import { formatGovernmentNumber, governmentFigureValue, moneyMagnitude, type GovernmentNumberKind } from '../src/core/government/GovernmentNumberFormat';

describe('GovernmentNumberFormat', () => {
  it.each<[number | string | bigint, GovernmentNumberKind, string, string]>([
    [7.60987654321, 'money', '7,61', '7.61'],
    [-7.60987654321, 'money', '-7,61', '-7.61'],
    [1234.56789, 'money', '1234,57', '1234.57'],
    [7.6, 'money', '7,6', '7.6'],
    [0, 'money', '0', '0'],
    [-0.001, 'money', '-0', '-0'],
    [1.005, 'money', '1,01', '1.01'],
    [110.123456789, 'percent', '110,1', '110.1'],
    [35, 'percent', '35', '35'],
    [34.987654321, 'ratio', '35', '35'],
    [41.23456789, 'ratio', '41,2', '41.2'],
    [0, 'ratio', '0', '0'],
    [100, 'ratio', '100', '100'],
    [200.123456789, 'integer', '200', '200'],
    [1200.987654321, 'integer', '1201', '1201'],
    ['900719925474099312345', 'integer', '900719925474099312345', '900719925474099312345'],
    [900719925474099312345n, 'integer', '900719925474099312345', '900719925474099312345'],
  ])('formats %s as %s for prose and display DTOs', (value, kind, prose, figure) => {
    expect(formatGovernmentNumber(value, kind)).toBe(prose);
    expect(governmentFigureValue(value, kind)).toBe(figure);
  });
});

describe('R5 — la cifra del denaro scende all’unità che la mostra', () => {
  it('un saldo che arrotonda a zero in miliardi si legge in milioni', () => {
    // Rimisura 2026-12-08 (BIH, turno 2): «il saldo mensile del periodo si
    // chiude in disavanzo di 0 miliardi» per un disavanzo di quattro milioni.
    // La cifra resta quella del motore: cambia solo l’unità con cui si legge.
    expect(moneyMagnitude(0.6)).toEqual({ amount: '0,6', unit: 'mld' });
    expect(moneyMagnitude(-0.004)).toEqual({ amount: '-4', unit: 'mln' });
    expect(moneyMagnitude(0.0004)).toEqual({ amount: '0,4', unit: 'mln' });
    // Sotto il milione si scende ancora: 4.000 dollari non sono zero.
    expect(moneyMagnitude(-0.000004)).toEqual({ amount: '-4', unit: 'mila' });
    // Sotto i cinque dollari il formato non ha più cifre: si dice «meno di»,
    // mai «0» (che sarebbe un saldo davvero nullo).
    expect(moneyMagnitude(-4e-9)).toEqual({ amount: 'meno di 0,01', unit: 'mila' });
    expect(moneyMagnitude(5e-9)).toEqual({ amount: '0,01', unit: 'mila' });
    // Lo zero vero resta zero: nessuna unità inventata.
    expect(moneyMagnitude(0)).toEqual({ amount: '0', unit: 'mld' });
  });
});
