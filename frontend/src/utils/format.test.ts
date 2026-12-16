/**
 * World Story — U03 µ1: test della formattazione condivisa del Dossier Nazione
 * =========================================================================
 * Verifica che denaro, unità e periodi siano formattati in modo coerente e
 * leggibile in italiano, e che i valori non validi non producano "NaN" o
 * "undefined".
 */
import { describe, it, expect } from 'vitest';
import { formatEngineProse, formatNumber, formatMoney, formatPercent, formatPercentCompact, formatDate, formatDateLong, formatDateNumeric, formatMeasureAmount, formatMeasureShare, formatMeasureText, formatPeriod, decimalsForUnit, formatDecimal, formatFigureValue, formatNarratedDecimals } from './format';

describe('format (U03 µ1)', () => {
  describe('formatNumber', () => {
    it('formatta le unità con separatore delle migliaia it-IT', () => {
      expect(formatNumber(1234567)).toBe('1.234.567');
      expect(formatNumber(1000)).toBe('1.000');
    });

    it('gestisce valori null/undefined/non-finiti con «—»', () => {
      expect(formatNumber(null)).toBe('—');
      expect(formatNumber(undefined)).toBe('—');
      expect(formatNumber(NaN)).toBe('—');
      expect(formatNumber(Infinity)).toBe('—');
    });
  });

  describe('formatMoney', () => {
    it('formatta il denaro con separatore it-IT', () => {
      expect(formatMoney(1234567)).toBe('1.234.567');
    });

    it('appende la valuta se richiesta', () => {
      expect(formatMoney(600, { currency: 'TEST' })).toBe('600 TEST');
      expect(formatMoney(1.5, { currency: 'mld', decimals: 1 })).toBe('1,5 mld');
    });

    it('antepone il segno esplicito se richiesto', () => {
      expect(formatMoney(120, { sign: true })).toBe('+120');
      expect(formatMoney(-80, { sign: true })).toBe('−80');
      expect(formatMoney(0, { sign: true })).toBe('0');
    });

    it('gestisce valori non validi con «—»', () => {
      expect(formatMoney(null)).toBe('—');
      expect(formatMoney(undefined)).toBe('—');
      expect(formatMoney(NaN)).toBe('—');
    });
  });

  describe('formatPercent', () => {
    it('formatta la percentuale con separatore it-IT', () => {
      expect(formatPercent(42.5, 1)).toBe('42,5%');
      expect(formatPercent(100)).toBe('100%');
    });

    it('gestisce valori non validi con «—»', () => {
      expect(formatPercent(null)).toBe('—');
      expect(formatPercent(Infinity)).toBe('—');
    });
  });

  describe('formatDate / formatPeriod', () => {
    it('legge la data ISO come calendario di simulazione, non timestamp locale', () => {
      expect(formatDate('1951-01-04')).toBe('4 gen 1951');
      expect(formatDate('1951-12-31')).toBe('31 dic 1951');
    });

    it('formatta un periodo da inizio a fine', () => {
      expect(formatPeriod('1951-01-01', '1951-01-04')).toBe('1 gen 1951 — 4 gen 1951');
    });

    it('gestisce periodi con un solo estremo o assenti', () => {
      expect(formatPeriod('1951-01-01', null)).toBe('1 gen 1951');
      expect(formatPeriod(null, null)).toBe('—');
    });
  });

  /**
   * Task D2 — La data civile non si ricava da una sottostringa.
   *
   * `formatDateNumeric` tocca solo l'ISO autonomo (`YYYY-MM-DD`): un timestamp,
   * un ID composito o una data dentro la prosa non diventano GG/MM/AAAA. E la
   * data deve esistere davvero: il 31 aprile o il 29 febbraio 1900 non sono
   * giorni civili e tornano al fallback dichiarato dal chiamante.
   */
  describe('formatDateNumeric — ISO autonomo e data civile valida', () => {
    it('formatta solo una data ISO completa e autonoma', () => {
      expect(formatDateNumeric('2000-01-01')).toBe('01/01/2000');
      expect(formatDateNumeric('1951-12-31')).toBe('31/12/1951');
      expect(formatDateNumeric('2000-02-29')).toBe('29/02/2000');
      // Non è una data "autonoma": timestamp, ID composito, prosa, spazi, forma corta.
      expect(formatDateNumeric('2000-01-01T10:00:00Z')).toBe('');
      expect(formatDateNumeric('evento-2000-01-01')).toBe('');
      expect(formatDateNumeric('Il 2000-01-01 resta')).toBe('');
      expect(formatDateNumeric('2000-01-01 ')).toBe('');
      expect(formatDateNumeric('2000-1-1')).toBe('');
    });

    it('rifiuta mesi e giorni che non esistono nel calendario civile', () => {
      expect(formatDateNumeric('2000-13-01')).toBe('');
      expect(formatDateNumeric('2000-00-10')).toBe('');
      expect(formatDateNumeric('2000-01-00')).toBe('');
      expect(formatDateNumeric('2000-04-31')).toBe('');
      expect(formatDateNumeric('2000-02-30')).toBe('');
      expect(formatDateNumeric('1900-02-29')).toBe('');
      expect(formatDateNumeric('0000-01-01')).toBe('');
    });

    it('mantiene il fallback dichiarato dal chiamante', () => {
      expect(formatDateNumeric('non una data')).toBe('');
      expect(formatDateNumeric('non una data', 'nessuna data')).toBe('nessuna data');
      expect(formatDateNumeric('', '—')).toBe('—');
    });
  });

  /**
   * WS-GOVOFFICE-05B — Il formato delle cifre del ministro.
   * Il motore manda i valori PIENI; qui si difende la resa: 2 decimali per gli
   * assoluti, 1 per le percentuali, virgola italiana, punto per le migliaia.
   * Una cifra ignota non diventa mai 0.
   */
  /**
   * P0 economia Italia 2000 — il segno fa parte della cifra.
   *
   * Il corpo di `groupThousands` è assoluto: se il chiamante non riceve il
   * segno, un saldo di −0,61 mld si legge «0,61 mld» e diventa indistinguibile
   * da un avanzo. Il meno è quindi **sempre** conservato; il `+` resta
   * opzionale (`sign: true`) e non si somma mai al meno già presente.
   */
  describe('P0 economia — il segno negativo non si perde', () => {
    it('formatMoney conserva il meno anche senza sign', () => {
      expect(formatMoney(-0.61, { decimals: 2, currency: 'mld' })).toBe('−0,61 mld');
      expect(formatMoney(-64.68, { decimals: 2, currency: 'mld' })).toBe('−64,68 mld');
      expect(formatMoney(-1234.5, { decimals: 2 })).toBe('−1.234,50');
    });

    it('formatPercent e formatNumber conservano il meno', () => {
      expect(formatPercent(-1, 1)).toBe('−1,0%');
      expect(formatNumber(-2)).toBe('−2');
      expect(formatNumber(-1234)).toBe('−1.234');
    });

    it('sign:true non duplica il meno; il + resta opzionale', () => {
      expect(formatMoney(-0.61, { decimals: 2, currency: 'mld', sign: true })).toBe('−0,61 mld');
      expect(formatMoney(0.61, { decimals: 2, currency: 'mld', sign: true })).toBe('+0,61 mld');
      expect(formatMoney(0.61, { decimals: 2, currency: 'mld' })).toBe('0,61 mld');
      expect(formatMoney(0, { decimals: 2, sign: true })).toBe('0,00');
      expect(formatPercent(-1, 1)).not.toContain('+');
    });

    it('zero e dato ignoto restano distinti', () => {
      expect(formatNumber(0)).toBe('0');
      expect(formatNumber(null)).toBe('—');
      expect(formatMoney(-0, { decimals: 2 })).toBe('0,00');
    });

    it('un negativo che arrotonda a zero NON mostra il meno (niente «−0,00»)', () => {
      // Il segno si decide DOPO l'arrotondamento: il corpo è già «0,00».
      expect(formatMoney(-0.001, { decimals: 2, currency: 'mld' })).toBe('0,00 mld');
      expect(formatPercent(-0.001, 1)).toBe('0,0%');
      expect(formatNumber(-0.4)).toBe('0');
      expect(formatDecimal(-0.001)).toBe('0,00');
      expect(formatMoney(-0.001, { decimals: 2, sign: true })).toBe('0,00');
    });

    it('un positivo che arrotonda a zero NON mostra il + decorativo', () => {
      expect(formatMoney(0.001, { decimals: 2, sign: true })).toBe('0,00');
      expect(formatMoney(0.001, { decimals: 2, currency: 'mld', sign: true })).toBe('0,00 mld');
    });

    it('un negativo che arrotonda a una cifra diversa da zero conserva il meno', () => {
      expect(formatMoney(-0.005, { decimals: 2 })).toBe('−0,01');
      expect(formatMoney(-1.234, { decimals: 2 })).toBe('−1,23');
      expect(formatPercent(-0.06, 1)).toBe('−0,1%');
    });
  });

  describe('WS-GOVOFFICE-05B — le cifre del ministro', () => {
    it('decimalsForUnit: 1 decimale per le percentuali, 2 per il resto', () => {
      expect(decimalsForUnit('%')).toBe(1);
      expect(decimalsForUnit('% del PIL')).toBe(1);
      expect(decimalsForUnit('mld')).toBe(2);
      expect(decimalsForUnit('/100')).toBe(2);
    });

    it('formatDecimal: virgola it-IT, migliaia col punto, segno conservato', () => {
      expect(formatDecimal(1234.5)).toBe('1.234,50');
      // Un solo segno negativo nel formattatore condiviso: meno tipografico (U+2212).
      expect(formatDecimal(-12.345)).toBe('−12,35');
      expect(formatDecimal(0)).toBe('0,00');
      expect(formatDecimal(NaN)).toBe('—');
    });

    it('formatFigureValue: dal valore pieno del motore a 2 decimali', () => {
      // Il caso dell'evidenza: 17 decimali → «0,06».
      expect(formatFigureValue('0.06241708333333345', 'mld')).toBe('0,06 mld');
      expect(formatFigureValue('0.06575272084693667', 'mld')).toBe('0,07 mld');
      // Migliaia col punto, 2 decimali.
      expect(formatFigureValue(1234.5, 'mld')).toBe('1.234,50 mld');
      // Percentuali: 1 decimale.
      expect(formatFigureValue('29.4', '%')).toBe('29,4 %');
      expect(formatFigureValue('0.2', '%')).toBe('0,2 %');
      expect(formatFigureValue('3.2', '%')).toBe('3,2 %');
      expect(formatFigureValue('9.1', '%')).toBe('9,1 %');
      // Una percentuale composta (% del PIL) resta a 1 decimale.
      expect(formatFigureValue('1.7', '% del PIL')).toBe('1,7 % del PIL');
      // Negativi (un deficit) col segno tipografico unico del formattatore.
      expect(formatFigureValue('-5.5', 'mld')).toBe('−5,50 mld');
      // Non numerico: torna com'era, non diventa 0.
      expect(formatFigureValue('', '')).toBe('');
      expect(formatFigureValue('n/d', 'unità')).toBe('n/d unità');
    });

    it('formatNarratedDecimals: formatta SOLO i decimali, non gli interi', () => {
      // Il «perché» reale del Tesoro: 17 decimali → 2; percentuali → 1.
      expect(formatNarratedDecimals('Il saldo è 0.06575272084693667 mld (0.2% del PIL), al 30.4%.'))
        .toBe('Il saldo è 0,07 mld (0,2% del PIL), al 30,4%.');
      // Gli interi NON si toccano: il conteggio resta «1», non diventa «1,00».
      expect(formatNarratedDecimals('Ho 1 cosa da portare al consiglio.')).toBe('Ho 1 cosa da portare al consiglio.');
      expect(formatNarratedDecimals('Ho 2 cose da portare, 1 urgente.')).toBe('Ho 2 cose da portare, 1 urgente.');
      // Un numero già raggruppato non si spezza.
      expect(formatNarratedDecimals('popolazione di 61.000.000 abitanti')).toBe('popolazione di 61.000.000 abitanti');
      // Testo vuoto: invariato.
      expect(formatNarratedDecimals('')).toBe('');
    });
  });
});

