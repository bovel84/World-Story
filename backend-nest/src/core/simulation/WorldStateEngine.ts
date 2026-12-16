import { itNumber } from '../../utils/italian-format';
import { estimatedNominalGdpUsdBillions, governmentForPolity, referenceDebtToGdpPct, hasModernReferenceFacts } from '../../utils/country-facts';
import { moneyMagnitude } from '../government/GovernmentNumberFormat';
import { baselineCapacity, coastalFromGeojson } from './NationCapacity';
import { fiscalEffects } from './FiscalPolicy';
import { MAX_JUMP_DAYS } from './calendar';
import type { CountryInitialProfile } from './CountryInitialProfile';
import { openingMacroPolicy } from './OpeningMacroPolicy';

/**
 * Deterministic long-term state for World Story.
 *
 * This layer deliberately has no LLM dependency.  It turns the map state
 * (population, output and real objects) into national accounts and advances
 * the slow variables of the world between two dates.  Narrative systems may
 * describe these facts, but cannot create a second, contradictory economy.
 */

export interface WorldStateRegion {
  id: string;
  owner: string;
  population: number;
  gdp: number;
  militaryPower: number;
  objects?: Array<{ type?: string; level?: number }>;
  status?: string;
  /** Provincia con sbocco al mare: abilita i porti di base del paese. */
  coastal?: boolean;
  /** GeoJSON della provincia: usato solo per dedurre la costa se `coastal` manca. */
  geojson?: string | null;
}

export interface NationalAccount {
  polityId: string;
  provinces: number;
  population: number;
  gdp: number;
  militaryPower: number;
  factories: number;
  ports: number;
  universities: number;
  forces: number;
  /** Riserve richiamate ma non ancora operative (oggetti "mobilization"). */
  mobilized: number;
  monthlyRevenue: number;
  monthlyExpenses: number;
  monthlyBalance: number;
  /**
   * Bilancio ordinario canonico del mese (voce primarie, ricavi extra e
   * interessi). Presente sui conti **proiettati in lettura** da
   * `withOrdinaryBudget`: le voci primarie restano qui, così una seconda
   * proiezione non somma due volte extra e interessi. Il motore base continua
   * a calcolare entrate/spese primarie senza questo metadata.
   */
  ordinaryBudget?: import('./FiscalBudget').OrdinaryBudget;
  annualGrowthRate: number;
  stability: number;
  /** Spesa militare in percentuale del PIL nominale (0-100). */
  defenceBurdenPct: number;
  /**
   * Debito pubblico lordo in percentuale del PIL (0-100+), dal registro reale.
   * È il carico ereditato, separato dalla cassa. Il profilo può fornire debito
   * storico specifico; senza, mai trasferire il registro 2024 ad altre epoche.
   */
  debtBurdenPct?: number;
  /**
   * Rapporto debito/PIL effettivo al momento della lettura (titoli emessi +
   * scoperto di cassa): cresce quando la nazione fa nuovo debito. È questo che
   * pesa su tensione e stabilità e che le fazioni vedono.
   */
  debtRatioPct?: number;
  /** Interessi passivi annui sul debito in % delle entrate pubbliche. */
  debtServicePct?: number;
  /** Indice 0-100 dello sforzo bellico materiale (forze + riserve richiamate). */
  warEffort: number;
  /** Indice 0-100 di tensione sociale interna (mobilitazione, casse, università). */
  socialTension: number;
  /** Scala nominale comparabile fra paesi (miliardi USD): fatti 2024 nei mondi
   *  del 2024, riferimenti storici specifici o indice di mappa nelle altre epoche. */
  nominalGdpUsdBillions: number;
  gdpPerCapitaUsd: number;
  /**
   * Pressione fiscale applicata alla nazione, in % del PIL. Per il giocatore è
   * l'aliquota scelta nella Politica fiscale; per gli altri è quella calcolata
   * dal profilo del paese. Serve alla UI per mostrare il livello di prelievo.
   */
  taxRatePct?: number;
  government: string;
  /** Forza dell'arsenale (quantità × qualità × dominio), se calcolata. */
  arsenalStrength?: number;
  /** Fattore di combattimento dell'arsenale (0.6-1.6), se calcolato. */
  arsenalCombatFactor?: number;
  /** Potenza militare effettiva = potenza di mappa × fattore arsenale. */
  effectiveMilitaryPower?: number;
  /**
   * Quota di fabbriche, cantieri, atenei e reparti che deriva dal profilo del
   * paese (PIL, abitanti, costa, potenza militare) e non dagli oggetti della
   * mappa: la disponibilità dipende dalla nazione, e il Dossier può dirlo.
   */
  capacityBase?: { factories: number; ports: number; universities: number; forces: number };
  /** Frase leggibile sulle fonti del profilo di capacità. */
  capacitySources?: string;
}

