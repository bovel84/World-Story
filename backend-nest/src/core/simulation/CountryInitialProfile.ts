import { WorldStateEngine, type WorldStateRegion, type NationalAccount } from './WorldStateEngine';
import { calibratedOpeningEconomy, openingMacroPolicy, type OpeningMacroPolicyId } from './OpeningMacroPolicy';
import { coastalFromGeojson } from './NationCapacity';
import { militaryManpower, arsenalSeedUnits, epochForDate, individualWeaponShareFor } from './MilitaryDoctrine';
import { equipmentById, EQUIPMENT_CATALOG, EQUIPMENT_CREW } from './MilitaryIndustry';
import { storageCapacity, initialResearchCap, availableTechnologiesAt, technologyAvailableAt, closeTechnologySet, technologyById } from './MaterialEconomy';
import { referenceGdpUsdBillionsForDate, referenceDebtToGdpPctForDate, referencePopulationForDate, referencePopulation, isLandlockedPolity } from '../../utils/country-facts';
import { LLMError } from '../../llm/types';
import { parseJsonLoose } from '../../utils/json-repair';
import { bootstrapWindowExhausted } from '../../game/BootstrapQueue';

/** Sezione opzionale del bootstrap: scorte e tecnologia iniziali specifiche per nazione/data.
 * Se assente, la semina materiale segue la logica deterministica di `seedStock`. */
export interface CountryInitialResources {
  food?: number;
  clothing?: number;
  weapons?: number;
  fuel?: number;
  research?: number;
  technologies?: string[];
}

/** Provenienza di una singola sezione del profilo iniziale (C9): dice se i
 * valori vengono da una stima del modello o dal fallback deterministico, e
 * quali campi sono stati riparati restando nella sezione stimata. */
export interface CountryProfileSectionProvenance {
  source: 'llm-estimate' | 'fallback-deterministico' | 'preset-calibrato';
  /** Campi che NON sono una stima: valore deterministico. */
  fallbackFields: string[];
  /** Campi riparati in una sezione comunque stimata (es. un flusso assurdo). */
  repairedFields: string[];
}

/** Immutable bootstrap anchors. Money/flows are billions USD; personnel are people.
 * Infrastructure counts represent national TOTALS, not extra map assets. */
export interface CountryInitialProfile {
  version: 1;
  polityId: string;
  startDate: string;
  population: number;
  /** Presente solo nei profili nuovi nati con la calibrazione dello scenario. */
  openingPolicy?: OpeningMacroPolicyId;
  /** PIL nominale annuo e stock in mld USD; flussi PRIMARI in mld USD/mese di 30 giorni. */
  economy: { nominalGdpUsdBillions: number; debtRatioPct: number; treasuryUsdBillions: number; taxRatePct: number; monthlyRevenue: number; monthlyExpenses: number };
  military: { activePersonnel: number; reservePersonnel: number; formations: number; averageFormationSize: number; readinessPct: number; defenceBurdenPct: number; equipmentProfile: Record<string, number>; trainingPct: number; qualityPct: number; logisticsPct: number };
  society: { stability: number; socialTension: number };
  infrastructure: { factories: number; ports: number; universities: number };
  /** Scorte/tecnologie iniziali stimate (opzionale). Assente nei profili/salvataggi legacy. */
  resources?: CountryInitialResources;
  /** Initial map anchors let the existing deterministic engine evolve the profile. */
  mapBaseline: { gdp: number; militaryPower: number; forces: number; factories: number; ports: number; universities: number; mobilized: number; stability: number; socialTension: number };
  provenance: {
    source: 'deterministic' | 'historical+map' | 'llm-estimate';
    generatedAt: string;
    confidence: 'low' | 'medium' | 'high';
    notes: string[];
    /** Provenienza per sezione (C9). Assente nei profili salvati prima del fix. */
    sections?: Partial<Record<CountryProfileSection, CountryProfileSectionProvenance>>;
  };
}
export interface CountryProfileInput {
  polityId: string;
  startDate: string;
  regions: WorldStateRegion[];
  /** Verificato lato server alla nascita della partita, mai dal modello. */
  openingPolicy?: OpeningMacroPolicyId;
  historicalBaseline?: string;
  countryName?: string;
  /** R1 — L'epoca della mappa, calcolata sulle regioni GREZZE del mondo prima
   * che `countryProfileRegions` ne sostituisca le popolazioni con la serie
   * storica. Passarla evita che la riscrittura faccia sembrare moderna una
   * mappa storica (o viceversa una reference futura biasi il verdetto). */
  mapIsModern?: boolean;
}
/** Return game-local population anchors; never mutate the shared world/preset. */
export function countryProfileRegions(
  regions: WorldStateRegion[], startDate: string, openingPopulations?: Readonly<Record<string, number>>,
): WorldStateRegion[] {
  const totals = new Map<string, number>();
  for (const r of regions) totals.set(r.owner, (totals.get(r.owner) || 0) + r.population);
  const assigned = new Map<string, number>();
  const last = new Map<string, string>();
  for (const r of regions) last.set(r.owner, r.id);
  const explicitByRegion = new Map<string, number>();
  for (const [owner, population] of Object.entries(openingPopulations ?? {})) {
    if (!Number.isSafeInteger(population) || population <= 0) continue;
    const owned = regions.filter(region => region.owner === owner).sort((a, b) => a.id.localeCompare(b.id));
    const weights = owned.map(region => Number.isFinite(region.population) ? Math.max(0, region.population) : 0);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    let weight = 0;
    let assigned = 0;
    for (let i = 0; i < owned.length; i++) {
      weight += total > 0 ? weights[i] : 1;
      const cumulative = i === owned.length - 1 ? population : Math.round(population * weight / (total || owned.length));
      explicitByRegion.set(owned[i].id, cumulative - assigned);
      assigned = cumulative;
    }
  }
  return regions.map(r => {
    const calibrated = explicitByRegion.get(r.id);
    if (calibrated !== undefined) return { ...r, population: calibrated };
    const observed = referencePopulationForDate(r.owner, startDate);
    const total = totals.get(r.owner) || 0;
    if (observed === null || total <= 0) return { ...r };
    const population = last.get(r.owner) === r.id ? observed - (assigned.get(r.owner) || 0)
      : Math.floor(observed * r.population / total);
    assigned.set(r.owner, (assigned.get(r.owner) || 0) + population);
    return { ...r, population };
  });
}
export type CountryProfileSection = 'economy' | 'national-state' | 'military-resources';

/** Budget del PRIMO tentativo per sezione. Deve bastare a un modello reasoning:
 * `deepseek-v4.1-flash` a `maxTokens=1200` spendeva l'intero budget in `reasoning`
 * e restituiva `content` vuoto con `finish_reason=length` (prompt ~1.4k token),
 * quindi il primo tentativo era sempre sprecato. I valori qui sono quelli che
 * nella misura hanno completato la sezione (`3000`/`4500` erano i vecchi budget
 * di repair), senza allargare a caso: una sezione non deve chiedere 8000 token
 * per indovinare pochi numeri. */
export const COUNTRY_BOOTSTRAP_SECTION_MAX_TOKENS: Record<CountryProfileSection, number> = {
  economy: 3_000,
  'national-state': 3_000,
  'military-resources': 4_500,
};
/** Budget del secondo (e ultimo) tentativo, solo se il primo è vuoto o
 * transitorio: stessa regola del provider (×2 qui, perché il tempo residuo è
 * poco e un ×4 non finirebbe dentro il timeout di sezione). */
export const COUNTRY_BOOTSTRAP_SECTION_REPAIR_MAX_TOKENS: Record<CountryProfileSection, number> = {
  economy: 6_000,
  'national-state': 6_000,
  'military-resources': 9_000,
};
/** Una completion per sezione; il quarto argomento porta budget e sezione. */
export type CountryProfileCompleter = (
  system: string,
  prompt: string,
  signal: AbortSignal,
  options?: { maxTokens?: number; section?: CountryProfileSection },
) => Promise<string>;
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const pct = (value: unknown) => positive(value) && value <= 100;
const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** Popolazione storica stimata dall'LLM: accettata solo se plausibile rispetto
 * al totale di mappa, così un valore moderno non viene spacciato per storico.
 * `null` quando manca del tutto una stima o è fuori scala. */
export function plausiblePopulation(value: unknown, mapTotal: number): number | null {
  if (!positive(value) || value <= 0) return null;
  const population = Math.round(value);
  if (population < 1 || population > 2_000_000_000) return null;
  if (mapTotal > 0 && (population < mapTotal * 0.1 || population > mapTotal * 5)) return null;
  return population;
}

/** Anno (escluso) sotto il quale il totale di mappa non può essere l'ancora
 * demografica della partita: prima del 1950 una copia del valore moderno è un
 * errore di secolo, non una stima. Dal 1950 in poi la scala demografica è la
 * stessa e la guardia anti-copia rifiutava stime corrette: misurato il
 * 2026-12-07, JPN 126,87 M su 127,54 M di mappa (0,53%) e DEU 82,2 M su
 * 86,06 M (4,49%) — entrambe stime del 2000 — sono state bocciate come
 * «sezione stato nazionale non valida», uccidendo 4 partite su 10. */
export const POPULATION_ANTI_COPY_BEFORE_YEAR = 1950;

/** Quota minima di politie con un registro 2024 che deve coincidere col totale
 * di mappa perché la mappa del mondo sia considerata l'ancora MODERNA. */
export const MODERN_MAP_MATCH_SHARE = 0.5;

/** Scarto entro cui un totale di mappa coincide col registro 2024. La
 * generazione del mondo distribuisce il valore registrato sulle province,
 * quindi lo scarto è di arrotondamento. Misurato sui mondi 2024 del 2026-12-08:
 * DEU 84,0 M (+0,58%) e 83,17 M (−0,42%), JPN 125 M (+0,83%) e 125,8 M
 * (+1,47%); un totale storico può invece cadere vicino al valore odierno per
 * caso — DEU 1939: 79,7 M contro 83,5 M (−4,57%) — ed è per questo che la
 * decisione si prende sull'intera mappa, non su un solo paese. */
export const MODERN_MAP_MATCH_TOLERANCE = 0.03;

/** La mappa di questo mondo è un'ancora demografica ODINERNA? Non lo si può
 * dedurre da un solo paese: la mappa è moderna solo se la maggior parte delle
 * politie con un registro 2024 ha un totale indistinguibile da quel registro.
 * Altrimenti — o quando nessuna politia ha un registro — la mappa appartiene
 * alla data del mondo (i preset sono generati per la loro data, e il totale
 * delle province è l'unica ancora demografica disponibile): copiarne il
 * totale non è un errore di secolo. */
export function mapPopulationsAreModern(regions: readonly WorldStateRegion[]): boolean {
  const totals = new Map<string, number>();
  for (const region of regions) {
    const owner = region.owner || 'neutral';
    if (owner === 'neutral') continue;
    totals.set(owner, (totals.get(owner) || 0) + (Number.isFinite(region.population) ? Math.max(0, region.population) : 0));
  }
  let known = 0;
  let matching = 0;
  for (const [owner, total] of totals) {
    const modern = referencePopulation(owner);
    if (modern === null || modern <= 0 || !(total > 0)) continue;
    known += 1;
    if (Math.abs(total - modern) <= modern * MODERN_MAP_MATCH_TOLERANCE) matching += 1;
  }
  return known > 0 && matching / known >= MODERN_MAP_MATCH_SHARE;
}

