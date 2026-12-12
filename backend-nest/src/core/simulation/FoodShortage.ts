/**
 * World Story — Carenza alimentare: un solo predicato
 * ===================================================
 * Il segnale del Consulente, le pressioni di pace («Carestia incombente») e la
 * crisi nazionale (disagio per fame) devono guardare la stessa cosa. Prima
 * guardavano solo le scorte: `copertura < 2 mesi`. Ma la copertura è
 * `scorte / consumo` e ignora la produzione — un paese che produce quanto
 * consuma non è in carestia solo perché tiene poche settimane di magazzino.
 *
 * Regola unica:
 *  - saldo del motore noto (`produzione − consumo` mensile):
 *      carenza se la copertura è critica (< 0,5 mesi), oppure se la produzione
 *      non copre il consumo **e** le scorte si esaurirebbero entro un anno
 *      (`monthsToEmpty`), oppure se la copertura è sotto i due mesi e le
 *      scorte calano;
 *  - `monthsToEmpty` non fornito (motore che non misura la scorta): il solo
 *      saldo negativo resta una carenza, come prima — nessuna magnitudine
 *      inventata;
 *  - saldo non fornito (`null`): resta la soglia storica `copertura < 2`, così
 *      un motore che non espone il saldo non cambia comportamento.
 *
 * C5 — Perché la magnitudine conta: il Giappone della misura aveva 5 mesi di
 * scorte e un saldo di −0,37 al mese, cioè 44 mesi prima dell'esaurimento. Il
 * solo segno del saldo lo faceva passare per carestia. Un deficit piccolo con
 * scorte ampie è una fragilità da seguire, non un'allarme urgente.
 *
 * Il predicato è puro: nessuna lettura, nessuna materializzazione, nessun
 * effetto. Il calo delle scorte va misurato dal chiamante (differenza fra due
 * rilevamenti) e passato come `declining`, oppure come coppia `previous`+`stock`:
 * in quel caso la soglia di significatività (`isSignificantDecline`, 5% del
 * valore precedente) è applicata qui, una volta sola.
 */

/** Copertura sotto la quale il margine di sicurezza è nullo: allarme comunque. */
export const CRITICAL_FOOD_COVERAGE_MONTHS = 0.5;

/** Soglia storica sulla sola copertura (motore che non espone il saldo). */
export const FOOD_COVERAGE_ALARM_MONTHS = 2;

/** Review finale (item 10) — Soglia di **urgenza** con cui il Consulente
 *  scrive «critica» una copertura e alza il titolo a «Scorte alimentari quasi
 *  esaurite»: un mese. È più severa della soglia di carenza del predicato
 *  (`CRITICAL_FOOD_COVERAGE_MONTHS`, mezzo mese): il comportamento resta quello
 *  misurato, ma la cifra ha un nome solo invece di quattro `1` sparsi. */
export const FOOD_CRITICAL_COVERAGE_MONTHS = 1;

/** Review finale (item 10) — Corsa all'esaurimento sotto la quale un deficit di
 *  produzione diventa **urgente** (importanza 3): sei mesi. Distinta dalla
 *  soglia d'allarme (`FOOD_RUNWAY_ALARM_MONTHS`, un anno), che dice se il
 *  deficit è un allarme; questa dice quanto è grave. */
export const FOOD_RUNWAY_URGENT_MONTHS = 6;

/** Calo relativo minimo perché una riduzione sia una tendenza, non rumore. */
export const SIGNIFICANT_DECLINE_RATIO = 0.05;

/**
 * La **sola** definizione di «calo significativo»: una riduzione è una tendenza
 * quando è almeno il 5% del valore precedente. Sotto quella soglia il motore ha
 * misurato una differenza, non un cambiamento che meriti una riga al Presidente
 * (un saldo che passa da 120 a 120,000007 non è «peggiorato»).
 *
 * Vale per entrambe le misure alimentari — scorte e copertura — e un calo di una
 * delle due basta: sono due letture dello stesso magazzino. Un precedente non
 * misurabile (o non positivo) non inventa una tendenza.
 */
export function isSignificantDecline(
  previous: number | null | undefined,
  current: number | null | undefined,
  ratio = SIGNIFICANT_DECLINE_RATIO,
): boolean {
  if (typeof previous !== 'number' || !Number.isFinite(previous) || previous <= 0) return false;
  if (typeof current !== 'number' || !Number.isFinite(current)) return false;
  // Tolleranza sulla soglia: 1,425 è esattamente il 5% sotto 1,5, ma in virgola
  // mobile la divisione dà 0,049999…; la soglia resta dichiarativa.
  return current < previous && (previous - current) / previous >= ratio - 1e-12;
}

