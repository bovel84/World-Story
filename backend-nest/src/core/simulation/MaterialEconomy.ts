/**
 * World Story — Material Economy (legacy path)
 * ============================================
 *
 * Il livello `WorldStateEngine` calcola i *conti* nazionali (entrate, spese,
 * saldo) ma non conserva nulla: sono grandezze ricalcolate a ogni tick. Questa
 * estensione aggiunge il **magazzino materiale** che manca alla simulazione:
 *
 *   denaro (tesoreria), cibo, vestiario, armamenti, carburante
 *   + punti ricerca e tecnologie sbloccate.
 *
 * Le scorte sono persistenti (una riga per partita/polity), avanzano con gli
 * stessi giorni del tick mondiale e sono **deterministiche**: nessun LLM può
 * crearle o contraddirle. Da qui derivano i vincoli realistici del gioco:
 * un esercito consuma cibo e vestiario, gli armamenti equipaggiano le riserve,
 * il carburante muove i reparti motorizzati e la ricerca sblocca le tecnologie.
 */

import type { NationalAccount } from './WorldStateEngine';
import type { NaturalEndowment, NaturalResourceKind } from './MilitaryIndustry';
import {
  naturalResourceRevenueMonthly, ordinaryBudgetInputs, ordinaryFiscalBudget, type OrdinaryBudget,
} from './FiscalBudget';
import {
  annualInterestMld, debtPrincipal, inheritedCarryRatePct, issueDebtTranche, maturedDebts,
  marketRatePct, normalizeInheritedDebtDates, normalizeInheritedDebtRates, rolloverTranche,
  type SovereignDebt,
} from './SovereignDebt';

export type ResourceKind = 'money' | 'food' | 'clothing' | 'weapons' | 'fuel' | 'research';

/** Tasso annuo dello scoperto di cassa (debito forzoso, più caro del mercato). */
export const OVERDRAFT_ANNUAL_RATE_PCT = 8;
/** Tasso d'interesse mensile dello scoperto di cassa (retrocompatibile). */
export const DEBT_MONTHLY_INTEREST = OVERDRAFT_ANNUAL_RATE_PCT / 1200;
/** Limite di debito rispetto al PIL nominale (60%) e minimo operativo (mld). */
export const DEBT_TO_GDP_LIMIT = 0.6;
export const MIN_CREDIT_LIMIT = 1;

export interface ResourceStock {
  /** Cassa/riserve in miliardi USD (può diventare negativa: scoperto di conto). */
  money: number;
  /** Portafoglio del debito pubblico: titoli con tasso e scadenza. */
  debts: SovereignDebt[];
  /** Scorte alimentari (indice in migliaia di razioni-giorno equivalenti). */
  food: number;
  /** Scorte di vestiario/equipaggiamento personale. */
  clothing: number;
  /** Armamenti ed equipaggiamento bellico disponibile. */
  weapons: number;
  /** Carburante (indice in migliaia di barili equivalenti). */
  fuel: number;
  /** Punti ricerca accumulati, non ancora spesi. */
  research: number;
  /** Tecnologie sbloccate (id del catalogo). */
  technologies: string[];
}

/**
 * Le cinque scorte **materiali** storicizzate e confrontabili: cibo, vestiario,
 * armamenti, carburante, ricerca. Il denaro ha una contabilità propria
 * (tesoreria e debito) e non è una scorta materiale.
 *
 * Unica lista per lo scrittore del punto storico, il lettore del confronto e la
 * proiezione nei `facts`: aggiungere una scorta qui la rende visibile a tutti e
 * tre, senza tre elenchi da tenere allineati a mano.
 */
export const MATERIAL_STOCK_KEYS = ['food', 'clothing', 'weapons', 'fuel', 'research'] as const;
export type MaterialStockKey = typeof MATERIAL_STOCK_KEYS[number];

export interface Technology {
  id: string;
  name: string;
  cost: number;
  requires?: string[];
  effects: string;
}

/** Catalogo tecnologie: il progresso è materiale, non narrativo. */
export const TECHNOLOGIES: Technology[] = [
  { id: 'agricoltura_meccanizzata', name: 'Agricoltura meccanizzata', cost: 120,
    effects: 'produzione alimentare +35%' },
  { id: 'industria_tessile', name: 'Industria tessile', cost: 100,
    effects: 'produzione vestiario +30%' },
  { id: 'industria_bellica', name: 'Industria bellica', cost: 180, requires: ['industria_tessile'],
    effects: 'produzione armamenti +40%, equipaggiamento più rapido' },
  { id: 'motorizzazione', name: 'Motorizzazione', cost: 220, requires: ['industria_bellica'],
    effects: 'movimento meccanizzato: costo carburante −30%, marcia più rapida' },
  { id: 'logistica_avanzata', name: 'Logistica avanzata', cost: 280, requires: ['motorizzazione'],
    effects: 'consumi di movimento −25% su tutti i reparti' },
  // Filiera militare-industriale: sblocca la costruzione di armamenti dedicati.
  { id: 'elettronica', name: 'Elettronica', cost: 140, requires: ['industria_bellica'],
    effects: 'sensori, comunicazioni e guida di precisione' },
  { id: 'meccanica_avanzata', name: 'Meccanica avanzata', cost: 150, requires: ['industria_bellica'],
    effects: 'veicoli corazzati e artiglieria semovente' },
  { id: 'cantieristica', name: 'Cantieristica', cost: 160, requires: ['industria_bellica'],
    effects: 'costruzione di unità navali leggere' },
  { id: 'aeronautica', name: 'Aeronautica', cost: 170, requires: ['industria_bellica'],
    effects: 'aerei da combattimento e trasporto' },
  { id: 'corazzati', name: 'Corazzati', cost: 190, requires: ['meccanica_avanzata'],
    effects: 'carri armati di terza generazione' },
  { id: 'missilistica', name: 'Missilistica', cost: 200, requires: ['elettronica', 'industria_bellica'],
    effects: 'missili balistici, antinave e difesa aerea' },
  { id: 'cantieristica_avanzata', name: 'Cantieristica avanzata', cost: 230, requires: ['cantieristica', 'elettronica'],
    effects: 'fregate, cacciatorpediniere e sottomarini' },
  { id: 'aeronautica_avanzata', name: 'Aeronautica avanzata', cost: 240, requires: ['aeronautica', 'elettronica'],
    effects: 'caccia di quarta generazione e ISR' },
  { id: 'elettronica_avanzata', name: 'Elettronica avanzata', cost: 250, requires: ['elettronica'],
    effects: 'guerra elettronica, droni da combattimento e precisione' },
  { id: 'corazzati_avanzati', name: 'Corazzati avanzati', cost: 260, requires: ['corazzati', 'elettronica'],
    effects: 'carri di quarta generazione e reti dati' },
  { id: 'missilistica_avanzata', name: 'Missilistica avanzata', cost: 280, requires: ['missilistica', 'elettronica_avanzata'],
    effects: 'missili a medio raggio, da crociera e ipersonici' },
  { id: 'intelligenza_artificiale', name: 'Intelligenza artificiale', cost: 320, requires: ['elettronica_avanzata'],
    effects: 'autonomia e sciami di droni' },
];

export function technologyById(id: string): Technology | undefined {
  return TECHNOLOGIES.find(tech => tech.id === id);
}