/** R1 — Il totale di mappa di QUESTA polity è il suo valore moderno? In una
 * mappa mista (maggioranza storica, un paese già al valore odierno) il verdetto
 * complessivo non basta: una stima di quel paese che copia il dato 2024 è
 * comunque un errore di secolo. La tolleranza è la stessa della mappa.
 *
 * Attenzione: «indistinguibile dal 2024» non significa «è una copia». Paesi a
 * bassa crescita demografica hanno un totale d'epoca naturalmente vicino al
 * valore odierno — misurato: BGR 1939, mappa 6 350 000 contro registro
 * 6 441 421 (1,42%), LAO 1914, mappa 8 000 000 contro 7 769 819 (2,96%). Questo
 * verdetto serve al **prompt** (non dire al modello che la mappa è l'ancora
 * dell'epoca) e alla nota di provenienza; il rifiuto della stima lo decide
 * `populationLooksLikeModernCopy`, che confronta la stima col registro, non la
 * mappa con la data del mondo. */
export function polityMapTotalIsModern(polityId: string, mapTotal: number): boolean {
  const modern = referencePopulation(polityId);
  if (modern === null || modern <= 0 || !(mapTotal > 0)) return false;
  return Math.abs(mapTotal - modern) <= modern * MODERN_MAP_MATCH_TOLERANCE;
}

/** Scarto entro cui una stima È il valore del registro 2024, non una
 * coincidenza: il rumore della generazione della mappa arriva al 3%
 * (`MODERN_MAP_MATCH_TOLERANCE`), un'indagine storica che cade entro l'1% del
 * dato odierno è invece il dato odierno. */
export const POPULATION_MODERN_COPY_TOLERANCE = 0.01;

/** Margine di rumore del confronto **quando l'ancora dell'epoca è davvero
 * storica**: se la distanza dal registro e quella dal totale di mappa
 * differiscono meno di questa quota, la stima non è «più vicina all'epoca»: è
 * la stessa cifra. Non vale se la mappa di quel paese è già il valore 2024
 * (mappa mista): lì il confronto usa `MODERN_MAP_MATCH_TOLERANCE`. */
export const POPULATION_ANCHOR_NOISE = 0.005;

/** La stima è la copia del valore moderno? Regola unica (review finale R1):
 *  - la stima deve cadere sul registro 2024 entro `POPULATION_MODERN_COPY_TOLERANCE`
 *    (altrimenti è una stima dell'epoca, anche se vicina al valore odierno);
 *  - e non deve essere spiegata dall'ancora dell'epoca (il totale di mappa):
 *    se dalla mappa dista quanto dal registro, la mappa non discrimina e la
 *    cifra coincide col presente — è una copia (il tie vale come copia).
 *
 * Mappa mista (fix mirato 2): se il totale di mappa di QUESTA polity è già il
 * valore 2024 (`polityMapTotalIsModern`), la mappa non è un'ancora distinta
 * dal presente e «la stima sta sulla mappa» non la scusa più: il confronto
 * passa alla tolleranza della mappa (3%), non al rumore di 0,5% che vale per
 * un'ancora storica. Misurato: DEU 1939 con mappa 84 000 000 (0,58% sopra il
 * registro 83 516 593) e stima 84 000 000 passava come «stima d'epoca», ma è
 * il valore del presente copiato sulla mappa.
 *
 * Casi misurati: BGR 1939 — stima 6 300 000, registro 6 441 421 (2,2%), mappa
 * 6 350 000: accettata, perché non è il valore del registro. DEU 1939 con
 * mappa storica (79 700 000, 4,57% sotto il registro) e stima 83 516 593:
 * rifiutata, perché coincide col registro e la mappa la smentisce. UGA 1914 con
 * mappa 50 000 000 = registro (0,03%) e stima uguale alla mappa: rifiutata,
 * perché la mappa non è un'ancora distinta dal presente. */
export function populationLooksLikeModernCopy(
  population: number,
  mapTotal: number,
  modern: number | null,
  mapTotalIsModern: boolean = false,
): boolean {
  if (modern === null || !(modern > 0) || !(population > 0)) return false;
  const toModern = Math.abs(population - modern);
  if (toModern > modern * POPULATION_MODERN_COPY_TOLERANCE) return false;
  const toAnchor = mapTotal > 0 ? Math.abs(population - mapTotal) : Number.POSITIVE_INFINITY;
  // Mappa già al valore 2024: nessuna ancora d'epoca da cui distinguersi.
  if (mapTotalIsModern) return toAnchor <= mapTotal * MODERN_MAP_MATCH_TOLERANCE;
  return toModern <= toAnchor + modern * POPULATION_ANCHOR_NOISE;
}

/** Stima storica LLM della popolazione quando manca la reference. Oltre al
 * range generale, per un mondo che parte prima del 1950 rifiuta solo una
 * stima che **è il valore del registro 2024** (`populationLooksLikeModernCopy`).
 *
 * La storia di questa guardia, perché non torni indietro: il +5% sul totale di
 * mappa bocciava stime corrette nei preset storici (DEU 1914: 67,0 M su
 * 67,18 M; DEU 1939: 79,4 M su 79,7 M), quindi la premessa è stata spostata
 * sulla modernità della mappa. Il verdetto **per polity** ha poi bocciato i
 * paesi a bassa crescita demografica, dove la mappa d'epoca coincide col
 * registro 2024 per ragioni storiche (BGR 1939: mappa 6 350 000 su 6 441 421,
 * stima 6,3 M rifiutata; LAO 1914: mappa 8 M su 7,77 M). Ora il confronto è fra
 * la stima e il registro, con l'ancora dell'epoca come discrimine: una cifra
 * che non è il valore del registro è una stima dell'epoca e si accetta,
 * dichiarata a confidenza bassa quando mappa e registro coincidono.
 *
 * Dal 1950 la copia e la stima corretta non sono distinguibili (JPN/DEU 2000):
 * rifiutare produce solo partite morte, quindi la stima plausibile è accettata
 * e dichiarata. Non è hardcoded per paese. */
export function historicalPopulationEstimate(
  value: unknown,
  mapTotal: number,
  startDate?: string | null,
  mapIsModern: boolean = true,
  polityId?: string,
): number | null {
  const population = plausiblePopulation(value, mapTotal);
  if (population === null) return null;
  const year = typeof startDate === 'string' && /^\d{4}/.test(startDate) ? Number(startDate.slice(0, 4)) : null;
  // Data assente o non interpretabile: vale il range plausibile, mai un fail
  // chiuso che lascerebbe la partita senza profilo.
  if (year === null || year >= POPULATION_ANTI_COPY_BEFORE_YEAR) return population;
  const modern = polityId === undefined ? null : referencePopulation(polityId);
  // Nessun registro 2024 per la polity: la mappa resta l'unica ancora e la
  // guardia ha una premessa solo se la mappa è moderna.
  if (modern === null || !(modern > 0)) {
    if (!mapIsModern) return population;
    if (mapTotal > 0 && Math.abs(population - mapTotal) <= mapTotal * 0.05) return null;
    return population;
  }
  return populationLooksLikeModernCopy(population, mapTotal, modern, polityId !== undefined && polityMapTotalIsModern(polityId, mapTotal)) ? null : population;
}
/** Costa marittima: una polity senza sbocco al mare non ha litorale, anche
 * quando la mappa marca `Coastal` una provincia lacustre (es. lago Vittoria). */
const coast = (input: CountryProfileInput) => !isLandlockedPolity(input.polityId)
  && input.regions.some(r => r.owner === input.polityId && (r.coastal ?? coastalFromGeojson(r.id, r.geojson)));
const authored = (input: CountryProfileInput, type: string) => input.regions.filter(r => r.owner === input.polityId).reduce((sum, r) => sum + (r.objects || []).filter(o => o.type === type).reduce((n, o) => n + Math.max(1, o.level || 1), 0), 0);
/** Tipo di oggetto di mappa per ogni chiave di profilo: gli oggetti sono
 * singolari (`factory`), le chiavi del profilo plurali (`factories`).
 * Unica tabella, così composizione e validazione non possono divergere. */
const INFRA_OBJECT_TYPE = { factories: 'factory', ports: 'port', universities: 'university' } as const;

function materialAccount(input: CountryProfileInput): NationalAccount | undefined {
  return WorldStateEngine.accounts(input.regions, { modernFacts: input.startDate.startsWith('2024-'), startDate: input.startDate })[input.polityId];
}

/** Limiti infrastrutturali larghi ma dipendenti da popolazione, PIL e geografia.
 * Bloccano output palesemente assurdi senza penalizzare le grandi potenze. Il
 * totale nazionale non può mai scendere sotto gli oggetti authored della mappa;
 * un paese senza costa ha come tetto porti esattamente i porti authored. */
export function infrastructureCaps(input: CountryProfileInput): { factories: number; universities: number; ports: number } {
  const own = input.regions.filter(r => r.owner === input.polityId);
  const account = materialAccount(input);
  const population = referencePopulationForDate(input.polityId, input.startDate) ?? account?.population ?? own.reduce((n, r) => n + r.population, 0);
  const gdp = referenceGdpUsdBillionsForDate(input.polityId, input.startDate) ?? account?.nominalGdpUsdBillions ?? own.reduce((n, r) => n + r.gdp, 0);
  return {
    factories: Math.max(authored(input, 'factory'), Math.ceil(population / 2_000_000) + Math.ceil(gdp / 100) + 4),
    universities: Math.max(authored(input, 'university'), Math.ceil(population / 5_000_000) + Math.ceil(gdp / 250) + 3),
    ports: coast(input)
      ? Math.max(authored(input, 'port'), Math.ceil(population / 20_000_000) + Math.ceil(gdp / 200) + 2)
      : authored(input, 'port'),
  };
}

/** Scorte/tecnologie iniziali validate: stock finiti e non negativi clampati
 * alla capacità di stoccaggio, tecnologie note e disponibili alla data.
 * Restituisce `undefined` se non resta nulla di utilizzabile: in quel caso la
 * semina materiale resta quella deterministica. */
export function sanitizeInitialResources(raw: unknown, input: CountryProfileInput): CountryInitialResources | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const account = materialAccount(input);
  const capacity = account ? storageCapacity(account) : undefined;
  const resources: CountryInitialResources = {};
  for (const kind of ['food', 'clothing', 'weapons', 'fuel'] as const) {
    const amount = value[kind];
    if (!Number.isFinite(Number(amount)) || Number(amount) < 0) continue;
    const cap = capacity?.[kind];
    const bounded = cap === undefined ? Number(amount) : Math.min(Number(amount), cap);
    resources[kind] = Math.round(bounded * 1000) / 1000;
  }
  if (Number.isFinite(Number(value.research)) && Number(value.research) >= 0) {
    resources.research = Math.round(Math.min(Number(value.research), initialResearchCap(account)) * 1000) / 1000;
  }
  if (Array.isArray(value.technologies)) {
    const requested = value.technologies.filter((id): id is string => typeof id === 'string' && technologyAvailableAt(id, input.startDate));
    if (requested.length > 0) resources.technologies = closeTechnologySet([...new Set(requested)]);
  }
  const empty = resources.food === undefined && resources.clothing === undefined && resources.weapons === undefined
    && resources.fuel === undefined && resources.research === undefined && !resources.technologies?.length;
  return empty ? undefined : resources;
}

/** These are explicit approximate start-year estimates, NOT precise inventory records.
 * USA personnel: DoD historical manpower (FY2000 ~1.38m active, ~0.87m reserve).
 * BIH: post-Dayton separate forces ~30k around 2000; integrated 2024 AF ~9k.
 * Budget/readiness/training are conservative gameplay estimates, marked medium.
 * Compatibility fallback for deterministic legacy/NPC profiles only: never
 * seeds the normal LLM bootstrap or acts as an authoritative completion anchor.
 * Missing entries are normal; do not propagate these to other years. */
function legacyHistoricalAnchor(input: CountryProfileInput) {
  const year = Number(input.startDate.slice(0, 4));
  if (input.polityId === 'USA' && year === 2000) return { active: 1_384_000, reserve: 865_000, size: 8000, defence: 3, tax: 28, expenses: 29, ready: 78, stability: 76, tension: 24 };
  if (input.polityId === 'BIH' && year === 2000) return { active: 30_000, reserve: 40_000, size: 2500, defence: 5, tax: 30, expenses: 34, ready: 42, stability: 40, tension: 62 };
  if (input.polityId === 'BIH' && year === 2024) return { active: 9000, reserve: 0, size: 2250, defence: 1, tax: 32, expenses: 35, ready: 48, stability: 51, tension: 48 };
  return null;
}

