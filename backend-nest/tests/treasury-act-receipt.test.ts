/**
 * Tesoro — la ricevuta conservata è una prova, non una forma.
 * ==========================================================
 *
 * `readTreasuryActReceipt` è l'unica lettura ammessa della ricevuta: la usano
 * lo snapshot legacy, il Registro e il replay di `settle`. Una ricevuta che
 * descrive un atto diverso o che racconta un'altra economia non deve mai
 * diventare «applicata».
 *
 * Qui si difendono i due confini che la review ha trovato aperti:
 *
 *  - la cassa non può chiudere sotto zero: `cashAfter = cashBefore − importo`
 *    non basta se il risultato è negativo (sarebbe uno scoperto inventato);
 *  - una tranche senza etichetta non è una prova leggibile: il Registro
 *    mostrerebbe una riga vuota e l'atto non sarebbe ricostruibile.
 *
 * Il test è puro: nessun database, nessun motore, nessuna rete.
 */
import { describe, expect, it } from 'vitest';
import {
  readTreasuryActReceipt,
  type TreasuryActReceiptExpectation,
} from '../src/core/simulation/TreasuryActReceipt';

const EXPECTATION: TreasuryActReceiptExpectation = {
  actionId: 'act-1',
  polityId: 'ALPHA',
  amountCents: 100,
  signedDate: '1951-01-01',
  appliedDate: '1951-01-02',
};

/** La ricevuta coerente del caso D2: 1,00 mld dalla cassa 22,92. */
function receipt(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    actionId: 'act-1',
    polityId: 'ALPHA',
    signedDate: '1951-01-01',
    appliedDate: '1951-01-02',
    amountMld: 1,
    cashBeforeMld: 22.92,
    cashAfterMld: 21.92,
    grossDebtBeforeMld: 1249.14,
    grossDebtAfterMld: 1248.14,
    netDebtBeforeMld: 1226.22,
    netDebtAfterMld: 1226.22,
    annualInterestBeforeMld: 0.2,
    annualInterestAfterMld: 0.175,
    annualSavingMld: 0.025,
    retired: [
      { id: 'debt-a', label: 'Titolo 10 anni', principalRetiredMld: 1, annualRatePct: 5 },
    ],
    ...over,
  };
}

describe('readTreasuryActReceipt — identità e numeri conservati', () => {
  it('accetta la ricevuta coerente e non ricostruisce nulla', () => {
    const read = readTreasuryActReceipt(receipt(), EXPECTATION);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.receipt).toMatchObject({
      actionId: 'act-1',
      polityId: 'ALPHA',
      amountMld: 1,
      cashBeforeMld: 22.92,
      cashAfterMld: 21.92,
      grossDebtAfterMld: 1248.14,
      netDebtAfterMld: 1226.22,
      annualSavingMld: 0.025,
    });
    expect(read.receipt.retired).toEqual([
      { id: 'debt-a', label: 'Titolo 10 anni', principalRetiredMld: 1, annualRatePct: 5 },
    ]);
  });

  it('rifiuta una ricevuta di un altro atto o di un altro importo', () => {
    expect(readTreasuryActReceipt(receipt({ actionId: 'act-2' }), EXPECTATION))
      .toMatchObject({ ok: false, detail: 'receipt.actionId non combacia' });
    expect(readTreasuryActReceipt(receipt({ amountMld: 1.01 }), EXPECTATION))
      .toMatchObject({ ok: false, detail: 'receipt.amountMld non combacia' });
  });
});

describe('readTreasuryActReceipt — la cassa non va sotto zero', () => {
  it('accetta una cassa che si chiude esattamente a zero', () => {
    // L’atto è coperto per intero: zero è un saldo legittimo, non uno scoperto.
    const read = readTreasuryActReceipt(receipt({
      amountMld: 1,
      cashBeforeMld: 1,
      cashAfterMld: 0,
      grossDebtBeforeMld: 10,
      grossDebtAfterMld: 9,
      netDebtBeforeMld: 9,
      netDebtAfterMld: 9,
    }), EXPECTATION);
    expect(read.ok).toBe(true);
  });

  it('rifiuta una cassa negativa anche se cassa − importo torna al centesimo', () => {
    // cashAfter = cashBefore − importo = −0,50: l’identità aritmetica è
    // rispettata, ma la cassa non può diventare negativa per pagare l’atto.
    const read = readTreasuryActReceipt(receipt({
      amountMld: 1,
      cashBeforeMld: 0.5,
      cashAfterMld: -0.5,
      grossDebtBeforeMld: 10,
      grossDebtAfterMld: 9,
      netDebtBeforeMld: 9.5,
      netDebtAfterMld: 9,
    }), EXPECTATION);
    expect(read).toEqual({ ok: false, detail: 'receipt.cash non positiva' });
  });
});

describe('readTreasuryActReceipt — una tranche senza etichetta non è una prova', () => {
  it('rifiuta etichetta vuota o di soli spazi', () => {
    for (const label of ['', '   ', '\t\n']) {
      const read = readTreasuryActReceipt(receipt({
        retired: [{ id: 'debt-a', label, principalRetiredMld: 1, annualRatePct: 5 }],
      }), EXPECTATION);
      expect(read, JSON.stringify(label)).toEqual({ ok: false, detail: 'receipt.retired[0].label non valido' });
    }
  });

  it('rifiuta un’etichetta non testuale', () => {
    for (const label of [null, 42, {}, []]) {
      const read = readTreasuryActReceipt(receipt({
        retired: [{ id: 'debt-a', label, principalRetiredMld: 1, annualRatePct: 5 }],
      }), EXPECTATION);
      expect(read, String(label)).toEqual({ ok: false, detail: 'receipt.retired[0].label non valido' });
    }
  });
});
