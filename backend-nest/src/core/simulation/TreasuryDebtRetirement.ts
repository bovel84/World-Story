/**
 * Tesoro — rimborso volontario del debito (Task B, P1 Consiglio).
 * ==============================================================
 *
 * Una misura del Tesoro non è un numero narrativo: è **cassa impegnata** che
 * estingue **capitale lordo** al valore nominale del gioco. Questo modulo è il
 * motore puro che la rende proponibile e verificabile, senza alcun cablaggio:
 *
 *   - `quoteTreasuryDebtRetirement` calcola il **preventivo**: importo per
 *     difetto al centesimo di mld, minimo 0,01, massimo il più piccolo fra il
 *     tetto dell'atto (1,00 mld), il 5% della cassa **positiva** e l'1% dei
 *     titoli eleggibili. Cassa nulla/negativa, portafoglio vuoto o dati non
 *     validi ⇒ nessuna misura (`null`), mai un preventivo inventato.
 *   - `applyTreasuryDebtRetirement` **esegue** un importo già deciso. Non
 *     ridimensiona nulla: se la cassa o il capitale realmente presenti non
 *     coprono l'importo, rifiuta con un codice stabile e non restituisce alcuno
 *     stock. Non accende debito, non tocca lo scoperto, non retrodata interessi.
 *
 * Due numeri che il decisore deve vedere separati, e che qui sono **misurati
 * sullo stesso stock**:
 *
 * | grandezza | effetto del rimborso |
 * |---|---|
 * | lordo (`debtOf`: titoli + scoperto) | scende di `importo` |
 * | netto della cassa (`netDebtOf`) | **non cambia**: la cassa usata è già debito netto negativo |
 * | interessi annui | scendono della cedola **realmente** rimborsata |
 *
 * L'ordine di rimborso è deterministico — cedola maggiore, poi scadenza, poi
 * id stabile — così due esecuzioni dello stesso stock danno la stessa ricevuta.
 * Lo stock di ingresso non viene mai mutato, né in caso di successo né di
 * rifiuto: il chiamante decide cosa persistere.
 */
import { annualInterestMld, type SovereignDebt } from './SovereignDebt';
import { debtOf, netDebtOf, type ResourceStock } from './MaterialEconomy';

/** Tetto assoluto di una singola misura del Tesoro (mld). */
export const TREASURY_RETIREMENT_HARD_CAP_MLD = 1;
/** Quota massima della cassa positiva impegnabile in una misura. */
export const TREASURY_RETIREMENT_CASH_SHARE = 0.05;
/** Quota massima dei titoli eleggibili rimborsabile in una misura. */
export const TREASURY_RETIREMENT_PRINCIPAL_SHARE = 0.01;
/** Importo minimo di una misura (un centesimo di mld). */
export const TREASURY_RETIREMENT_MIN_MLD = 0.01;

/** Precisione del motore (millesimi di mld) per capitali e tassi. */
const ENGINE_SCALE = 1000;
/** Precisione dell'importo dell'atto (centesimi di mld). */
const CENT_SCALE = 100;
/** Millesimi per centesimo: porta il capitale del motore a centesimi interi. */
const MILLS_PER_CENT = ENGINE_SCALE / CENT_SCALE;
/**
 * Tolleranza **di sola rappresentazione** per «è un multiplo della precisione
 * dichiarata?». Non è mai usata per importi o coperture: lì un epsilon è uno
 * scoperto mascherato.
 */
export const TREASURY_RETIREMENT_PRECISION_TOLERANCE = 1e-6;
/** Guardia contro valori grezzi fuori scala (mld): nessuna nazione è a 10^9. */
const SAFE_MLD_LIMIT = 1e9;
/** Guardia contro tassi grezzi fuori scala (% annuo). */
const SAFE_RATE_PCT_LIMIT = 1000;
/** Scadenza assente/illeggibile: ultima in ordine, mai prima delle date vere. */
const MATURITY_SENTINEL = '9999-12-31';

