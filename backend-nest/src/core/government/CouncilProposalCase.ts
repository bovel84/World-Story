/**
 * Task 2 — Il primo caso supportato del registro: preparazione del Tesoro.
 *
 * Il server genera i sei campi; il client non scrive fatti, costi o effetti.
 * Questo caso è deliberatamente una **preparazione**, non una vendita di
 * beni né una manovra di debito:
 *
 *  - usa solo i numeri già misurati nella proiezione calda (`debtRatioPct`,
 *    saldo mensile) e non ricalcola nulla;
 *  - `cost` ed `expectedEffect` restano `null`: senza un catalogo o una stima
 *    verificata non esiste un numero onesto da scrivere;
 *  - la chiave d'intento è stabile e semantica, non deriva dal titolo né dal
 *    testo del client;
 *  - se debito o saldo mensile non sono misurati, non si inventa una scheda.
 *
 * Modulo **puro**: nessun database, nessun provider, nessun effetto.
 */
import type { CouncilProposalContent } from './CouncilProposal';
import type { CouncilProposalFacts, CouncilProposalMeasure } from './CouncilProposalView';
import { formatGovernmentNumber } from './GovernmentNumberFormat';
import { addDays, formatItalianDate } from '../simulation/calendar';
import type { TreasuryDebtRetirementQuote } from '../simulation/TreasuryDebtRetirement';

/** La chiave semantica del caso; il repository la normalizza, non la tronca. */
export const TESORO_PREPARATION_INTENT_KEY = 'tesoro:preparazione-rientro:debito';

/**
 * Il testo originale e immutabile dell'atto preparatorio. È l'unica forma che
 * il registro può aver firmato per questo caso: la validazione economica
 * confronta il testo in coda con questa costante **e** con il contenuto
 * conservato nella proposta firmata. Una riformulazione, un testo simile o una
 * proposta modificata non sono questo atto.
 */
export const TESORO_PREPARATION_ACTION_TEXT =
  'Chiedere al Tesoro di preparare un piano di rientro del debito: elencare leve, tempi e '
  + 'vincoli di cassa senza vendere beni pubblici né impegnare nuove spese.';

export type CouncilProposalCaseDraft =
  | {
      readonly ok: true;
      readonly intentKey: string;
      readonly content: CouncilProposalContent;
    }
  | {
      readonly ok: false;
      /** I fatti necessari non sono misurati: nessuna proposta. */
      readonly reason: 'facts_unavailable';
    };

/**
 * Prepara la scheda del Tesoro dai soli fatti correnti. Debito e saldo mensile
 * devono essere misure finite; la cassa non è obbligatoria perché la scheda non
 * promette una spesa, ma resta disponibile nel contesto per la UI.
 */
export function buildTesoroPreparationProposal(
  facts: CouncilProposalFacts,
): CouncilProposalCaseDraft {
  const debtRatioPct = facts.debtRatioPct;
  const balance = facts.monthlyBalanceUsdBillions;
  if (
    typeof debtRatioPct !== 'number' || !Number.isFinite(debtRatioPct)
    || typeof balance !== 'number' || !Number.isFinite(balance)
  ) {
    return { ok: false, reason: 'facts_unavailable' };
  }

  const debt = formatGovernmentNumber(debtRatioPct, 'percent');
  const monthly = formatGovernmentNumber(balance, 'money');

  return {
    ok: true,
    intentKey: TESORO_PREPARATION_INTENT_KEY,
    content: {
      title: 'Preparare un piano di rientro del debito',
      problem:
        `Il debito pubblico è al ${debt}% del PIL e il saldo mensile è ${monthly} miliardi di dollari: `
        + 'il Tesoro deve dire come intende rientrare senza vendere beni pubblici.',
      action: TESORO_PREPARATION_ACTION_TEXT,
      // Non misurati: la scheda lo dice restando `null`, mai zero o una stima.
      cost: null,
      expectedEffect: null,
      risk:
        'La preparazione non riduce il debito: senza una misura successiva approvata e coperta, '
        + 'i conti restano quelli misurati.',
    },
  };
}

/** Mld con due decimali e migliaia italiane: l'importo dell'atto è al centesimo. */
function formatMld(value: number): string {
  const [whole, fraction] = Number(value).toFixed(2).split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${fraction}`;
}

/**
 * Il criterio del solo tetto, derivato dal **tetto** (il minimo dei tre limiti)
 * e non dall'importo proposto. `capMld` è facoltativo per i chiamanti che hanno
 * già calcolato il tetto: serve a descrivere il valore che la scheda stampa,
 * senza dipendere dall'uguaglianza — oggi vera, domani no — fra `amountMld` e
 * `maxAmountMld`. Nessun saldo previsto: questa frase non simula un importo.
 */
export function treasuryCapExplanation(
  quote: Pick<TreasuryDebtRetirementQuote, 'hardCapMld' | 'cashCapMld' | 'principalCapMld'>,
  capMld: number = Math.min(quote.hardCapMld, quote.cashCapMld, quote.principalCapMld),
): string {
  return `Il tetto di ${formatMld(capMld)} mld è il più basso fra il limite di `
    + `${formatMld(quote.hardCapMld)} mld, il 5% della cassa positiva (${formatMld(quote.cashCapMld)}) `
    + `e l'1% dei titoli eleggibili (${formatMld(quote.principalCapMld)}), arrotondato per difetto al centesimo.`;
}