/**
 * Anno minimo di disponibilità di ogni tecnologia del catalogo: stima prudente
 * e conservativa, allineata alle admission year dell'equipaggiamento. Una
 * nazione non può nascere con tecnologia successiva alla propria `startDate`.
 */
export const TECHNOLOGY_ADMISSION_YEAR: Record<string, number> = {
  industria_tessile: 1850,
  industria_bellica: 1880,
  cantieristica: 1880,
  agricoltura_meccanizzata: 1900,
  aeronautica: 1910,
  motorizzazione: 1920,
  meccanica_avanzata: 1930,
  logistica_avanzata: 1940,
  elettronica: 1950,
  missilistica: 1960,
  cantieristica_avanzata: 1960,
  aeronautica_avanzata: 1970,
  elettronica_avanzata: 1970,
  corazzati: 1975,
  missilistica_avanzata: 1980,
  corazzati_avanzati: 2015,
  intelligenza_artificiale: 2020,
};

function technologyYearOf(startDate?: string | null): number | null {
  if (typeof startDate !== 'string') return null;
  const year = Number(startDate.slice(0, 4));
  return Number.isFinite(year) && year > 0 ? year : null;
}

/** Tecnologie del catalogo disponibili a una data (tutte se la data non è valida). */
export function availableTechnologiesAt(startDate?: string | null): Technology[] {
  const year = technologyYearOf(startDate);
  if (year === null) return [...TECHNOLOGIES];
  return TECHNOLOGIES.filter(tech => (TECHNOLOGY_ADMISSION_YEAR[tech.id] ?? 0) <= year);
}

/** Vero solo se l'ID esiste ed è disponibile alla data (date invalida = nessun vincolo). */
export function technologyAvailableAt(id: string, startDate?: string | null): boolean {
  if (!technologyById(id)) return false;
  const admission = TECHNOLOGY_ADMISSION_YEAR[id] ?? 0;
  const year = technologyYearOf(startDate);
  return year === null || admission <= year;
}

/** Chiude un insieme di tecnologie sui prerequisiti: una tecnologia implica i suoi requisiti. */
export function closeTechnologySet(ids: string[]): string[] {
  const set = new Set(ids.filter(id => !!technologyById(id)));
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of [...set]) {
      for (const requirement of technologyById(id)?.requires || []) {
        if (!set.has(requirement)) { set.add(requirement); changed = true; }
      }
    }
  }
  return [...set];
}

/**
 * Debito pubblico totale = portafoglio titoli + scoperto di cassa. La tesoreria
 * può essere negativa: la parte negativa è debito forzoso, non un errore.
 */
export function debtOf(stock: ResourceStock): number {
  const overdraft = Math.max(0, -(Number(stock.money) || 0));
  return Math.round((debtPrincipal(stock.debts) + overdraft) * 1000) / 1000;
}

/** Scoperto di cassa puro (cassa negativa), distinto dai titoli emessi. */
export function overdraftOf(stock: ResourceStock): number {
  return Math.max(0, -(Number(stock.money) || 0));
}

/**
 * Debito **netto** della cassa positiva: il lordo (titoli + scoperto) meno la
 * liquidità disponibile. Con cassa negativa il netto coincide col lordo, perché
 * lo scoperto è già dentro il lordo: non si conta due volte.
 *
 * È una metrica di lettura, non una seconda contabilità: il salvataggio e il
 * lordo restano quelli di `debtOf`.
 */
export function netDebtOf(stock: ResourceStock): number {
  const gross = debtOf(stock);
  const cash = Math.max(0, Number(stock.money) || 0);
  return Math.round((gross - cash) * 1000) / 1000;
}

/** Interessi passivi annui sull'intero debito (titoli + scoperto di cassa). */
export function annualDebtServiceMld(stock: ResourceStock): number {
  const bonds = annualInterestMld(stock.debts);
  const overdraft = overdraftOf(stock) * OVERDRAFT_ANNUAL_RATE_PCT / 100;
  return Math.round((bonds + overdraft) * 1000) / 1000;
}

/**
 * Quota di PIL di margine garantita oltre il debito di partenza.
 *
 * Deve restare **sopra** la soglia di crisi di `NationCrisis` (`baseline + 20`
 * punti di PIL): con 0,15 il debito massimo legalmente raggiungibile restava
 * sempre 5 punti sotto la soglia che doveva punirlo, e il canale «debito
 * nuovo» della crisi di insolvenza era irraggiungibile per costruzione. A 0,35
 * una nazione che esaurisce il credito entra davvero in zona critica.
 */
export const DEBT_HEADROOM_RATIO = 0.35;

/**
 * Tetto di credito: il massimo fra il 60% del PIL, il debito ereditato più un
 * margine del 15% del PIL, e nove mesi di entrate. Così una nazione che parte
 * con un debito alto (es. Italia, Giappone) non nasce già senza spazio di
 * manovra, ma non può nemmeno indebitarsi senza limite.
 */
export function creditLimit(account?: NationalAccount): number {
  const gdp = Math.max(0, Number(account?.nominalGdpUsdBillions || 0));
  const annualRevenue = Math.abs(Number(account?.monthlyRevenue || 0)) * 12;
  const inheritedDebtRatio = Math.max(0, Number(account?.debtBurdenPct || 0)) / 100;
  const ceilingRatio = Math.max(DEBT_TO_GDP_LIMIT, inheritedDebtRatio + DEBT_HEADROOM_RATIO);
  const limit = Math.max(MIN_CREDIT_LIMIT, gdp * ceilingRatio, annualRevenue * 0.9);
  return Math.round(limit * 100) / 100;
}

/** Spazio di credito residuo prima di toccare il tetto del debito. */
export function creditHeadroom(stock: ResourceStock, account?: NationalAccount): number {
  return Math.max(0, creditLimit(account) - debtOf(stock));
}

export interface Financing {
  ok: boolean;
  /** Quota pagata con la cassa disponibile. */
  cashUsed: number;
  /** Quota coperta andando a debito. */
  debtUsed: number;
  error?: 'credit_exhausted';
}

/**
 * Verifica se una spesa è coperta da cassa + credito residuo. Non muta nulla:
 * il chiamante applica la spesa e la tesoreria può diventare negativa (debito).
 */
export function financePurchase(stock: ResourceStock, account: NationalAccount | undefined, cost: number): Financing {
  const spend = Math.max(0, Number(cost) || 0);
  const cashUsed = Math.min(Math.max(0, stock.money), spend);
  const debtUsed = Math.max(0, spend - cashUsed);
  if (debtUsed > creditHeadroom(stock, account) + 1e-9) {
    return { ok: false, cashUsed: 0, debtUsed: 0, error: 'credit_exhausted' };
  }
  return { ok: true, cashUsed: Math.round(cashUsed * 1000) / 1000, debtUsed: Math.round(debtUsed * 1000) / 1000 };
}

/** Somma algebrica di due stock, con clamp dei materiali a zero. */
export function applyFlow(stock: ResourceStock, flow: Partial<Record<ResourceKind, number>>): ResourceStock {
  return {
    money: stock.money + (flow.money || 0),
    // Il portafoglio del debito non è un flusso: cambia solo con emissioni,
    // rollover e rimborsi.
    debts: Array.isArray(stock.debts) ? stock.debts : [],
    food: Math.max(0, stock.food + (flow.food || 0)),
    clothing: Math.max(0, stock.clothing + (flow.clothing || 0)),
    weapons: Math.max(0, stock.weapons + (flow.weapons || 0)),
    fuel: Math.max(0, stock.fuel + (flow.fuel || 0)),
    research: Math.max(0, stock.research + (flow.research || 0)),
    technologies: [...stock.technologies],
  };
}