/** Esito del rimborso: successo con stock nuovo, oppure rifiuto con codice. */
export type TreasuryDebtRetirementErrorCode =
  | 'stock_invalid'
  | 'debts_invalid'
  | 'amount_invalid'
  | 'amount_not_cents'
  | 'amount_above_cap'
  | 'cash_insufficient'
  | 'principal_insufficient';

/** Titolo toccato dal rimborso (ricevuta). */
export interface TreasuryDebtRetirementRetiredTranche {
  id: string;
  label: string;
  /** Capitale estinto su questo titolo (mld, precisione del motore). */
  principalRetiredMld: number;
  /** Cedola annua del titolo rimborsato. */
  annualRatePct: number;
}

/** Numeri dell'atto misurati sullo stesso stock (preventivo e ricevuta). */
export interface TreasuryDebtRetirementNumbers {
  /** Importo dell'atto, al centesimo di mld (0,01 … 1,00). */
  amountMld: number;
  cashBeforeMld: number;
  cashAfterMld: number;
  grossDebtBeforeMld: number;
  grossDebtAfterMld: number;
  netDebtBeforeMld: number;
  netDebtAfterMld: number;
  annualInterestBeforeMld: number;
  annualInterestAfterMld: number;
  /** Riduzione reale degli interessi annui, misurata sullo stesso stock. */
  annualSavingMld: number;
  /** Titoli toccati, nell'ordine deterministico di rimborso. */
  retired: TreasuryDebtRetirementRetiredTranche[];
}

/** Preventivo di una misura: importo proposto, tetti e numeri che ne derivano. */
export interface TreasuryDebtRetirementQuote extends TreasuryDebtRetirementNumbers {
  /** Tetto dell'atto (1,00 mld). */
  hardCapMld: number;
  /** 5% della cassa positiva, per difetto al centesimo. */
  cashCapMld: number;
  /** 1% dei titoli eleggibili, per difetto al centesimo. */
  principalCapMld: number;
  /**
   * Capitale dei titoli realmente rimborsabili (mld), in **centesimi interi**:
   * la frazione sotto il centesimo non può essere estinta da un atto al
   * centesimo, quindi non entra né nel preventivo né nella copertura.
   */
  eligiblePrincipalMld: number;
}

/** Rimborso applicato: stock nuovo e prova economica dell'atto. */
export interface TreasuryDebtRetirementApplied extends TreasuryDebtRetirementNumbers {
  ok: true;
  /** Stock risultante: l'unica cosa che il chiamante può persistere. */
  stock: ResourceStock;
}

/** Rifiuto: codice stabile, **nessuno** stock modificato. */
export interface TreasuryDebtRetirementRejected {
  ok: false;
  error: TreasuryDebtRetirementErrorCode;
}

export type TreasuryDebtRetirementResult =
  | TreasuryDebtRetirementApplied
  | TreasuryDebtRetirementRejected;

const roundEngine = (value: number) => Math.round(value * ENGINE_SCALE) / ENGINE_SCALE;

/** Arrotonda **per difetto** al centesimo di mld (mai per eccesso). */
const floorCents = (value: number) => Math.floor(value * CENT_SCALE + 1e-9) / CENT_SCALE;

/**
 * `true` se il valore è alla precisione dichiarata del motore (millesimi di
 * mld / centesimi di punto): la stessa regola di `validatePortfolio`.
 *
 * Esportata perché la validazione degli snapshot (C2a) deve **riflettere** la
 * precisione canonica invece di arrotondare un capitale o un tasso che il
 * motore non riconoscerebbe.
 */
export const isEnginePrecision = (value: number) =>
  Math.abs(value * ENGINE_SCALE - Math.round(value * ENGINE_SCALE)) <= TREASURY_RETIREMENT_PRECISION_TOLERANCE;

