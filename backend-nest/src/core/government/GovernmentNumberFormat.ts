/**
 * WS-GOV-SITUATIONS — Il formato dei numeri del Governo (solo presentazione)
 * ========================================================================
 * Il motore produce i valori PIENI («0.06575272084693667», «14.137593») e quelli
 * restano la sorgente di verità: nessuna funzione qui arrotonda il dato canonico,
 * e nessuna riscrive lo stato della partita. Queste funzioni servono **solo**
 * alla prosa del Governo — `need`, `because`, `opening` — e alle cifre mostrate
 * al giocatore, dove un numero con sedici decimali non è informazione: è rumore.
 *
 * Regola unica e riusabile:
 *  - `money`   → al più 2 decimali, zeri finali rimossi (`7,61`; `7,6`; `0`);
 *  - `percent` → al più 1 decimale (`110,1`; `35`);
 *  - `ratio`   → 0–100, al più 1 decimale (`41,2`; `35`);
 *  - `integer` → nessun decimale (`1201`), e gli interi grandi restano **esatti**
 *    anche oltre il limite dei `number` (stringhe e `bigint` non si toccano).
 *
 * Due rese dello stesso numero:
 *  - `formatGovernmentNumber` → prosa italiana, virgola decimale (`7,61`);
 *  - `governmentFigureValue`  → valore per DTO/cifre, punto decimale (`7.61`),
 *    perché il client riapplica la propria formattazione locale.
 *
 * L'arrotondamento è half-up sul decimale inteso, non sul float: `1.005` è
 * `1,01`, non `1,00`. Il segno di un valore negativo che arrotonda a zero resta
 * visibile (`-0`), perché «−0,001 mld» non è «0 mld».
 */

export type GovernmentNumberKind = 'money' | 'percent' | 'ratio' | 'integer';

const DECIMALS: Record<GovernmentNumberKind, number> = { money: 2, percent: 1, ratio: 1, integer: 0 };

/** Un intero esatto: `bigint` o stringa di sole cifre. Non si converte in float. */
function exactInteger(value: unknown): string | null {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string' && /^[+-]?\d+$/.test(value.trim())) return value.trim();
  return null;
}

/** Arrotonda half-up al decimale inteso, correggendo la rappresentazione float. */
function roundHalfUp(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const scaled = value * factor;
  const nudged = scaled + Number.EPSILON * Math.abs(scaled);
  return Math.round(nudged) / factor;
}

interface RoundedNumber {
  readonly negative: boolean;
  readonly digits: string;
}

/** Il numero arrotondato e reso come cifre, con il segno separato. */
function roundedNumber(value: number | string | bigint, kind: GovernmentNumberKind): RoundedNumber | null {
  if (kind === 'integer') {
    const exact = exactInteger(value);
    if (exact !== null) return { negative: exact.startsWith('-'), digits: exact.replace(/^[+-]/, '') };
  }
  const parsed = typeof value === 'bigint' ? Number(value) : Number(value);
  if (!Number.isFinite(parsed)) return null;
  const decimals = DECIMALS[kind];
  const negative = parsed < 0;
  let digits = roundHalfUp(Math.abs(parsed), decimals).toFixed(decimals);
  if (decimals > 0) digits = digits.replace(/0+$/, '').replace(/\.$/, '');
  if (digits === '') digits = '0';
  return { negative, digits };
}

/** Prosa italiana: virgola decimale, zeri finali rimossi, segno conservato. */
export function formatGovernmentNumber(value: number | string | bigint, kind: GovernmentNumberKind): string {
  const rounded = roundedNumber(value, kind);
  if (!rounded) return String(value);
  return `${rounded.negative ? '-' : ''}${rounded.digits.replace('.', ',')}`;
}

/** Valore per DTO/cifre: punto decimale, zeri finali rimossi, segno conservato. */
export function governmentFigureValue(value: number | string | bigint, kind: GovernmentNumberKind): string {
  const rounded = roundedNumber(value, kind);
  if (!rounded) return String(value);
  return `${rounded.negative ? '-' : ''}${rounded.digits}`;
}

