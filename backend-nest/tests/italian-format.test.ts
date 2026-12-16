import { describe, it, expect } from 'vitest';
import { itDate, itNumber, itText } from '../src/utils/italian-format';

describe('formatter numerico italiano condiviso', () => {
  it('itNumber: migliaia col punto, decimali con la virgola', () => {
    expect(itNumber(7105)).toBe('7.105');
    expect(itNumber(108.7, 1)).toBe('108,7');
    expect(itNumber(1000)).toBe('1.000');
  });
  it('itText: decimali col punto e interi senza separatore nei testi del motore', () => {
    expect(itText('debito 108.7% del PIL, 7105 uomini, 365.4/365.2, 1.5× la nostra'))
      .toBe('debito 108,7% del PIL, 7.105 uomini, 365,4/365,2, 1,5× la nostra');
    // Anni, date ISO, numeri già raggruppati e identificativi restano intatti.
    expect(itText('anno 2000, 2000-01-01, 61.000 uomini, pax-org-74152')).toBe('anno 2000, 2000-01-01, 61.000 uomini, pax-org-74152');
  });
  it('itDate: data lunga italiana', () => {
    expect(itDate('2000-01-01')).toBe('1 gennaio 2000');
  });
});