export function buildCountryInitialProfile(
  input: CountryProfileInput,
  options: { legacyHistoricalAnchors?: boolean; boundInferredInfrastructure?: boolean } = {},
): CountryInitialProfile {
  const account = WorldStateEngine.accounts(input.regions, { modernFacts: input.startDate.startsWith('2024-'), startDate: input.startDate })[input.polityId];
  if (!account) throw new Error('Profile requires an owned region');
  const known = options.legacyHistoricalAnchors === false ? null : legacyHistoricalAnchor(input);
  const macro = openingMacroPolicy(input);
  const population = macro?.population ?? referencePopulationForDate(input.polityId, input.startDate) ?? account.population;
  const gdp = macro?.nominalGdpUsdBillions ?? referenceGdpUsdBillionsForDate(input.polityId, input.startDate) ?? account.nominalGdpUsdBillions;
  const doctrine = militaryManpower({ population, formations: account.forces, mobilizedFormations: 0, epoch: epochForDate(input.startDate) });
  // Cap generic estimates by demography: sparse map armies cannot consume a small country's population.
  const authoredFormations = authoredFormationsFloor(input);
  let active = Math.floor(Math.min(population * 0.03, known?.active ?? doctrine.activePersonnel));
  // A populated authored company needs at least one person. Impossible tiny
  // synthetic maps retain empty organizations, never invented population.
  if (active < authoredFormations) active = authoredFormations <= Math.floor(population * 0.05) ? authoredFormations : 0;
  const size = Math.max(1, Math.min(active || 1, known?.size ?? Math.min(20000, Math.max(500, Math.round(Math.sqrt(population) * 2)))));
  const formations = Math.max(authoredFormations, active > 0 ? Math.ceil(active / size) : 0);
  // Nessun fallback implicito a zero: `null` = serie storica mancante. Il
  // profilo deterministico usa 0 solo come segnaposto dichiarato in provenance.
  const referenceDebt = referenceDebtToGdpPctForDate(input.polityId, input.startDate);
  const debt = referenceDebt ?? 0;
  const tax = known?.tax ?? account.taxRatePct ?? 9;
  const defence = known?.defence ?? account.defenceBurdenPct;
  const readiness = known?.ready ?? Math.max(15, Math.min(80, Math.round(25 + Math.log10(Math.max(gdp / Math.max(population, 1) * 1e9, 1)) * 7)));
  const equipment = arsenalSeedUnits(epochForDate(input.startDate), formations, 0);
  if (Number(input.startDate.slice(0, 4)) < 1940) delete equipment.apc;
  else if (equipment.apc) equipment.apc = Math.min(equipment.apc, Math.floor(active / 10));
  equipment.fucili = Math.round(active * individualWeaponShareFor(epochForDate(input.startDate)));
  const caps = infrastructureCaps(input);
  const boundInferred = macro !== null || options.boundInferredInfrastructure === true;
  return {
    version: 1, polityId: input.polityId, startDate: input.startDate, population,
    ...(macro ? { openingPolicy: macro.id } : {}),
    economy: macro ? calibratedOpeningEconomy(macro)
      : { nominalGdpUsdBillions: gdp, debtRatioPct: debt, treasuryUsdBillions: Math.max(0.005, round(gdp * 0.02)), taxRatePct: tax, monthlyRevenue: round(gdp * tax / 1200), monthlyExpenses: round(known ? gdp * known.expenses / 1200 : account.monthlyExpenses) },
    military: { activePersonnel: active, reservePersonnel: Math.round(Math.min(Math.max(0, population * 0.15 - active), known?.reserve ?? doctrine.reservePersonnel)), formations, averageFormationSize: formations ? active / formations : 0, readinessPct: readiness, defenceBurdenPct: defence, equipmentProfile: equipment, trainingPct: readiness, qualityPct: readiness, logisticsPct: readiness },
    society: { stability: known?.stability ?? account.stability, socialTension: known?.tension ?? account.socialTension },
    infrastructure: {
      // I tetti includono sempre l'inventario authored. Si limita solo la
      // capacità inferita, per non perdere tutto il profilo calibrato.
      factories: boundInferred ? Math.min(account.factories, caps.factories) : account.factories,
      ports: Math.min(account.ports, caps.ports),
      universities: boundInferred ? Math.min(account.universities, caps.universities) : account.universities,
    },
    mapBaseline: { gdp: account.gdp, militaryPower: account.militaryPower, forces: authored(input, 'army') + authored(input, 'battalion') + authored(input, 'fleet') + authored(input, 'missile'), factories: authored(input, 'factory'), ports: authored(input, 'port'), universities: authored(input, 'university'), mobilized: account.mobilized, stability: account.stability, socialTension: account.socialTension },
    provenance: {
      source: known || referenceGdpUsdBillionsForDate(input.polityId, input.startDate) !== null ? 'historical+map' : 'deterministic',
      generatedAt: new Date().toISOString(),
      confidence: known ? 'medium' : 'low',
      notes: ['Map inventory is authoritative; initial rates/coverage are estimates, not precise historical inventories.',
        ...(macro ? ['Popolazione e quadro finanziario: calibrazione esplicita di gameplay del preset, non serie storiche.']
          : referenceDebt === null ? ['No date-correct debt observation: deterministic zero-debt fallback, not evidence of absence.'] : []),
      ],
      // C9 — Profilo interamente deterministico: ogni sezione lo dichiara, così
      // il Dossier non la presenta come stima del paese.
      sections: {
        economy: { source: macro ? 'preset-calibrato' : 'fallback-deterministico', fallbackFields: [], repairedFields: [] },
        'national-state': { source: 'fallback-deterministico', fallbackFields: [], repairedFields: [] },
        'military-resources': { source: 'fallback-deterministico', fallbackFields: [], repairedFields: [] },
      },
    },
  };
}

/** Ripiego d'avvio: stessi controlli del profilo stimato, mai dati LLM parziali. */
export function buildValidatedBootstrapFallback(input: CountryProfileInput): CountryInitialProfile | null {
  if (!input.regions.some(region => region.owner === input.polityId)) return null;
  const profile = buildCountryInitialProfile(input, { legacyHistoricalAnchors: false, boundInferredInfrastructure: true });
  profile.provenance.notes.push('Stima del modello non utilizzabile: valori deterministici del motore, non una ricostruzione storica verificata.');
  return validateCountryInitialProfile(profile, input);
}

const ADMISSION_YEAR: Record<string, number> = { fucili: 0, apc: 1940, carri_3: 1975, carri_4: 2015,
  artiglieria: 1940, mlrs: 1940, sam_corto: 1960, sam_lungo: 1980, caccia_3: 1960, caccia_4: 1975,
  caccia_5: 2005, bombardieri: 1950, trasporto: 1940, elicotteri: 1965, aew: 1970,
  pattugliatori: 1940, corvette: 1960, fregate: 1970, cacciatorpediniere: 1980, sottomarini: 1960,
  portaerei: 1960, missili_corto: 1960, missili_medio: 1970, cruise: 1980, antinave: 1960,
  ipersonici: 2020, droni_ricognizione: 1995, droni_attacco: 2005, droni_kamikaze: 2010,
  droni_navali: 2020, sciame: 2025 };

/** Validazione per sezione: riusata sia dal firewall finale sia dalla
 * composizione per sezioni, così le due strade non possono divergere. */
function validEconomySection(e: unknown): e is CountryInitialProfile['economy'] {
  if (!e || typeof e !== 'object') return false;
  const v = e as CountryInitialProfile['economy'];
  return [v.nominalGdpUsdBillions, v.debtRatioPct, v.treasuryUsdBillions, v.taxRatePct, v.monthlyRevenue, v.monthlyExpenses].every(positive)
    && v.nominalGdpUsdBillions > 0 && v.nominalGdpUsdBillions <= 1_000_000
    && v.debtRatioPct <= 250
    && v.treasuryUsdBillions <= Math.max(0.01, v.nominalGdpUsdBillions * 0.5)
    && v.taxRatePct <= 60
    && Math.abs(v.monthlyRevenue - v.nominalGdpUsdBillions * v.taxRatePct / 1200) <= Math.max(0.00001, v.monthlyRevenue * 0.02)
    && v.monthlyExpenses * 12 <= v.nominalGdpUsdBillions * 0.8;
}

/** Diagnostica server-side (nessun dato sensibile): motivo del rifiuto della
 *  sezione militare, senza esporre prompt/body/chiavi. `null` = valida. */
export type MilitaryValidationReason =
  | 'invalid_shape' | 'personnel_not_integer' | 'active_share_exceeded' | 'total_personnel_exceeded'
  | 'invalid_formations' | 'personnel_formation_ratio' | 'invalid_percentage' | 'invalid_defence_burden'
  | 'invalid_equipment' | 'crew_exceeds_active';

/** Tetto della difesa/bilancio: unica fonte per firewall e vincoli delle stime. */
export const MAX_DEFENCE_BURDEN_PCT = 30;
/** Tetti demografici del firewall: quota di attivi e totale attivi + riserva. */
const maxActivePersonnelFor = (population: number) => population * 0.05;
const maxTotalPersonnelFor = (population: number) => population * 0.2;
/** Tetto delle formazioni come lo applica il firewall: pavimento dichiarato di
 * 1000, poi le formazioni di TERRA authored (armate + battaglioni). Flotta e
 * missili sono oggetti di mappa ma non formazioni di manovra: il totale di
 * mappa (`mapBaseline.forces`) non è questo tetto. */
function formationsCap(input: CountryProfileInput): number {
  return Math.max(1000, authoredFormationsFloor(input));
}

/** Pavimento delle formazioni di TERRA authored (armate + battaglioni): gli
 * oggetti di mappa dichiarano almeno queste formazioni. Stesso conteggio del
 * tetto del firewall (`formationsCap`), usato anche per rifiutare una stima
 * NPC che ne propone meno. Non è una regola del percorso del giocatore. */
export function authoredFormationsFloor(input: CountryProfileInput): number {
  return authored(input, 'army') + authored(input, 'battalion');
}

/** Unico punto che decide la validità militare: `validMilitarySection` vi delega,
 *  così firewall finale e composizione per sezioni non possono divergere. */
export function militaryValidationReason(m: unknown, input: CountryProfileInput, population: number): MilitaryValidationReason | null {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return 'invalid_shape';
  const v = m as CountryInitialProfile['military'];
  if (![v.activePersonnel, v.reservePersonnel, v.formations, v.averageFormationSize].every(positive)) return 'invalid_shape';
  if (![v.activePersonnel, v.reservePersonnel, v.formations].every(Number.isInteger)) return 'personnel_not_integer';
  if (v.activePersonnel > maxActivePersonnelFor(population)) return 'active_share_exceeded';
  if (v.activePersonnel + v.reservePersonnel > maxTotalPersonnelFor(population)) return 'total_personnel_exceeded';
  if (v.formations > formationsCap(input)
    || (v.activePersonnel > 0 && (v.formations < 1 || v.activePersonnel / v.formations < 1 || v.activePersonnel / v.formations > 50_000))) return 'invalid_formations';
  if (v.activePersonnel === 0 && v.formations > authoredFormationsFloor(input)) return 'invalid_formations';
  if (Math.abs(v.activePersonnel - v.formations * v.averageFormationSize) > 1) return 'personnel_formation_ratio';
  if (![v.readinessPct, v.defenceBurdenPct, v.trainingPct, v.qualityPct, v.logisticsPct].every(pct)) return 'invalid_percentage';
  if (v.defenceBurdenPct > MAX_DEFENCE_BURDEN_PCT) return 'invalid_defence_burden';
  if (!v.equipmentProfile || typeof v.equipmentProfile !== 'object' || Array.isArray(v.equipmentProfile)) return 'invalid_equipment';
  let crew = 0;
  for (const [id, quantity] of Object.entries(v.equipmentProfile)) {
    const spec = equipmentById(id);
    if (!spec || ADMISSION_YEAR[id] === undefined || Number(input.startDate.slice(0, 4)) < ADMISSION_YEAR[id]
      || !positive(quantity) || !Number.isInteger(quantity) || quantity > Math.max(100, v.activePersonnel * 2)
      || ((spec.domain === 'mare' || id === 'droni_navali') && quantity > 0 && !coast(input))) return 'invalid_equipment';
    if (spec.domain === 'aria' && quantity > Math.max(20, v.activePersonnel / 100)) return 'invalid_equipment';
    if (id !== 'fucili' && spec.domain === 'terra' && quantity > Math.max(10, v.activePersonnel / 2)) return 'invalid_equipment';
    crew += (EQUIPMENT_CREW[id] || 0) * quantity;
  }
  return crew > v.activePersonnel ? 'crew_exceeds_active' : null;
}