describe('humanizeIsoDates — mai date ISO a schermo', () => {
  it('converte i giorni civili nel testo e lascia stare timestamp, intervalli e giorni impossibili', async () => {
    const { humanizeIsoDates } = await import('./format');
    expect(humanizeIsoDates('Inizio simulazione · 2000-01-01')).toBe('Inizio simulazione · 01/01/2000');
    expect(humanizeIsoDates('dal 2000-01-08 al 2000-02-01.')).toBe('dal 08/01/2000 al 01/02/2000.');
    expect(humanizeIsoDates('2000-01-01T10:00:00Z')).toBe('2000-01-01T10:00:00Z');
    expect(humanizeIsoDates('2001-02-29')).toBe('2001-02-29');
    expect(humanizeIsoDates('codice 12000-01-011')).toBe('codice 12000-01-011');
    expect(humanizeIsoDates(null)).toBe('');
  });
});

describe('formatDateLong — date estese in italiano', () => {
  it('scrive giorno, mese per esteso e anno senza zeri iniziali', () => {
    expect(formatDateLong('2000-01-01')).toBe('1 gennaio 2000');
    expect(formatDateLong('1951-12-31')).toBe('31 dicembre 1951');
  });

  it('lascia intatto ciò che non è un giorno civile ISO', () => {
    expect(formatDateLong('non una data')).toBe('non una data');
    expect(formatDateLong('2000-02-31')).toBe('2000-02-31');
    expect(formatDateLong(null)).toBe('');
  });
});