/**
 * Il debito ereditato dal registro 2024 è valido solo nei mondi moderni. In un
 * mondo storico le tranche seminate da `seedInheritedDebt` (id
 * `debt-inherited-*`) sono dati anacronistici e vanno eliminate anche dai
 * salvataggi creati prima di questa correzione. Il debito emesso dal giocatore
 * (id diversi) resta intatto.
 */
export function dropRegistryInheritedDebt(stock: ResourceStock): ResourceStock {
  const debts = Array.isArray(stock.debts) ? stock.debts : [];
  const kept = debts.filter(debt => !String(debt.id || '').startsWith('debt-inherited-'));
  return kept.length === debts.length ? stock : { ...stock, debts: kept };
}

/**
 * Bonifica il **tasso** dello stock di debito ereditato nei salvataggi scritti
 * prima della correzione. La semina vecchia caricava il premio di rischio pieno
 * su tutto il capitale, mandando in crisi di insolvenza i paesi più indebitati
 * al primo turno; qui le tranche `debt-inherited-*` vengono riportate al tasso
 * effettivo di carry, esattamente come le emette oggi `seedStock`.
 *
 * Idempotente: applicata a un portafoglio già corretto non cambia nulla, quindi
 * si può invocare a ogni lettura senza effetti collaterali. Il debito emesso dal
 * giocatore non viene toccato.
 */
export function normalizeInheritedDebtStock(
  stock: ResourceStock,
  debtRatioPct: number,
  worldStartDate?: string,
): ResourceStock {
  const rates = normalizeInheritedDebtRates(stock.debts, debtRatioPct);
  const dates = worldStartDate
    ? normalizeInheritedDebtDates(rates.debts, worldStartDate)
    : { debts: rates.debts, changed: false };
  return (rates.changed || dates.changed) ? { ...stock, debts: dates.debts } : stock;
}

/**
 * Vero se il portafoglio contiene ancora tranche da bonificare: tasso di semina
 * vecchio **oppure** date fuori dalla scala del mondo.
 */
export function hasUnnormalizedInheritedDebt(
  stock: ResourceStock,
  debtRatioPct: number,
  worldStartDate?: string,
): boolean {
  if (normalizeInheritedDebtRates(stock.debts, debtRatioPct).changed) return true;
  return worldStartDate
    ? normalizeInheritedDebtDates(stock.debts, worldStartDate).changed
    : false;
}

/**
 * Riporta le scorte materiali entro la capacità di stoccaggio: il surplus oltre
 * il tetto si perde (deperimento/insufficienza di silos). Serve a rendere reale
 * il magazzino di una nazione fragile e a correggere i salvataggi più vecchi,
 * dove le scorte erano un multiplo fisso del consumo e non avevano limite.
 */
export function capStock(
  stock: ResourceStock, account?: NationalAccount, needs?: MaterialNeeds,
): { stock: ResourceStock; spoiled: Partial<Record<ResourceKind, number>> } {
  const capacity = storageCapacity(account, needs);
  const spoiled: Partial<Record<ResourceKind, number>> = {};
  const next: ResourceStock = { ...stock, technologies: [...stock.technologies] };
  for (const kind of ['food', 'clothing', 'weapons', 'fuel'] as const) {
    const cap = capacity[kind];
    if (next[kind] > cap + 1e-9) {
      spoiled[kind] = Math.round((next[kind] - cap) * 1000) / 1000;
      next[kind] = Math.round(cap * 1000) / 1000;
    }
  }
  return { stock: next, spoiled };
}

const EMPTY_STOCK: ResourceStock = {
  money: 0, debts: [], food: 0, clothing: 0, weapons: 0, fuel: 0, research: 0, technologies: [],
};

/**
 * Legge un portafoglio di titoli da dati persistiti. Retrocompatibile: una
 * vecchia riga con il solo campo scalare `debt` diventa un titolo senza
 * scadenza, così nessun salvataggio diventa invalido.
 */
function normalizeDebts(raw: unknown, legacyDebt: number): SovereignDebt[] {
  const list = Array.isArray(raw) ? raw : [];
  const debts: SovereignDebt[] = [];
  for (const item of list) {
    const value = (item || {}) as Partial<SovereignDebt>;
    const principal = Math.max(0, Number(value.principal) || 0);
    if (principal <= 0) continue;
    const termYears = Math.max(1, Math.round(Number(value.termYears) || 10));
    debts.push({
      id: typeof value.id === 'string' && value.id ? value.id : `debt-${debts.length + 1}`,
      label: typeof value.label === 'string' && value.label ? value.label : `Titolo ${termYears} anni`,
      principal: Math.round(principal * 1000) / 1000,
      annualRatePct: Math.max(0, Number(value.annualRatePct) || 0),
      issuedDate: typeof value.issuedDate === 'string' ? value.issuedDate.slice(0, 10) : '',
      maturityDate: typeof value.maturityDate === 'string' ? value.maturityDate.slice(0, 10) : '',
      termYears,
    });
  }
  if (debts.length === 0 && legacyDebt > 0) {
    debts.push({
      id: 'debt-legacy', label: 'Debito ereditato', principal: Math.round(legacyDebt * 1000) / 1000,
      annualRatePct: marketRatePct(0, 10), issuedDate: '', maturityDate: '', termYears: 10,
    });
  }
  return debts;
}

export function normalizeStock(raw: unknown): ResourceStock {
  const value = (raw || {}) as Partial<ResourceStock> & { debt?: unknown };
  const number = (input: unknown, fallback = 0) => Number.isFinite(Number(input)) ? Number(input) : fallback;
  return {
    money: number(value.money),
    debts: normalizeDebts(value.debts, Math.max(0, number(value.debt))),
    food: Math.max(0, number(value.food)),
    clothing: Math.max(0, number(value.clothing)),
    weapons: Math.max(0, number(value.weapons)),
    fuel: Math.max(0, number(value.fuel)),
    research: Math.max(0, number(value.research)),
    technologies: Array.isArray(value.technologies)
      ? [...new Set(value.technologies.filter((id): id is string => typeof id === 'string' && !!technologyById(id)))]
      : [],
  };
}

/**
 * Classe di sviluppo dell'economia. Il PIL pro capite è il dato reale che
 * distingue una nazione ricca (grandi riserve strategiche, filiere complete)
 * da una fragile (scorte sottili, dipendenza dagli aiuti e dalle importazioni).
 */
export type DevelopmentClass = 'low' | 'lower' | 'upper' | 'high';

export function developmentClass(account?: NationalAccount): DevelopmentClass {
  const perCapita = Math.max(0, Number(account?.gdpPerCapitaUsd) || 0);
  if (perCapita >= 28000) return 'high';
  if (perCapita >= 8000) return 'upper';
  if (perCapita >= 2500) return 'lower';
  return 'low';
}

/** Fabbisogno mensile di ciascun materiale: quanto la nazione consuma davvero. */
export interface MaterialNeeds { food: number; clothing: number; weapons: number; fuel: number }

/**
 * Fabbisogno **civile**: popolazione e impianti. È la parte che non dipende
 * dagli oggetti militari e che resta identica in ogni percorso.
 */