function validMilitarySection(m: unknown, input: CountryProfileInput, population: number): m is CountryInitialProfile['military'] {
  return militaryValidationReason(m, input, population) === null;
}

/** ID di equipaggiamento ammessi alla data e nella geografia: epoca (catalogo)
 *  e assenza di asset esclusivamente navali per un paese senza costa. */
function allowedEquipmentIds(input: CountryProfileInput): string[] {
  return equipmentIdsAllowedAt(input.startDate, !coast(input));
}

/** ID di equipaggiamento ammessi a una data e in una geografia dichiarata,
 * dall'unica tabella di ammissione della validazione. Adattatore per le stime
 * NPC, che non hanno le regioni del mondo: il prompt non deve promettere ID
 * che il firewall poi rifiuta (epoca e assenza di costa). */
export function equipmentIdsAllowedAt(startDate: string, landlocked = false): string[] {
  const year = Number(startDate.slice(0, 4));
  return EQUIPMENT_CATALOG
    .filter(spec => ADMISSION_YEAR[spec.id] !== undefined && year >= ADMISSION_YEAR[spec.id])
    .filter(spec => !landlocked || (spec.domain !== 'mare' && spec.id !== 'droni_navali'))
    .map(spec => spec.id);
}

/** Vincoli REALI della stima militare di una polity, calcolati con gli stessi
 * helper della validazione: il prompt non promette tetti che il firewall poi
 * rifiuta e non usa il totale di mappa come se fosse un tetto. `population` è
 * quella del profilo deterministico. Task 2 li calcola dalle regioni e li
 * passa in `NpcEstimateBasis`. */
export interface MilitaryEstimateConstraints {
  population: number;
  /** Geografia della validazione: costa marina reale, non il flag di provincia. */
  landlocked: boolean;
  maxActivePersonnel: number;
  maxTotalPersonnel: number;
  /** Pavimento authored (armate + battaglioni): gli oggetti di mappa
   *  dichiarano almeno queste formazioni di terra. */
  minFormations: number;
  /** Tetto delle formazioni: armate + battaglioni (pavimento 1000). */
  maxFormations: number;
  maxDefenceBurdenPct: number;
  /** ID ammessi a data e geografia, dalla stessa tabella del firewall. */
  allowedEquipmentIds: string[];
}

export function militaryEstimateConstraints(input: CountryProfileInput, population: number): MilitaryEstimateConstraints {
  const total = Number.isFinite(population) ? Math.max(0, Math.floor(population)) : 0;
  const landlocked = !coast(input);
  return {
    population: total,
    landlocked,
    maxActivePersonnel: Math.floor(maxActivePersonnelFor(total)),
    maxTotalPersonnel: Math.floor(maxTotalPersonnelFor(total)),
    minFormations: authoredFormationsFloor(input),
    maxFormations: formationsCap(input),
    maxDefenceBurdenPct: MAX_DEFENCE_BURDEN_PCT,
    allowedEquipmentIds: equipmentIdsAllowedAt(input.startDate, landlocked),
  };
}

/** Limite per singola voce, allineato al validator: oltre → clamp, mai fail. */
function equipmentQuantityLimit(id: string, domain: string, activePersonnel: number): number {
  const general = Math.max(100, Math.floor(activePersonnel * 2));
  if (domain === 'aria') return Math.min(general, Math.max(20, Math.floor(activePersonnel / 100)));
  if (id !== 'fucili' && domain === 'terra') return Math.min(general, Math.max(10, Math.floor(activePersonnel / 2)));
  return general;
}

/** Normalizza SOLO struttura ed equipaggiamento: ID ignoti/fuori epoca/navali in
 *  paese senza costa vengono scartati (mai convertiti per supposizione), le
 *  quantità eccedenti clampate. Non inventa mai personale o forza. */
function sanitizeMilitaryEquipmentProfile(raw: unknown, input: CountryProfileInput, activePersonnel: number): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const year = Number(input.startDate.slice(0, 4));
  const coastal = coast(input);
  const profile: Record<string, number> = {};
  for (const [id, rawQuantity] of Object.entries(raw as Record<string, unknown>)) {
    const spec = equipmentById(id);
    if (!spec || ADMISSION_YEAR[id] === undefined || year < ADMISSION_YEAR[id]) continue;
    if ((spec.domain === 'mare' || id === 'droni_navali') && !coastal) continue;
    const quantity = Math.floor(Number(rawQuantity));
    if (!Number.isFinite(quantity) || quantity <= 0) continue;
    profile[id] = Math.min(quantity, equipmentQuantityLimit(id, spec.domain, activePersonnel));
  }
  return profile;
}

/** Se l'equipaggio supera gli effettivi, riduce in modo deterministico le
 *  quantità (id ordinati) fino a rientrare. Non aumenta mai activePersonnel. */
function clampEquipmentCrew(profile: Record<string, number>, activePersonnel: number): Record<string, number> {
  const totalCrew = () => Object.entries(profile).reduce((sum, [id, quantity]) => sum + (EQUIPMENT_CREW[id] || 0) * quantity, 0);
  if (totalCrew() <= activePersonnel) return profile;
  for (const id of Object.keys(profile).sort()) {
    const perUnit = EQUIPMENT_CREW[id] || 0;
    if (perUnit <= 0) continue;
    const excess = totalCrew() - activePersonnel;
    if (excess <= 0) break;
    profile[id] -= Math.min(profile[id], Math.ceil(excess / perUnit));
    if (profile[id] <= 0) delete profile[id];
  }
  return profile;
}

/** Campi militari FONDAMENTALI: veri numeri JSON, interi e non negativi. Niente
 *  coercizione (`"45000"` o `45000.8` non diventano 45000): fail-closed. */
const strictNonNegativeInteger = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && Number.isInteger(value)
    ? value
    : null;

/** Pipeline militare: raw LLM → normalizzazione SOLO di struttura/equipment/
 *  derivati → validazione. Personale, formazioni e percentuali restano valori
 *  grezzi: se non sono già conformi, `militaryValidationReason` li rifiuta. */
function normalizeMilitarySection(raw: unknown, input: CountryProfileInput, population: number): CountryInitialProfile['military'] | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  const activePersonnel = strictNonNegativeInteger(v.activePersonnel);
  const reservePersonnel = strictNonNegativeInteger(v.reservePersonnel);
  const formations = strictNonNegativeInteger(v.formations);
  if (activePersonnel === null || reservePersonnel === null || formations === null) return null;
  // `averageFormationSize` non è più stimato dall'LLM: derivato qui.
  // Le percentuali passano grezze: `Number(...)`/coercizione sono VIETATE.
  return {
    activePersonnel,
    reservePersonnel,
    formations,
    averageFormationSize: formations > 0 ? activePersonnel / formations : 0,
    readinessPct: v.readinessPct as number,
    defenceBurdenPct: v.defenceBurdenPct as number,
    trainingPct: v.trainingPct as number,
    qualityPct: v.qualityPct as number,
    logisticsPct: v.logisticsPct as number,
    equipmentProfile: clampEquipmentCrew(sanitizeMilitaryEquipmentProfile(v.equipmentProfile, input, activePersonnel), activePersonnel),
  };
}

/** Campi portanti dell'economia: se anche uno solo viene dal profilo
 * deterministico, la sezione non è una stima del paese (C9). I flussi
 * secondari (`monthlyExpenses`) e il valore derivato `monthlyRevenue` invece
 * si possono riparare restando dichiarati nella provenienza. */
const ECONOMY_CORE_FIELDS = ['nominalGdpUsdBillions', 'debtRatioPct', 'taxRatePct', 'treasuryUsdBillions'];

/** Composizione per campo dell'economia: riferimento storico > stima LLM
 * valida > fallback del singolo campo. Un campo incoerente non scarta gli
 * altri (es. un `monthlyExpenses` assurdo non perde un debito LLM valido).
 * `fallbackFields` elenca i campi che NON sono una stima, ma il valore
 * deterministico: è la sola grandezza con cui il bootstrap può dichiarare il
 * profilo «llm-estimate» senza spacciare un default per un dato (C9).
 * `monthlyRevenue` non è un fatto: se incoerente si ricalcola da PIL ×
 * aliquota e non conta come fallback. */
function mergeEconomySection(raw: unknown, fallback: CountryInitialProfile['economy'], gdp: number | null, debt: number | null): { economy: CountryInitialProfile['economy']; fallbackFields: string[] } {
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Partial<CountryInitialProfile['economy']>;
  const fallbackFields: string[] = [];
  const nominalGdpUsdBillions = gdp !== null ? gdp
    : positive(r.nominalGdpUsdBillions) && r.nominalGdpUsdBillions > 0 && r.nominalGdpUsdBillions <= 1_000_000
      ? r.nominalGdpUsdBillions : (fallbackFields.push('nominalGdpUsdBillions'), fallback.nominalGdpUsdBillions);
  const debtRatioPct = debt !== null ? debt
    : positive(r.debtRatioPct) && r.debtRatioPct <= 250 ? r.debtRatioPct : (fallbackFields.push('debtRatioPct'), fallback.debtRatioPct);
  const taxRatePct = positive(r.taxRatePct) && r.taxRatePct <= 60 ? r.taxRatePct : (fallbackFields.push('taxRatePct'), fallback.taxRatePct);
  const treasuryUsdBillions = positive(r.treasuryUsdBillions) && r.treasuryUsdBillions <= Math.max(0.01, nominalGdpUsdBillions * 0.5)
    ? r.treasuryUsdBillions : (fallbackFields.push('treasuryUsdBillions'), fallback.treasuryUsdBillions);
  // Revenue: se incoerente con PIL/aliquota finali si ricalcola SOLO revenue.
  const idealRevenue = nominalGdpUsdBillions * taxRatePct / 1200;
  const monthlyRevenue = positive(r.monthlyRevenue) && Math.abs(r.monthlyRevenue - idealRevenue) <= Math.max(0.00001, r.monthlyRevenue * 0.02)
    ? r.monthlyRevenue : round(idealRevenue);
  const monthlyExpenses = positive(r.monthlyExpenses) && r.monthlyExpenses * 12 <= nominalGdpUsdBillions * 0.8
    ? r.monthlyExpenses : (fallbackFields.push('monthlyExpenses'), fallback.monthlyExpenses);
  return { fallbackFields, economy: {
    nominalGdpUsdBillions,
    debtRatioPct,
    treasuryUsdBillions: Math.min(treasuryUsdBillions, Math.max(0.01, nominalGdpUsdBillions * 0.5)),
    taxRatePct,
    monthlyRevenue,
    monthlyExpenses: Math.min(monthlyExpenses, nominalGdpUsdBillions * 0.8 / 12),
  } };
}

/** Primo campo dell'economia composta che non passa la coerenza: serve al
 *  messaggio d'errore, che deve dire quale campo e non solo «non valida». */