export interface WorldStateTick {
  accounts: Record<string, NationalAccount>;
  changedRegions: string[];
}

const finiteNonNegative = (value: unknown): number =>
  Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;

const productiveCapacity = (assets: Pick<NationalAccount, 'factories' | 'ports' | 'universities'>): number =>
  assets.factories * 0.0018 + assets.ports * 0.001 + assets.universities * 0.0012;

const worldProfileMacro = (profile: CountryInitialProfile | undefined, options: WorldStateOptions) =>
  profile && profile.startDate === options.startDate ? openingMacroPolicy(profile) : null;

/** Opzioni della lettura dei conti nazionali. */
export interface WorldStateOptions {
  /**
   * Fatti 2024 applicabili (PIL, popolazione di riferimento, debito pubblico).
   * `false` per date diverse dal 2024: riferimenti storici o dati della mappa, così
   * un mondo del 1951 non eredita PIL e debito odierni.
   */
  modernFacts?: boolean;
  /**
   * Data di partenza dello scenario (ISO). Serve alla tabella di conversione
   * storica per scegliere il PIL dell'epoca giusta (1939, 1951…).
   */
  startDate?: string | null;
  /**
   * Aliquote fiscali scelte dal giocatore (polity → % del PIL). Assenti per le
   * nazioni NPC, che restano sull'aliquota calcolata dal profilo del paese.
   */
  taxRateByPolity?: Record<string, number>;
  /** Persisted start-date anchors; never LLM or DB calls in the engine. */
  initialProfiles?: Record<string, CountryInitialProfile>;
  /**
   * R5 — Forme di governo **dichiarate dal preset** (`governmentFormAtStart`),
   * per codice polity. Prevalgono sul registro statico, che è incompleto: per
   * NGA il preset dice «repubblica presidenziale federale» e il registro tace.
   * Il motore non legge dischi né DB: l'indice arriva già risolto.
   */
  governmentsByPolity?: Readonly<Record<string, string>>;
  /** Once units exist their surviving count wins, including explicit zero. */
  forceCountsByPolity?: Record<string, number>;
}