export function civilMaterialNeeds(account?: NationalAccount): MaterialNeeds {
  const popM = Math.max(0, Number(account?.population) || 0) / 1_000_000;
  const factories = Math.max(0, Number(account?.factories) || 0);
  return { food: popM * 0.02, clothing: popM * 0.008, weapons: 0, fuel: factories * 0.05 };
}

/**
 * Fabbisogno **militare** derivato dai reparti dell'account: è il percorso
 * legacy, usato solo quando gli oggetti persistenti non ci sono. Con le armate
 * reali il fabbisogno arriva dai loro `monthlyNeeds` (una sola contabilità).
 */
export function legacyMilitaryNeeds(account?: NationalAccount): MaterialNeeds {
  const troops = Math.max(0, Number(account?.forces) || 0) + Math.max(0, Number(account?.mobilized) || 0);
  return { food: troops * 0.06, clothing: troops * 0.01, weapons: Math.max(0.2, troops * 0.004), fuel: troops * 0.03 };
}

/**
 * P0-D — fabbisogno militare **legacy** scalato dal coefficiente dell'ordine del
 * periodo (`legacyWarConsumptionFactor`). Un NPC in attacco paga il costo
 * dell'attacco anche se non ha reparti persistenti: la forza dichiarata dalla
 * mappa resta la stessa, cambia il **costo** del periodo.
 *
 * `factor = 1` (nessuna guerra, o nessun ordine) restituisce il fabbisogno di
 * sempre: il percorso non bellico non cambia di una virgola.
 */
export function scaledLegacyMilitaryNeeds(account: NationalAccount | undefined, factor: number): MaterialNeeds {
  const base = legacyMilitaryNeeds(account);
  const scale = Math.max(0, Number(factor) || 0);
  if (scale === 1) return base;
  return {
    food: base.food * scale,
    // Il **vestiario** resta quello base: `UNIT_ORDER_INFO` descrive l'intensità
    // operativa immediata (cibo, carburante, armamenti), e il percorso a reparti
    // persistenti non ha un equivalente di vestiario per unità. Scalarlo qui
    // darebbe all'NPC un consumo che il player non ha (P1, simmetria).
    clothing: base.clothing,
    weapons: base.weapons * scale,
    fuel: base.fuel * scale,
  };
}

/** Civile + militare legacy: il fabbisogno di sempre (stessa aritmetica). */
export function materialNeeds(account?: NationalAccount): MaterialNeeds {
  const civil = civilMaterialNeeds(account);
  const military = legacyMilitaryNeeds(account);
  return {
    food: civil.food + military.food,
    clothing: civil.clothing + military.clothing,
    weapons: civil.weapons + military.weapons,
    fuel: civil.fuel + military.fuel,
  };
}

/**
 * Contributo degli **oggetti reali** al bilancio materiale del mese.
 *
 * È l'unico modo in cui OP-OBJECTS tocca le scorte: fornisce i numeri, il motore
 * li applica. Nessuno stock viene scritto qui.
 */
/**
 * Contributo degli oggetti al tick materiale: **un contratto, nessun campo
 * ambiguo**. Il tempo lo scala **una volta sola**, in `advanceStock` (`period =
 * days / 30`); il prelievo dai giacimenti è l'unica eccezione già scalata.
 *
 * | campo | unità | chi lo scala |
 * |---|---|---|
 * | `production` / `consumption` | **mensile** | `advanceStock` × `period` |
 * | `militaryNeeds` | **mensile** | `advanceStock` × `period` (via `effectiveMaterialNeeds`) |
 * | `naturalInputs` | **quantità del periodo** | nessuno: prelevata dal silo |
 * | `facilityFactors` | frazione 0…1 del fabbisogno **del periodo** | già scala |
 *
 * Il difetto che questo contratto chiude: un periodo parziale (15, 5, 45 giorni)
 * allocava il fabbisogno **mensile** contro la disponibilità del periodo e poi
 * lo scalava di nuovo nel tempo — o non lo scalava affatto (OP-OBJECTS
 * PARTIAL-PERIOD).
 */
export interface MaterialFlowOverlay {
  /** Produzione **mensile** degli impianti (già allocata sugli input disponibili). */
  production: Partial<Record<ResourceKind, number>>;
  /** Consumo **mensile** degli oggetti dal magazzino (input degli impianti). */
  consumption: Partial<Record<ResourceKind, number>>;
  /**
   * Fabbisogno **militare** degli oggetti, **mensile**: sostituisce quello dei
   * reparti generici. Se assente si usa `legacyMilitaryNeeds`.
   */
  militaryNeeds?: MaterialNeeds;
  /**
   * Fabbisogno militare **strutturale**: la base di pace dei reparti persistenti,
   * **senza** il coefficiente d'ordine. Dimensiona i magazzini (`storageCapacity`
   * e il tetto di stoccaggio): un attacco consuma di più, non costruisce
   * depositi nuovi. Se assente si ricade su `militaryNeeds` (compatibilità).
   */
  structuralMilitaryNeeds?: MaterialNeeds;
  /**
   * Materiali estratti presi dalla filiera (giacimenti, non scorte),
   * **quantità del periodo**: già scalata dal tempo, non va riscalata.
   */
  naturalInputs?: Partial<Record<NaturalResourceKind, number>>;
  /** Quota navale del carburante, per il dettaglio del flusso (esercito/marina). */
  navyFuel?: number;
  /**
   * Fattore materiale per impianto del **passaggio di allocazione** da cui
   * nasce questo overlay: frazione 0…1 del fabbisogno **del periodo** coperta.
   * Gli ordini di produzione lo riusano invece di ricalcolarlo su scorte già
   * decurtate: le schede e il motore devono leggere lo stesso passaggio
   * (OP-OBJECTS TIME-STEP).
   */
  facilityFactors?: Record<string, number>;
}

/** Fabbisogno efficace: civile + militare degli **oggetti** (o legacy). */
export function effectiveMaterialNeeds(
  account?: NationalAccount, overlay?: MaterialFlowOverlay | null,
  /** Fabbisogno militare già deciso dal chiamante (es. forza dichiarata × ordine). */
  militaryNeed?: MaterialNeeds,
): MaterialNeeds {
  const civil = civilMaterialNeeds(account);
  const military = militaryNeed ?? overlay?.militaryNeeds ?? legacyMilitaryNeeds(account);
  return {
    food: civil.food + military.food,
    clothing: civil.clothing + military.clothing,
    weapons: civil.weapons + military.weapons,
    fuel: civil.fuel + military.fuel,
  };
}

/**
 * Mesi di scorta strategica che la nazione tiene per ciascun materiale.
 * Le economie fragili non hanno magazzini profondi: è la differenza fra una
 * dispensa di settimane e una riserva strategica di mesi.
 */
const RESERVE_MONTHS: Record<DevelopmentClass, MaterialNeeds> = {
  high:  { food: 6, clothing: 8, weapons: 16, fuel: 6 },
  upper: { food: 5, clothing: 7, weapons: 14, fuel: 5 },
  lower: { food: 3, clothing: 5, weapons: 11, fuel: 4 },
  low:   { food: 2, clothing: 3, weapons: 8,  fuel: 3 },
};

/**
 * Capacità di stoccaggio del magazzino materiale: mesi di riserva × fabbisogno.
 * È il tetto reale delle scorte: oltre quello il surplus si perde (deperimento)
 * e non può più essere accumulato. Una nazione povera ha magazzini piccoli.
 */