function economyCoherenceProblem(e: CountryInitialProfile['economy']): string | null {
  if (!(e.nominalGdpUsdBillions > 0)) return 'nominalGdpUsdBillions';
  if (!(e.debtRatioPct <= 250)) return 'debtRatioPct';
  if (!(e.taxRatePct <= 60)) return 'taxRatePct';
  if (!(e.treasuryUsdBillions <= Math.max(0.01, e.nominalGdpUsdBillions * 0.5))) return 'treasuryUsdBillions';
  if (Math.abs(e.monthlyRevenue - e.nominalGdpUsdBillions * e.taxRatePct / 1200) > Math.max(0.00001, e.monthlyRevenue * 0.02)) return 'monthlyRevenue';
  if (e.monthlyExpenses * 12 > e.nominalGdpUsdBillions * 0.8) return 'monthlyExpenses';
  return null;
}

function validSocietySection(s: unknown): s is CountryInitialProfile['society'] {
  if (!s || typeof s !== 'object') return false;
  const v = s as CountryInitialProfile['society'];
  return pct(v.stability) && pct(v.socialTension);
}

function validInfrastructureSection(i: unknown, input: CountryProfileInput): i is CountryInitialProfile['infrastructure'] {
  if (!i || typeof i !== 'object') return false;
  const v = i as CountryInitialProfile['infrastructure'];
  if (!(['factories', 'ports', 'universities'] as const).every(key => positive(v[key]) && Number.isInteger(v[key]))) return false;
  const caps = infrastructureCaps(input);
  return v.factories >= authored(input, INFRA_OBJECT_TYPE.factories) && v.factories <= caps.factories
    && v.ports >= authored(input, INFRA_OBJECT_TYPE.ports) && v.ports <= caps.ports
    && v.universities >= authored(input, INFRA_OBJECT_TYPE.universities) && v.universities <= caps.universities;
}

/** Strict all-or-fallback validation, before any persistence or stock initialization. */
/** L'epoca della mappa: quella dichiarata dal chiamante (calcolata sulle
 * regioni grezze) o, per i chiamanti diretti, quella dedotta dalle regioni. */
function mapIsModernFor(input: CountryProfileInput): boolean {
  return input.mapIsModern ?? mapPopulationsAreModern(input.regions);
}

/** Strict all-or-fallback validation, before any persistence or stock initialization. */
export function validateCountryInitialProfile(raw: unknown, input: CountryProfileInput): CountryInitialProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as CountryInitialProfile;
  if (p.version !== 1 || p.polityId !== input.polityId || p.startDate !== input.startDate) return null;
  const macro = openingMacroPolicy(input);
  if (p.openingPolicy !== macro?.id) return null;
  const referencePopulation = macro?.population ?? referencePopulationForDate(input.polityId, input.startDate);
  const mapPopulation = input.regions.filter(r => r.owner === input.polityId).reduce((n, r) => n + r.population, 0);
  // Popolazione: riferimento storico autorevole; senza di esso una stima LLM
  // deve essere plausibile e, **se la mappa è l'ancora moderna**, distinguibile
  // da quel valore. Per le fonti deterministiche il totale di mappa resta il
  // fallback dichiarato.
  if (referencePopulation !== null) {
    if (p.population !== referencePopulation) return null;
  } else {
    if (p.provenance?.source === 'llm-estimate'
      ? historicalPopulationEstimate(p.population, mapPopulation, input.startDate, mapIsModernFor(input), input.polityId) === null
      : plausiblePopulation(p.population, mapPopulation) === null) return null;
  }
  const { economy: e, military: m, society: s, infrastructure: i } = p;
  const own = input.regions.filter(r => r.owner === input.polityId);
  if (!e || !m || !s || !i || !p.provenance || !p.mapBaseline
    || !['gdp', 'militaryPower', 'forces', 'factories', 'ports', 'universities', 'mobilized', 'stability', 'socialTension'].every(key => positive(p.mapBaseline[key as keyof typeof p.mapBaseline]))) return null;
  if (!validEconomySection(e) || !validMilitarySection(m, input, p.population) || !validSocietySection(s) || !validInfrastructureSection(i, input)) return null;
  if (macro && Object.entries(calibratedOpeningEconomy(macro)).some(([key, value]) => e[key as keyof typeof e] !== value)) return null;
  if (p.mapBaseline.gdp !== own.reduce((sum, r) => sum + r.gdp, 0)
    || p.mapBaseline.militaryPower !== own.reduce((sum, r) => sum + r.militaryPower, 0)) return null;
  // GDP estimates have a conservative demographic envelope, never arbitrary trillions for microstates.
  const referenceGdp = referenceGdpUsdBillionsForDate(input.polityId, input.startDate);
  if (referenceGdp === null && p.provenance.source === 'llm-estimate' && e.nominalGdpUsdBillions * 1e9 / Math.max(p.population, 1) > 250_000) return null;
  if (!['deterministic', 'historical+map', 'llm-estimate'].includes(p.provenance.source) || !['low', 'medium', 'high'].includes(p.provenance.confidence) || !Number.isFinite(Date.parse(p.provenance.generatedAt)) || !Array.isArray(p.provenance.notes) || !p.provenance.notes.every(n => typeof n === 'string' && n.length <= 1000)) return null;
  // Provenienza per sezione (C9): facoltativa per i profili salvati prima del
  // fix, ma se presente deve essere leggibile senza fidarsi del salvataggio.
  if (p.provenance.sections !== undefined) {
    const sections = p.provenance.sections;
    const valid = sections && typeof sections === 'object' && !Array.isArray(sections)
      && (['economy', 'national-state', 'military-resources'] as const).every(section => {
        const record = sections[section];
        return record === undefined || (record && typeof record === 'object'
          && (record.source === 'llm-estimate' || record.source === 'fallback-deterministico'
            || (section === 'economy' && macro && record.source === 'preset-calibrato'))
          && Array.isArray(record.fallbackFields) && record.fallbackFields.every(f => typeof f === 'string')
          && Array.isArray(record.repairedFields) && record.repairedFields.every(f => typeof f === 'string'));
      });
    if (!valid) return null;
  }
  // Sezione risorse opzionale: `undefined` = semina deterministica. Se presente,
  // niente stock negativi/enormi, solo tecnologie note e non anacronistiche.
  if (p.resources !== undefined) {
    const r = p.resources;
    if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
    const account = materialAccount(input);
    const capacity = account ? storageCapacity(account) : undefined;
    for (const kind of ['food', 'clothing', 'weapons', 'fuel'] as const) {
      const amount = r[kind];
      if (amount === undefined) continue;
      const cap = capacity?.[kind];
      if (!positive(amount) || (cap !== undefined && amount > cap * 1.5 + 1)) return null;
    }
    if (r.research !== undefined && (!positive(r.research) || r.research > initialResearchCap(account))) return null;
    if (r.technologies !== undefined && (!Array.isArray(r.technologies)
      || !r.technologies.every(id => typeof id === 'string' && technologyAvailableAt(id, input.startDate)))) return null;
  }
  return p;
}

/** Nota che accompagna una stima NPC accettata: un valore aggregato del
 * simulatore, mai un inventario di campo verificato. */
export const NPC_MILITARY_ESTIMATE_NOTE = 'Profilo militare iniziale stimato come valore aggregato del simulatore (non un inventario verificato): difesa e bilancio restano quelli del preset.';

/**
 * Adattatore delle stime NPC alla pipeline militare esistente (fase B): riusa
 * `normalizeMilitarySection`, `militaryValidationReason` e
 * `validateCountryInitialProfile`, sostituendo SOLO la sezione militare.
 *
 * Conserva tutto ciò che è authored o già determinato dal motore: economia,
 * società, infrastrutture, risorse, ancore di mappa, note e sezioni civili.
 * `defenceBurdenPct` resta il valore del profilo di base, così una stima non
 * sposta le voci di bilancio. `null` = riga rifiutata: il chiamante tiene il
 * profilo deterministico, senza inventare valori mancanti.
 */
export function withNpcMilitaryEstimate(
  base: CountryInitialProfile,
  raw: unknown,
  input: CountryProfileInput,
  note: string = NPC_MILITARY_ESTIMATE_NOTE,
): CountryInitialProfile | null {
  if (!base || typeof base !== 'object' || !raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (base.polityId !== input.polityId || base.startDate !== input.startDate) return null;
  const row = raw as Record<string, unknown>;
  // Una riga che dichiara un polityId deve dichiarare QUESTA polity: un ID
  // estraneo non si applica alla base nemmeno se il corpo militare è conforme.
  // Normalizzazione identica a quella del parser (spazi e maiuscole).
  if ('polityId' in row) {
    const declared = typeof row.polityId === 'string' ? row.polityId.trim().toUpperCase() : '';
    if (!declared || declared !== String(input.polityId).trim().toUpperCase()) return null;
  }
  // Tollera sia la riga del prompt (`{ military: … }`) sia la sezione nuda.
  const wrapped = row.military;
  const section = wrapped && typeof wrapped === 'object' && !Array.isArray(wrapped) ? wrapped : raw;
  // `equipmentProfile` deve essere presente e un oggetto: un campo mancante o
  // malformato è una riga rotta, non «nessun mezzo». Un oggetto vuoto è una
  // scelta esplicita e valida. Il controllo sta QUI e non in
  // `normalizeMilitarySection`, che è condiviso col percorso del giocatore.
  const equipmentProfile = (section as Record<string, unknown>).equipmentProfile;
  if (!equipmentProfile || typeof equipmentProfile !== 'object' || Array.isArray(equipmentProfile)) return null;
  const normalized = normalizeMilitarySection(section, input, base.population);
  if (!normalized) return null;
  // Gli oggetti di mappa authored (armate + battaglioni) dichiarano un
  // pavimento di formazioni: una stima che ne propone meno contraddice il
  // preset. Regola SOLO della stima NPC: `militaryValidationReason` resta
  // invariato per il percorso del giocatore.
  if (normalized.formations < authoredFormationsFloor(input)) return null;
  // La difesa/bilancio è authored: la stima non può spostare le voci di bilancio.
  const military = { ...normalized, defenceBurdenPct: base.military.defenceBurdenPct };
  if (militaryValidationReason(military, input, base.population) !== null) return null;
  const previous = base.provenance.sections?.['military-resources'];
  const sections = {
    ...(base.provenance.sections ?? {}),
    'military-resources': {
      source: 'llm-estimate' as const,
      // `defenceBurdenPct` non è una stima: il valore resta quello authored.
      // Va in testa perché il tetto della lista non può troncarlo; il
      // dedupe resta di `boundedProvenanceFields` (una sola fonte).
      fallbackFields: boundedProvenanceFields(['defenceBurdenPct', ...(previous?.fallbackFields ?? [])]),
      repairedFields: [] as string[],
    },
  };
  // Riapplicare la stessa stima non duplica la nota di provenienza.
  const notes = base.provenance.notes.includes(note)
    ? [...base.provenance.notes]
    : [...base.provenance.notes, note];
  const candidate: CountryInitialProfile = {
    ...base,
    military,
    provenance: { ...base.provenance, notes, sections },
  };
  return validateCountryInitialProfile(candidate, input) ? candidate : null;
}

/** Etichette leggibili delle sezioni, per il Dossier e il Consigliere. */
const COUNTRY_PROFILE_SECTION_LABEL: Record<CountryProfileSection, string> = {
  economy: 'economia',
  'national-state': 'stato nazionale',
  'military-resources': 'militare e risorse',
};

/** Review finale (item 8) — Le liste di campi finiscono nella prosa del Dossier
 *  e del Consigliere (e quindi nel prompt): si limitano come le note. Un modello
 *  che restituisce trenta campi con nomi lunghi non deve allargare il prompt né
 *  ripetere lo stesso nome. */
export const PROVENANCE_FIELD_LIST_MAX = 8;
export const PROVENANCE_FIELD_NAME_MAX = 40;

/** Vista limitata e deduplicata di una lista di campi di provenienza. */
export function boundedProvenanceFields(fields: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of fields ?? []) {
    const field = String(raw).trim().slice(0, PROVENANCE_FIELD_NAME_MAX);
    if (!field || seen.has(field)) continue;
    seen.add(field);
    out.push(field);
    if (out.length >= PROVENANCE_FIELD_LIST_MAX) break;
  }
  return out;
}