/**
 * Ricava i centesimi **interi** di un importo già dichiarato al centesimo, o
 * `null` se non è un numero finito o non è esattamente un multiplo di 0,01.
 *
 * Il round-trip `cents / 100 === amount` è l'unico test ammesso: niente
 * coercizione (`Number('1') === 1`, `Number(true) === 1`, `Number(new Number(1))`
 * sarebbero firme inventate) e niente tolleranza (`0,999999` non è `1,00`).
 *
 * Esportata perché la prova conservata (ricevuta) e la modifica tipizzata
 * applicano **la stessa** politica monetaria del motore, mai una copia.
 */
export function toExactCents(amount: unknown): number | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
  const cents = Math.round(amount * CENT_SCALE);
  return cents / CENT_SCALE === amount ? cents : null;
}

interface ValidatedPortfolio {
  money: number;
  debts: SovereignDebt[];
  /** Capitale rimborsabile in **centesimi interi** d'atto (unità del Tesoro). */
  retirablePrincipalCents: number;
  /** Lo stesso capitale in mld: solo centesimi interi, mai frazioni d'atto. */
  retirablePrincipalMld: number;
}

type PortfolioValidation =
  | { ok: true; portfolio: ValidatedPortfolio }
  | { ok: false; error: 'stock_invalid' | 'debts_invalid' };

/**
 * Valida cassa e portafoglio alla precisione del motore, senza correggere
 * nulla: un valore grezzo malformato non deve diventare un rimborso.
 *
 * | campo | regola |
 * |---|---|
 * | `money` | numero finito, entro la scala di guardia (la cassa del tick può avere più decimali del centesimo: si conserva) |
 * | `debts` | array; ogni voce è un oggetto con `id` non vuoto e **unico** |
 * | `principal` | finito, ≥ 0, entro scala, multiplo della precisione del motore |
 * | `annualRatePct` | finito, 0…1000, multiplo della precisione del motore |
 *
 * Un titolo a capitale nullo resta nel portafoglio (non si butta via un dato
 * del salvataggio) ma non è **eleggibile** al rimborso.
 *
 * Il capitale eleggibile si conta in **centesimi interi**: la parte sotto il
 * centesimo di un titolo non può essere estinta da un atto al centesimo senza
 * una ricevuta frazionaria, quindi non finanzia nessun importo (e non entra nel
 * preventivo, così preventivo e settlement non possono divergere).
 */
function validatePortfolio(stock: unknown): PortfolioValidation {
  if (!stock || typeof stock !== 'object') return { ok: false, error: 'stock_invalid' };
  const raw = stock as Partial<ResourceStock>;
  if (typeof raw.money !== 'number' || !Number.isFinite(raw.money)) {
    return { ok: false, error: 'stock_invalid' };
  }
  if (Math.abs(raw.money) > SAFE_MLD_LIMIT) return { ok: false, error: 'stock_invalid' };
  if (!Array.isArray(raw.debts)) return { ok: false, error: 'debts_invalid' };

  const seen = new Set<string>();
  const debts: SovereignDebt[] = [];
  let retirableCents = 0;
  for (const item of raw.debts) {
    if (!item || typeof item !== 'object') return { ok: false, error: 'debts_invalid' };
    const debt = item as Partial<SovereignDebt> & Record<string, unknown>;
    const id = typeof debt.id === 'string' ? debt.id : '';
    if (!id || seen.has(id)) return { ok: false, error: 'debts_invalid' };
    seen.add(id);
    if (typeof debt.principal !== 'number' || !Number.isFinite(debt.principal)) {
      return { ok: false, error: 'debts_invalid' };
    }
    if (typeof debt.annualRatePct !== 'number' || !Number.isFinite(debt.annualRatePct)) {
      return { ok: false, error: 'debts_invalid' };
    }
    if (debt.principal < 0 || debt.principal > SAFE_MLD_LIMIT) return { ok: false, error: 'debts_invalid' };
    if (debt.annualRatePct < 0 || debt.annualRatePct > SAFE_RATE_PCT_LIMIT) return { ok: false, error: 'debts_invalid' };
    if (!isEnginePrecision(debt.principal) || !isEnginePrecision(debt.annualRatePct)) {
      return { ok: false, error: 'debts_invalid' };
    }
    if (debt.principal > 0) {
      const principalMills = Math.round(debt.principal * ENGINE_SCALE);
      retirableCents += Math.floor(principalMills / MILLS_PER_CENT);
    }
    debts.push(debt as SovereignDebt);
  }
  return {
    ok: true,
    portfolio: {
      money: raw.money,
      debts,
      retirablePrincipalCents: retirableCents,
      retirablePrincipalMld: retirableCents / CENT_SCALE,
    },
  };
}