/** Calculates and advances only facts that are derivable from the map. */
export class WorldStateEngine {
  static accounts(
    regions: Iterable<WorldStateRegion>,
    options: WorldStateOptions = {},
  ): Record<string, NationalAccount> {
    const modernFacts = options.modernFacts !== false
      && (options.startDate == null || hasModernReferenceFacts(options.startDate));
    const accounts: Record<string, NationalAccount> = Object.create(null);
    // Province costiere per polity: i porti sono geografia, non popolazione.
    const coastalProvinces: Record<string, number> = Object.create(null);
    for (const region of regions) {
      const polityId = region.owner || 'neutral';
      const account = accounts[polityId] ||= {
        polityId,
        provinces: 0,
        population: 0,
        gdp: 0,
        militaryPower: 0,
        factories: 0,
        ports: 0,
        universities: 0,
        forces: 0,
        mobilized: 0,
        monthlyRevenue: 0,
        monthlyExpenses: 0,
        monthlyBalance: 0,
        annualGrowthRate: 0,
        stability: 50,
        defenceBurdenPct: 0,
        debtBurdenPct: 0,
        warEffort: 0,
        socialTension: 0,
        nominalGdpUsdBillions: 0,
        gdpPerCapitaUsd: 0,
        // R5 — La dichiarazione del mondo vince sul registro statico: la scheda
        // paese non dice «non registrata» un dato che il preset ha già.
        government: options.governmentsByPolity?.[polityId]?.trim() || governmentForPolity(polityId),
      };
      account.provinces++;
      account.population += finiteNonNegative(region.population);
      account.gdp += finiteNonNegative(region.gdp);
      account.militaryPower += finiteNonNegative(region.militaryPower);
      const coastal = region.coastal ?? coastalFromGeojson(region.id, region.geojson);
      if (coastal) coastalProvinces[polityId] = (coastalProvinces[polityId] || 0) + 1;
      // One scan of map objects, with no temporary arrays per asset type.
      for (const object of region.objects || []) {
        // WS-GOV-PRESET-REALITY-PIPELINE — Gli oggetti materializzati al
        // bootstrap rappresentano la CAPACITÀ baseline: contarli qui la
        // sommerebbe due volte. Non sono una seconda realtà.
        const metadata = (object as { metadata?: unknown }).metadata;
        if (metadata && typeof metadata === 'object'
          && (metadata as { derivedFrom?: unknown }).derivedFrom === 'national_capacity') continue;
        const level = Math.max(1, finiteNonNegative(object.level));
        switch (object.type) {
          case 'factory': account.factories += level; break;
          case 'port': account.ports += level; break;
          case 'university': account.universities += level; break;
          case 'army': case 'battalion': case 'fleet': case 'missile': account.forces += level; break;
          case 'mobilization': account.mobilized += level; break;
        }
      }
    }

    for (const account of Object.values(accounts)) {
      // La base nazionale (popolazione, reddito, costa, forze) si somma agli
      // oggetti della mappa: senza di essa ogni paese senza impianti disegnati
      // avrebbe disponibilità identiche e pari a zero.
      const profile = options.initialProfiles?.[account.polityId];
      const inferred = baselineCapacity({
        polityId: account.polityId,
        population: account.population,
        coastalProvinces: coastalProvinces[account.polityId] || 0,
        militaryPower: account.militaryPower,
        modernFacts,
        gdpIndex: account.gdp,
        startDate: options.startDate,
      });
      const baseline = profile ? {
        ...inferred,
        factories: Math.max(0, profile.infrastructure.factories - profile.mapBaseline.factories),
        ports: Math.max(0, profile.infrastructure.ports - profile.mapBaseline.ports),
        universities: Math.max(0, profile.infrastructure.universities - profile.mapBaseline.universities),
        forces: Math.max(0, profile.military.formations - profile.mapBaseline.forces),
        sources: `Profilo iniziale ${profile.startDate} (${profile.provenance.source}, ${profile.provenance.confidence}); evoluzione deterministica della mappa.`,
      } : inferred;
      account.factories += baseline.factories;
      account.ports += baseline.ports;
      account.universities += baseline.universities;
      account.forces += baseline.forces;
      const liveCount = options.forceCountsByPolity?.[account.polityId];
      if (liveCount !== undefined) account.forces = finiteNonNegative(liveCount);
      account.capacityBase = {
        factories: baseline.factories, ports: baseline.ports,
        universities: baseline.universities, forces: baseline.forces,
      };
      account.capacitySources = baseline.sources;
      // Politica fiscale: se il giocatore ha scelto un'aliquota si usa quella,
      // altrimenti quella calcolata dal profilo (fabbriche e porti). Gli effetti
      // sul consenso si misurano rispetto all'aliquota che il paese applicherebbe
      // da sé, così «non cambiare nulla» non è già una punizione.
      const baseTaxRate = profile ? profile.economy.taxRatePct / 100 : Math.min(0.18, 0.09 + account.factories * 0.00035 + account.ports * 0.0002);
      const hasTaxPolicy = options.taxRateByPolity?.[account.polityId] !== undefined
        && options.taxRateByPolity?.[account.polityId] !== null;
      const configuredTaxPct = hasTaxPolicy ? options.taxRateByPolity![account.polityId] : null;
      const fiscal = configuredTaxPct !== null ? fiscalEffects(configuredTaxPct, baseTaxRate * 100) : null;
      // Infrastructure affects productive capacity, but is capped so a map
      // full of objects cannot make an economy explode exponentially. Una
      // nazione che richiama riserve comprime la crescita civile: l'economia
      // di guerra sottrae manodopera e capitali ai settori produttivi.
      const macro = worldProfileMacro(profile, options);
      // Nell'economia calibrata la dotazione iniziale non è un bonus annuo
      // ricorrente. Conta la variazione della capacità, anche se il livello
      // assoluto era già sopra il vecchio tetto.
      const baseGrowth = Math.min(0.065, macro && profile
        ? macro.annualOutputGrowth + productiveCapacity(account) - productiveCapacity(profile.infrastructure)
        : 0.012 + account.factories * 0.0018 + account.ports * 0.001 + account.universities * 0.0012);
      const mobilizationLoad = macro && profile ? Math.max(0, account.mobilized - profile.mapBaseline.mobilized) : account.mobilized;
      const forceLoadAboveOpening = macro && profile ? Math.max(0, account.forces - profile.military.formations) : account.forces;
      const warDrag = 1 - Math.min(0.45, mobilizationLoad * 0.035 + forceLoadAboveOpening * 0.004);
      account.annualGrowthRate = Math.max(0, baseGrowth * warDrag + (fiscal?.growthDelta ?? 0));
      // I valori provinciali sono un indice di simulazione; entrate e uscite
      // usano invece una scala nominale comparabile (miliardi USD), così il
      // bollettino non dipende dal numero di province di una nazione.
      account.nominalGdpUsdBillions = estimatedNominalGdpUsdBillions(account.polityId, account.population, {
        modernFacts,
        gdpIndex: account.gdp,
        startDate: options.startDate,
      });
      if (profile) account.nominalGdpUsdBillions = profile.economy.nominalGdpUsdBillions
        * (profile.mapBaseline.gdp > 0 ? account.gdp / profile.mapBaseline.gdp : 1);
      account.gdpPerCapitaUsd = Math.round(account.nominalGdpUsdBillions * 1_000_000_000 / Math.max(account.population, 1));
      const taxRate = configuredTaxPct !== null
        ? Math.max(0.02, Math.min(0.6, Number(configuredTaxPct) / 100))
        : baseTaxRate;
      account.taxRatePct = Math.round(taxRate * 1000) / 10;
      account.monthlyRevenue = account.nominalGdpUsdBillions * taxRate / 12;
      // Le riserve richiamate costano denaro prima ancora di essere operative:
      // la spesa militare cresce con forze e mobilitazioni e comprime il saldo.
      const defenceRate = profile ? Math.max(0, Math.min(0.3,
        profile.military.defenceBurdenPct / 100
          + (account.forces - profile.military.formations) * 0.0007
          + (account.mobilized - profile.mapBaseline.mobilized) * 0.0018,
      )) : Math.min(
        0.16,
        0.012 + account.forces * 0.0007 + account.mobilized * 0.0018
          + (account.militaryPower / Math.max(account.nominalGdpUsdBillions, 1)) * 0.004,
      );
      account.defenceBurdenPct = Math.round(defenceRate * 1000) / 10;
      // Il debito pubblico è un fatto ereditato dalla storia del paese, non
      // qualcosa che nasce a zero. Solo nei mondi moderni però: applicare il
      // debito 2024 a una partita del 1951 sarebbe anacronistico, quindi lì si
      // parte da zero e la nazione costruisce il proprio debito giocando.
      account.debtBurdenPct = profile?.economy.debtRatioPct ?? (modernFacts ? referenceDebtToGdpPct(account.polityId) : 0);
      account.monthlyExpenses = profile ? Math.max(0, account.nominalGdpUsdBillions
        * (profile.economy.monthlyExpenses / Math.max(profile.economy.nominalGdpUsdBillions, 0.0001)
          + (defenceRate - profile.military.defenceBurdenPct / 100) / 12))
        : account.nominalGdpUsdBillions * (0.032 + defenceRate) / 12;
      account.monthlyBalance = account.monthlyRevenue - account.monthlyExpenses;
      // A transparent, bounded indicator rather than an LLM-invented value.
      // Le riserve richiamate pesano sul consenso (logoramento), non solo sull'esercito.
      account.stability = Math.round(Math.max(0, Math.min(100,
        48 + Math.min(24, account.monthlyBalance / Math.max(account.nominalGdpUsdBillions, 1) * 900)
        + Math.min(12, account.universities * 0.8)
        - Math.min(20, account.forces * 0.35)
        - Math.min(20, account.mobilized * 3.2)
        + (fiscal?.stabilityDelta ?? 0),
      )));
      const forceLoad = account.forces + account.mobilized * 0.6;
      account.warEffort = Math.round(Math.max(0, Math.min(100, forceLoad * 3.2 + account.defenceBurdenPct * 2.2)));
      const deficitRatio = account.monthlyBalance < 0
        ? Math.min(12, (-account.monthlyBalance) / Math.max(account.nominalGdpUsdBillions, 1) * 700)
        : 0;
      account.socialTension = Math.round(Math.max(0, Math.min(100,
        16 + account.mobilized * 6 + account.forces * 1.4 - account.universities * 1.1 + deficitRatio
        + (fiscal?.tensionDelta ?? 0),
      )));
      if (profile) {
        const mobilizedDelta = account.mobilized - profile.mapBaseline.mobilized;
        const forceDelta = account.forces - profile.military.formations;
        const universityDelta = account.universities - profile.infrastructure.universities;
        const initialDeficit = Math.max(0, profile.economy.monthlyExpenses - profile.economy.monthlyRevenue)
          / Math.max(profile.economy.nominalGdpUsdBillions, 1) * 700;
        account.stability = Math.round(Math.max(0, Math.min(100, profile.society.stability
          - mobilizedDelta * 3.2 - forceDelta * 0.35 + universityDelta * 0.8
          - (deficitRatio - Math.min(12, initialDeficit)) + (fiscal?.stabilityDelta ?? 0))));
        account.socialTension = Math.round(Math.max(0, Math.min(100, profile.society.socialTension
          + mobilizedDelta * 6 + forceDelta * 1.4 - universityDelta * 1.1
          + (deficitRatio - Math.min(12, initialDeficit)) + (fiscal?.tensionDelta ?? 0))));
      }
    }
    return accounts;
  }

