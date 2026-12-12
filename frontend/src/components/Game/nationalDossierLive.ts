/**
 * World Story — Dossier Nazionale vivo (read model)
 * =================================================
 * Il Dossier deve mostrare il **presente** della partita, non i valori iniziali:
 *
 *     baseline del giorno di partenza  (Turno 1, prima del gioco)
 *            + stato corrente del motore (conto, magazzino, arsenale)
 *            = DOSSIER NAZIONALE ATTUALE
 *
 * Questo modulo è **puro**: non chiama il motore, non scrive, non stima nulla.
 * Legge solo numeri già pubblicati — `NationalAccount`, `ResourceStock`,
 * `ArsenalResponse` — e li mette accanto alla baseline per ricavarne `current`,
 * `initial`, `delta`.
 *
 * Due fonti di baseline, mai mescolate:
 *
 *  - `openingSnapshot` — la riga esatta di `national_account_history` scritta
 *    dal bootstrap alla data Mondo, turno 1. È la sola baseline **verificata**:
 *    conto, cassa, debito, scorte e saldo vengono da lì.
 *  - `initialProfile` — il `CountryInitialProfile` (stima del Turno 0). Resta
 *    per i salvataggi legacy, dichiarata come **stima**: i suoi valori non sono
 *    la fotografia del magazzino reale e non si mescolano con la riga.
 *
 * Quando la riga esiste, un campo che non registra resta **non disponibile**:
 * non si riempie con il profilo grezzo. Se nessuna delle due fonti c'è,
 * `hasBaseline` è `false` e il Dossier mostra solo lo stato corrente.
 */
import type { NationAccount, NationResources, OrdinaryBudgetFigures } from './NationDock/types';
import type {
  ArsenalResponse, CountryInitialProfilePayload,
} from '../../services/api';

/** `null` quando il motore non pubblica il valore: mai uno zero inventato. */
const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const number = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const round = (value: number, digits = 3): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};
/** Oggetto JSON già pubblicato: `null` se non è un record. */
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

/**
 * Etichetta leggibile di una tecnologia.
 *
 * Il catalogo tecnologie (`TECHNOLOGIES`, `MaterialEconomy`) **non è pubblicato**
 * all'API: `ResourceStock.technologies` porta solo gli ID. Il nome del catalogo
 * segue però la convenzione «snake_case → frase con l'iniziale maiuscola»
 * (verificata su tutte le 17 voci), quindi la si deriva dall'ID senza duplicare il
 * catalogo in frontend — cosa che sarebbe necessaria solo per forzare una label
 * diversa. Un ID vuoto torna vuoto; un ID sconosciuto resta comunque leggibile.
 */
const TECHNOLOGY_LABEL_OVERRIDES: Record<string, string> = {};
export function technologyLabel(id: string): string {
  const clean = String(id ?? '').trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!clean) return clean;
  return TECHNOLOGY_LABEL_OVERRIDES[String(id)] ?? (clean.charAt(0).toUpperCase() + clean.slice(1));
}

export interface DossierLiveMetric {
  key: string;
  label: string;
  current: number | null;
  initial: number | null;
  delta: number | null;
  deltaPct: number | null;
}

export interface DossierLiveResourceRow {
  id: 'food' | 'clothing' | 'weapons' | 'fuel';
  label: string;
  current: number | null;
  capacity: number | null;
  fillPct: number | null;
  initial: number | null;
  delta: number | null;
}

export interface DossierLiveEquipmentRow {
  id: string;
  name: string;
  domain: string;
  current: number;
  /** `null` = la baseline non registra questa voce (mai 0 al posto di ignoto). */
  initial: number | null;
  delta: number | null;
}

export interface DossierLiveEquipmentGroup {
  domain: string;
  label: string;
  current: number;
  initial: number | null;
  delta: number | null;
  rows: DossierLiveEquipmentRow[];
}

export interface DossierLiveTechnology {
  current: string[];
  /** `null` = la baseline non registra le tecnologie possedute. */
  initial: string[] | null;
  unlockedSinceStart: string[] | null;
  lostSinceStart: string[] | null;
}

/** Dove nasce la baseline mostrata: verificata, stimata dal profilo, assente. */
export type DossierBaselineSource = 'verified-opening' | 'profile-estimate' | 'none';