/**
 * Riga delle note per una sezione, **derivata dal dato strutturato**: la lista
 * dei campi ha una sola fonte (C9 round 2). Il formato resta quello che il
 * lettore legacy di `countryProfileSections` riconosce.
 */
function sectionProvenanceNote(section: CountryProfileSection, record: CountryProfileSectionProvenance): string {
  const fallbackFields = boundedProvenanceFields(record.fallbackFields);
  const repairedFields = boundedProvenanceFields(record.repairedFields);
  const details = record.source === 'fallback-deterministico'
    ? (fallbackFields.length ? ` (${fallbackFields.join(', ')})` : '')
    : (repairedFields.length ? ` (campi deterministici riparati: ${repairedFields.join(', ')})` : '');
  return `${section}: ${record.source}${details}`;
}

/**
 * Provenienza per sezione del profilo iniziale (C9). Preferisce il dato
 * strutturato; per i profili salvati prima del fix lo ricava dalle note, che
 * già dichiaravano `economy: fallback-deterministico (campi)`.
 */
export function countryProfileSections(
  profile: CountryInitialProfile | null | undefined,
): Partial<Record<CountryProfileSection, CountryProfileSectionProvenance>> {
  if (!profile?.provenance) return {};
  // Una mappa vuota non è un dato: valgono le note.
  if (profile.provenance.sections && Object.keys(profile.provenance.sections).length) return profile.provenance.sections;
  const parsed: Partial<Record<CountryProfileSection, CountryProfileSectionProvenance>> = {};
  const linePattern = /^(economy|national-state|military-resources): (llm-estimate|fallback-deterministico|preset-calibrato)(?: \(([^)]*)\))?$/;
  for (const line of profile.provenance.notes ?? []) {
    const match = linePattern.exec(String(line).trim());
    if (!match) continue;
    const section = match[1] as CountryProfileSection;
    const source = match[2] as CountryProfileSectionProvenance['source'];
    const details = (match[3] ?? '').trim();
    const repairedPrefix = 'campi deterministici riparati:';
    const repaired = details.startsWith(repairedPrefix);
    const fields = (repaired ? details.slice(repairedPrefix.length) : details)
      .split(',').map(field => field.trim()).filter(Boolean);
    parsed[section] = {
      source,
      fallbackFields: repaired ? [] : fields,
      repairedFields: repaired ? fields : [],
    };
  }
  return parsed;
}

/**
 * La sezione militare del profilo è una **stima del paese**? Solo allora la sua
 * `readinessPct` è una misura, non un valore ripetuto dal fallback
 * deterministico — che dà lo stesso numero a ogni paese e quindi non descrive
 * nessuno. I profili salvati prima della provenienza per sezione ricadono
 * sulla fonte complessiva: `llm-estimate` e `historical+map` sono stime,
 * `deterministic` no.
 */
export function countryMilitaryReadinessIsEstimate(
  profile: CountryInitialProfile | null | undefined,
): boolean {
  const record = countryProfileSections(profile)['military-resources'];
  if (record) return record.source === 'llm-estimate';
  const source = profile?.provenance?.source;
  return source === 'llm-estimate' || source === 'historical+map';
}

/**
 * Frase deterministica (Dossier e Consigliere) sulle sezioni del profilo
 * iniziale che non sono una stima piena del modello. `null` quando tutte le
 * sezioni sono stimate e nessun campo è stato riparato.
 */
export function describeCountryProfileProvenance(profile: CountryInitialProfile | null | undefined): string | null {
  const sections = countryProfileSections(profile);
  // Round 2 — Quando **tutte** le sezioni sono deterministiche il dettaglio
  // ripetuto non aggiunge nulla: una frase sola, senza elenco.
  const records = Object.values(sections);
  if (records.length && records.every(record => record.source === 'fallback-deterministico')) {
    return 'Profilo iniziale del paese — tutte le sezioni a valori deterministici dal motore, non una stima del paese: usali come ordine di grandezza.';
  }
  const parts: string[] = [];
  for (const section of Object.keys(COUNTRY_PROFILE_SECTION_LABEL) as CountryProfileSection[]) {
    const record = sections[section];
    if (!record) continue;
    const label = COUNTRY_PROFILE_SECTION_LABEL[section];
    const fallbackFields = boundedProvenanceFields(record.fallbackFields);
    const repairedFields = boundedProvenanceFields(record.repairedFields);
    if (record.source === 'preset-calibrato') {
      parts.push(`${label}: condizioni d'apertura fissate dal preset`);
    } else if (record.source === 'fallback-deterministico') {
      parts.push(`${label}: valori deterministici${fallbackFields.length ? ` (${fallbackFields.join(', ')})` : ''}`);
    } else if (repairedFields.length) {
      parts.push(`${label}: stima del modello con campi riparati (${repairedFields.join(', ')})`);
    }
  }
  if (!parts.length) {
    // Profilo legacy interamente deterministico, senza sezioni strutturate né
    // righe per sezione nelle note: la fonte in cima dice già che non è stima.
    const source = profile?.provenance?.source;
    if (source === 'deterministic' || source === 'historical+map') {
      return 'Profilo iniziale del paese — valori deterministici dal motore, non una stima del paese: usali come ordine di grandezza.';
    }
    return null;
  }
  return `Profilo iniziale del paese — sezioni non interamente stimate dal modello: ${parts.join('; ')}. Usa queste cifre come ordine di grandezza deterministico, non come stima del paese.`;
}

/** Prompt breve e esplicito del bootstrap: ricostruzione nazionale specifica per paese e data. */
export const COUNTRY_BOOTSTRAP_SYSTEM = [
  'Bootstrap del Dossier Nazionale iniziale di una partita storica.',
  'Ricostruisci la situazione nazionale ALLA DATA DI INIZIO indicata: NON la situazione moderna e NON il futuro.',
  'Priorità: osservazioni numeriche strutturate dell’anno esatto > inventario/capacità canoniche del preset/mappa > historicalBaseline del paese/data > stima prudente dei campi mancanti > fallback deterministico generico (solo riferimento debole).',
  'Riferimenti null sono normali, non un caso speciale del paese: stima i campi mancanti. Un dato di un altro anno o un fallback non è un fatto storico alla startDate.',
  'Nel payload: `anchors` sono fatti autoritativi; `missing` elenca i campi senza fonte storica verificata; `fallback` è un riferimento debole, NON autoritativo.',
  'Se `missing.debtRatioPct` è true il debito storico è sconosciuto: stimane uno prudente in base a paese e data; NON copiare lo 0 del fallback, che significa “dato mancante”, non “debito nullo”.',
  'Compila in modo specifico per paese e data: economia, forze armate (activePersonnel, reservePersonnel, formations, readinessPct, defenceBurdenPct, trainingPct, qualityPct, logisticsPct, equipmentProfile) e infrastrutture (factories, ports, universities). averageFormationSize è derivato dal server, non stimarlo.',
  'Compila anche resources (opzionale): food, clothing, weapons, fuel (scorte materiali), research (punti ricerca) e technologies (array di ID). Le scorte sono ciò che il paese può realisticamente avere all’inizio, entro la capacità di stoccaggio: mai valori enormi.',
  'technologies deve usare ESCLUSIVAMENTE gli ID elencati in availableTechnologies; nessuna tecnologia successiva alla startDate.',
  'Se una sezione è incerta, ometti resources: il fallback deterministico resta valido.',
  'Vincoli inviolabili: nessuna tecnologia successiva alla data di inizio; nessun porto o marina per un paese senza costa; nessun valore oltre limiti demografici plausibili; nessuna quantità militare sproporzionata.',
  'Non modificare identità, polity, startDate né i dati espliciti del preset/mappa. Gli oggetti di mappa sono un MINIMO autoritativo, non necessariamente il totale nazionale: puoi stimare totali nazionali maggiori se coerenti con paese, data e geografia.',
  'Non inventare precisione falsa: se un valore è incerto usa una stima prudente. Restituisci SOLO JSON conforme allo schema del fallback fornito: nessun testo, nessuna spiegazione narrativa.',
].join('\n');

/** Timeout del SINGOLO tentativo di sezione. Le tre call sono sequenziali e
 * ognuna ha il proprio timer; il bootstrap ha anche un budget complessivo per
 * non restare appeso dentro una singola POST /games.
 * R2 — 45 s, non 35: con due bootstrap in volo una sezione supera i 35 s
 * (rimisura 2026-12-08: USA è fallita con «tempo limite di 35 secondi superato
 * nella sezione military-resources» mentre le altre due completavano). Tre
 * sezioni tipiche (~25 s ciascuna) restano dentro il budget complessivo di
 * 90 s; una terza lenta (38 s) non viene più tagliata dal tetto di sezione. */
export const BOOTSTRAP_SECTION_TIMEOUT_MS = 45_000;
/** Budget complessivo del bootstrap (baseline esclusa). Aritmetica della
 * finestra del client (`BOOTSTRAP_TIMEOUT_MS = 120_000` in
 * `frontend/src/components/Game/CountryStage.tsx`): baseline ≤ 12 s
 * (`HISTORICAL_BASELINE_TIMEOUT_MS`) + 90 s di profilo + ~5 s di semina/sync =
 * ~107 s, quindi il backend risponde con un errore chiaro prima che il client
 * rinunci. 90 s coprono tre sezioni tipiche (~72 s) più un retry. */
export const BOOTSTRAP_TOTAL_TIMEOUT_MS = 90_000;

export class CountryInitialProfileError extends Error {
  constructor(reason: string) {
    super(`Impossibile stimare il profilo iniziale del paese: ${reason}. Partita non creata.`);
    this.name = 'CountryInitialProfileError';
  }
}

/** Retry transitorio limitato: solo 429/5xx e rete, un solo tentativo in più. */
const RETRYABLE_STATUSES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
function isRetriableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { retriable?: unknown; status?: unknown };
  if (e.retriable === true) return true;
  return typeof e.status === 'number' && RETRYABLE_STATUSES.has(e.status);
}

/** Parser tollerante (C10): fence, virgole finali e risposte troncate vengono
 * riparate da `parseJsonLoose`; l'errore resta sanitizzato e nomina la sezione.
 * La risposta grezza si logga solo in debug esplicito. */
function parseSectionJson(response: string, section: CountryProfileSection): Record<string, unknown> {
  if (process.env.OPENPAX_DEBUG_BOOTSTRAP === '1') {
    console.debug(`[CountryInitialProfile] ${section} raw: ${response.slice(0, 4_000)}`);
  }
  let raw: unknown;
  try { raw = parseJsonLoose<unknown>(response, { mechanic: `bootstrap:${section}` }); }
  catch { throw new CountryInitialProfileError(`risposta LLM non interpretabile come JSON (sezione ${section})`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CountryInitialProfileError(`risposta LLM priva di un profilo (sezione ${section})`);
  }
  return raw as Record<string, unknown>;
}

/** Campi che identificano una sezione quando il modello NON usa il wrapper
 * (`{economy: …}`): una risposta «bare» con i campi giusti è la stessa sezione
 * (C10, misurato su DEU: `{nominalGdp…}` rifiutata come «dati economici
 * minimi mancanti o non validi»). */
const SECTION_BARE_FIELDS: Record<CountryProfileSection, readonly string[]> = {
  economy: ['nominalGdpUsdBillions', 'debtRatioPct', 'treasuryUsdBillions', 'taxRatePct', 'monthlyRevenue', 'monthlyExpenses'],
  'national-state': ['population', 'society', 'infrastructure'],
  'military-resources': ['military', 'activePersonnel', 'reservePersonnel', 'equipmentProfile'],
};

/** Corpo della sezione: wrapper noto, altrimenti la risposta stessa se porta i
 * campi della sezione; `null` se non è né l'uno né l'altro. */
function sectionBody(raw: Record<string, unknown>, section: CountryProfileSection): Record<string, unknown> | null {
  for (const key of ['economy', 'military', 'national-state', 'nationalState', 'military-resources', 'state']) {
    const value = raw[key];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (section === 'economy' && key === 'economy') return value as Record<string, unknown>;
      if (section === 'military-resources' && (key === 'military' || key === 'military-resources')) return value as Record<string, unknown>;
      if (section === 'national-state' && (key === 'national-state' || key === 'nationalState' || key === 'state')) return value as Record<string, unknown>;
    }
  }
  return SECTION_BARE_FIELDS[section].some(key => key in raw) ? raw : null;
}