  /** Advance population, productive output and peacetime readiness. */
  static advance(
    regions: Iterable<WorldStateRegion>,
    days: number,
    options: WorldStateOptions = {},
  ): WorldStateTick {
    if (!Number.isInteger(days) || days < 0 || days > MAX_JUMP_DAYS) throw new Error('Invalid economic period');
    const yearFraction = days / 365;
    const list = Array.from(regions);
    const before = this.accounts(list, options);
    if (days === 0) return { accounts: before, changedRegions: [] };
    const changedRegions: string[] = [];

    for (const region of list) {
      if (region.owner === 'neutral' || region.status === 'destroyed') continue;
      const account = before[region.owner || 'neutral'];
      if (!account) continue;
      const oldGDP = finiteNonNegative(region.gdp);
      const oldPopulation = finiteNonNegative(region.population);
      const oldMilitary = finiteNonNegative(region.militaryPower);
      // Keep precision internally: rounding 0.003 to cents destroyed small
      // province economies. Compounding gives the same outcome whether a
      // year is advanced in one step or in weekly ticks (unchanged rates).
      region.gdp = oldGDP * Math.pow(1 + account.annualGrowthRate, yearFraction);
      const macro = worldProfileMacro(options.initialProfiles?.[region.owner], options);
      region.population = oldPopulation * Math.pow(1 + (macro?.annualPopulationGrowth ?? 0.008), yearFraction);
      // Readiness slowly decays without an explicit mobilisation order; do not
      // erase units, only their abstract military power.
      region.militaryPower = oldMilitary * Math.pow(0.9975, yearFraction);
      if (region.gdp !== oldGDP || region.population !== oldPopulation || region.militaryPower !== oldMilitary) {
        changedRegions.push(region.id);
      }
    }
    return { accounts: this.accounts(list, options), changedRegions };
  }