export interface DossierLive {
  hasBaseline: boolean;
  /** `true` solo quando la baseline viene dalla riga persistita del giorno 1. */
  verifiedBaseline: boolean;
  baselineSource: DossierBaselineSource;
  baselineDate: string | null;
  state: DossierLiveMetric[];
  finance: DossierLiveMetric[];
  /**
   * Perché il confronto delle entrate/spese/saldo non è disponibile, quando la
   * baseline registra solo le voci primarie e il conto corrente è composto.
   * `null` quando il confronto è possibile.
   */
  financeNote: string | null;
  /**
   * Voci del bilancio ordinario pubblicate dal server, per la nota compatta in
   * finanza. `null` quando il server non ne pubblica nessuna (mai zeri finti).
   */
  ordinaryBudget: { extraRevenue: number | null; interest: number | null } | null;
  military: DossierLiveMetric[];
  quality: DossierLiveMetric[];
  equipment: DossierLiveEquipmentGroup[];
  resources: DossierLiveResourceRow[];
  capacity: DossierLiveMetric[];
  research: DossierLiveMetric;
  technology: DossierLiveTechnology;
}

/** La riga di partenza come la pubblica `/national-state`. */
export interface DossierOpeningSnapshot {
  date: string;
  turn?: number;
  account: Record<string, unknown>;
}

export interface DossierLiveInput {
  account?: NationAccount | null;
  resources?: NationResources | null;
  arms?: ArsenalResponse | null;
  /**
   * Stima del Turno 0. Usata **solo** quando `openingSnapshot` è assente:
   * insieme non si mescolano mai campo per campo.
   */
  initialProfile?: CountryInitialProfilePayload | null;
  /** Riga persistita del giorno Mondo, turno 1 (baseline verificata). */
  openingSnapshot?: DossierOpeningSnapshot | null;
}

function metric(key: string, label: string, current: number | null, initial: number | null): DossierLiveMetric {
  const delta = current !== null && initial !== null ? round(current - initial) : null;
  const deltaPct = delta !== null && initial !== null && initial !== 0 ? round((delta / Math.abs(initial)) * 100, 1) : null;
  return { key, label, current, initial, delta, deltaPct };
}

const RESOURCE_LABELS: Record<DossierLiveResourceRow['id'], string> = {
  food: 'Cibo',
  clothing: 'Vestiario',
  weapons: 'Armamenti',
  fuel: 'Carburante',
};
const RESOURCE_ORDER: DossierLiveResourceRow['id'][] = ['food', 'clothing', 'weapons', 'fuel'];
/** Scorte materiali registrate nel punto storico (le stesse del motore). */
type BaselineResourceKey = DossierLiveResourceRow['id'] | 'research';

/** I valori iniziali, già normalizzati. `null` = la fonte non li registra. */
interface BaselineValues {
  date: string | null;
  source: DossierBaselineSource;
  population: number | null;
  gdp: number | null;
  gdpPerCapita: number | null;
  stability: number | null;
  socialTension: number | null;
  money: number | null;
  monthlyRevenue: number | null;
  monthlyExpenses: number | null;
  monthlyBalance: number | null;
  /** La riga di apertura registra le voci del bilancio ordinario. */
  budgetComposed: boolean;
  debt: number | null;
  /** Netto della cassa positiva; `null` se una delle due voci non è registrata. */
  debtNet: number | null;
  debtRatioPct: number | null;
  annualGrowthRatePct: number | null;
  factories: number | null;
  ports: number | null;
  universities: number | null;
  activePersonnel: number | null;
  reservePersonnel: number | null;
  formations: number | null;
  readinessPct: number | null;
  qualityPct: number | null;
  resources: Record<BaselineResourceKey, number | null>;
  technologies: string[] | null;
  equipment: Record<string, number> | null;
}

const emptyBaseline = (source: DossierBaselineSource, date: string | null): BaselineValues => ({
  date,
  source,
  population: null,
  gdp: null,
  gdpPerCapita: null,
  stability: null,
  socialTension: null,
  money: null,
  monthlyRevenue: null,
  monthlyExpenses: null,
  monthlyBalance: null,
  budgetComposed: false,
  debt: null,
  debtNet: null,
  debtRatioPct: null,
  annualGrowthRatePct: null,
  factories: null,
  ports: null,
  universities: null,
  activePersonnel: null,
  reservePersonnel: null,
  formations: null,
  readinessPct: null,
  qualityPct: null,
  resources: { food: null, clothing: null, weapons: null, fuel: null, research: null },
  technologies: null,
  equipment: null,
});