/** Causa sicura per il client: solo i messaggi già sanitizzati dal provider LLM. */
function safeFailureReason(error: unknown): string {
  return error instanceof LLMError && error.message ? error.message : 'completion LLM non riuscita';
}

/** Riconosce la risposta vuota del provider (thinking che esaurisce il budget). */
function isEmptyResponseError(error: unknown): boolean {
  return error instanceof LLMError && /risposta vuota dal modello/i.test(error.message);
}

/** Una sezione = al massimo DUE completion, ciascuna col proprio AbortController/
 * timeout. Primo tentativo col budget normale; secondo (e ultimo) tentativo solo
 * se il primo è vuoto (budget repair maggiore) o transitorio (503/network).
 * Mai un terzo tentativo. */
async function completeSection(
  section: CountryProfileSection,
  prompt: string,
  complete: CountryProfileCompleter,
  deadline: number,
): Promise<string> {
  const attempt = async (maxTokens: number): Promise<string> => {
    const budget = Math.min(BOOTSTRAP_SECTION_TIMEOUT_MS, deadline - Date.now());
    if (budget <= 0) throw new CountryInitialProfileError('tempo limite complessivo del bootstrap superato');
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        complete(COUNTRY_BOOTSTRAP_SYSTEM, prompt, controller.signal, { maxTokens, section }),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            controller.abort();
            reject(new CountryInitialProfileError(`tempo limite di ${Math.round(budget / 1000)} secondi superato nella sezione ${section}`));
          }, budget);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
      controller.abort();
    }
  };

  const normal = COUNTRY_BOOTSTRAP_SECTION_MAX_TOKENS[section];
  const repair = COUNTRY_BOOTSTRAP_SECTION_REPAIR_MAX_TOKENS[section];
  try {
    return await attempt(normal);
  } catch (error) {
    // Secondo tentativo ammesso solo per vuoto o transitorio, e solo col tempo residuo.
    const empty = isEmptyResponseError(error);
    if (!empty && !isRetriableError(error)) throw error;
    if (deadline - Date.now() <= 0) throw error;
    console.warn(empty
      ? `[CountryInitialProfile] ${section}: risposta vuota, retry con maxTokens=${repair}`
      : `[CountryInitialProfile] ${section}: errore transitorio, secondo tentativo (maxTokens=${repair})`);
    return await attempt(repair);
  }
}

function economyPrompt(input: CountryProfileInput, fallback: CountryInitialProfile, gdp: number | null, debt: number | null): string {
  return JSON.stringify({
    section: 'economy',
    polityId: input.polityId,
    country: input.countryName ?? input.polityId,
    startDate: input.startDate,
    historicalBaseline: input.historicalBaseline || '',
    anchors: { nominalGdpUsdBillions: gdp, debtRatioPct: debt },
    missing: { nominalGdpUsdBillions: gdp === null, debtRatioPct: debt === null },
    fallback: { ...fallback.economy, debtRatioPct: debt },
    schema: { economy: { nominalGdpUsdBillions: 'number miliardi USD', debtRatioPct: 'number 0-250', treasuryUsdBillions: 'number >=0', taxRatePct: 'number 0-60', monthlyRevenue: 'number >=0', monthlyExpenses: 'number >=0' } },
  });
}

function nationalStatePrompt(input: CountryProfileInput, fallback: CountryInitialProfile, referencePopulation: number | null, mapPopulation: number, mapIsModern: boolean): string {
  const known = referencePopulation !== null;
  // R1 (review finale) — In una mappa mista il totale della polity può essere
  // già il valore 2024 mentre il mondo nel suo insieme è storico: dire al
  // modello che «mapPopulation è l'ancora dell'epoca» lo invita a copiare il
  // presente. Il verdetto per polity decide la frase, non il verdetto
  // complessivo.
  const mapTotalIsModern = polityMapTotalIsModern(input.polityId, mapPopulation);
  return JSON.stringify({
    section: 'national-state',
    polityId: input.polityId,
    country: input.countryName ?? input.polityId,
    startDate: input.startDate,
    historicalBaseline: input.historicalBaseline || '',
    anchors: { population: referencePopulation, mapPopulation },
    missing: { population: !known },
    // Senza reference NON suggerire il valore della mappa come popolazione
    // storica: resta solo in `anchors.mapPopulation` come ordine di grandezza.
    fallback: { population: known ? referencePopulation : null, society: fallback.society, infrastructure: fallback.infrastructure },
    populationRule: openingMacroPolicy(input)
      ? 'Popolazione fissata dalla calibrazione di gioco del preset: riportala invariata.'
      : known ? 'Popolazione di riferimento storica autorevole: riportala invariata.'
      : mapTotalIsModern
        ? 'Popolazione storica sconosciuta. mapPopulation coincide con la popolazione 2024 del paese entro il margine di rumore della mappa: NON è l’ancora dell’epoca e copiarlo sarebbe un errore di secolo. Produci una stima storica propria, coerente con paese e data.'
        : mapIsModern
          ? 'Popolazione storica sconosciuta. mapPopulation è l\'ancora MODERNA della mappa: è solo un ordine di grandezza e copiarlo non sarebbe una ricostruzione storica. Produci una stima storica propria, coerente con paese e data.'
          : 'Popolazione storica sconosciuta. mapPopulation è il totale della mappa dello scenario per la data indicata: è un ordine di grandezza dell\'epoca, non un fatto verificato. Usalo come coerenza, ma produci una stima storica propria, non una copia.',
    infrastructureCaps: infrastructureCaps(input),
    schema: { population: 'number', society: { stability: '0-100', socialTension: '0-100' }, infrastructure: { factories: 'intero', ports: 'intero', universities: 'intero' } },
  });
}

function militaryResourcesPrompt(input: CountryProfileInput, fallback: CountryInitialProfile, population: number): string {
  const landlocked = isLandlockedPolity(input.polityId);
  // `averageFormationSize` è derivato dal server: non lo si chiede più all'LLM.
  const { averageFormationSize: _derivedByServer, ...militaryFallback } = fallback.military;
  return JSON.stringify({
    section: 'military-resources',
    polityId: input.polityId,
    country: input.countryName ?? input.polityId,
    startDate: input.startDate,
    historicalBaseline: input.historicalBaseline || '',
    anchors: { population, mapBaseline: fallback.mapBaseline, authoredFormations: authored(input, 'army') + authored(input, 'battalion') },
    fallback: { military: militaryFallback, ...(fallback.resources ? { resources: fallback.resources } : {}) },
    limits: {
      landlocked, epoch: epochForDate(input.startDate),
      maxActivePersonnel: Math.floor(population * 0.05),
      maxTotalPersonnel: Math.floor(population * 0.2),
      maxActiveShare: 0.05, maxTotalShare: 0.2,
    },
    allowedEquipmentIds: allowedEquipmentIds(input),
    militaryRules: [
      'Usa SOLO gli ID in allowedEquipmentIds per equipmentProfile (id → quantità intera); non inventare nomi commerciali o descrittivi: un ID sconosciuto viene scartato.',
      'NON restituire averageFormationSize: il server lo deriva da activePersonnel / formations.',
      'activePersonnel ≤ maxActivePersonnel e activePersonnel + reservePersonnel ≤ maxTotalPersonnel.',
      'Se activePersonnel > 0 serve almeno una formazione; activePersonnel / formations resta entro limiti plausibili.',
      'readinessPct, trainingPct, qualityPct, logisticsPct sono 0-100; defenceBurdenPct è 0-30.',
      'Non confondere apparati di sicurezza, forze di polizia, esercito regolare e milizie autonome: conta solo il personale attribuibile allo Stato alla data indicata. Le formazioni non sono automaticamente divisioni convenzionali.',
      ...(input.polityId === 'PSE' && Number(input.startDate.slice(0, 4)) >= 1994 && Number(input.startDate.slice(0, 4)) <= 2000
        ? ['Per l’Autorità Palestinese negli anni 1994–2000 descrivi le unità di polizia e sicurezza riconosciute come apparato statale, non come esercito convenzionale. Non includere le milizie indipendenti negli effettivi regolari o negli arsenali ufficiali. Se manca una dotazione comprovata, stima con prudenza e non inventare carri, artiglieria, aviazione o marina.'] : []),
    ],
    availableTechnologies: availableTechnologiesAt(input.startDate).map(({ id, name }) => `${id} (${name})`),
    schema: { military: { activePersonnel: 'intero', reservePersonnel: 'intero', formations: 'intero', readinessPct: '0-100', defenceBurdenPct: '0-30', trainingPct: '0-100', qualityPct: '0-100', logisticsPct: '0-100', equipmentProfile: 'id (allowedEquipmentIds) -> intero' }, resources: { food: 'number?', clothing: 'number?', weapons: 'number?', fuel: 'number?', research: 'number?', technologies: 'string[]?' } },
  });
}

/** Bootstrap canonico: fino a tre completion sequenziali (economia, se non
 * calibrata → stato nazionale → militare/risorse), con retry limitato, poi merge e
 * validazione server-side. Le stime del player falliscono chiuse: nessuna
 * sezione obbligatoria ripiega mai sul profilo deterministico completo. */