export function storageCapacity(account?: NationalAccount, needs?: MaterialNeeds): MaterialNeeds {
  const effective = needs ?? materialNeeds(account);
  const months = RESERVE_MONTHS[developmentClass(account)];
  const cap = (need: number, reserveMonths: number, floor: number) =>
    Math.round(Math.max(floor, need * reserveMonths) * 1000) / 1000;
  return {
    food: cap(effective.food, months.food, 2),
    clothing: cap(effective.clothing, months.clothing, 1.5),
    weapons: cap(effective.weapons, months.weapons, 4),
    fuel: cap(effective.fuel, months.fuel, 2),
  };
}

/**
 * Tetto iniziale dei punti ricerca che una nazione può avere al bootstrap.
 * Largo ma ancorato alla capacità reale: atenei, PIL e classe di sviluppo.
 * Serve solo a impedire quantità assurde (es. 999999999) senza penalizzare le
 * grandi potenze. NON tocca l'accumulo di ricerca durante la partita.
 */
const RESEARCH_CLASS_FACTOR: Record<DevelopmentClass, number> = { low: 1, lower: 2, upper: 3, high: 5 };

export function initialResearchCap(account?: NationalAccount): number {
  const universities = Math.max(0, Number(account?.universities) || 0);
  const gdp = Math.max(0, Number(account?.nominalGdpUsdBillions) || 0);
  const factor = RESEARCH_CLASS_FACTOR[developmentClass(account)];
  return Math.round(Math.max(200, (universities * 20 + gdp * 0.5) * factor));
}

/** Quota di capacità con cui una nazione nasce: fragile → dispense quasi vuote. */
const INITIAL_FILL: Record<DevelopmentClass, number> = {
  high: 0.7, upper: 0.6, lower: 0.5, low: 0.4,
};

/**
 * Debito ereditato come scaletta di scadenze (3/8/15 anni): così una parte
 * torna a scadere periodicamente e va rifinanziata, invece di un blocco unico.
 *
 * Il tasso è quello **effettivo di carry** (`inheritedCarryRatePct`), non il
 * tasso di mercato di oggi: uno stock costruito in decenni non si rifinanzia
 * tutto al prezzo corrente, e caricargli il premio di rischio pieno faceva
 * partire Italia, Giappone, Singapore, Grecia e Stati Uniti già in crisi di
 * insolvenza al primo giorno di gioco.
 */
export function seedInheritedDebt(inheritedDebt: number, date: string, debtRatioPct: number): SovereignDebt[] {
  if (!(inheritedDebt > 0)) return [];
  const ladder: Array<{ termYears: number; share: number }> = [
    { termYears: 3, share: 0.3 }, { termYears: 8, share: 0.4 }, { termYears: 15, share: 0.3 },
  ];
  const carry = inheritedCarryRatePct(debtRatioPct);
  const debts: SovereignDebt[] = [];
  let index = 0;
  for (const step of ladder) {
    index += 1;
    const principal = Math.round(inheritedDebt * step.share * 1000) / 1000;
    if (principal <= 0) continue;
    const issued = date || '';
    const { debts: withTranche } = issueDebtTranche(debts, {
      amountMld: principal, termYears: step.termYears, date: issued, debtRatioPct,
      id: `debt-inherited-${index}`, label: `Debito ereditato ${step.termYears} anni`,
    });
    const tranche = withTranche[withTranche.length - 1];
    debts.push({ ...tranche, annualRatePct: carry });
  }
  return debts;
}

/**
 * Override iniziale di scorte/materiali/tecnologie proveniente dal Dossier
 * Nazionale del bootstrap. Opzionale e retrocompatibile: se assente, `seedStock`
 * usa la semina deterministica di sempre.
 */
export interface InitialResourceOverrides {
  food?: number;
  clothing?: number;
  weapons?: number;
  fuel?: number;
  research?: number;
  technologies?: string[];
}

/**
 * Scorte iniziali proporzionate all'economia e alle risorse naturali.
 * `asOfDate` (facoltativa) fa nascere il debito ereditato con vere scadenze.
 * `initialResources` (facoltativa) è l'override validato del Dossier Nazionale:
 * valori finiti e non negativi, clampati alla capacità di stoccaggio. Per i
 * materiali militari (armi, carburante) l'override può solo **alzare** la
 * scorta seminata: il seed strutturale è la grandezza che l'allarme confronta
 * con i bisogni dei reparti.
 * `structuralMilitaryNeeds` (facoltativo) è il fabbisogno militare **di pace**
 * dei reparti persistenti della polity: con esso la capacità di stoccaggio — e
 * quindi la quota seminata — nasce dalla **stessa** grandezza che l'allarme dei
 * rifornimenti confronta con le scorte e che il tick sottrae. Senza (partita
 * senza oggetti persistenti) la semina resta quella legacy.
 */
export function seedStock(account: NationalAccount, endowment: NaturalEndowment = {}, asOfDate = '', initialTreasuryUsdBillions?: number, initialResources?: InitialResourceOverrides, structuralMilitaryNeeds?: MaterialNeeds): ResourceStock {
  // Ogni campo è difeso: un conto con un valore mancante o non numerico non
  // deve mai produrre una tesoreria a zero (né un `NaN` che poi diventa zero).
  const n = (value: unknown): number => (Number.isFinite(Number(value)) ? Number(value) : 0);
  const universities = Math.max(0, n(account.universities));
  const oil = n(endowment.oil);
  const gas = n(endowment.gas);
  const coal = n(endowment.coal);
  const iron = n(endowment.iron);
  const fertile = n(endowment.fertile_land);
  const fisheries = n(endowment.fisheries);
  // La cassa di partenza è la riserva valutaria (~2% del PIL); il debito
  // pubblico ereditato resta distinto, come voce a sé: la nazione nasce con
  // entrambi, non con una tesoreria falsata dal debito.
  const gdp = n(account.nominalGdpUsdBillions);
  const money = initialTreasuryUsdBillions !== undefined && Number.isFinite(initialTreasuryUsdBillions) && initialTreasuryUsdBillions >= 0
    ? initialTreasuryUsdBillions : Math.max(MIN_TREASURY, gdp * 0.02);
  const debtRatioPct = Math.max(0, n(account.debtBurdenPct));
  const inheritedDebt = debtRatioPct / 100 * gdp;
  // Le scorte di partenza sono una QUOTA della capacità di stoccaggio, non un
  // multiplo fisso del consumo: una nazione fragile nasce con dispense sottili,
  // una ricca con riserve strategiche. Terra fertile e risorse danno un margine.
  const capacity = storageCapacity(account, structuralMilitaryNeeds
    ? effectiveMaterialNeeds(account, undefined, structuralMilitaryNeeds)
    : undefined);
  const fill = INITIAL_FILL[developmentClass(account)];
  const foodFill = Math.min(1, fill + fertile * 0.03 + fisheries * 0.02);
  const weaponFill = Math.min(1, fill + iron * 0.02 + coal * 0.01);
  const fuelFill = Math.min(1, fill + oil * 0.03 + gas * 0.02);
  const part = (value: number) => Math.round(value * 1000) / 1000;
  const seeded: ResourceStock = {
    money,
    debts: seedInheritedDebt(inheritedDebt, asOfDate, debtRatioPct),
    food: part(capacity.food * foodFill),
    clothing: part(capacity.clothing * fill),
    weapons: part(capacity.weapons * weaponFill),
    fuel: part(capacity.fuel * fuelFill),
    research: universities * 20,
    technologies: [],
  };
  if (initialResources && typeof initialResources === 'object') {
    // Difesa in profondità: il profilo validato è già entro capacità, ma un
    // salvataggio vecchio o modificato a mano non deve poter sfondare il tetto.
    for (const kind of ['food', 'clothing', 'weapons', 'fuel'] as const) {
      const value = initialResources[kind];
      if (value === undefined || !Number.isFinite(Number(value)) || Number(value) < 0) continue;
      const bounded = part(Math.min(Number(value), capacity[kind]));
      // C2 — L'override del Dossier può solo **alzare** la scorta, mai scavalcare
      // il seed strutturale: il prompt del profilo non dice l'unità («food,
      // clothing, weapons, fuel»), quindi il «4» tondo del modello non è «4 mesi
      // di fabbisogno». Vale per tutti i materiali: un `food: 0` stimato non deve
      // fabbricare una carestia in un paese che produce quanto consuma (il
      // predicato cibo allarma comunque sotto 0,5 mesi di copertura). Prima
      // l'override sostituiva la semina e due paesi nascevano con lo stesso
      // allarme.
      seeded[kind] = Math.max(seeded[kind], bounded);
    }
    if (initialResources.research !== undefined && Number.isFinite(Number(initialResources.research)) && Number(initialResources.research) >= 0) {
      seeded.research = part(Number(initialResources.research));
    }
    if (Array.isArray(initialResources.technologies)) {
      seeded.technologies = closeTechnologySet(initialResources.technologies.filter((id): id is string => typeof id === 'string' && !!technologyById(id)));
    }
  }
  return seeded;
}