const stringArray = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) return null;
  return value.filter((item): item is string => typeof item === 'string');
};

/**
 * Baseline **verificata**: tutto e solo ciò che la riga del giorno 1 registra.
 * Nessun campo viene dal profilo: un dato assente resta `null`.
 */
function baselineFromOpening(snapshot: DossierOpeningSnapshot): BaselineValues {
  const baseline = emptyBaseline('verified-opening', snapshot.date || null);
  const account = record(snapshot.account) ?? {};
  const stock = record(account.stock);
  baseline.population = number(account.population);
  baseline.gdp = number(account.nominalGdpUsdBillions);
  baseline.gdpPerCapita = number(account.gdpPerCapitaUsd);
  baseline.stability = number(account.stability);
  baseline.socialTension = number(account.socialTension);
  baseline.money = number(account.money);
  baseline.monthlyRevenue = number(account.monthlyRevenue);
  baseline.monthlyExpenses = number(account.monthlyExpenses);
  baseline.monthlyBalance = number(account.monthlyBalance)
    ?? (baseline.monthlyRevenue !== null && baseline.monthlyExpenses !== null
      ? round(baseline.monthlyRevenue - baseline.monthlyExpenses)
      : null);
  // Solo una riga scritta dopo il bilancio canonico porta le voci ordinarie:
  // senza di esse le entrate registrate sono primarie e non si confrontano
  // con i totali correnti (extra + interessi).
  baseline.budgetComposed = record(account.ordinaryBudget) !== null;
  baseline.debt = number(account.debt);
  baseline.debtNet = baseline.debt !== null && baseline.money !== null
    ? round(baseline.debt - Math.max(0, baseline.money))
    : null;
  baseline.debtRatioPct = number(account.debtRatioPct) ?? number(account.debtBurdenPct);
  const growth = number(account.annualGrowthRate);
  baseline.annualGrowthRatePct = growth === null ? null : round(growth * 100, 1);
  baseline.factories = number(account.factories);
  baseline.ports = number(account.ports);
  baseline.universities = number(account.universities);
  // Personale, prontezza, qualità ed equipaggiamento NON sono nella riga: il
  // conto porta `forces` (oggetti militari della mappa), non gli effettivi.
  // Restano esplicitamente non disponibili invece di essere presi dal profilo.
  if (stock) {
    for (const key of RESOURCE_ORDER) baseline.resources[key] = number(stock[key]);
    baseline.resources.research = number(stock.research);
    baseline.technologies = stringArray(stock.technologies);
  }
  return baseline;
}

/** Baseline **stimata** dal profilo (salvataggi legacy): dichiarata come tale. */
function baselineFromProfile(profile: CountryInitialProfilePayload): BaselineValues {
  const baseline = emptyBaseline('profile-estimate', profile.startDate ?? null);
  baseline.population = profile.population ?? null;
  baseline.gdp = profile.economy?.nominalGdpUsdBillions ?? null;
  baseline.gdpPerCapita = profile.population > 0
    ? round((profile.economy.nominalGdpUsdBillions * 1e9) / profile.population, 0)
    : null;
  baseline.stability = profile.society?.stability ?? null;
  baseline.socialTension = profile.society?.socialTension ?? null;
  baseline.money = profile.economy?.treasuryUsdBillions ?? null;
  baseline.monthlyRevenue = profile.economy?.monthlyRevenue ?? null;
  baseline.monthlyExpenses = profile.economy?.monthlyExpenses ?? null;
  baseline.monthlyBalance = baseline.monthlyRevenue !== null && baseline.monthlyExpenses !== null
    ? round(baseline.monthlyRevenue - baseline.monthlyExpenses)
    : null;
  baseline.debt = round(profile.economy.nominalGdpUsdBillions * profile.economy.debtRatioPct / 100);
  baseline.debtNet = baseline.debt !== null && baseline.money !== null
    ? round(baseline.debt - Math.max(0, baseline.money))
    : null;
  baseline.debtRatioPct = profile.economy?.debtRatioPct ?? null;
  baseline.factories = profile.infrastructure?.factories ?? null;
  baseline.ports = profile.infrastructure?.ports ?? null;
  baseline.universities = profile.infrastructure?.universities ?? null;
  baseline.activePersonnel = profile.military?.activePersonnel ?? null;
  baseline.reservePersonnel = profile.military?.reservePersonnel ?? null;
  baseline.formations = profile.military?.formations ?? null;
  baseline.readinessPct = profile.military?.readinessPct ?? null;
  baseline.qualityPct = profile.military?.qualityPct ?? null;
  baseline.resources.food = profile.resources?.food ?? null;
  baseline.resources.clothing = profile.resources?.clothing ?? null;
  baseline.resources.weapons = profile.resources?.weapons ?? null;
  baseline.resources.fuel = profile.resources?.fuel ?? null;
  baseline.resources.research = profile.resources?.research ?? null;
  baseline.technologies = Array.isArray(profile.resources?.technologies)
    ? stringArray(profile.resources.technologies)
    : null;
  baseline.equipment = profile.military?.equipmentProfile ?? null;
  return baseline;
}

