/**
 * Tesoro — la prova conservata di un atto (ricevuta tipizzata).
 * ============================================================
 *
 * Una ricevuta non è un oggetto di forma: è **la stessa economia** dell'atto
 * raccontata una seconda volta. Qui vive l'unica lettura ammessa, condivisa da
 * chi la conserva (snapshot legacy), da chi la mostra (Registro del Consiglio)
 * e da chi la riusa in un replay (`settle`). Prima di questo modulo la forma
 * veniva controllata in due copie leggermente diverse e la seconda si fidava
 * dei soli tipi: una ricevuta con cassa, lordo, netto, interessi o tranche
 * incoerenti poteva essere mostrata o «riaperta» come se fosse verificata.
 *
 * Regole (le stesse del motore puro):
 *
 *  - **identità**: azione, polity, date e importo devono essere quelli della
 *    riga d'effetto. Una ricevuta che descrive un altro atto non è una prova.
 *  - **importo**: centesimi interi esatti (`toExactCents`), dentro il minimo e
 *    il tetto dell'atto definiti dal dominio. Nessuna tolleranza sull'importo,
 *    nessun arrotondamento e nessun allargamento arbitrario del tetto.
 *  - **numeri**: solo `number` finiti; il float è ammesso nella sola misura in
 *    cui il motore lo ammette (`TREASURY_RETIREMENT_PRECISION_TOLERANCE`), mai
 *    per coprire uno scoperto o un saldo inventato.
 *  - **cassa**: `cashAfter = cashBefore - importo` (cassa positiva all'atto).
 *  - **lordo**: la riduzione è esattamente l'importo.
 *  - **netto**: non cambia e resta coerente con `lordo - cassa positiva`.
 *  - **interessi**: il risparmio è la differenza reale fra i due interessi,
 *    non negativa.
 *  - **tranche**: id unici, capitale al centesimo d'atto, tasso alla precisione
 *    del motore, somma esattamente uguale all'importo.
 *
 * La funzione è pura: non legge il database, non ricalcola il rimborso e non
 * ricostruisce un valore mancante. Restituisce una copia dei soli numeri
 * conservati, oppure il motivo stabile del rifiuto.
 */
import {
  isEnginePrecision,
  toExactCents,
  TREASURY_RETIREMENT_HARD_CAP_MLD,
  TREASURY_RETIREMENT_MIN_MLD,
  TREASURY_RETIREMENT_PRECISION_TOLERANCE,
  type TreasuryDebtRetirementNumbers,
  type TreasuryDebtRetirementRetiredTranche,
} from './TreasuryDebtRetirement';

/** Precisione dell'importo dell'atto (centesimi di mld). */
const CENT_SCALE = 100;
/** Guardia contro tassi grezzi fuori scala (% annuo): la stessa del motore. */
const SAFE_RATE_PCT_LIMIT = 1000;
const MIN_CENTS = Math.round(TREASURY_RETIREMENT_MIN_MLD * CENT_SCALE);
const MAX_CENTS = Math.round(TREASURY_RETIREMENT_HARD_CAP_MLD * CENT_SCALE);
/** Millesimi di mld: la precisione con cui il motore pubblica netto e interessi. */
const ENGINE_SCALE = 1000;
const roundEngine = (value: number) => Math.round(value * ENGINE_SCALE) / ENGINE_SCALE;

/** I numeri del motore più l'identità della riga a cui appartengono. */
export interface TreasuryActReceipt extends TreasuryDebtRetirementNumbers {
  readonly actionId: string;
  readonly polityId: string;
  readonly signedDate: string;
  readonly appliedDate: string;
}

/** La riga d'effetto che la ricevuta deve descrivere, senza fidarsi del JSON. */
export interface TreasuryActReceiptExpectation {
  readonly actionId: string;
  readonly polityId: string;
  readonly amountCents: number;
  readonly signedDate: string;
  readonly appliedDate: string;
}