export async function generateCountryInitialProfile(
  input: CountryProfileInput,
  complete?: CountryProfileCompleter,
  options: { requireEstimate?: boolean; deadlineAt?: number } = {},
): Promise<CountryInitialProfile> {
  // No-completer callers retain legacy compatibility. Normal LLM requests
  // always receive the generic map/date-derived fallback, even for USA/BIH.
  const fallback = buildCountryInitialProfile(input, { legacyHistoricalAnchors: !complete });
  const requireEstimate = Boolean(options.requireEstimate);
  if (!complete) {
    if (requireEstimate) throw new CountryInitialProfileError('servizio LLM non disponibile');
    return fallback;
  }
  const macro = openingMacroPolicy(input);
  const gdp = macro?.nominalGdpUsdBillions ?? referenceGdpUsdBillionsForDate(input.polityId, input.startDate);
  const debt = macro?.debtRatioPct ?? referenceDebtToGdpPctForDate(input.polityId, input.startDate);
  const referencePopulation = macro?.population ?? referencePopulationForDate(input.polityId, input.startDate);
  const mapPopulation = input.regions.filter(r => r.owner === input.polityId).reduce((n, r) => n + r.population, 0);
  // R1 — Una sola determinazione dell'epoca della mappa, condivisa da prompt,
  // guardia e nota di provenienza: le tre letture non possono divergere.
  const mapIsModern = mapIsModernFor(input);
  // Budget globale: nessuna sezione può far restare POST /games appesa per
  // minuti. `deadlineAt` (C8) è il tetto esterno imposto dalla coda: se il
  // bootstrap ha atteso uno slot, il profilo non può comunque superare la
  // finestra del client.
  const deadline = options.deadlineAt === undefined
    ? Date.now() + BOOTSTRAP_TOTAL_TIMEOUT_MS
    : Math.min(Date.now() + BOOTSTRAP_TOTAL_TIMEOUT_MS, options.deadlineAt);
  try {
    // R2 — La finestra del client può essersi chiusa mentre il mondo veniva
    // idratato e i profili deterministici scritti (lavoro sincrono, 25-48 s).
    // Una richiesta LLM chiesta qui non finirebbe più dentro la finestra: si
    // falla chiuso, dicendo che il tempo è finito, senza spendere la sezione.
    if (options.deadlineAt !== undefined && bootstrapWindowExhausted(options.deadlineAt)) {
      throw new CountryInitialProfileError('finestra del bootstrap esaurita prima della stima');
    }
    // Economia già misurata nel preset: non richiedere una stima concorrente.
    const { economy, fallbackFields: economyFallbackFields } = macro
      ? { economy: fallback.economy, fallbackFields: [] as string[] }
      : mergeEconomySection(sectionBody(parseSectionJson(await completeSection('economy',
        economyPrompt(input, fallback, gdp, debt), complete, deadline), 'economy'), 'economy'), fallback.economy, gdp, debt);
    // La validità non è quella della risposta grezza ma quella del valore che
    // va in partita: `mergeEconomySection` ricalcola i campi derivati e ripara
    // i clamp. Un solo campo secondario (flusso) riparato non rende
    // deterministica la sezione; un campo portante sì (C9).
    const economyCoreFallbacks = economyFallbackFields.filter(f => ECONOMY_CORE_FIELDS.includes(f));
    const economyValid = economyCoreFallbacks.length === 0 && validEconomySection(economy);
    if (requireEstimate && !economyValid) {
      throw new CountryInitialProfileError(economyCoreFallbacks.length
        ? `sezione economia incompleta: campi senza stima (${economyCoreFallbacks.join(', ')})`
        : `sezione economia non coerente: ${economyCoherenceProblem(economy) ?? 'valori incoerenti'}`);
    }

    // --- CALL 2 — popolazione / società / infrastrutture ---
    const stateResponse = parseSectionJson(await completeSection('national-state', nationalStatePrompt(input, fallback, referencePopulation, mapPopulation, mapIsModern), complete, deadline), 'national-state');
    const stateSection = sectionBody(stateResponse, 'national-state') ?? {};
    // Senza reference, una stima che copia un'ancora MODERNA non è storica:
    // rifiutata. Se la mappa è dell'epoca (R1), copiarne il totale non è un
    // errore di secolo e la stima plausibile si accetta.
    const llmPopulation = referencePopulation !== null ? null : historicalPopulationEstimate(stateSection.population, mapPopulation, input.startDate, mapIsModern, input.polityId);
    const population = referencePopulation ?? llmPopulation ?? fallback.population;
    // R1 (review finale) — Stima accettata **dentro** il rumore della mappa: qui
    // mappa e registro 2024 non si distinguono (paese a bassa crescita
    // demografica), quindi la cifra vale come ordine di grandezza e la
    // provenienza lo dichiara a confidenza bassa invece di far fallire la
    // partita. Il rifiuto resta riservato a una vera copia del registro
    // (`populationLooksLikeModernCopy`).
    const populationNearMap = llmPopulation !== null && mapPopulation > 0
      && Math.abs(llmPopulation - mapPopulation) <= mapPopulation * 0.05;
    const populationAnchoredToPresent = populationNearMap
      && polityMapTotalIsModern(input.polityId, mapPopulation);
    const stateFallbackFields: string[] = [];
    const rawSociety = validSocietySection(stateSection.society) ? stateSection.society : undefined;
    const societyValid = rawSociety !== undefined;
    const society = rawSociety ?? (stateFallbackFields.push('society'), fallback.society);
    const caps = infrastructureCaps(input);
    const infra = stateSection.infrastructure && typeof stateSection.infrastructure === 'object' && !Array.isArray(stateSection.infrastructure)
      ? stateSection.infrastructure as Record<string, unknown> : {};
    const pickInfra = (key: 'factories' | 'ports' | 'universities'): number => {
      const value = infra[key];
      // Il pavimento è l'inventario di mappa: il tipo degli oggetti è singolare
      // (`factory`, `port`, `university`), la chiave del profilo plurale. Usare
      // la chiave del profilo come tipo rendeva `authored()` sempre 0 e il
      // controllo morto (C9): un valore sotto l'inventario passava come
      // `llm-estimate` e falliva dopo, nel firewall, senza dire il campo.
      return positive(value) && Number.isInteger(value) && (value as number) >= authored(input, INFRA_OBJECT_TYPE[key]) && (value as number) <= caps[key]
        ? value as number : (stateFallbackFields.push(key), fallback.infrastructure[key]);
    };
    const infrastructure = { factories: pickInfra('factories'), ports: pickInfra('ports'), universities: pickInfra('universities') };
    // La popolazione è obbligatoria solo quando non c'è una reference: con la
    // serie storica il server la impone e non è un fallback.
    if (referencePopulation === null && llmPopulation === null) stateFallbackFields.push('population');
    const stateValid = stateFallbackFields.length === 0;
    const militaryResponse = parseSectionJson(await completeSection('military-resources', militaryResourcesPrompt(input, fallback, population), complete, deadline), 'military-resources');
    const militaryBody = sectionBody(militaryResponse, 'military-resources');
    // Normalizzazione prima della validazione: deriva `averageFormationSize` e
    // sanifica l'equipment (ID, epoca, geografia, quantità, equipaggio) senza
    // inventare personale o forza. Personale/formazioni restano fail-closed.
    const normalizedMilitary = normalizeMilitarySection(militaryBody?.military ?? militaryBody, input, population);
    const militaryValid = normalizedMilitary !== null && validMilitarySection(normalizedMilitary, input, population);
    const military = normalizedMilitary && militaryValid ? normalizedMilitary : fallback.military;
    const resources = sanitizeInitialResources(militaryBody?.resources ?? militaryResponse.resources, input);

    // Fail-closed del player: una sezione obbligatoria che davvero ripiega sul
    // deterministico non diventa una partita ready marcata `llm-estimate` (C9).
    if (requireEstimate && !stateValid) {
      throw new CountryInitialProfileError(`sezione stato nazionale non valida: campi senza stima (${stateFallbackFields.join(', ')})`
        + (stateFallbackFields.includes('population') ? '; la popolazione storica non è stata stimata' : ''));
    }
    if (requireEstimate && !militaryValid) {
      // Diagnostica senza dati sensibili: solo il codice del motivo, che entra
      // anche nel messaggio così l'utente sa quale campo ha fallito (C10).
      const reason = (normalizedMilitary ? militaryValidationReason(normalizedMilitary, input, population) : null)
        ?? militaryValidationReason(militaryBody?.military ?? militaryBody, input, population) ?? 'invalid_shape';
      console.warn(`[CountryInitialProfile] military validation failed: ${reason}`);
      throw new CountryInitialProfileError(`sezione militare non valida: ${reason}`);
    }

    const failed: string[] = [];
    if (!economyValid) failed.push('economy');
    if (!stateValid) failed.push('national-state');
    if (!militaryValid) failed.push('military-resources');

    // C9 — Provenienza per sezione, non solo nella prosa delle note. Il
    // Dossier e il Consigliere possono così dichiarare quale parte del profilo
    // iniziale è un fallback deterministico e quali campi sono stati riparati.
    const sections: Record<CountryProfileSection, CountryProfileSectionProvenance> = {
      economy: macro ? { source: 'preset-calibrato', fallbackFields: [], repairedFields: [] }
        : economyValid
          ? { source: 'llm-estimate', fallbackFields: [], repairedFields: [...economyFallbackFields] }
          : { source: 'fallback-deterministico', fallbackFields: [...economyFallbackFields], repairedFields: [] },
      'national-state': stateValid
        ? { source: 'llm-estimate', fallbackFields: [], repairedFields: [] }
        : { source: 'fallback-deterministico', fallbackFields: [...stateFallbackFields], repairedFields: [] },
      'military-resources': militaryValid
        ? { source: 'llm-estimate', fallbackFields: [], repairedFields: [] }
        : { source: 'fallback-deterministico', fallbackFields: [], repairedFields: [] },
    };
    const provenance: CountryInitialProfile['provenance'] = failed.length === 0 || requireEstimate
      ? { source: 'llm-estimate', generatedAt: fallback.provenance.generatedAt,
          confidence: populationAnchoredToPresent ? 'low' : input.historicalBaseline ? 'medium' : 'low',
          sections,
          notes: [
            macro ? 'Economia e popolazione del preset: calibrazione di gameplay, non serie storiche. Stime per stato nazionale e militare/risorse.'
              : 'Bootstrap LLM a sezioni sequenziali: economia, stato nazionale, militare/risorse.',
            sectionProvenanceNote('economy', sections.economy),
            sectionProvenanceNote('national-state', sections['national-state']),
            sectionProvenanceNote('military-resources', sections['military-resources']),
            'Ancore storiche preservate; inventario di mappa preservato (non riscritto dall’LLM).',
            ...(!macro && gdp !== null ? ['PIL di riferimento storico applicato.'] : []),
            ...(!macro && debt !== null ? ['Debito/PIL di riferimento storico applicato.'] : []),
            ...(debt === null ? ['Nessuna serie storica del debito pubblico per paese/data: si conserva la stima LLM, non un default a zero.'] : []),
            ...(referencePopulation === null ? ['Popolazione senza serie storica: stima LLM validata, non il valore moderno di mappa spacciato per storico.'] : []),
            ...(populationNearMap
              ? [populationAnchoredToPresent
                ? 'Popolazione LLM entro il 5% dal totale di mappa, ma quel totale coincide con la popolazione 2024 del paese entro il margine di rumore: non distingue una stima storica da una copia del presente. Vale come ordine di grandezza, a confidenza bassa, non come ricostruzione fine.'
                : mapIsModern
                  ? 'Popolazione LLM entro il 5% dal totale di mappa: per un mondo con la mappa moderna è una stima plausibile e indistinguibile da una copia, quindi vale come ordine di grandezza, non come ricostruzione fine.'
                  : 'Popolazione LLM entro il 5% dal totale di mappa: qui la mappa è l\'ancora della data del mondo (non il valore odierno), quindi la stima è coerente con l\'epoca, non una copia del presente.'] : []),
            ...(resources ? ['Scorte/materiali e tecnologie iniziali stimati, validati e clampati alla capacità di stoccaggio.'] : []),
          ] }
      : { ...fallback.provenance, sections, notes: [...fallback.provenance.notes, `Sezioni LLM non utilizzate, ripiegate sul fallback: ${failed.join(', ')}.`] };

    const profile: CountryInitialProfile = {
      version: 1, polityId: input.polityId, startDate: input.startDate, population,
      ...(macro ? { openingPolicy: macro.id } : {}),
      economy,
      military,
      society,
      infrastructure,
      ...(resources ? { resources } : {}),
      mapBaseline: fallback.mapBaseline,
      provenance,
    };
    const accepted = (macro ? ['national-state', 'military-resources'] : ['economy', 'national-state', 'military-resources']).filter(s => !failed.includes(s));
    if (resources) accepted.push('resources');
    console.info(`[CountryInitialProfile] ${input.polityId}@${input.startDate} source=${provenance.source} llm=[${accepted.join(',')}] fallback=[${failed.join(',')}]`);
    const validated = validateCountryInitialProfile(profile, input);
    if (!validated && requireEstimate) throw new CountryInitialProfileError('profilo non conforme ai vincoli di validazione');
    return validated ?? fallback;
  } catch (error) {
    if (requireEstimate) {
      throw error instanceof CountryInitialProfileError ? error : new CountryInitialProfileError(safeFailureReason(error));
    }
    console.info(`[CountryInitialProfile] ${input.polityId}@${input.startDate} source=deterministic llm=[] fallback=[economy,national-state,military-resources,resources] failure=${safeFailureReason(error)}`);
    return fallback;
  }
}