const baselineOf = (input: DossierLiveInput): BaselineValues => {
  if (input.openingSnapshot) return baselineFromOpening(input.openingSnapshot);
  if (input.initialProfile) return baselineFromProfile(input.initialProfile);
  return emptyBaseline('none', null);
};

/** Etichette dei domini: solo display; l'ordine arriva dal motore quando c'è. */
const DOMAIN_FALLBACK_LABEL: Record<string, string> = {
  terra: 'Terra', aria: 'Aria', mare: 'Mare', missili: 'Missili', droni: 'Droni',
};

function equipmentGroups(
  arms: ArsenalResponse | null | undefined,
  initialEquipment: Record<string, number> | null,
): DossierLiveEquipmentGroup[] {
  const current = arms?.units ?? {};
  const initial = initialEquipment ?? {};
  const catalog = new Map((arms?.catalog ?? []).map(item => [item.id, item]));
  const domainOf = (id: string): string => catalog.get(id)?.domain ?? 'altro';
  const nameOf = (id: string): string => catalog.get(id)?.name ?? id;
  const ids = [...new Set([...Object.keys(current), ...Object.keys(initial)])];
  const order = arms?.domains?.length
    ? arms.domains.map(domain => domain.domain)
    : Object.keys(DOMAIN_FALLBACK_LABEL);
  const labels = new Map<string, string>([
    ...Object.entries(DOMAIN_FALLBACK_LABEL),
    ...(arms?.domains ?? []).map(domain => [domain.domain, domain.label] as [string, string]),
  ]);
  const buckets = new Map<string, DossierLiveEquipmentRow[]>();
  for (const id of ids) {
    const present = Math.max(0, finite(current[id]) ?? 0);
    // `null` quando la baseline non registra il parco mezzi: mai 0 al suo posto.
    const atStart = initialEquipment === null ? null : Math.max(0, finite(initial[id]) ?? 0);
    // «Non mostrare quantità 0»: una voce senza pezzi oggi né all'inizio non ha
    // nulla da dire. Una voce persa (start > 0, oggi 0) resta, per spiegare
    // esplicitamente la capacità venuta meno.
    if (present === 0 && !(atStart !== null && atStart > 0)) continue;
    const domain = domainOf(id);
    const row: DossierLiveEquipmentRow = {
      id, name: nameOf(id), domain, current: present,
      initial: atStart,
      delta: atStart === null ? null : present - atStart,
    };
    const bucket = buckets.get(domain);
    if (bucket) bucket.push(row);
    else buckets.set(domain, [row]);
  }
  const groups: DossierLiveEquipmentGroup[] = [];
  for (const domain of [...order, 'altro']) {
    const rows = buckets.get(domain);
    if (!rows?.length) continue;
    rows.sort((a, b) => b.current - a.current || a.name.localeCompare(b.name));
    const known = rows.every(row => row.initial !== null);
    groups.push({
      domain,
      label: labels.get(domain) ?? domain,
      current: rows.reduce((total, row) => total + row.current, 0),
      initial: known ? rows.reduce((total, row) => total + (row.initial ?? 0), 0) : null,
      delta: known ? rows.reduce((total, row) => total + (row.delta ?? 0), 0) : null,
      rows,
    });
    buckets.delete(domain);
  }
  return groups;
}