/** Scadenza confrontabile: le date assenti o illeggibili finiscono in coda. */
function maturityKey(debt: SovereignDebt): string {
  const maturity = typeof debt.maturityDate === 'string' ? debt.maturityDate.slice(0, 10) : '';
  return /^\d{4}-\d{2}-\d{2}$/.test(maturity) ? maturity : MATURITY_SENTINEL;
}

/**
 * Ordine deterministico del rimborso: prima la cedola maggiore (costa di più),
 * poi la scadenza più vicina, poi l'id stabile come ultimo criterio.
 */
function byRetirementOrder(a: SovereignDebt, b: SovereignDebt): number {
  if (b.annualRatePct !== a.annualRatePct) return b.annualRatePct - a.annualRatePct;
  const maturityA = maturityKey(a);
  const maturityB = maturityKey(b);
  if (maturityA !== maturityB) return maturityA < maturityB ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

interface Allocation {
  /** Nuovo capitale per id dei titoli toccati (i titoli estinti spariscono). */
  principals: Map<string, number>;
  retired: TreasuryDebtRetirementRetiredTranche[];
  /** Centesimi d'atto non allocati: deve essere 0, altrimenti niente ricevuta. */
  remainingCents: number;
}

/**
 * Distribuisce l'importo sui titoli in ordine deterministico, **in centesimi
 * interi**. Il capitale del motore è al millesimo, quindi di ogni titolo si
 * estingue solo la parte intera di centesimo: la frazione sotto il centesimo
 * resta sul titolo (e resta nel debito lordo) invece di produrre una riga di
 * ricevuta frazionaria.
 *
 * `remainingCents` è 0 se il capitale eleggibile copre l'importo (il chiamante
 * lo verifica prima): un residuo diverso da 0 è un rifiuto, mai una ricevuta
 * che somma meno del debito estinto.
 */
function allocate(debts: readonly SovereignDebt[], amountCents: number): Allocation {
  const principals = new Map<string, number>();
  const retired: TreasuryDebtRetirementRetiredTranche[] = [];
  let remainingCents = amountCents;
  for (const debt of [...debts].sort(byRetirementOrder)) {
    if (remainingCents <= 0) break;
    const principalMills = Math.round(debt.principal * ENGINE_SCALE);
    if (principalMills <= 0) continue;
    const retirableCents = Math.floor(principalMills / MILLS_PER_CENT);
    if (retirableCents <= 0) continue;
    const takeCents = Math.min(retirableCents, remainingCents);
    remainingCents -= takeCents;
    const leftMills = principalMills - takeCents * MILLS_PER_CENT;
    principals.set(debt.id, leftMills / ENGINE_SCALE);
    retired.push({
      id: debt.id,
      label: typeof debt.label === 'string' ? debt.label : debt.id,
      principalRetiredMld: takeCents / CENT_SCALE,
      annualRatePct: debt.annualRatePct,
    });
  }
  return { principals, retired, remainingCents };
}

interface RetirementOutcome extends TreasuryDebtRetirementNumbers {
  stock: ResourceStock;
}

/**
 * Costruisce i numeri dell'atto **dallo stesso stock**: prima su quello di
 * ingresso, poi su quello risultante. La cassa conserva la sua precisione (il
 * tick del P0 può lasciare 1e-6: non si arrotonda via), gli altri saldi sono
 * copiati intatti e il portafoglio è riallineato solo dove serve.
 */
function buildRetirement(
  input: ResourceStock,
  portfolio: ValidatedPortfolio,
  amountCents: number,
  allocation: Allocation,
): RetirementOutcome {
  const { principals, retired } = allocation;
  const amountMld = amountCents / CENT_SCALE;
  const debts: SovereignDebt[] = [];
  for (const debt of portfolio.debts) {
    const principal = principals.get(debt.id);
    if (principal === undefined) { debts.push(debt); continue; }
    if (principal <= 0) continue;
    debts.push({ ...debt, principal });
  }
  const stock: ResourceStock = {
    money: portfolio.money - amountMld,
    debts,
    food: input.food,
    clothing: input.clothing,
    weapons: input.weapons,
    fuel: input.fuel,
    research: input.research,
    technologies: Array.isArray(input.technologies) ? [...input.technologies] : [],
  };
  const cashBeforeMld = portfolio.money;
  const cashAfterMld = stock.money;
  const grossDebtBeforeMld = debtOf(input);
  const grossDebtAfterMld = debtOf(stock);
  const netDebtBeforeMld = netDebtOf(input);
  const netDebtAfterMld = netDebtOf(stock);
  const annualInterestBeforeMld = annualInterestMld(portfolio.debts);
  const annualInterestAfterMld = annualInterestMld(debts);
  const annualSavingMld = roundEngine(annualInterestBeforeMld - annualInterestAfterMld);
  return {
    amountMld, stock, cashBeforeMld, cashAfterMld,
    grossDebtBeforeMld, grossDebtAfterMld, netDebtBeforeMld, netDebtAfterMld,
    annualInterestBeforeMld, annualInterestAfterMld, annualSavingMld, retired,
  };
}

/**
 * Preventivo della misura del Tesoro, o `null` se non ce n'è una sostenibile.
 *
 * L'importo è il più piccolo fra `1,00 mld`, il `5%` della cassa positiva e
 * l'`1%` dei titoli eleggibili, arrotondato **per difetto** al centesimo.
 * Sotto `0,01` non esiste misura: meglio nessuna carta che un atto non
 * misurabile.
 */
export function quoteTreasuryDebtRetirement(stock: ResourceStock): TreasuryDebtRetirementQuote | null {
  const validation = validatePortfolio(stock);
  if (!validation.ok) return null;
  const portfolio = validation.portfolio;
  if (portfolio.debts.length === 0 || !(portfolio.retirablePrincipalCents > 0)) return null;
  const cashCapMld = floorCents(TREASURY_RETIREMENT_CASH_SHARE * Math.max(0, portfolio.money));
  const principalCapMld = floorCents(
    TREASURY_RETIREMENT_PRINCIPAL_SHARE * portfolio.retirablePrincipalMld,
  );
  const amountMld = floorCents(Math.min(
    TREASURY_RETIREMENT_HARD_CAP_MLD, cashCapMld, principalCapMld,
  ));
  if (!(amountMld >= TREASURY_RETIREMENT_MIN_MLD)) return null;
  // `floorCents` restituisce sempre un centesimo esatto: qui non si arrotonda.
  const amountCents = Math.round(amountMld * CENT_SCALE);
  const allocation = allocate(portfolio.debts, amountCents);
  // Invariante: il preventivo non supera mai il capitale eleggibile. Se
  // l'allocazione non si chiude, non esiste misura (niente numeri inventati).
  if (allocation.remainingCents !== 0) return null;
  const outcome = buildRetirement(stock, portfolio, amountCents, allocation);
  return {
    // L'importo riportato è quello derivato in centesimi interi, non il double
    // di partenza: preventivo e ricevuta non possono divergere di un ulp.
    amountMld: amountCents / CENT_SCALE,
    hardCapMld: TREASURY_RETIREMENT_HARD_CAP_MLD,
    cashCapMld,
    principalCapMld,
    eligiblePrincipalMld: portfolio.retirablePrincipalMld,
    cashBeforeMld: outcome.cashBeforeMld,
    cashAfterMld: outcome.cashAfterMld,
    grossDebtBeforeMld: outcome.grossDebtBeforeMld,
    grossDebtAfterMld: outcome.grossDebtAfterMld,
    netDebtBeforeMld: outcome.netDebtBeforeMld,
    netDebtAfterMld: outcome.netDebtAfterMld,
    annualInterestBeforeMld: outcome.annualInterestBeforeMld,
    annualInterestAfterMld: outcome.annualInterestAfterMld,
    annualSavingMld: outcome.annualSavingMld,
    retired: outcome.retired,
  };
}

/**
 * Applica un importo **già firmato**. All-or-nothing: l'importo deve essere
 * positivo, al centesimo, entro il tetto dell'atto (1,00 mld) e coperto dalla
 * cassa e dal capitale **realmente presenti** al settlement. Non esiste un
 * percorso che ridimensiona l'importo, accende un titolo o manda la cassa in
 * scoperto: in quei casi si restituisce solo un codice di rifiuto.
 *
 * Ordine dei controlli (deterministico, così il codice è stabile):
 * `stock_invalid`/`debts_invalid` → `amount_invalid` (non numero, ≤ 0 o sotto
 * 0,01) → `amount_not_cents` (numero che non è **esattamente** un centesimo) →
 * `amount_above_cap` → `cash_insufficient` → `principal_insufficient`. Le quote
 * del preventivo (5% di cassa, 1% dei titoli) **non** sono un vincolo di
 * esecuzione: al settlement contano la cassa e il capitale veri, e l'importo
 * firmato non viene mai ridotto d'ufficio.
 *
 * Nessuna coercizione: l'importo deve essere già un `number` (una stringa
 * `'1'`, un `true` o un `Number` boxed sono `amount_invalid`). Nessun
 * micro-scoperto: cassa e capitale si confrontano con l'importo esatto in
 * centesimi, senza epsilon — `0,999999` di cassa non finanzia `1,00`.
 */
export function applyTreasuryDebtRetirement(
  stock: ResourceStock, amountMld: number,
): TreasuryDebtRetirementResult {
  const validation = validatePortfolio(stock);
  if (!validation.ok) return { ok: false, error: validation.error };
  if (typeof amountMld !== 'number' || !Number.isFinite(amountMld)) {
    return { ok: false, error: 'amount_invalid' };
  }
  if (amountMld <= 0 || amountMld < TREASURY_RETIREMENT_MIN_MLD) {
    return { ok: false, error: 'amount_invalid' };
  }
  // Importo derivato: centesimi interi esatti, non il double di partenza.
  const amountCents = toExactCents(amountMld);
  if (amountCents === null) return { ok: false, error: 'amount_not_cents' };
  const amount = amountCents / CENT_SCALE;
  if (amountCents > Math.round(TREASURY_RETIREMENT_HARD_CAP_MLD * CENT_SCALE)) {
    return { ok: false, error: 'amount_above_cap' };
  }
  const portfolio = validation.portfolio;
  // Copertura **reale** al momento del settlement, alla precisione del motore:
  // cassa al valore esatto (nessun epsilon, altrimenti si crea scoperto) e
  // capitale in centesimi interi realmente rimborsabili.
  if (amount > portfolio.money) {
    return { ok: false, error: 'cash_insufficient' };
  }
  if (amountCents > portfolio.retirablePrincipalCents) {
    return { ok: false, error: 'principal_insufficient' };
  }
  const allocation = allocate(portfolio.debts, amountCents);
  if (allocation.remainingCents !== 0) return { ok: false, error: 'principal_insufficient' };
  const outcome = buildRetirement(stock, portfolio, amountCents, allocation);
  return { ok: true, ...outcome };
}