/**
 * Mesi di scorta prima dell'esaurimento sotto il quale un deficit di
 * produzione è un'allarme: con dodici mesi di margine c'è il tempo di
 * intervenire; con sei no. La soglia è di **magnitudine**, non di segno.
 */
export const FOOD_RUNWAY_ALARM_MONTHS = 12;

export interface FoodSituationInput {
  /** Mesi di cibo in magazzino (`scorte / consumo`); `null` se non misurabile. */
  coverageMonths: number | null;
  /** Saldo mensile del motore (produzione − consumo); `null` se non fornito. */
  monthlyBalance: number | null;
  /**
   * Mesi prima dell'esaurimento al saldo attuale (`scorte / |saldo|`), misurati
   * dal motore sulla stessa lettura della copertura. `null`/assente = non
   * misurabile: il segno del saldo basta, come prima.
   */
  monthsToEmpty?: number | null;
  /** Le scorte calano rispetto al rilevamento precedente (baseline nota). */
  declining?: boolean;
  /** Scorte alimentari attuali (indice del motore). Se insieme a `previous`,
   *  la soglia di significatività è applicata **qui**, non dal chiamante. */
  stock?: number | null;
  /** Misure del rilevamento precedente: la regola unica
   *  (`isSignificantDecline`) decide se il calo è una tendenza. */
  previous?: { coverageMonths?: number | null; stock?: number | null } | null;
}

export interface FoodShortageVerdict {
  /** Vero = il paese è in carenza alimentare adesso. */
  shortage: boolean;
  /** La produzione non copre il consumo (saldo negativo del motore). */
  productionDeficit: boolean;
  /** Copertura critica: meno di mezzo mese di magazzino. */
  critical: boolean;
  /** Scorte in calo rispetto al rilevamento precedente. */
  declining: boolean;
  /** Saldo assente: si applica la soglia storica sulla sola copertura. */
  legacy: boolean;
  /** Mesi prima dell'esaurimento al saldo attuale; `null` se non misurabile. */
  monthsToEmpty: number | null;
}

/**
 * Valuta la carenza alimentare dagli indicatori canonici. Una copertura non
 * misurabile (`null`) non è una carenza: nessuna misura, nessun allarme.
 */
export function evaluateFoodShortage(input: FoodSituationInput): FoodShortageVerdict {
  const coverage = input.coverageMonths;
  const balance = input.monthlyBalance;
  // C4/round-1 — Il calo è una tendenza solo sopra la soglia di significatività:
  // la stessa regola per scorte e copertura. `declining` resta un override
  // esplicito per i chiamanti che hanno già misurato la differenza.
  const declining = input.declining === true
    || isSignificantDecline(input.previous?.coverageMonths ?? null, coverage)
    || isSignificantDecline(input.previous?.stock ?? null, input.stock ?? null);
  const runway = typeof input.monthsToEmpty === 'number' && Number.isFinite(input.monthsToEmpty)
    ? Math.max(0, input.monthsToEmpty) : null;
  const measured = coverage !== null && Number.isFinite(coverage);
  if (!measured) {
    return { shortage: false, productionDeficit: false, critical: false, declining, legacy: balance === null || !Number.isFinite(balance), monthsToEmpty: runway };
  }
  if (balance === null || !Number.isFinite(balance)) {
    return {
      shortage: coverage < FOOD_COVERAGE_ALARM_MONTHS,
      productionDeficit: false,
      critical: coverage < CRITICAL_FOOD_COVERAGE_MONTHS,
      declining,
      legacy: true,
      monthsToEmpty: runway,
    };
  }
  const critical = coverage < CRITICAL_FOOD_COVERAGE_MONTHS;
  const productionDeficit = balance < 0;
  // Il calo delle scorte pesa solo sotto i due mesi: un paese ben rifornito che
  // consuma un po' del suo magazzino non è in emergenza.
  const stockAlert = coverage < FOOD_COVERAGE_ALARM_MONTHS && declining;
  // Un deficit di produzione è un allarme solo se il tempo che resta non basta
  // più a intervenire. Senza la misura del tempo restano il segno, come prima.
  const deficitAlert = productionDeficit && (runway === null || runway < FOOD_RUNWAY_ALARM_MONTHS);
  return {
    shortage: critical || deficitAlert || stockAlert,
    productionDeficit,
    critical,
    declining,
    legacy: false,
    monthsToEmpty: runway,
  };
}
