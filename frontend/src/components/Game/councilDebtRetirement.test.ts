/**
 * Task D2 — la misura del Tesoro nella UI.
 *
 * Le regole che il browser non deve ricalcolare: il preventivo è quello del
 * server, l'importo si modifica solo al centesimo, e il testo canonico del
 * rimborso identifica il tipo di proposta. Qui si difendono i confini puri,
 * mentre il comportamento completo (creazione esplicita, Approva/Firma,
 * ricevuta) è coperto dall'E2E con HTTP mockato.
 */
import { describe, expect, it } from 'vitest';
import {
  amountChanged,
  amountInput,
  displayedProposalAmountMld,
  isDebtRetirementProposal,
  measuredMaxExplanation,
  measuredQuote,
  parseAmountInput,
  proposalReasoning,
  quoteAllowsAmount,
  wordCount,
} from './councilDebtRetirement';
import type {
  CouncilProposalExecution,
  CouncilProposalMeasure,
} from '../../services/api';

const MEASURE: CouncilProposalMeasure = {
  kind: 'debt_retirement',
  amountMld: 1,
  maxAmountMld: 1,
  earliestDate: '1951-01-02',
  explanation: 'La misura è sostenibile: la cassa scende di 1,00 mld e il netto non cambia.',
  cashBeforeMld: 22.92,
  cashAfterMld: 21.92,
  grossDebtBeforeMld: 1249.14,
  grossDebtAfterMld: 1248.14,
  netDebtBeforeMld: 1226.22,
  netDebtAfterMld: 1226.22,
  annualSavingMld: 0.05,
};

function measure(extra: Partial<CouncilProposalMeasure> = {}): CouncilProposalMeasure {
  return { ...MEASURE, ...extra };
}

describe('measuredQuote', () => {
  it('accetta solo un preventivo tipizzato e finito', () => {
    expect(measuredQuote(measure())).toMatchObject({ kind: 'debt_retirement', amountMld: 1 });
    expect(measuredQuote(null)).toBeNull();
    expect(measuredQuote(undefined)).toBeNull();
    expect(measuredQuote(measure({ amountMld: Number.NaN }))).toBeNull();
    expect(measuredQuote(measure({ maxAmountMld: Number.POSITIVE_INFINITY }))).toBeNull();
    expect(measuredQuote(measure({ earliestDate: '' }))).toBeNull();
    expect(measuredQuote(measure({ explanation: '' }))).toBeNull();
    expect(measuredQuote({ ...measure(), kind: 'other' } as unknown as CouncilProposalMeasure)).toBeNull();
  });

  it('rifiuta un preventivo non positivo o sotto il centesimo', () => {
    expect(measuredQuote(measure({ amountMld: 0 }))).toBeNull();
    expect(measuredQuote(measure({ amountMld: 0.001 }))).toBeNull();
    expect(measuredQuote(measure({ maxAmountMld: 0.009 }))).toBeNull();
    expect(measuredQuote(measure({ amountMld: 1.001 }))).toBeNull();
  });
});

describe('isDebtRetirementProposal', () => {
  it('riconosce la chiave normalizzata dal journal e quella dichiarata', () => {
    expect(isDebtRetirementProposal('tesoro rimborso nominale')).toBe(true);
    expect(isDebtRetirementProposal('tesoro:rimborso-nominale')).toBe(true);
    expect(isDebtRetirementProposal('tesoro:preparazione-rientro:debito')).toBe(false);
    expect(isDebtRetirementProposal('')).toBe(false);
  });
});

function retirementProposal(
  action: string,
  execution: Partial<CouncilProposalExecution> = {},
): {
  intentKey: string;
  content: { title: string; problem: string; action: string; cost: string | null; expectedEffect: string | null; risk: string };
  execution: CouncilProposalExecution;
} {
  return {
    intentKey: 'tesoro rimborso nominale',
    content: {
      title: 'Rimborsare titoli di Stato dalla cassa',
      problem: 'Il debito costa interessi.',
      action,
      cost: null,
      expectedEffect: null,
      risk: 'La cassa impegnata non torna disponibile.',
    },
    execution: {
      state: 'planned',
      actionId: null,
      amountMld: null,
      signedDate: null,
      appliedDate: null,
      receipt: null,
      ...execution,
    },
  };
}

const CANONICAL_HALF =
  'Il Tesoro rimborsa 0,50 miliardi di dollari di titoli di Stato al valore nominale, '
  + 'prelevandoli dalla cassa disponibile: nessun nuovo titolo, nessuno scoperto.';

const CANONICAL_ONE =
  'Il Tesoro rimborsa 1,00 miliardi di dollari di titoli di Stato al valore nominale, '
  + 'prelevandoli dalla cassa disponibile: nessun nuovo titolo, nessuno scoperto.';