/** Riserva valutaria minima con cui qualunque nazione inizia a giocare. */
export const MIN_TREASURY = 0.3;

export interface MaterialFlow extends Partial<Record<ResourceKind, number>> {
  /** Motivo leggibile delle eventuali carenze (vuoto se tutto coperto). */
  shortages: string[];
}

/**
 * Quota del **fabbisogno del periodo** realmente coperta, per materiale (0…1).
 *
 * È la risposta a «il periodo appena vissuto ha rifornito ciò che doveva?», e
 * NON si deduce dallo stock residuo: dopo aver pagato il fabbisogno lo stock è
 * zero anche quando il fabbisogno è stato coperto al 100%. Un magazzino pieno a
 * inizio periodo e vuoto a fine periodo significa **rifornimento completo**, non
 * carenza.
 *
 * `1` = fabbisogno interamente coperto (o nulla da coprire: mai `NaN`),
 * `0` = nessun materiale disponibile per il fabbisogno.
 *
 * Il tipo è **generale** (tutti i materiali del tick), non militare: lo stesso
 * numero serve al fronte, alla diagnosi e a qualunque lettore del periodo.
 */
export interface MaterialFulfillment { food: number; clothing: number; weapons: number; fuel: number }

/**
 * Copertura del fabbisogno del periodo, materiale per materiale.
 *
 * `disponibile = scorte iniziali + (produzione − prelievi)`: è la **stessa**
 * aritmetica di `advanceStock` riordinata, perché `flow` contiene già
 * `− fabbisogno` e quindi `scorte + flow + fabbisogno` è esattamente il
 * materiale che il motore ha considerato disponibile per quel fabbisogno —
 * produzione dello stesso periodo **inclusa**, prelievi degli impianti e
 * fabbisogno civile **esclusi** (il motore li sottrae prima).
 *
 * `required` è il fabbisogno su cui si misura la copertura: il fabbisogno
 * **militare** nel percorso normale (è quello che il fronte consuma), il
 * fabbisogno imposto dal chiamante quando è una scomposizione per impianto.
 */
export function materialFulfillment(input: {
  stock: ResourceStock;
  flow: MaterialFlow;
  period: number;
  required: MaterialNeeds;
}): MaterialFulfillment {
  const cover = (id: keyof MaterialNeeds): number => {
    const required = Math.max(0, Number(input.required[id]) || 0) * input.period;
    if (required <= 0) return 1; // nulla da coprire: nessun NaN
    const before = Math.max(0, Number(input.stock[id]) || 0);
    const net = Number(input.flow[id] || 0);
    const available = Math.max(0, before + net + required);
    return Math.round(Math.min(required, available) / required * 10000) / 10000;
  };
  return { food: cover('food'), clothing: cover('clothing'), weapons: cover('weapons'), fuel: cover('fuel') };
}

export interface MaterialTick {
  stock: ResourceStock;
  flow: MaterialFlow;
  /**
   * Quota del fabbisogno **del periodo** coperta (0…1): il fatto del periodo,
   * non lo stock residuo. Il fronte legge questo numero invece di dedurre la
   * copertura dalle scorte già decurtate.
   */
  fulfillment: MaterialFulfillment;
  /** Tecnologie sbloccate in questo tick spendendo i punti ricerca. */
  unlocked: Technology[];
  /** Titoli giunti a scadenza e rifinanziati in questo tick. */
  rolledDebts: SovereignDebt[];
  /** Interessi passivi maturati nel periodo (mld). */
  interestPaid: number;
  /**
   * Bilancio ordinario del periodo: voci primarie, ricavi extra e interessi
   * espliciti. È la stessa espressione che le letture proiettano sul conto.
   */
  budget: OrdinaryBudget;
  /** Materiale perso perché il magazzino era oltre la capacità. */
  spoiled: Partial<Record<ResourceKind, number>>;
}

const has = (stock: ResourceStock, id: string) => stock.technologies.includes(id);

/**
 * Produzione alimentare **mensile** della nazione (indice del motore): terra
 * fertile, pesca e lavoro rurale, più i bonus del territorio e della
 * meccanizzazione agricola.
 *
 * È **l'unica** formula: `advanceStock` la applica al flusso del cibo e le
 * letture dei segnali la riusano. Un allarme che misurasse il raccolto in un
 * altro modo direbbe cose diverse dal tick.
 */
export function foodProduction(
  account: NationalAccount | undefined,
  endowment: NaturalEndowment = {},
  stock?: Pick<ResourceStock, 'technologies'> | null,
): number {
  const popM = Math.max(0, Number(account?.population) || 0) / 1_000_000;
  const fertile = Math.max(0, Number(endowment.fertile_land) || 0);
  const fisheries = Math.max(0, Number(endowment.fisheries) || 0);
  const foodBonus = (stock?.technologies?.includes('agricoltura_meccanizzata') ? 1.35 : 1)
    * (1 + fertile * 0.06 + fisheries * 0.03);
  return (fertile * 0.55 + fisheries * 0.25 + popM * 0.004 * (1 + fertile * 0.08)) * foodBonus;
}

/**
 * Saldo alimentare **mensile** (produzione − fabbisogno efficace): lo stesso
 * numero che `advanceStock` porta nel flusso del cibo per un mese intero.
 * `null` quando il fabbisogno non è misurabile: una lettura senza dati non
 * inventa un pareggio.
 */
export function foodMonthlyBalance(
  account: NationalAccount | undefined,
  endowment: NaturalEndowment = {},
  stock?: Pick<ResourceStock, 'technologies'> | null,
  overlay?: MaterialFlowOverlay | null,
): number | null {
  if (!account) return null;
  const needs = effectiveMaterialNeeds(account, overlay);
  if (!(needs.food > 0)) return null;
  return foodProduction(account, endowment, stock) - needs.food;
}