  static playerBulletin(account: NationalAccount | undefined): string | null {
    if (!account) return null;
    const money = (value: number) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: 1 }).format(value);
    // R5 — Il denaro del bilancio si legge nell'unità che ne mostra la
    // magnitudine (mld → mln → migliaia): un saldo di quattro milioni non è
    // «0 miliardi». Il segno resta quello del bollettino, e solo lo zero vero
    // si stampa «0».
    const amount = (value: number) => {
      const read = moneyMagnitude(Math.abs(value));
      return `${read.amount} ${read.unit}`;
    };
    const sign = account.monthlyBalance >= 0 ? '+' : '−';
    // Trasparenza del bilancio ordinario: quando il conto è proiettato, le
    // entrate/uscite sono i **totali** e le voci sono dichiarate. Il bollettino
    // non spaccia il tasso finale per la somma dei sottoperiodi: quel dato vive
    // nel rendiconto materiale del periodo.
    const budget = account.ordinaryBudget;
    const breakdown = budget
      ? ` [ordinarie ${amount(budget.primaryRevenue)} + extra ${amount(budget.extraRevenue)}; spese ordinarie ${amount(budget.primaryExpenses)} + interessi ${amount(budget.interest)}]`
      : '';
    return `Quadro nazionale: ${account.government}; popolazione ${money(account.population)}; PIL nominale stimato $${money(account.nominalGdpUsdBillions)} mld (circa $${money(account.gdpPerCapitaUsd)} pro capite). Bilancio mensile: entrate ${amount(account.monthlyRevenue)}, uscite ${amount(account.monthlyExpenses)}, saldo ${sign}${amount(account.monthlyBalance)}${breakdown} (spesa militare ${money(account.defenceBurdenPct)}% del PIL). Crescita annua ${itNumber(account.annualGrowthRate * 100, 1)}%, stabilità ${account.stability}/100. Formazioni richiamate: ${money(account.mobilized)}; sforzo bellico ${account.warEffort}/100; tensione sociale ${account.socialTension}/100.`;
  }
}