/**
 * C13 — Una copertura in mesi detta come si legge davvero.
 *
 * Un decimale di mese non descrive le scorte di un paese a secco: 0,047 mesi
 * (1,4 giorni di carburante) diventava «0 mesi», cioè l'informazione più
 * importante del caso critico spariva nell'arrotondamento. Sotto il mese la
 * stessa misura si dice in giorni (30 giorni per mese, la convenzione del
 * motore); sotto il giorno resta «meno di un giorno». Da un mese in su la
 * lettura in mesi resta quella di sempre (0,7 → giorni, 1,83 → «1,8 mesi»).
 * Lo zero vero non si maschera: resta «0 mesi».
 */
export function formatCoverageMonths(months: number): string {
  if (!Number.isFinite(months)) return String(months);
  if (months <= 0) return '0 mesi';
  if (months < 1) {
    const days = months * 30;
    if (days < 1) return 'meno di un giorno';
    const rounded = formatGovernmentNumber(days, 'ratio');
    return `${rounded} ${rounded === '1' ? 'giorno' : 'giorni'}`;
  }
  const rounded = formatGovernmentNumber(months, 'ratio');
  return `${rounded} ${rounded === '1' ? 'mese' : 'mesi'}`;
}

/** La cifra della copertura: `mesi`, `giorni` o il singolare `giorno`. */
export interface CoverageFigure {
  readonly value: string;
  readonly unit: 'mesi' | 'giorni' | 'giorno';
}

/**
 * La stessa copertura come cifra per DTO/agenda: l'unità segue la prosa
 * (`giorni` sotto il mese, `mesi` da un mese in su), così il numero mostrato
 * non contraddice il testo che lo accompagna. Sotto il giorno la cifra non dice
 * un decimale (che arrotonderebbe a 0,1 o a 0) ma `<1`, come la prosa «meno di
 * un giorno».
 */
export function coverageFigure(months: number): CoverageFigure {
  if (!Number.isFinite(months)) return { value: String(months), unit: 'mesi' };
  if (months > 0 && months < 1) {
    const days = months * 30;
    if (days < 1) return { value: '<1', unit: 'giorno' };
    const value = governmentFigureValue(days, 'ratio');
    return { value, unit: value === '1' ? 'giorno' : 'giorni' };
  }
  return { value: governmentFigureValue(months, 'ratio'), unit: 'mesi' };
}

/** Unità di lettura del denaro, dalla più grossa alla più fine: la prima in cui
 * il valore non arrotonda a zero è quella giusta. */
export type MoneyUnit = 'mld' | 'mln' | 'mila';

const MONEY_UNITS: ReadonlyArray<{ unit: MoneyUnit; factor: number }> = [
  { unit: 'mld', factor: 1 },
  { unit: 'mln', factor: 1_000 },
  { unit: 'mila', factor: 1_000_000 },
];

/**
 * R5 — Una cifra di denaro non si stampa «0» se non è zero.
 *
 * Rimisura 2026-12-08 (BIH, turno 2): «il saldo mensile del periodo si chiude
 * in disavanzo di 0 miliardi» per un disavanzo di quattro milioni. Lo stesso
 * criterio di C13 sulla copertura: la misura resta quella del motore, cambia
 * l'unità con cui si legge. Da 0,01 mld in su resta il miliardo; sotto si scende
 * ai milioni e poi alle migliaia, e sotto i cinque dollari si dice «meno di
 * 0,01 mila». Solo un valore davvero nullo resta «0».
 * Il segno accompagna la cifra (un `-0` non esiste in uscita: si scende).
 */
export function moneyMagnitude(value: number): { amount: string; unit: MoneyUnit } {
  if (!Number.isFinite(value)) return { amount: String(value), unit: 'mld' };
  if (value === 0) return { amount: '0', unit: 'mld' };
  for (const { unit, factor } of MONEY_UNITS) {
    const amount = formatGovernmentNumber(value * factor, 'money');
    // `-0` è l'arrotondamento di un valore non nullo: non è lo zero vero.
    if (amount !== '0' && amount !== '-0') return { amount, unit };
  }
  // Sotto i cinque dollari il formato del Governo non ha più cifre: si dice
  // «meno di 0,01 mila» (come «meno di un giorno» per la copertura), mai «0»,
  // che sarebbe indistinguibile da un saldo davvero nullo.
  return { amount: 'meno di 0,01', unit: 'mila' };
}