describe('formatPercentCompact — decimali solo se servono', () => {
  it('scrive 41,6% e 100% senza zeri inutili', () => {
    expect(formatPercentCompact(41.6)).toBe('41,6%');
    expect(formatPercentCompact(100)).toBe('100%');
    expect(formatPercentCompact(1.8)).toBe('1,8%');
    expect(formatPercentCompact(null)).toBe('—');
  });
});

describe('formatMeasure — numeri delle misure della Tavola', () => {
  it('separa le migliaia, usa la virgola e non tocca il testo', () => {
    expect(formatMeasureAmount(5430)).toBe('5.430');
    expect(formatMeasureAmount(1000)).toBe('1.000');
    expect(formatMeasureShare(41.6)).toBe('41,6%');
    expect(formatMeasureShare(108.4)).toBe('108,4%');
    expect(formatMeasureText('5430')).toBe('5.430');
    expect(formatMeasureText('41.6')).toBe('41,6');
    expect(formatMeasureText('Regioni montane')).toBe('Regioni montane');
  });
});

describe('formatEngineProse — il testo del motore in italiano', () => {
  it('decimali con virgola e interi di 4–6 cifre raggruppati, anni e date intatti', () => {
    expect(formatEngineProse('debito 108.7% del PIL, 7105 uomini, 365.4/365.2, 1.5× la nostra'))
      .toBe('debito 108,7% del PIL, 7.105 uomini, 365,40/365,20, 1,50× la nostra');
    expect(formatEngineProse('anno 2000, 2000-01-01, 61.000 uomini, pax-org-74152'))
      .toBe('anno 2000, 2000-01-01, 61.000 uomini, pax-org-74152');
  });
  it('le unità di conteggio non hanno decimali (7.105 uomini)', () => {
    expect(decimalsForUnit('uomini')).toBe(0);
    expect(decimalsForUnit('%')).toBe(1);
    expect(decimalsForUnit('mld')).toBe(2);
  });
});