/**
 * Avanza le scorte di un periodo. Le produzioni crescono con fabbriche, porti,
 * università e popolazione; i consumi con la popolazione e le forze armate.
 * Le riserve richiamate (`mobilized`) consumano equipaggiamento per diventare
 * operative. Il denaro segue il saldo mensile dei conti nazionali.
 *
 * Se `asOfDate` è nota, i titoli giunti a scadenza vengono **rifinanziati** al
 * tasso di mercato corrente: è il rollover, il momento in cui il debito torna.
 */
export function advanceStock(
  stock: ResourceStock, account: NationalAccount, days: number, endowment: NaturalEndowment = {},
  asOfDate?: string, overlay?: MaterialFlowOverlay | null,
  /**
   * Fabbisogno imposto dal chiamante: serve alle **scomposizioni per impianto**,
   * dove l'obiettivo è la produzione lorda di un singolo oggetto e non il
   * fabbisogno dell'intero paese.
   */
  needsOverride?: MaterialNeeds,
  /**
   * P0-D — coefficiente dell'ordine del periodo per la forza **dichiarata**
   * (legacy, senza reparti persistenti): `1,8` attacco, `1,2` difesa, `1`
   * nessuna guerra. Scala **solo** il fabbisogno militare: il civile, gli
   * impianti e i giacimenti restano identici. Default `1` ⇒ nessun cambiamento.
   *
   * Il **player** non lo usa: i suoi reparti pagano già il coefficiente per
   * unità (`OperationalStateStore.militaryNeeds`), sommarli sarebbe un doppio
   * conteggio.
   */
  legacyMilitaryFactor = 1,
  /**
   * P4 — fabbisogno militare **già deciso** per una polity che ha reparti
   * persistenti ma nessun overlay (gli NPC): `period` è il fabbisogno del
   * periodo (base × coefficiente d'ordine), `structural` è la base di pace.
   * Ha priorità su overlay e percorso legacy: **una sola** authority per polity,
   * mai `persistent + legacy` nello stesso periodo.
   */
  militaryOverride?: { period: MaterialNeeds; structural: MaterialNeeds },
): MaterialTick {
  const period = Math.max(0, days) / 30; // mesi
  const popM = Math.max(0, account.population) / 1_000_000;
  const factories = Math.max(0, account.factories);
  const ports = Math.max(0, account.ports);
  const universities = Math.max(0, account.universities);

  const oil = endowment.oil || 0;
  const gas = endowment.gas || 0;
  const iron = endowment.iron || 0;
  const coal = endowment.coal || 0;
  const gold = endowment.gold || 0;
  const diamonds = endowment.diamonds || 0;
  const copper = endowment.copper || 0;

  const clothingBonus = has(stock, 'industria_tessile') ? 1.3 : 1;
  const weaponsBonus = has(stock, 'industria_bellica') ? 1.4 : 1;
  // Due fabbisogni, due usi (P0-D2):
  //
  // | grandezza | da dove | a cosa serve |
  // |---|---|---|
  // | **strutturale** | base di pace dei reparti (o forza dichiarata) | tetto del magazzino (`storageCapacity`, `capStock`) |
  // | **del periodo** | base × coefficiente dell'ordine | consumo, copertura, carenze |
  //
  // La guerra non costruisce magazzini: `ATTACK` alza il consumo, non la
  // capacità. Il player porta la sua base di pace in
  // `overlay.structuralMilitaryNeeds`; l'NPC usa la forza dichiarata **non**
  // scalata. Se un chiamante non fornisce il fabbisogno strutturale si ricade
  // su quello del periodo (comportamento di sempre).
  const structuralMilitary = needsOverride
    ?? militaryOverride?.structural
    ?? overlay?.structuralMilitaryNeeds ?? overlay?.militaryNeeds
    ?? legacyMilitaryNeeds(account);
  const structuralNeeds = needsOverride
    ?? effectiveMaterialNeeds(account, overlay, structuralMilitary);
  // Fabbisogno del **periodo**: la forza dichiarata paga il coefficiente
  // dell'ordine; con reparti persistenti arriva già scalato dall'overlay.
  const military = needsOverride
    ?? militaryOverride?.period
    ?? overlay?.militaryNeeds
    ?? scaledLegacyMilitaryNeeds(account, legacyMilitaryFactor);
  const needs = needsOverride ?? effectiveMaterialNeeds(account, overlay, military);
  // Il fabbisogno su cui si misura la **copertura del periodo**: quello
  // militare (ciò che il fronte consuma), oppure quello imposto dal chiamante
  // quando è una scomposizione per impianto.
  const fulfillmentNeed = needsOverride ?? militaryOverride?.period ?? overlay?.militaryNeeds ?? military;
  // Agricoltura: contano terra fertile, pesca e lavoro rurale, non le fabbriche.
  // Una nazione povera e arida produce meno di quanto consuma e resta in deficit.
  // Stessa funzione delle letture dei segnali: un solo raccolto.
  const foodYield = foodProduction(account, endowment, stock);
  // Bilancio ordinario canonico: entrate primarie + ricavi naturali, spese
  // primarie + interessi. Il prorata si applica **una volta** qui; il conto
  // proiettato in lettura usa la stessa funzione (`FiscalBudget`). I ricavi
  // naturali sono mensili e non vengono più moltiplicati per il periodo due
  // volte.
  const budget = ordinaryFiscalBudget({
    ...ordinaryBudgetInputs(account),
    extraRevenue: naturalResourceRevenueMonthly(endowment),
    annualDebtService: annualDebtServiceMld(stock),
    days,
  });

  // Produzione degli impianti reali, quando ci sono: **sostituisce** la quota
  // industriale della vecchia formula (fabbriche, porti, atenei × coefficiente),
  // che altrimenti verrebbe contata due volte. Agricoltura, giacimenti e
  // popolazione restano del motore: la Facility sostituisce solo ciò che
  // rappresenta davvero.
  const industry = <K extends ResourceKind>(kind: K, legacy: number): number =>
    overlay ? Number(overlay.production?.[kind] || 0) : legacy;
  const objectDraw = (kind: ResourceKind) => (overlay ? Number(overlay.consumption?.[kind] || 0) : 0);

  const flow: MaterialFlow = {
    money: budget.periodBalance,
    food: (foodYield - needs.food) * period,
    clothing: (industry('clothing', factories * 0.7 * clothingBonus) + popM * 0.004 * clothingBonus
      - objectDraw('clothing') - needs.clothing) * period,
    weapons: (industry('weapons', factories * 0.5 * weaponsBonus + universities * 0.2)
      + iron * 0.12 * weaponsBonus + coal * 0.06 * weaponsBonus
      - objectDraw('weapons') - needs.weapons) * period,
    fuel: (industry('fuel', ports * 1.1 + factories * 0.4) + oil * 0.7 + gas * 0.35
      - objectDraw('fuel') - needs.fuel) * period,
    research: (industry('research', universities * 0.35) + popM * 0.002) * period,
    shortages: [],
  };

  // Il magazzino ha un tetto **strutturale**: oltre la capacità il surplus si
  // perde (deperimento). Il tetto non cresce con l'ordine del periodo, così la
  // guerra non crea capacità e la pace non produce deperimento artificiale.
  const { stock: next, spoiled } = capStock(applyFlow(stock, flow), account, structuralNeeds);
  // Diagnostica: la carenza si registra solo se il fabbisogno non era coperto.
  const check = (kind: ResourceKind, label: string, required: number) => {
    if (required > 0 && flow[kind]! < 0 && stock[kind] + flow[kind]! < 0) {
      flow.shortages.push(`${label}: deficit di ${Math.abs(Math.round((stock[kind] + flow[kind]!) * 10) / 10)}`);
    }
  };
  check('food', 'Cibo', needs.food);
  check('clothing', 'Vestiario', needs.clothing);
  check('weapons', 'Armamenti', needs.weapons);
  check('fuel', 'Carburante', needs.fuel);

  // Copertura **del periodo** (0…1): il fatto che il fronte legge al posto
  // dello stock residuo. Calcolata qui perché è qui che si conoscono scorte
  // iniziali, produzione, prelievi e fabbisogno dello stesso periodo.
  const fulfillment = materialFulfillment({ stock, flow, period, required: fulfillmentNeed });

  const { stock: spent, unlocked } = unlockTechnologies(next);

  // Scadenze: i titoli maturati si rifinanziano al tasso di mercato corrente.
  // Il capitale resta, cambiano tasso e nuova scadenza: è il rollover.
  const rolledDebts: SovereignDebt[] = [];
  let withRollover = spent;
  if (asOfDate) {
    const matured = maturedDebts(spent.debts, asOfDate);
    if (matured.length > 0) {
      const principal = debtPrincipal(spent.debts);
      const ratio = account.nominalGdpUsdBillions > 0 ? principal / account.nominalGdpUsdBillions * 100 : 0;
      const outstanding = spent.debts.filter(debt => !matured.some(due => due.id === debt.id));
      for (const due of matured) rolledDebts.push(rolloverTranche(due, asOfDate, ratio));
      withRollover = { ...spent, debts: [...outstanding, ...rolledDebts] };
    }
  }
  return {
    stock: withRollover, flow, fulfillment, unlocked, rolledDebts,
    interestPaid: Math.round(budget.interest * budget.monthFraction * 1000) / 1000,
    budget, spoiled,
  };
}