/**
 * Costruisce il Dossier vivo. Tutte le cifre correnti vengono dai numeri del
 * motore; tutte le cifre iniziali da **una sola** baseline: la riga verificata
 * del giorno 1 se c'è, altrimenti la stima del profilo (dichiarata). Nessun
 * valore è derivato due volte e nessuna formula economica/militare è ricopiata.
 */
export function buildNationalDossierLive(input: DossierLiveInput): DossierLive {
  const { account, resources, arms } = input;
  const baseline = baselineOf(input);
  const hasBaseline = baseline.source !== 'none';
  const verifiedBaseline = baseline.source === 'verified-opening';

  const population = finite(account?.population);
  const gdp = finite(account?.nominalGdpUsdBillions);
  const gdpPerCapita = finite(account?.gdpPerCapitaUsd)
    ?? (gdp !== null && population !== null && population > 0 ? round(gdp * 1e9 / population, 0) : null);

  const state: DossierLiveMetric[] = [
    metric('population', 'Popolazione', population, baseline.population),
    metric('nominalGdpUsdBillions', 'PIL nominale', gdp, baseline.gdp),
    metric('gdpPerCapitaUsd', 'PIL pro capite', gdpPerCapita, baseline.gdpPerCapita),
    metric('stability', 'Stabilità', finite(account?.stability), baseline.stability),
    metric('socialTension', 'Tensione sociale', finite(account?.socialTension), baseline.socialTension),
  ];

  // Dato assente ≠ zero: il saldo si deriva solo se ENTRAMBE le voci sono
  // pubblicate, altrimenti resta «non pubblicato» (`null`), mai uno zero finto.
  const revenue = finite(account?.monthlyRevenue);
  const expenses = finite(account?.monthlyExpenses);
  const currentBalance = finite(account?.monthlyBalance)
    ?? (revenue !== null && expenses !== null ? revenue - expenses : null);
  const growth = finite(account?.annualGrowthRate);
  // Voci del bilancio ordinario: dal magazzino (`resources.budget`) o dal conto
  // proiettato. Servono solo se il server le pubblica, mai riempite a zero.
  const budgetFigures: OrdinaryBudgetFigures | null =
    resources?.budget ?? account?.ordinaryBudget ?? null;
  const projectedBudget = budgetFigures !== null && budgetFigures !== undefined;
  const budgetExtra = finite(budgetFigures?.extraRevenue);
  const budgetInterest = finite(budgetFigures?.interest);
  const ordinaryBudget = budgetExtra === null && budgetInterest === null
    ? null
    : { extraRevenue: budgetExtra, interest: budgetInterest };
  // Il confronto del bilancio vale solo se le due parti sono **composte allo
  // stesso modo**: totali contro totali, oppure primarie contro primarie. In
  // entrambe le direzioni, un conto composto davanti a una riga primaria (o
  // viceversa) falserebbe la variazione, quindi entrate, spese e saldo restano
  // non registrati; cassa e debito restano confrontabili perché sono misure
  // puntuali, non flussi del mese.
  const budgetComparable = projectedBudget === baseline.budgetComposed;
  const financeNote = !hasBaseline || budgetComparable
    ? null
    : projectedBudget
      ? baseline.source === 'verified-opening'
        ? 'La riga di apertura non registra le voci del bilancio ordinario: entrate, spese e saldo iniziali non sono confrontabili con i totali del mese (cassa e debito restano verificati).'
        : 'La stima del profilo registra solo le entrate ordinarie: entrate, spese e saldo iniziali non sono confrontabili con i totali del mese.'
      : 'Il conto del mese pubblica solo le voci primarie: la riga di apertura registra i totali (extra e interessi), quindi entrate, spese e saldo iniziali non sono confrontabili con quelli correnti (cassa e debito restano verificati).';
  const finance: DossierLiveMetric[] = [
    metric('money', 'Tesoreria', finite(resources?.money) ?? finite(account?.money), baseline.money),
    metric('monthlyRevenue', 'Entrate mensili', revenue, budgetComparable ? baseline.monthlyRevenue : null),
    metric('monthlyExpenses', 'Spese mensili', expenses, budgetComparable ? baseline.monthlyExpenses : null),
    metric('monthlyBalance', 'Saldo mensile', currentBalance, budgetComparable ? baseline.monthlyBalance : null),
    // Lordo e netto sono due misure dichiarate, mai la stessa colonna
    // ribattezzata: il lordo resta titoli + scoperto; il netto deduce la cassa.
    metric('debt', 'Debito lordo', finite(resources?.debtGross) ?? finite(resources?.debt) ?? finite(account?.debt), baseline.debt),
    metric('debtNet', 'Debito netto (cassa dedotta)', finite(resources?.debtNet), baseline.debtNet),
    metric('debtRatioPct', 'Debito / PIL', finite(resources?.debtRatioPct) ?? finite(account?.debtRatioPct) ?? finite(account?.debtBurdenPct), baseline.debtRatioPct),
    metric('annualInterest', 'Servizio annuo del debito', finite(resources?.annualInterest), null),
    metric('creditHeadroom', 'Capacità residua di credito', finite(resources?.creditHeadroom), null),
    metric('annualGrowthRatePct', 'Crescita annua', growth === null ? null : round(growth * 100, 1), baseline.annualGrowthRatePct),
  ];

  const manpower = arms?.manpower;
  const standingFormations = manpower
    ? Math.max(0, finite(manpower.formations) ?? 0) + Math.max(0, finite(manpower.mobilizedFormations) ?? 0)
    : finite(account?.forces);
  const military: DossierLiveMetric[] = [
    metric('activePersonnel', 'Personale attivo', finite(manpower?.activePersonnel), baseline.activePersonnel),
    metric('reservePersonnel', 'Riserve', finite(manpower?.reservePersonnel), baseline.reservePersonnel),
    metric('mobilizedPersonnel', 'Mobilitati', finite(manpower?.mobilizedPersonnel), null),
    metric('formations', 'Formazioni operative', standingFormations, baseline.formations),
  ];

  // Qualità operativa: SOLO le voci con una fonte corrente reale. Addestramento
  // e logistica iniziali non compaiono finché il motore non ne pubblica un valore
  // corrente: mostrarle come «attuale» userebbe la baseline come presente.
  const quality: DossierLiveMetric[] = [
    metric('readinessPct', 'Prontezza operativa', finite(arms?.readiness?.readinessPct), baseline.readinessPct),
    metric('qualityPct', 'Qualità', finite(arms?.qualityIndex), baseline.qualityPct),
  ];

  const capacity: DossierLiveMetric[] = [
    metric('factories', 'Fabbriche', finite(account?.factories), baseline.factories),
    metric('ports', 'Porti', finite(account?.ports), baseline.ports),
    metric('universities', 'Università', finite(account?.universities), baseline.universities),
  ];

  const resourcesRows: DossierLiveResourceRow[] = RESOURCE_ORDER.map(id => {
    const current = finite(resources?.[id]);
    const capacityValue = finite(resources?.capacity?.[id]);
    const initial = baseline.resources[id];
    return {
      id,
      label: RESOURCE_LABELS[id],
      current,
      capacity: capacityValue,
      fillPct: current !== null && capacityValue !== null && capacityValue > 0 ? round(current / capacityValue * 100, 1) : null,
      initial,
      delta: current !== null && initial !== null ? round(current - initial) : null,
    };
  });

  const research = metric('research', 'Punti ricerca', finite(resources?.research), baseline.resources.research);
  const currentTech = Array.isArray(resources?.technologies) ? [...resources!.technologies!].sort() : [];
  const initialTech = baseline.technologies === null ? null : [...baseline.technologies].sort();
  const currentSet = new Set(currentTech);
  const initialSet = initialTech === null ? null : new Set(initialTech);
  const technology: DossierLiveTechnology = {
    current: currentTech,
    initial: initialTech,
    unlockedSinceStart: initialSet === null ? null : currentTech.filter(id => !initialSet.has(id)),
    lostSinceStart: initialSet === null ? null : initialTech!.filter(id => !currentSet.has(id)),
  };

  return {
    hasBaseline,
    verifiedBaseline,
    baselineSource: baseline.source,
    baselineDate: baseline.date,
    state,
    finance,
    financeNote,
    ordinaryBudget,
    military,
    quality,
    equipment: equipmentGroups(arms, baseline.equipment),
    resources: resourcesRows,
    capacity,
    research,
    technology,
  };
}