/**
 * Il preventivo come misura pubblica. `earliestDate` è il primo giorno di gioco
 * **successivo** all'ancora: la firma di oggi non si liquida a zero giorni.
 * La spiegazione è deterministica e non supera le ottanta parole.
 *
 * Un'ancora illeggibile o fuori dal calendario supportato non è una data utile:
 * la misura resta `null` (indisponibile), senza inventare un giorno né far
 * fallire la lettura del Consiglio.
 */
export function buildTreasuryRetirementMeasure(
  quote: TreasuryDebtRetirementQuote,
  anchorDate: string,
): CouncilProposalMeasure | null {
  let earliestDate: string;
  try {
    earliestDate = addDays(anchorDate, 1);
  } catch {
    return null;
  }
  // Il tetto è il minimo dei tre limiti, non l'importo proposto: il contratto
  // li distingue e la scheda stampa il tetto da `maxAmountMld`.
  const capMld = Math.min(quote.hardCapMld, quote.cashCapMld, quote.principalCapMld);
  return {
    kind: 'debt_retirement',
    amountMld: quote.amountMld,
    maxAmountMld: capMld,
    earliestDate,
    explanation:
      `L'importo è il più basso fra il tetto di ${formatMld(quote.hardCapMld)} mld, `
      + `il 5% della cassa positiva (${formatMld(quote.cashCapMld)}) e l'1% dei titoli `
      + `eleggibili (${formatMld(quote.principalCapMld)}), arrotondato per difetto al centesimo: `
      + `${formatMld(quote.amountMld)} mld. Dalla prima chiusura utile dal `
      + `${formatItalianDate(earliestDate)} la cassa scende a ${formatMld(quote.cashAfterMld)} `
      + `e il debito lordo a ${formatMld(quote.grossDebtAfterMld)}; il netto non cambia.`,
    // Il criterio del solo massimo: nessun saldo previsto, così non descrive una
    // simulazione diversa dall'importo che il giocatore sceglie.
    maxExplanation: treasuryCapExplanation(quote, capMld),
    cashBeforeMld: quote.cashBeforeMld,
    cashAfterMld: quote.cashAfterMld,
    grossDebtBeforeMld: quote.grossDebtBeforeMld,
    grossDebtAfterMld: quote.grossDebtAfterMld,
    netDebtBeforeMld: quote.netDebtBeforeMld,
    netDebtAfterMld: quote.netDebtAfterMld,
    annualSavingMld: quote.annualSavingMld,
  };
}

/** I fatti numerici già misurati che la scheda del rimborso può dichiarare. */
export interface TreasuryRetirementCaseInput {
  readonly amountMld: number;
  readonly cashBeforeMld: number;
  readonly grossDebtBeforeMld: number;
  readonly earliestDate: string;
  /** Testo canonico dell'atto per l'importo: la stessa forma firmata. */
  readonly actionText: string;
}

/**
 * I sei campi della misura. Costo ed effetto usano lo stesso importo: la cassa
 * impegnata e la riduzione del debito lordo sono uguali e opposte. Il netto non
 * cambia e il rischio lo dichiara, senza promettere un risparmio garantito.
 *
 * Restituisce `null` se l'importo non è al centesimo, se non è coperto dai
 * numeri di partenza o se la data utile non è canonica: nessuna scheda
 * approssimata.
 */
export function buildTesoroRetirementContent(
  input: TreasuryRetirementCaseInput,
): CouncilProposalContent | null {
  const { amountMld, cashBeforeMld, grossDebtBeforeMld, earliestDate, actionText } = input;
  if (!Number.isFinite(amountMld) || amountMld < 0.01) return null;
  const cents = Math.round(amountMld * 100);
  if (cents / 100 !== amountMld) return null;
  if (!Number.isFinite(cashBeforeMld) || !Number.isFinite(grossDebtBeforeMld)) return null;
  if (amountMld > cashBeforeMld || amountMld > grossDebtBeforeMld) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(earliestDate)) return null;
  if (typeof actionText !== 'string' || !actionText.trim()) return null;

  const amount = formatMld(amountMld);
  const cashBefore = formatMld(cashBeforeMld);
  const cashAfter = formatMld(cashBeforeMld - amountMld);
  const grossBefore = formatMld(grossDebtBeforeMld);
  const grossAfter = formatMld(grossDebtBeforeMld - amountMld);
  return {
    title: 'Rimborsare titoli di Stato dalla cassa',
    problem:
      `Il debito lordo misurato è ${grossBefore} mld: la cassa può estinguerne una parte al valore `
      + 'nominale, senza ridurre il debito netto.',
    action: actionText,
    cost: `Cassa impegnata: ${amount} mld (da ${cashBefore} a ${cashAfter}).`,
    expectedEffect:
      `Debito lordo da ${grossBefore} a ${grossAfter} mld: -${amount}, pari alla cassa. `
      + `Il netto non cambia; prima chiusura utile dal ${formatItalianDate(earliestDate)}.`,
    risk:
      'La cassa impegnata non sarà disponibile per altre spese e il rimborso non garantisce '
      + 'una riduzione del debito netto.',
  };
}
