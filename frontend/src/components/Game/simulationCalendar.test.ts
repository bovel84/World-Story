/**
 * Task B — il calendario del salto è civile e UTC
 * ===============================================
 * La data mostrata nella scrivania del tempo e il `jump_days` inviato devono
 * essere la **stessa** destinazione. Il vecchio calcolo passava da `Date`
 * locale e da `toISOString()`: a Europe/Rome la mezzanotte locale è le 23:00
 * UTC del giorno prima, quindi «1 febbraio» mostrava 30 giorni e «29 febbraio»
 * ne mostrava 28. Questi test bloccano il calendario UTC, il clamp del giorno
 * (31/01 + 1 mese = 29/02 in un anno bisestile) e i confini dell'ora legale.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  addDaysIso,
  addMonthsIso,
  daysBetweenIso,
  formatItalianDate,
} from './simulationCalendar';

describe('simulationCalendar — calendario UTC', () => {
  it('un mese di calendario: 01/01 -> 01/02 e 31/01 -> 29/02 (bisestile)', () => {
    expect(addMonthsIso('2000-01-01', 1)).toBe('2000-02-01');
    expect(addMonthsIso('2000-01-31', 1)).toBe('2000-02-29');
    // Anno non bisestile: resta il clamp del giorno, non un giorno inventato.
    expect(addMonthsIso('1951-01-31', 1)).toBe('1951-02-28');
  });

  it('mantiene il clamp sui preset lunghi (3, 6, 12 mesi)', () => {
    expect(addMonthsIso('2000-11-30', 3)).toBe('2001-02-28');
    expect(addMonthsIso('2000-08-31', 6)).toBe('2001-02-28');
    expect(addMonthsIso('2000-02-29', 12)).toBe('2001-02-28');
    expect(addMonthsIso('2000-05-31', 12)).toBe('2001-05-31');
  });

  it('addDays attraversa il cambio d’ora legale senza perdere il giorno', () => {
    // Europe/Rome 2000: ora legale dal 26 marzo al 29 ottobre.
    expect(addDaysIso('2000-03-25', 1)).toBe('2000-03-26');
    expect(addDaysIso('2000-10-28', 1)).toBe('2000-10-29');
    expect(addDaysIso('2000-03-01', 31)).toBe('2000-04-01');
    expect(addDaysIso('2000-12-31', 1)).toBe('2001-01-01');
    expect(addDaysIso('2000-02-28', 1)).toBe('2000-02-29');
  });

  it('la distanza in giorni è calendario, non ore', () => {
    expect(daysBetweenIso('2000-01-01', '2000-02-01')).toBe(31);
    expect(daysBetweenIso('2000-01-31', '2000-02-29')).toBe(29);
    expect(daysBetweenIso('2000-03-01', '2000-04-01')).toBe(31);
    expect(daysBetweenIso('2000-10-29', '2000-10-30')).toBe(1);
  });

  it('formatta le date in italiano, senza ISO', () => {
    expect(formatItalianDate('2000-01-01')).toBe('1 gennaio 2000');
    expect(formatItalianDate('2000-02-29')).toBe('29 febbraio 2000');
    expect(formatItalianDate('1951-12-31')).toBe('31 dicembre 1951');
  });

  it('non usa il calendario locale (niente slittamenti da fuso)', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'simulationCalendar.ts'), 'utf8');
    expect(source).toContain('Date.UTC');
    expect(source).not.toMatch(/\.toISOString\(|\.getDate\(|\.getMonth\(|\.getFullYear\(|\.setDate\(|\.toLocale/);
  });
});