/** Sblocca in ordine di costo le tecnologie i cui prerequisiti sono soddisfatti. */
export function unlockTechnologies(stock: ResourceStock): { stock: ResourceStock; unlocked: Technology[] } {
  const technologies = [...stock.technologies];
  let research = stock.research;
  const unlocked: Technology[] = [];
  let progress = true;
  while (progress) {
    progress = false;
    for (const tech of TECHNOLOGIES) {
      if (technologies.includes(tech.id) || research < tech.cost) continue;
      if ((tech.requires || []).some(requirement => !technologies.includes(requirement))) continue;
      research -= tech.cost;
      technologies.push(tech.id);
      unlocked.push(tech);
      progress = true;
    }
  }
  return { stock: { ...stock, research, technologies }, unlocked };
}

export interface MovementCost {
  food: number;
  fuel: number;
  money: number;
  /** true se il reparto è meccanizzato (tecnologia Motorizzazione). */
  motorized: boolean;
}

/** Costo di un singolo spostamento. Senza motorizzazione si marcia a piedi. */
export function movementCost(stock: ResourceStock, distanceFactor = 1): MovementCost {
  const motorized = has(stock, 'motorizzazione');
  const logistics = has(stock, 'logistica_avanzata') ? 0.75 : 1;
  const fuelFactor = motorized ? (has(stock, 'logistica_avanzata') ? 0.525 : 0.7) : 0;
  const factor = Math.max(0.1, distanceFactor) * logistics;
  return {
    food: 0.15 * factor,
    fuel: 0.9 * fuelFactor * factor,
    money: 0.05 * factor,
    motorized,
  };
}

export interface MovementPayment {
  stock: ResourceStock;
  /** true se le scorte coprivano interamente il costo. */
  covered: boolean;
  shortages: string[];
}

/** Paga (o registra come insufficiente) il costo di movimento senza mai bloccare. */
export function payMovement(stock: ResourceStock, cost: MovementCost): MovementPayment {
  const shortages: string[] = [];
  if (stock.food < cost.food) shortages.push('cibo insufficiente per il movimento');
  if (stock.fuel < cost.fuel) shortages.push('carburante insufficiente per il movimento');
  if (stock.money < cost.money) shortages.push('denaro insufficiente per il movimento');
  return {
    stock: applyFlow(stock, { food: -cost.food, fuel: -cost.fuel, money: -cost.money }),
    covered: shortages.length === 0,
    shortages,
  };
}

/**
 * La nazione **fa debito**: emette un titolo, incassa cassa oggi e registra la
 * passività con tasso di mercato e scadenza. Rispetta il tetto di credito:
 * oltre quello il mercato non presta più.
 */
export function issueSovereignDebt(
  stock: ResourceStock,
  account: NationalAccount | undefined,
  options: { amountMld: number; termYears: number; date: string },
): { ok: boolean; stock: ResourceStock; tranche?: SovereignDebt; error?: 'credit_exhausted' | 'amount_invalid' } {
  const amount = Math.round((Number(options.amountMld) || 0) * 1000) / 1000;
  const termYears = Math.max(1, Math.round(Number(options.termYears) || 10));
  if (!(amount > 0)) return { ok: false, stock, error: 'amount_invalid' };
  if (amount > creditHeadroom(stock, account) + 1e-9) return { ok: false, stock, error: 'credit_exhausted' };
  const gdp = Math.max(0, Number(account?.nominalGdpUsdBillions) || 0);
  const ratio = gdp > 0 ? debtOf(stock) / gdp * 100 : 0;
  const { debts, tranche } = issueDebtTranche(stock.debts, {
    amountMld: amount, termYears, date: options.date, debtRatioPct: ratio,
  });
  return { ok: true, stock: { ...stock, money: Math.round((stock.money + amount) * 1000) / 1000, debts }, tranche };
}

/** Rendiconto leggibile per il bollettino e il prompt del modello. */
export function describeStock(stock: ResourceStock, account?: NationalAccount): string {
  const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;
  const techs = stock.technologies.map(id => technologyById(id)?.name || id);
  const capacity = storageCapacity(account);
  const parts = [
    `Tesoreria ${round(stock.money)} mld`,
    `cibo ${round(stock.food)}/${round(capacity.food)}`,
    `vestiario ${round(stock.clothing)}/${round(capacity.clothing)}`,
    `armamenti ${round(stock.weapons)}/${round(capacity.weapons)}`,
    `carburante ${round(stock.fuel)}/${round(capacity.fuel)}`,
    `ricerca ${round(stock.research)}`,
  ];
  const tech = techs.length ? ` Tecnologie: ${techs.join(', ')}.` : ' Nessuna tecnologia sbloccata.';
  const burden = account ? ` Fabbisogno militare ${round(account.defenceBurdenPct)}% del PIL.` : '';
  const debt = debtOf(stock);
  const debtText = debt > 0
    ? ` Debito pubblico ${round(debt)} mld su ${stock.debts.length} titoli (interessi ${round(annualDebtServiceMld(stock))} mld/anno; tetto di credito ${round(creditLimit(account))} mld).`
    : ' Nessun debito pubblico.';
  return `Magazzino nazionale: ${parts.join(', ')}.${debtText}${tech}${burden}`;
}

export { EMPTY_STOCK };