export type TreasuryActReceiptReadResult =
  | { readonly ok: true; readonly receipt: TreasuryActReceipt }
  | { readonly ok: false; readonly detail: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Numeri che devono essere presenti e finiti, senza coercizione. */
const NUMBER_FIELDS = [
  'amountMld', 'cashBeforeMld', 'cashAfterMld', 'grossDebtBeforeMld', 'grossDebtAfterMld',
  'netDebtBeforeMld', 'netDebtAfterMld', 'annualInterestBeforeMld', 'annualInterestAfterMld',
  'annualSavingMld',
] as const;

function readTranche(
  value: unknown,
  index: number,
  amountCents: number,
): { ok: true; tranche: TreasuryDebtRetirementRetiredTranche; cents: number }
  | { ok: false; detail: string } {
  if (!isRecord(value)) return { ok: false, detail: `receipt.retired[${index}] non è un oggetto` };
  if (typeof value.id !== 'string' || !value.id.trim()) {
    return { ok: false, detail: `receipt.retired[${index}].id non valido` };
  }
  // L'etichetta è ciò che rende leggibile la tranche nel Registro: vuota o
  // di soli spazi sarebbe una riga senza prova, non un titolo estinto.
  if (typeof value.label !== 'string' || !value.label.trim()) {
    return { ok: false, detail: `receipt.retired[${index}].label non valido` };
  }
  // L'importo di una tranche è in centesimi d'atto: la stessa politica
  // monetaria dell'importo, nessun arrotondamento di comodo.
  const cents = toExactCents(value.principalRetiredMld);
  if (cents === null || cents < 1 || cents > amountCents) {
    return { ok: false, detail: `receipt.retired[${index}] non è al centesimo d'atto` };
  }
  const rate = finite(value.annualRatePct);
  if (rate === null || rate < 0 || rate > SAFE_RATE_PCT_LIMIT || !isEnginePrecision(rate)) {
    return { ok: false, detail: `receipt.retired[${index}].annualRatePct non valido` };
  }
  return {
    ok: true,
    cents,
    tranche: {
      id: value.id,
      label: value.label,
      principalRetiredMld: value.principalRetiredMld as number,
      annualRatePct: rate,
    },
  };
}

/**
 * Legge una ricevuta conservata e la confronta con la riga d'effetto. `ok`
 * significa «questa prova descrive davvero questo atto»; in ogni altro caso
 * nessun numero viene mostrato o riusato.
 */
export function readTreasuryActReceipt(
  value: unknown,
  expected: TreasuryActReceiptExpectation,
): TreasuryActReceiptReadResult {
  if (!isRecord(value)) return { ok: false, detail: 'receipt non è un oggetto' };
  if (!Number.isSafeInteger(expected.amountCents)
    || expected.amountCents < MIN_CENTS
    || expected.amountCents > MAX_CENTS) {
    return { ok: false, detail: 'effect.amountCents fuori dal dominio dell’atto' };
  }
  if (value.actionId !== expected.actionId) return { ok: false, detail: 'receipt.actionId non combacia' };
  if (value.polityId !== expected.polityId) return { ok: false, detail: 'receipt.polityId non combacia' };
  if (value.signedDate !== expected.signedDate) {
    return { ok: false, detail: 'receipt.signedDate non combacia' };
  }
  if (value.appliedDate !== expected.appliedDate) {
    return { ok: false, detail: 'receipt.appliedDate non combacia' };
  }
  // L'importo è esatto al centesimo: il float è tollerato solo quando
  // rappresenta comunque un centesimo intero (es. 0,1+0,2 non lo è).
  if (toExactCents(value.amountMld) !== expected.amountCents) {
    return { ok: false, detail: 'receipt.amountMld non combacia' };
  }
  const amountMld = expected.amountCents / CENT_SCALE;

  const numbers: Record<(typeof NUMBER_FIELDS)[number], number> = {} as never;
  for (const field of NUMBER_FIELDS) {
    const parsed = finite(value[field]);
    if (parsed === null) return { ok: false, detail: `receipt.${field} non valido` };
    numbers[field] = parsed;
  }

  const tolerance = TREASURY_RETIREMENT_PRECISION_TOLERANCE;
  const cashBefore = numbers.cashBeforeMld;
  const cashAfter = numbers.cashAfterMld;
  if (!(cashBefore > 0)) return { ok: false, detail: 'receipt.cash non coerente' };
  // `cashAfter = cashBefore − importo` da sola ammette uno scoperto: la cassa
  // dell'atto non può chiudere sotto zero, nemmeno di un centesimo.
  if (!(cashAfter >= 0)) return { ok: false, detail: 'receipt.cash non positiva' };
  if (Math.abs(cashAfter - (cashBefore - amountMld)) > tolerance) {
    return { ok: false, detail: 'receipt.cash non coerente' };
  }
  const grossBefore = numbers.grossDebtBeforeMld;
  const grossAfter = numbers.grossDebtAfterMld;
  if (grossBefore < 0 || grossAfter < 0
    || Math.abs((grossBefore - grossAfter) - amountMld) > tolerance) {
    return { ok: false, detail: 'receipt.grossDebt non coerente' };
  }
  const netBefore = numbers.netDebtBeforeMld;
  const netAfter = numbers.netDebtAfterMld;
  // Il netto è pubblicato in millesimi dal motore (`netDebtOf` arrotonda): la
  // tolleranza è quella di rappresentazione, non un margine che nasconde una
  // modifica del saldo.
  const expectedNetBefore = roundEngine(grossBefore - Math.max(0, cashBefore));
  const expectedNetAfter = roundEngine(grossAfter - Math.max(0, cashAfter));
  if (Math.abs(netAfter - netBefore) > tolerance
    || Math.abs(netBefore - expectedNetBefore) > tolerance
    || Math.abs(netAfter - expectedNetAfter) > tolerance) {
    return { ok: false, detail: 'receipt.netDebt non coerente' };
  }
  const interestBefore = numbers.annualInterestBeforeMld;
  const interestAfter = numbers.annualInterestAfterMld;
  const saving = numbers.annualSavingMld;
  const expectedSaving = roundEngine(interestBefore - interestAfter);
  if (interestBefore < 0 || interestAfter < 0 || saving < 0
    || Math.abs(saving - expectedSaving) > tolerance) {
    return { ok: false, detail: 'receipt.annualSaving non coerente' };
  }

  if (!Array.isArray(value.retired) || value.retired.length === 0) {
    return { ok: false, detail: 'receipt.retired non è una lista' };
  }
  const retired: TreasuryDebtRetirementRetiredTranche[] = [];
  const ids = new Set<string>();
  let retiredCents = 0;
  for (const [index, raw] of value.retired.entries()) {
    const tranche = readTranche(raw, index, expected.amountCents);
    if (!tranche.ok) return tranche;
    if (ids.has(tranche.tranche.id)) {
      return { ok: false, detail: `receipt.retired[${index}] duplicato` };
    }
    ids.add(tranche.tranche.id);
    retiredCents += tranche.cents;
    retired.push(tranche.tranche);
  }
  if (retiredCents !== expected.amountCents) {
    return { ok: false, detail: 'receipt.retired non somma l’importo' };
  }

  return {
    ok: true,
    receipt: {
      actionId: expected.actionId,
      polityId: expected.polityId,
      signedDate: expected.signedDate,
      appliedDate: expected.appliedDate,
      amountMld: numbers.amountMld,
      cashBeforeMld: numbers.cashBeforeMld,
      cashAfterMld: numbers.cashAfterMld,
      grossDebtBeforeMld: numbers.grossDebtBeforeMld,
      grossDebtAfterMld: numbers.grossDebtAfterMld,
      netDebtBeforeMld: numbers.netDebtBeforeMld,
      netDebtAfterMld: numbers.netDebtAfterMld,
      annualInterestBeforeMld: numbers.annualInterestBeforeMld,
      annualInterestAfterMld: numbers.annualInterestAfterMld,
      annualSavingMld: numbers.annualSavingMld,
      retired,
    },
  };
}