describe('importo mostrato della proposta', () => {
  it('preferisce l’importo tipizzato della prova alla stima del testo', () => {
    expect(displayedProposalAmountMld(retirementProposal(CANONICAL_ONE, { actionId: 'act-1', amountMld: 0.5 }))).toBe(0.5);
    expect(displayedProposalAmountMld(retirementProposal(CANONICAL_HALF))).toBe(0.5);
  });

  it('non usa il tetto del preventivo come importo di una scheda vecchia', () => {
    const old = retirementProposal('Rimborsare titoli di Stato senza importo pubblicato.');
    expect(displayedProposalAmountMld(old)).toBeNull();
    expect(displayedProposalAmountMld(null)).toBeNull();
  });

  it('riconosce solo un altro centesimo valido come modifica digitata', () => {
    expect(amountChanged('0,50', 1)).toBe(true);
    expect(amountChanged('1,00', 1)).toBe(false);
    expect(amountChanged('0,50', null)).toBe(true);
    for (const raw of ['', '0,005', '1,2,3', 'abc']) expect(amountChanged(raw, 1)).toBe(false);
  });
});

describe('Perché? — la ragione è della proposta, non del preventivo massimo', () => {
  it('spiega finanziamento condizionato, caduta uguale di cassa e lordo, netto invariato', () => {
    const text = proposalReasoning(retirementProposal(CANONICAL_HALF), 0.5);
    expect(text).not.toBeNull();
    expect(text).toContain('0,50');
    expect(text).toContain('solo se la cassa');
    expect(text).toContain('debito lordo');
    expect(text).toContain('netto resta invariato');
    expect(text).toContain('dichiara');
    expect(text).not.toContain('21,92');
    expect(text).not.toContain('1.248,14');
    expect(wordCount(text!)).toBeLessThanOrEqual(80);
  });

  it('non mostra un blocco di rimborso per una proposta storica', () => {
    expect(proposalReasoning({
      ...retirementProposal(CANONICAL_HALF),
      intentKey: 'tesoro preparazione rientro debito',
    }, 0.5)).toBeNull();
    expect(proposalReasoning(null, 0.5)).toBeNull();
  });

  it('senza importo pubblicato non inventa cifre né saldi', () => {
    const text = proposalReasoning(retirementProposal('Preparare il rientro del debito.'), null);
    expect(text).toContain('non pubblica un importo');
    expect(text).not.toMatch(/\d/);
  });
});

describe('importo al centesimo', () => {
  it('accetta la virgola del telefono e il punto, senza arrotondare', () => {
    expect(parseAmountInput('0,50')).toBe(0.5);
    expect(parseAmountInput(' 0.50 ')).toBe(0.5);
    expect(parseAmountInput('1')).toBe(1);
    expect(parseAmountInput('0,01')).toBe(0.01);
    expect(parseAmountInput('1,00')).toBe(1);
  });

  it('rifiuta vuoto, segno, terzo decimale e testo', () => {
    for (const raw of ['', ' ', '0', '-1', '0,005', '0.001', 'abc', '1,2,3']) {
      expect(parseAmountInput(raw), raw).toBeNull();
    }
  });

  it('mostra il valore nell’input con la virgola, non con l’arrotondamento locale', () => {
    expect(amountInput(0.5)).toBe('0,50');
    expect(amountInput(1)).toBe('1,00');
    expect(amountInput(12.34)).toBe('12,34');
  });

  it('confronta il tetto al centesimo, senza epsilon', () => {
    expect(quoteAllowsAmount(1, measure({ maxAmountMld: 1 }))).toBe(true);
    expect(quoteAllowsAmount(1.01, measure({ maxAmountMld: 1 }))).toBe(false);
    expect(quoteAllowsAmount(0.009, measure())).toBe(false);
    expect(quoteAllowsAmount(0.01, measure())).toBe(true);
    expect(quoteAllowsAmount(1, null)).toBe(false);
  });

  it('la spiegazione resta entro ottanta parole', () => {
    expect(wordCount(MEASURE.explanation)).toBeLessThanOrEqual(80);
  });
});

describe('criterio del tetto — campo additivo e facoltativo', () => {
  it('mostra la spiegazione del server solo quando esiste', () => {
    expect(measuredMaxExplanation(measure())).toBeNull();
    expect(measuredMaxExplanation(measure({ maxExplanation: '  Il tetto è il più basso fra i tre limiti.  ' })))
      .toBe('Il tetto è il più basso fra i tre limiti.');
  });

  it('un preventivo precedente senza il campo resta leggibile', () => {
    const old = measure();
    delete (old as { maxExplanation?: string }).maxExplanation;
    expect(measuredQuote(old)).not.toBeNull();
    expect(measuredMaxExplanation(old)).toBeNull();
    expect(measuredMaxExplanation(null)).toBeNull();
    expect(measuredMaxExplanation(measure({ amountMld: Number.NaN }))).toBeNull();
  });
});
