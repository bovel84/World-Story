/**
 * World Story — NationStateService
 * ================================
 * Stato materiale delle nazioni, estratto da `game-session.ts` (Fase 1,
 * punto 4). Possiede le cache e la persistenza di:
 *  - **magazzino** materiale (cibo, vestiario, armamenti, carburante, cassa,
 *    debito) — `ResourceStock`;
 *  - **riserve naturali** dinamiche — `ResourceLedger`;
 *  - **modificatori nazionali** proposti dal modello (poi decadono);
 *  - **mercato mondiale** (riserve globali e pressione di prezzo);
 *  - **avanzamento materiale del turno** (`advanceResources`) e **read model
 *    risorse** per API/dossier (`getResources`).
 *
 * Conti nazionali e leve fiscali restano in `GameSession`. Il servizio riceve
 * dall'esterno i conti e le opzioni del motore tramite `NationStateContext`.
 */

import { resourceRepository, naturalResourceRepository, modifiersRepository, gameRepository, factionMemoryRepository, type PressureRecord } from '../repositories';
import { advanceStock, annualDebtServiceMld, capStock, creditHeadroom, creditLimit, debtOf, describeStock, dropRegistryInheritedDebt, effectiveMaterialNeeds, foodMonthlyBalance, hasUnnormalizedInheritedDebt, materialNeeds, netDebtOf, normalizeInheritedDebtStock, normalizeStock, overdraftOf, seedStock, storageCapacity, type MaterialFlowOverlay, type MaterialFulfillment, type MaterialNeeds, type MaterialTick, type ResourceStock } from '../core/simulation/MaterialEconomy';
import { naturalResourceRevenueMonthly, withOrdinaryBudget } from '../core/simulation/FiscalBudget';
import { averageMaturityYears, describeDebtTranche, marketRatePct } from '../core/simulation/SovereignDebt';
import {
  advanceLedger, applyGlobalExtraction, drawResourceStockpile, effectiveEndowment, emptyMarket, marketQuote, seedLedger, seedMarket, summarizeLedger,
  type ResourceLedger, type WorldMarket,
} from '../core/simulation/ResourceMarket';
import {
  highlightPressures, pressurePriority, pressureWindow,
  type PressureEffect, type PressureNeighbour, type PressureSnapshot, type PressureWindow, type RelationStance,
} from '../core/simulation/PeacetimePressures';
import { buildGovernmentSituation, buildGovernmentFollowUp, buildExecutedActFollowUp, leadMinisterFor, SITUATION_FOLLOW_UP_DAYS, type GovernmentSituation, type GovernmentFollowUp, type SituationFactSource } from '../core/government/GovernmentSituations';
import type { CabinetSeat } from '../core/government/Cabinet';
import { buildGovernmentAdvisorBrief, type GovernmentAdvisorBrief } from '../core/government/GovernmentAdvisorBrief';
import { advanceCrisis, type CrisisEnding, type CrisisInput, type CrisisState } from '../core/simulation/NationCrisis';
import { factionMemoryFromPressure, type FactionMemoryEvent } from '../core/simulation/FactionMemory';
import { ingestJevBatch, governmentEventInput, factionMemoryInputs } from '../core/government/jev/jev-memory.service';
import type { GovernmentMemoryInput } from '../core/simulation/GovernmentFactions';
import { addDays, daysBetween } from '../core/simulation/calendar';
import { NATURAL_RESOURCE_KINDS, naturalResourcesFor, type NaturalEndowment, type NaturalResourceKind } from '../core/simulation/MilitaryIndustry';
import { EMPTY_MODIFIERS, applyArsenalEffects, applyModifierEffects, applyStockEffects, decayModifiers, describeNationalEffects, hasModifiers, parseNationalEffects, type NationalEffect, type NationalModifiers } from '../core/simulation/NationalEffects';
import type { NationalAccount } from '../core/simulation/WorldStateEngine';
import { materialBalance, describeMaterialFlow, materialFlowBreakdown } from './materialBalance';
import { materialLabel } from '../core/simulation/OperationalState';

/** Regione minima richiesta dalle pressioni esterne. */
export interface NationStateRegion {
  owner: string;
  militaryPower: number;
  /** Id delle regioni confinanti (`RegionState.borders`), per l'adiacenza. */
  borders?: string[];
}

export interface NationStateContext {
  readonly gameId: string;
  currentTurn(): number;
  currentDate(): string;
  isStrictGame(): boolean;
  playerPolityId(): string;
  worldStateOptions(): { modernFacts: boolean; startDate: string; taxRateByPolity?: Record<string, number>; initialProfiles?: Record<string, import('../core/simulation/CountryInitialProfile').CountryInitialProfile> };
  /** Conti nazionali delle province iniziali del mondo. */
  initialAccounts(): Record<string, NationalAccount>;
  /** Conti nazionali correnti (stato dinamico). */
  sessionAccounts(): Record<string, NationalAccount>;

  // ── Pressioni e crisi ───────────────────────────────────────────────────
  regions(): Map<string, NationStateRegion>;
  publicPolityName(polityId: string): string;
  relationToPlayer(polityId: string): RelationStance;
  nationalMilitaryPower(polityId: string): number;
  nationalEffectiveMilitaryPower(polityId: string): number;
  /** Applica l'effetto di una pressione (stato e relazioni in GameSession). */
  applyPressureEffect(effect: PressureEffect, reason: string): void;
  /** Chiude la partita quando la crisi produce un epilogo. */
  onCrisisEnding(ending: CrisisEnding): void;

  // ── Leve nazionali del modello ──────────────────────────────────────────
  /** Risolve un nome di polity nel suo polityId (o `undefined`). */
  resolvePolity(name: string): string | undefined;
  arsenalUnits(polityId: string): Record<string, number>;
  saveArsenal(polityId: string, units: Record<string, number>): void;
  /**
   * OP-OBJECTS FLOW: contributo degli **oggetti reali** al tick materiale
   * (produzione degli impianti, consumi di armate e navi). `null` o assente ⇒
   * percorso legacy: nessun doppio conteggio, nessuna regressione.
   *
   * `monthlyExtraction: false` dice che l'estrazione del periodo è **già** nel
   * silo: la disponibilità dei giacimenti non va gonfiata di un altro mese.
   * `stepDays` è il tempo del periodo: la copertura degli impianti si misura sul
   * fabbisogno **del periodo** (15 giorni = mezzo mese).
   */
  materialOverlay?(options?: { monthlyExtraction?: boolean; stepDays?: number }): MaterialFlowOverlay | null;
  /**
   * OP-OBJECTS PERSISTENT: fabbisogno militare **strutturale** dei reparti
   * persistiti della polity, la stessa grandezza che il tick sottrae e che
   * l'allarme dei rifornimenti confronta con le scorte. È il gancio canonico
   * del periodo (`{ period, structural }`): i percorsi di **scrittura** (semina,
   * tick, tetto del magazzino) lo usano e possono materializzare i reparti.
   * Assente ⇒ percorso legacy, nessuna regressione.
   */
  persistentMilitaryNeedsForPolity?: (polityId: string) => { period: MaterialNeeds; structural: MaterialNeeds } | null;
  /**
   * Stessa grandezza, ma sui soli reparti **già persistiti**: lettura pura,
   * nessun seed e nessuna scrittura. È la sorgente delle **letture** (peek dei
   * conti, rapporto debito/PIL) che non devono materializzare stato militare.
   * `null` ⇒ nessun reparto persistito, percorso legacy.
   */
  persistedMilitaryNeedsForPolity?: (polityId: string) => MaterialNeeds | null;
  /**
   * OP-OBJECTS PERSISTENT: ancora di prontezza iniziale. Dopo una semina la
   * firma canonica (che include lo stock) va riallineata: i reparti nascono
   * prima delle scorte, quindi la capacità nasce da loro. Solo un'ancora già
   * catturata, nessun salvataggio in corso cambia.
   */
  operationalObjects?(): {
    refreshInitialReadinessSignature?(): void;
  } | null;
}

/** Sfida di pace come la vede la UI: finestra temporale, priorità e evidenza. */
export interface PressureView extends PressureRecord {
  window: PressureWindow;
  /** P0/P2: `critica` | `rilevante` | `ordinaria`. */
  priority: string;
  /** Merita attenzione adesso (max 2 per volta, salvo crisi). */
  highlighted: boolean;
  /** WS-GOV-SITUATIONS — la vista per la Sala del Consiglio, read model della stessa Pressure. */
  situation: GovernmentSituation;
}

/** Periodo materiale massimo: un mese. Niente tick giornalieri o orari. */
export const MATERIAL_STEP_DAYS = 30;

/**
 * WS-GOV-REALITY-ADVISOR-HARDENING — Modalità del ciclo `PeacetimePressures`.
 *
 * Nel workflow del Consulente verificato le Pressure NON sono più quest: il
 * loro ciclo resta DETECTOR / READ-ONLY. Aggiorna solo lo stato di lettura
 * (scaduta / inasprita) e NON applica effetti canonici, non genera conseguenze
 * e non apre nuove Pressure. Il mondo cambia **solo** attraverso ordini e atti
 * eseguiti dal motore.
 */
export const LEGACY_PRESSURE_MODE = 'read_only' as const;

/** Finestra in cui il rapporto di un atto eseguito resta proponibile dopo la
 * data dovuta: oltre, non si ripropone (nessun rapporto eterno). */
const ACT_REPORT_WINDOW_DAYS = SITUATION_FOLLOW_UP_DAYS;

/** Un periodo materiale, per chi deve agganciarsi al tick (ordini militari). */
export interface MaterialSliceInfo {
  polityId: string;
  /** Indice del periodo nel salto (0 = primo). */
  index: number;
  stepDays: number;
  stepDate: string;
  /** Fattori materiali degli impianti del passaggio di allocazione. */
  factors: Record<string, number>;
  /**
   * Copertura del **fabbisogno del periodo** appena chiuso (0…1), materiale per
   * materiale. È il fatto che gli ordini di guerra leggono per i rifornimenti:
   * non lo stock residuo, ma quanto del fabbisogno è stato davvero soddisfatto.
   */
  fulfillment: MaterialFulfillment;
}

/** Periodo materiale visto dal chiamante che possiede il `WorldStateEngine`. */
export interface MaterialStepClock {
  index: number;
  stepDays: number;
  stepDate: string;
}

/**
 * Fatti materiali completi di un substep: una sola emissione, **dopo** che
 * tutte le polity del periodo hanno attraversato `advanceStock()`.
 *
 * È transitorio: serve ai consumatori del periodo (fronti), non è stato della
 * partita e non viene serializzato. Le polity senza `NationalAccount` non
 * compaiono: chi non ha attraversato il tick usa il proprio fallback.
 */
export interface MaterialPeriodInfo extends MaterialStepClock {
  fulfillmentByPolity: Record<string, MaterialFulfillment>;
}

/**
 * Piano **transitorio** del periodo, deciso **prima** dei tick materiali: qual è
 * l'ordine della forza **dichiarata** (legacy, senza reparti persistenti) e
 * quanto costa. Serve a far pagare all'NPC lo stesso prezzo del player senza
 * dargli reparti: la decisione è la stessa (`npcFrontOrder`) e i moltiplicatori
 * sono quelli di `UNIT_ORDER_INFO`.
 *
 * Non è stato: vive un substep e non viene serializzato da nessuna parte.
 */
export interface MaterialPeriodPlan {
  /** Coefficiente di consumo della forza dichiarata, per polity (`1` = pace). */
  legacyMilitaryFactorByPolity: Record<string, number>;
  /** Righe di cronaca del piano (fronti che si aprono o si chiudono prima del tick). */
  lines?: string[];
}

/**
 * Gancio eseguito **dentro** il periodo materiale del paese giocatore, subito
 * dopo il passaggio di allocazione e il prelievo: è così che gli ordini di
 * produzione vedono gli stessi numeri degli impianti, senza ricalcolarli su
 * scorte già decurtate.
 */
export interface MaterialAdvanceHooks {
  onPlayerSlice?: (slice: MaterialSliceInfo) => string[];
  /**
   * Gancio eseguito **prima** del periodo materiale del paese giocatore, quando
   * i fabbisogni non sono ancora stati calcolati: è qui che lo stato del mondo
   * si assesta (i fronti si sincronizzano: un reparto appena trasferito fuori
   * dal teatro non paga più il coefficiente di guerra). Le righe restituite
   * entrano nella cronaca **prima** di quelle del periodo.
   */
  beforePlayerSlice?: (slice: MaterialStepClock & { polityId: string }) => string[];
  /**
   * Tutte le polity del substep hanno già completato il proprio tick materiale.
   * È chiamato **una volta per substep**, non una volta per polity: il fronte
   * riceve così la copertura misurata del periodo per entrambe le parti, senza
   * un secondo loop o una rilettura delle scorte residue.
   */
  onMaterialPeriod?: (period: MaterialPeriodInfo) => string[];
  /**
   * Gancio eseguito **una volta per substep**, dopo `accountsForStep` (il mondo
   * del periodo è già avanzato) e **prima** di ogni tick materiale: è qui che
   * nasce il piano del periodo. Gli ordini della forza dichiarata entrano così
   * nel **fabbisogno** dello stesso periodo, non dopo: l'ordine è un costo.
   */
  beforeMaterialPeriod?: (clock: MaterialStepClock) => MaterialPeriodPlan | void;
  /**
   * P4 — fabbisogno militare **reale** di una polity con reparti persistenti ma
   * senza overlay (le NPC materializzate): `period` (base × ordine) e
   * `structural` (base di pace). Se assente la polity resta sul percorso legacy.
   */
  persistentMilitaryNeedsForPolity?: (polityId: string) => { period: MaterialNeeds; structural: MaterialNeeds } | null;
  /**
   * Conto nazionale **del periodo**, fornito dal chiamante che possiede il
   * `WorldStateEngine`: è così che un salto lungo è la stessa storia economica
   * dei suoi periodi (`advanceWorldState(180) ≈ 6 × advanceWorldState(30)` anche
   * per popolazione, PIL, entrate e saldo mensile, non solo per il magazzino).
   *
   * Se assente si usa la mappa passata al salto: percorsi legacy e test che non
   * hanno un mondo da far avanzare. Il gancio è chiamato **una volta per
   * periodo**, mai una volta per polity: il motore del mondo avanza il tempo.
   */
  accountsForStep?: (slice: MaterialStepClock) => Record<string, NationalAccount> | undefined;
}

/**
 * Suddivide un salto in **periodi materiali** deterministici di al massimo
 * `maxStepDays` giorni: `0 → [] · 10 → [10] · 30 → [30] · 31 → [30, 1] ·
 * 90 → [30, 30, 30] · 95 → [30, 30, 30, 5]`.
 *
 * È la funzione pura che rende la stessa simulazione indipendentemente dalla
 * dimensione del salto: `advance 180` e `6 × advance 30` vedono gli stessi
 * periodi, quindi la stessa disponibilità, allocazione e produzione.
 */
export function splitMaterialPeriod(days: number, maxStepDays: number = MATERIAL_STEP_DAYS): number[] {
  const total = Math.max(0, Math.floor(Number(days) || 0));
  const max = Math.max(1, Math.floor(Number(maxStepDays) || MATERIAL_STEP_DAYS));
  if (total <= 0) return [];
  const steps: number[] = [];
  let remaining = total;
  while (remaining > max) {
    steps.push(max);
    remaining -= max;
  }
  steps.push(remaining);
  return steps;
}

/** Un periodo materiale già applicato, per il report del turno. */
interface MaterialStepResult {
  tick: MaterialTick;
  overlay: MaterialFlowOverlay | null;
  extracted: Partial<Record<NaturalResourceKind, number>>;
  depleted: NaturalResourceKind[];
  stepDays: number;
  stockAfter: ResourceStock;
  account: NationalAccount;
  effective: NaturalEndowment;
  date: string;
}

/**
 * Bollettino del **periodo** materiale: aggrega i substep invece di ripetere lo
 * stesso messaggio dodici volte per un salto annuale. Con un solo periodo
 * (turno normale di 30 giorni) le righe sono identiche a prima.
 */
class MaterialPeriodReport {
  private readonly unlocked = new Map<string, string>();
  private readonly shortages = new Map<string, { max: number; count: number; raw: string }>();
  private readonly debts = new Map<string, string>();
  private readonly depleted = new Set<string>();
  private readonly spoiled: Record<string, number> = {};
  private readonly extracted: Record<string, number> = {};
  private readonly produced: Record<string, number> = {};
  private readonly consumed: Record<string, number> = {};
  private readonly fromNature: Record<string, number> = {};
  /** Flussi **effettivi** del periodo, somma dei tick (non un tasso finale). */
  private periodRevenue = 0;
  private periodExpenses = 0;
  private periodInterest = 0;
  private flowLine = '';
  private stockLine = '';

  constructor(private readonly steps: number) {}

  add(step: MaterialStepResult): void {
    for (const tech of step.tick.unlocked) {
      this.unlocked.set(tech.id, `🔬 Nuova tecnologia sbloccata: ${tech.name} — ${tech.effects}.`);
    }
    for (const raw of step.tick.flow.shortages) {
      // «Carburante: deficit di 1.5» → si aggrega per materiale, tenendo il
      // deficit peggiore: il warning del mese 2 non si perde.
      const match = /^(.+?):\s*deficit di\s*(-?[\d.,]+)$/.exec(raw);
      const label = (match ? match[1] : raw).trim();
      const value = match ? Math.abs(Number(match[2].replace(',', '.'))) : 0;
      const current = this.shortages.get(label) || { max: 0, count: 0, raw };
      current.count += 1;
      current.max = Math.max(current.max, Number.isFinite(value) ? value : 0);
      this.shortages.set(label, current);
    }
    for (const [kind, value] of Object.entries(step.tick.spoiled)) {
      if ((value || 0) > 0) this.spoiled[kind] = round3((this.spoiled[kind] || 0) + (value as number));
    }
    for (const rolled of step.tick.rolledDebts) {
      this.debts.set(rolled.id, `📜 Scadenza del debito — ${describeDebtTranche(rolled)}: rifinanziato al nuovo tasso.`);
    }
    // Bilancio ordinario **realizzato** nel periodo: la somma dei tick. Se il
    // tasso del mese evolve, questa cifra non è il tasso finale moltiplicato
    // per i periodi e il bollettino non lo dichiara tale.
    this.periodRevenue = round3(this.periodRevenue + (step.tick.budget?.periodRevenue || 0));
    this.periodExpenses = round3(this.periodExpenses + (step.tick.budget?.periodExpenses || 0));
    this.periodInterest = round3(this.periodInterest + (step.tick.interestPaid || 0));
    for (const [kind, value] of Object.entries(step.extracted)) {
      if ((value || 0) > 0) this.extracted[kind] = round3((this.extracted[kind] || 0) + (value as number));
    }
    for (const kind of step.depleted) this.depleted.add(kind);
    if (step.overlay) {
      for (const [kind, value] of Object.entries(step.overlay.production || {})) {
        if ((value || 0) > 0) this.produced[kind] = round3((this.produced[kind] || 0) + (value as number));
      }
      for (const [kind, value] of Object.entries(step.overlay.consumption || {})) {
        if ((value || 0) > 0) this.consumed[kind] = round3((this.consumed[kind] || 0) + (value as number));
      }
      for (const [kind, value] of Object.entries(step.overlay.naturalInputs || {})) {
        if ((value || 0) > 0) this.fromNature[kind] = round3((this.fromNature[kind] || 0) + (value as number));
      }
      // Ultimo periodo: è lo stato **corrente**, quello che il Dossier mostra.
      this.flowLine = describeMaterialFlow(
        materialFlowBreakdown(step.stockAfter, step.account, step.effective, step.stepDays, step.overlay),
      );
    }
    this.stockLine = `🏭 ${describeStock(step.stockAfter, step.account)}`;
  }

  lines(): string[] {
    const out: string[] = [...this.unlocked.values()];
    for (const [label, info] of this.shortages) {
      out.push(info.count === 1
        ? `⚠️ Carenza materiale — ${info.raw}.`
        : `⚠️ Carenza materiale — ${label}: deficit fino a ${round3(info.max)} in ${info.count} periodi su ${this.steps}.`);
    }
    if (this.flowLine) out.push(`⚙️ Bilancio materiale degli oggetti — ${this.flowLine}.`);
    if (this.steps > 1 && (this.periodRevenue !== 0 || this.periodExpenses !== 0 || this.periodInterest !== 0)) {
      out.push(`💵 Bilancio ordinario del periodo (${this.steps} periodi): entrate ${this.periodRevenue}, spese ${this.periodExpenses} (interessi ${this.periodInterest}), saldo ${round3(this.periodRevenue - this.periodExpenses)}.`);
    }
    // L'aggregato materiale è **preesistente** al bilancio fiscale e non ne
    // dipende: un periodo lungo senza entrate/spese misurate deve comunque
    // dichiarare ciò che gli impianti hanno prodotto, consumato e prelevato.
    if (this.steps > 1) {
      const parts = [
        describeAmounts(this.produced, 'prodotti dagli impianti'),
        describeAmounts(this.consumed, 'consumati dagli impianti'),
        describeAmounts(this.fromNature, 'prelevati dai giacimenti'),
      ].filter(Boolean);
      if (parts.length > 0) out.push(`🔁 Nel periodo (${this.steps} periodi): ${parts.join(' · ')}.`);
    }
    if (this.stockLine) out.push(this.stockLine);
    const lost = Object.entries(this.spoiled).filter(([, value]) => value > 0.01);
    if (lost.length > 0) {
      const detail = lost.map(([kind, value]) => `${kind} ${round3(value)}`).join(', ');
      out.push(`📦 Magazzino al tetto: perduto ${detail} (capacità di stoccaggio superata).`);
    }
    out.push(...this.debts.values());
    const extractedKinds = NATURAL_RESOURCE_KINDS.filter(kind => (this.extracted[kind] || 0) > 0);
    if (extractedKinds.length > 0) {
      out.push(`⛏️ Estrazione risorse: ${extractedKinds.map(kind => `${round3(this.extracted[kind])} ${kind}`).join(', ')}.`);
    }
    for (const kind of this.depleted) {
      out.push(`🪫 Risorsa esaurita: ${kind} — le produzioni che ne dipendevano perdono il bonus del giacimento.`);
    }
    return out;
  }
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** Review finale (item 5) — Intervallo di limitazione degli avvisi di ripiego
 *  legacy: un minuto per polity e motivo, abbastanza per vedere il problema in
 *  un tick lungho senza una riga per lettura. */
const LEGACY_NEEDS_WARN_INTERVAL_MS = 60_000;

/** «Armamenti 1,2 · Carburante 3,4» — etichette del motore, niente inventato. */
function describeAmounts(amounts: Record<string, number>, verb: string): string {
  const entries = Object.entries(amounts).filter(([, value]) => value > 0);
  if (entries.length === 0) return '';
  const detail = entries.map(([kind, value]) => `${materialLabel(kind)} ${round3(value)}`).join(' · ');
  return `${verb}: ${detail}`;
}

export class NationStateService {
  /** Magazzino materiale per polity (cibo, vestiario, armamenti, carburante…). */
  private resourceStocks = new Map<string, ResourceStock>();
  private resourceLedgers = new Map<string, ResourceLedger>();
  private market: WorldMarket = emptyMarket();
  private marketSeeded = false;
  /**
   * Rientranza della lettura dei reparti persistiti: il seed degli oggetti
   * (lazy) legge a sua volta le scorte per le tecnologie. Durante quel giro la
   * semina resta legacy; il chiamante esterno la riscrive appena i reparti
   * esistono, quindi il risultato finale ha la contabilità giusta.
   */
  private persistentNeedsInFlight = 0;

  /** Review finale — Frequenza minima dei log di ripiego legacy sul fabbisogno
   *  militare: un tick legge le scorte molte volte e un avviso per lettura
   *  renderebbe il log illeggibile. */
  private readonly legacyNeedsWarnings = new Map<string, number>();

  /** Modificatori nazionali proposti dal modello (persistenti, poi decadono). */
  private nationalModifiers = new Map<string, NationalModifiers>();
  private modifiersLoaded = false;

  constructor(private readonly ctx: NationStateContext) {}

  // ── Avanzamento materiale del turno e read model risorse ────────────────

  advanceResources(
    days: number, accounts?: Record<string, NationalAccount>, asOfDate: string = this.ctx.currentDate(),
    hooks?: MaterialAdvanceHooks,
  ): string[] {
    if (this.ctx.isStrictGame() || days <= 0) return [];
    const snapshot = accounts ?? this.ctx.sessionAccounts();
    const lines: string[] = [];
    // OP-OBJECTS TIME-STEP: un salto lungo è **tanti periodi materiali**. La
    // disponibilità (scorte, estrazione, allocazione degli impianti, fabbisogno
    // di armate e navi) si ricalcola a ogni substep: se una risorsa finisce al
    // mese 2, la fabbrica non può lavorare come se fosse disponibile fino al
    // mese 12. `advanceStock` continua a gestire **un solo** periodo.
    //
    // OP-OBJECTS PARTIAL-PERIOD: i periodi sono il **tempo comune** del salto —
    // anche del mondo. Il periodo è il ciclo esterno, le polity quello interno:
    // `accountsForStep` è chiamato esattamente una volta per periodo (mai una
    // volta per polity: il motore del mondo non va avanzato più volte).
    const steps = splitMaterialPeriod(days);
    const polities = Object.entries(snapshot).filter(([polityId, account]) =>
      Boolean(polityId) && polityId !== 'neutral' && account.provinces !== 0);
    const reports = new Map<string, MaterialPeriodReport>();
    let elapsed = 0;
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index];
      elapsed += step;
      // La data del substep è quella che il periodo raggiunge davvero: le
      // scadenze maturano quando maturano, non tutte all'ultimo giorno.
      const stepDate = steps.length === 1 ? asOfDate : addDays(asOfDate, elapsed - days);
      // Il conto nazionale **del periodo**: il mondo avanza dentro questo loop,
      // non in un ciclo separato (P2).
      const stepAccounts = hooks?.accountsForStep?.({ index, stepDays: step, stepDate }) ?? snapshot;
      // P0-D: il piano del periodo (ordine e costo della forza dichiarata) è
      // deciso **prima** dei fabbisogni, una volta per substep.
      const periodPlan = hooks?.beforeMaterialPeriod?.({ index, stepDays: step, stepDate });
      if (periodPlan?.lines) lines.push(...periodPlan.lines);
      const legacyFactors = periodPlan?.legacyMilitaryFactorByPolity ?? {};
      // Accumulatore **solo del substep corrente**. Ogni valore nasce dal
      // `MaterialTick.fulfillment` della sua polity e viene consegnato al fronte
      // quando tutte le polity hanno finito: nessun dato persiste fra periodi.
      const fulfillmentByPolity: Record<string, MaterialFulfillment> = {};
      for (const [polityId, fallback] of polities) {
        const account = stepAccounts[polityId] ?? fallback;
        const player = polityId === this.ctx.playerPolityId();
        let report = player ? reports.get(polityId) : null;
        if (player && !report) {
          report = new MaterialPeriodReport(steps.length);
          reports.set(polityId, report);
        }
        // Il periodo materiale e gli ordini militari del **medesimo** periodo
        // leggono lo stesso passaggio di allocazione: la fabbrica che ha
        // lavorato a pieno regime non sospende l'ordine che ha rifornito.
        //
        // P0-B: **prima** del periodo lo stato del mondo si assesta (fronti),
        // così il fabbisogno è quello vero: un reparto trasferito fuori teatro
        // consuma ×1, non il coefficiente di una guerra che non sta più vivendo.
        if (player && hooks?.beforePlayerSlice) {
          lines.push(...hooks.beforePlayerSlice({ polityId, index, stepDays: step, stepDate }));
        }
        const stepResult = this.advancePolityMaterialStep(
          polityId, account, step, stepDate, report ?? null, legacyFactors[polityId] ?? 1,
          hooks?.persistentMilitaryNeedsForPolity?.(polityId) ?? null,
        );
        const overlay = stepResult.overlay;
        fulfillmentByPolity[polityId] = stepResult.fulfillment;
        if (player && hooks?.onPlayerSlice) {
          lines.push(...hooks.onPlayerSlice({
            polityId, index, stepDays: step, stepDate, factors: overlay?.facilityFactors || {},
            fulfillment: stepResult.fulfillment,
          }));
        }
      }
      if (hooks?.onMaterialPeriod) {
        lines.push(...hooks.onMaterialPeriod({ index, stepDays: step, stepDate, fulfillmentByPolity }));
      }
    }
    // Un bollettino per polity, emesso **una volta sola** per l'intero salto.
    for (const report of reports.values()) lines.push(...report.lines());
    // I modificatori nazionali decadono verso la neutralità: nessun effetto dura
    // per sempre se la causa che lo ha generato non viene rinnovata. La
    // granularità resta quella di prima — una volta per avanzamento — perché è
    // una scelta di **bilancio**, non di flusso materiale (OP-OBJECTS TIME-STEP
    // §limiti): il tick a periodi non la cambia.
    for (const [polityId] of polities) {
      this.decayPolityModifiers(polityId);
    }
    return lines;
  }

  /**
   * Un **periodo materiale** di una polity (max 30 giorni). Ordine del tick:
   *
   * ```
   * A. stato iniziale del periodo (scorte e silo)
   * B. estrazione naturale del periodo → silo
   * C. disponibilità effettiva (scorte + silo, senza doppio conteggio)
   * D. allocazione degli impianti + E. consumi di armate e navi → overlay
   * F. advanceStock() del periodo (flow, tetti, carenze, debito)
   * G. persistenza di scorte e silo
   * ```
   */
  private advancePolityMaterialStep(
    polityId: string, account: NationalAccount, stepDays: number, stepDate: string,
    report: MaterialPeriodReport | null,
    /** P0-D: coefficiente dell'ordine del periodo per la forza **dichiarata**. */
    legacyMilitaryFactor = 1,
    /** P4: fabbisogno militare reale della polity (ha priorità sul legacy). */
    militaryOverride: { period: MaterialNeeds; structural: MaterialNeeds } | null = null,
  ): { overlay: MaterialFlowOverlay | null; fulfillment: MaterialFulfillment } {
    // A. Stato iniziale del periodo.
    const stock = this.resourceStock(polityId);
    const ledger = this.resourceLedger(polityId);
    // B. Estrazione naturale del periodo: finisce **subito** nel silo.
    const natural = advanceLedger(ledger, account, stepDays);
    this.saveResourceLedger(polityId, natural.ledger);
    applyGlobalExtraction(this.ensureMarket(), natural.extracted);
    // C+D+E. Disponibilità effettiva e oggetti reali: l'estrazione del periodo è
    // già nel silo, quindi la disponibilità dei giacimenti è il silo e basta
    // (`monthlyExtraction: false`): una sola fonte, nessun doppio conteggio.
    // `stepDays` dice all'allocazione che il fabbisogno da coprire è quello del
    // **periodo** (15 giorni = mezzo mese), non del mese intero.
    const overlay = this.materialOverlay(polityId, { monthlyExtraction: false, stepDays });
    // La filiera prende i minerali dal silo: se è vuoto non si produce nulla in più.
    const drawn = drawResourceStockpile(natural.ledger, overlay?.naturalInputs || {});
    this.saveResourceLedger(polityId, drawn.ledger);
    // Una risorsa esaurita smette di dare i bonus di produzione del giacimento.
    const effective = effectiveEndowment(drawn.ledger, naturalResourcesFor(polityId));
    // F. Un solo periodo: `advanceStock` applica flow, tetti, carenze e debito.
    // P0-D: la forza dichiarata paga il coefficiente dell'ordine del periodo
    // (solo il militare: civile, impianti e giacimenti restano identici).
    const tick = advanceStock(
      stock, account, stepDays, effective, stepDate, overlay, undefined, legacyMilitaryFactor,
      // P4 — una polity con reparti persistiti consuma i **loro** fabbisogni: il
      // percorso legacy (`legacyMilitaryNeeds × legacyWarConsumptionFactor`) non
      // si somma e non si applica due volte.
      militaryOverride ?? undefined,
    );
    // G. Persistenza.
    this.saveResourceStock(polityId, tick.stock);
    // La copertura del periodo esce dal tick **già calcolata**: chi combatte la
    // legge, non la ricava dalle scorte che il tick ha appena decurtato.
    const fulfillment = tick.fulfillment;
    if (!report) return { overlay, fulfillment };
    report.add({ tick, overlay, extracted: natural.extracted, depleted: natural.depleted, stepDays, stockAfter: tick.stock, account, effective, date: stepDate });
    return { overlay, fulfillment };
  }

  /** Decadimento dei modificatori nazionali verso la neutralità. */
  private decayPolityModifiers(polityId: string): void {
    const current = this.modifiersFor(polityId);
    if (!hasModifiers(current)) return;
    this.saveModifiers(polityId, decayModifiers(current));
  }

  /**
   * Contributo degli oggetti reali, solo per il paese giocatore: gli altri
   * paesi non hanno oggetti persistenti e restano sul percorso legacy.
   */
  private materialOverlay(polityId: string, options?: { monthlyExtraction?: boolean; stepDays?: number }): MaterialFlowOverlay | null {
    if (polityId !== this.ctx.playerPolityId()) return null;
    try {
      return this.ctx.materialOverlay ? this.ctx.materialOverlay(options) : null;
    } catch {
      return null;
    }
  }

  /** Magazzino del paese giocatore, per API e dossier. */
  getResources() {
    const account = this.ctx.sessionAccounts()[this.ctx.playerPolityId()];
    const ledger = this.resourceLedger(this.ctx.playerPolityId());
    const market = this.ensureMarket();
    const natural = summarizeLedger(ledger, account);
    const stock = this.resourceStock(this.ctx.playerPolityId());
    const overlay = this.materialOverlay(this.ctx.playerPolityId());
    const gdp = Math.max(0, Number(account?.nominalGdpUsdBillions) || 0);
    const debtRatioPct = gdp > 0 ? debtOf(stock) / gdp * 100 : 0;
    return {
      stock,
      account,
      natural,
      market: natural.map(summary => marketQuote(market, summary.kind)),
      debt: Math.round(debtOf(stock) * 100) / 100,
      /** Debito pubblico **lordo**: titoli + scoperto di cassa. */
      debtGross: Math.round(debtOf(stock) * 100) / 100,
      /**
       * Debito **netto** della cassa positiva: lordo − liquidità disponibile.
       * Con cassa negativa coincide col lordo (lo scoperto è già dentro).
       */
      debtNet: Math.round(netDebtOf(stock) * 100) / 100,
      /** Bilancio ordinario canonico del mese (voci primarie, extra, interessi). */
      budget: account?.ordinaryBudget ?? null,
      /** Debito pubblico in essere: titoli con tasso e scadenza. */
      debts: stock.debts,
      overdraft: Math.round(overdraftOf(stock) * 100) / 100,
      /** Interessi passivi annui sull'intero debito (mld). */
      annualInterest: Math.round(annualDebtServiceMld(stock) * 100) / 100,
      /** Scadenza media ponderata residua dei titoli (anni). */
      averageMaturityYears: averageMaturityYears(stock.debts, this.ctx.currentDate()),
      debtRatioPct: Math.round(debtRatioPct * 10) / 10,
      /** Capacità di stoccaggio e fabbisogno mensile del magazzino materiale. */
      // Il tetto nasce dal fabbisogno **strutturale** (base di pace dei reparti),
      // come in `advanceStock`: la guerra consuma di più, non costruisce depositi.
      capacity: storageCapacity(account, effectiveMaterialNeeds(account, overlay,
        overlay?.structuralMilitaryNeeds ?? overlay?.militaryNeeds)),
      needs: effectiveMaterialNeeds(account, overlay),
      /**
       * Bilancio materiale del mese (quanto produco, quanto consumo, saldo e
       * materiale perso al tetto). Derivato dalle stesse funzioni del motore
       * sullo stato corrente: nessuna scrittura, nessuno stato duplicato.
       * Nei giochi in modalità stretta il magazzino non avanza (il motore
       * restituisce `null`): il bilancio non viene inventato.
       */
      balance: this.ctx.isStrictGame() ? null : materialBalance(stock, account, effectiveEndowment(ledger, naturalResourcesFor(this.ctx.playerPolityId())), undefined, overlay),
      /**
       * Da dove arriva e dove finisce ogni materiale (impianti, armate, navi,
       * consumi civili, produzione naturale). Stessa aritmetica del tick.
       */
      flow: this.ctx.isStrictGame() ? null : materialFlowBreakdown(stock, account, effectiveEndowment(ledger, naturalResourcesFor(this.ctx.playerPolityId())), undefined, overlay),
      creditLimit: creditLimit(account),
      creditHeadroom: Math.round(creditHeadroom(stock, account) * 100) / 100,
      /** Tasso di mercato che la nazione otterrebbe oggi per una nuova emissione. */
      marketRatePct: marketRatePct(debtRatioPct, 10),
      modifiers: this.modifiersFor(this.ctx.playerPolityId()),
    };
  }

  // ── Magazzino ───────────────────────────────────────────────────────────

  /**
   * Fabbisogno militare **strutturale** dei reparti persistiti della polity
   * (base di pace, senza coefficiente d'ordine), per i percorsi di **scrittura**
   * (semina, tick): è la stessa grandezza usata da `advanceStock` e dall'allarme
   * dei rifornimenti (`GovernmentSalienceSnapshot`), presa dal gancio canonico
   * del periodo. Le scorte iniziali non possono nascere su una contabilità
   * diversa da quella che le consuma.
   *
   * `null` quando non esistono reparti persistiti (partita legacy): il
   * chiamante ricade sulla semina di sempre.
   */
  private persistentMilitaryNeeds(polityId: string): MaterialNeeds | null {
    // Rientranza: il seed lazy degli oggetti legge le scorte per le tecnologie.
    // Durante quel giro la semina resta legacy; il chiamante esterno la
    // riscrive appena i reparti esistono.
    if (this.persistentNeedsInFlight > 0) {
      this.warnLegacyNeedsFallback('rientranza', polityId);
      return null;
    }
    this.persistentNeedsInFlight += 1;
    try {
      return this.ctx.persistentMilitaryNeedsForPolity?.(polityId)?.structural ?? null;
    } catch (error) {
      console.warn('[GameSession] Fabbisogno militare dei reparti non disponibile:', error);
      return null;
    } finally {
      this.persistentNeedsInFlight -= 1;
    }
  }

  /**
   * Stessa grandezza, ma dai soli reparti **già persistiti**: lettura pura, senza
   * materializzare lo stato militare. Una lettura (peek dei conti, rapporto
   * debito/PIL) non deve creare righe operative.
   */
  private persistedMilitaryNeeds(polityId: string): MaterialNeeds | null {
    // Rientranza dal seed lazy: la lettura interna resta grezza (il chiamante
    // scrivente riallinea appena i reparti esistono).
    if (this.persistentNeedsInFlight > 0) {
      this.warnLegacyNeedsFallback('rientranza', polityId);
      return null;
    }
    this.persistentNeedsInFlight += 1;
    try {
      const needs = this.ctx.persistedMilitaryNeedsForPolity?.(polityId) ?? null;
      // Reparti non ancora persistiti (partita legacy): la lettura misura la
      // capacità sul fabbisogno legacy, più basso di quello dei reparti. Il
      // ripiego è dichiarato, non silenzioso.
      if (needs === null) this.warnLegacyNeedsFallback('nessuna unità persistita', polityId);
      return needs;
    } catch (error) {
      console.warn('[GameSession] Fabbisogno militare persistito non disponibile:', error);
      return null;
    } finally {
      this.persistentNeedsInFlight -= 1;
    }
  }

  /** R (review finale) — Il ripiego legacy del fabbisogno militare non è più
   *  silenzioso: quando una lettura misura scorte e capacità senza i reparti
   *  persistiti (rientranza dal seed degli oggetti, partita legacy) il tetto è
   *  più basso di quello dei percorsi di scrittura. La consolidazione delle due
   *  contabilità è rinviata (ruling): almeno il ripiego si vede nei log. Il
   *  limite di frequenza evita una riga per ogni lettura di un tick. */
  private warnLegacyNeedsFallback(reason: string, polityId: string): void {
    const key = `${reason}:${polityId}`;
    const now = Date.now();
    const last = this.legacyNeedsWarnings.get(key);
    if (last !== undefined && now - last < LEGACY_NEEDS_WARN_INTERVAL_MS) return;
    this.legacyNeedsWarnings.set(key, now);
    console.warn(`[GameSession] Fabbisogno militare legacy usato per ${polityId} (${reason}): scorte e capacità misurate senza i reparti persistiti.`);
  }

  /**
   * Bisogni su cui si misura la **capacità** di stoccaggio della polity.
   * `source` distingue le scritture (gancio canonico, può materializzare) dalle
   * letture (soli reparti persistiti): la stessa cifra, mai uno stato nuovo.
   */
  private capacityNeeds(account: NationalAccount, polityId: string, source: 'write' | 'read' = 'write'): MaterialNeeds {
    // Solo civile + militare strutturale: l'overlay degli oggetti fornirebbe la
    // **stessa** base di pace (`materialFlow().structuralMilitaryNeeds`) e
    // leggerebbe a sua volta le scorte, creando una rientranza inutile.
    const military = source === 'read'
      ? this.persistedMilitaryNeeds(polityId)
      : this.persistentMilitaryNeeds(polityId);
    return effectiveMaterialNeeds(account, undefined, military ?? undefined);
  }

  private seedNationalStock(account: NationalAccount, polityId: string, source: 'write' | 'read' = 'write'): ResourceStock {
    const profile = this.ctx.worldStateOptions().initialProfiles?.[polityId];
    const military = source === 'read'
      ? this.persistedMilitaryNeeds(polityId)
      : this.persistentMilitaryNeeds(polityId);
    return seedStock(account, naturalResourcesFor(polityId), this.ctx.currentDate(),
      profile?.economy.treasuryUsdBillions, profile?.resources, military ?? undefined);
  }

  /**
   * Lettura grezza di una riga di magazzino (senza bonifiche né tetti): serve
   * solo alla lettura **rientrante** dal seed lazy degli oggetti, che chiede le
   * tecnologie e non deve riscrivere nulla con una capacità ancora incompleta.
   */
  private rawStoredStock(polityId: string): ResourceStock | null {
    try {
      const stored = resourceRepository.get(this.ctx.gameId, polityId);
      return stored ? normalizeStock(stored.stock) : null;
    } catch {
      return null;
    }
  }

  /**
   * Magazzino già noto (cache o DB), senza seminarne uno nuovo. Serve agli
   * overlay di sola lettura (rapporto debito/PIL) che non devono creare righe.
   *
   * `repair: false` è la variante **strettamente** non riparante: legge solo la
   * riga già persistita (o la cache già nota) e non salva nulla, non semina e
   * non mette in cache il risultato. Serve alle letture che devono garantire
   * zero scritture anche quando il salvataggio è legacy o sporco; il
   * comportamento storico degli altri client resta invariato (default `true`).
   *
   * L'epoca però non si ignora: la **classificazione** di `stockForEra` è pura e
   * viene riusata qui. Una riga che i percorsi di scrittura riseminerebbero dai
   * dati dell'epoca (residuo della semina moderna in un mondo storico) non è un
   * fatto verificato — cassa e debito sono su scala 2024 — e diventa `null`
   * invece di un numero inventato. Una riga valida che richiede solo la
   * bonifica di date/tasso del debito ereditato si restituisce **proiettata**,
   * senza upsert e senza cache: il salvataggio resta quello di prima.
   */
  peekResourceStock(polityId: string, options: { repair?: boolean } = {}): ResourceStock | null {
    const cached = this.resourceStocks.get(polityId);
    if (cached) return cached;
    if (options.repair === false) {
      const stored = this.rawStoredStock(polityId);
      if (!stored) return null;
      // Classificazione d'epoca in sola lettura. Il conto iniziale serve solo
      // al ramo moderno (tasso del debito ereditato) e si risolve dai soli
      // profili iniziali: `sessionAccounts()` passerebbe dal percorso che
      // ripara le scorte (bonifica e upsert), cioè da una scrittura.
      const opts = this.ctx.worldStateOptions();
      const modernEra = !!(opts.modernFacts || opts.initialProfiles?.[polityId]);
      const account = modernEra ? this.ctx.initialAccounts()[polityId] ?? null : null;
      const { stock: eraStock, legacyModernSeed } = this.stockForEra(polityId, stored, account);
      // Residuo della semina moderna in un mondo storico: servirebbe una
      // risemina dai dati dell'epoca, che una lettura non può fare. Cassa e
      // scorte della riga sono su scala 2024: nessun fatto verificato.
      if (legacyModernSeed) return null;
      // Mondo moderno: la bonifica tocca anche il **tasso** del debito ereditato.
      // Senza conto iniziale la proiezione userebbe il carry minimo, non quello
      // vero: meglio nessun fatto che uno sbagliato.
      if (modernEra && !account) return null;
      // Una riga interamente a zero è una semina mancata, non una nazione
      // senza risorse: come nella lettura storica equivale a nessun magazzino
      // noto. Qui però non si ripara: la riga resta com'è.
      const empty = !(eraStock.money > 0)
        && eraStock.debts.length === 0
        && !(eraStock.food > 0) && !(eraStock.clothing > 0)
        && !(eraStock.weapons > 0) && !(eraStock.fuel > 0);
      if (empty) return null;
      // Bonifica d'epoca solo di **vista** (date/tasso del debito ereditato,
      // debito 2024 fuori dai mondi storici): nessun upsert, nessuna cache.
      return eraStock;
    }
    // Rientranza dal seed lazy degli oggetti: lettura pura, nessuna scrittura.
    if (this.persistentNeedsInFlight > 0) return this.rawStoredStock(polityId);
    try {
      const stored = resourceRepository.get(this.ctx.gameId, polityId);
      if (!stored) return null;
      // I mondi storici non ereditano il debito 2024: la bonifica vale anche
      // per le righe scritte prima di questa correzione.
      const { stock: eraStock, changed, legacyModernSeed } = this.stockForEra(polityId, stored.stock);
      // Residuo della semina moderna in un mondo storico: si risemina dai dati
      // dell'epoca (cassa e scorte erano su scala 2024).
      const account = this.ctx.initialAccounts()[polityId];
      if (legacyModernSeed && account) {
        // Lettura: anche la risemina d'epoca non materializza stato militare.
        const reseeded = this.seedNationalStock(account, polityId, 'read');
        this.saveResourceStock(polityId, reseeded);
        return reseeded;
      }
      // Una riga interamente a zero è una semina mancata, non una nazione
      // senza risorse: non va messa in cache (il repair la risemina), e per
      // l'overlay di sola lettura equivale a nessun magazzino noto.
      const empty = !(eraStock.money > 0)
        && eraStock.debts.length === 0
        && !(eraStock.food > 0) && !(eraStock.clothing > 0)
        && !(eraStock.weapons > 0) && !(eraStock.fuel > 0);
      if (empty) return null;
      // Realismo anche in lettura: le scorte legacy oltre la capacità reale
      // vengono riportate al tetto nella **vista**, mai nel salvataggio.
      const { stock: trimmed, spoiled } = account
        ? capStock(eraStock, account, this.capacityNeeds(account, polityId, 'read'))
        : { stock: eraStock, spoiled: {} };
      // Review finale — Un ritaglio deciso con la capacità di LETTURA non si
      // persiste e non si mette in cache: se i reparti persistiti mancano
      // (partita legacy o lettura rientrante) quel tetto è più basso di quello
      // dei percorsi di scrittura, e salvarlo qui perderebbe scorte in modo
      // irreversibile. Il taglio resta dove appartiene: tick e semina.
      if (Object.keys(spoiled).length > 0) return trimmed;
      if (changed) this.saveResourceStock(polityId, trimmed);
      this.resourceStocks.set(polityId, trimmed);
      return trimmed;
    } catch {
      return null;
    }
  }

  /** Magazzino in sola cache (nessuna query): per i conti degli NPC. */
  peekStockCached(polityId: string): ResourceStock | null {
    return this.resourceStocks.get(polityId) ?? null;
  }

  /**
   * Conto in **lettura** con il bilancio ordinario canonico: entrate primarie +
   * ricavi naturali, spese primarie + interessi, con il prorata del mese.
   *
   * Le fonti sono le stesse del tick: `annualDebtServiceMld(stock)` per gli
   * interessi e l'endowment **effettivo** (registro in cache/DB, altrimenti la
   * dotazione naturale della semina) per i ricavi. Il registro si legge senza
   * scrivere: una lettura del Consiglio non crea né ripara righe.
   *
   * `stock` esplicito evita una seconda lettura quando il chiamante lo ha già
   * in mano (`sessionAccounts`/Dossier); `stock: null` significa «non noto»:
   * senza interessi misurati un totale con interessi a zero sarebbe una cifra
   * inventata, quindi il conto resta quello originale (voci primarie).
   * In strict il conto resta invariato.
   */
  ordinaryBudgetAccount(
    account: NationalAccount,
    polityId: string,
    options: { stock?: ResourceStock | null; repairStock?: boolean } = {},
  ): NationalAccount {
    if (this.ctx.isStrictGame()) return account;
    const stock = options.stock !== undefined
      ? options.stock
      : this.peekResourceStock(polityId, { repair: options.repairStock !== false });
    // Magazzino non noto: gli interessi sono ignoti. Sommare i soli ricavi
    // naturali a un totale con «interessi 0» comporrebbe un saldo che il motore
    // non ha misurato; il conto originale (primarie) è l'unica lettura vera.
    if (!stock) return account;
    const ledger = this.peekResourceLedger(polityId);
    // Senza registro vale la dotazione naturale: la stessa da cui nasce la
    // semina. Una lettura non materializza silo né estrazione.
    const endowment = ledger
      ? effectiveEndowment(ledger, naturalResourcesFor(polityId))
      : naturalResourcesFor(polityId);
    return withOrdinaryBudget(account, {
      extraRevenue: naturalResourceRevenueMonthly(endowment),
      annualDebtService: annualDebtServiceMld(stock),
    });
  }

  /** Magazzino materiale della polity: cache → DB → seed dai dati iniziali. */
  resourceStock(polityId: string): ResourceStock {
    const cached = this.resourceStocks.get(polityId);
    if (cached) return cached;
    // Rientranza dal seed lazy degli oggetti (che legge le tecnologie): la
    // lettura interna non deve riseminare né ritagliare le scorte con una
    // capacità misurata su reparti non ancora materializzati.
    if (this.persistentNeedsInFlight > 0) return this.rawStoredStock(polityId) ?? normalizeStock({});
    try {
      const stored = resourceRepository.get(this.ctx.gameId, polityId);
      if (stored) {
        // I mondi storici non ereditano il debito 2024: la bonifica vale anche
        // per le righe scritte prima di questa correzione.
        const { stock: eraStock, changed, legacyModernSeed } = this.stockForEra(polityId, stored.stock);
        const account = this.ctx.initialAccounts()[polityId] ?? this.ctx.sessionAccounts()[polityId];
        // Residuo della semina moderna in un mondo storico: si risemina dai
        // dati dell'epoca (cassa e scorte erano su scala 2024).
        if (legacyModernSeed && account) {
          const reseeded = this.seedNationalStock(account, polityId);
          this.saveSeededStock(polityId, reseeded);
          return reseeded;
        }
        // Riparazione mirata: un magazzino interamente a zero per una nazione
        // che esiste è una riga mai seminata (non una nazione senza risorse) e
        // va riseminata dai dati di partenza. Una riga con titoli di debito è
        // «seminata» anche a cassa zero.
        const isEmpty = !(eraStock.money > 0)
          && eraStock.debts.length === 0
          && !(eraStock.food > 0)
          && !(eraStock.clothing > 0)
          && !(eraStock.weapons > 0) && !(eraStock.fuel > 0);
        if (isEmpty && account) {
          const repaired = this.seedNationalStock(account, polityId);
          this.saveSeededStock(polityId, repaired);
          return repaired;
        }
        // Realismo del magazzino anche per i salvataggi vecchi: le scorte oltre
        // la capacità reale (multipli fissi del consumo) vengono riportate al
        // tetto, così una nazione fragile non mostra dispense piene.
        const { stock: trimmed, spoiled } = account
          ? capStock(eraStock, account, this.capacityNeeds(account, polityId))
          : { stock: eraStock, spoiled: {} };
        if (Object.keys(spoiled).length > 0 || changed) this.saveResourceStock(polityId, trimmed);
        this.resourceStocks.set(polityId, trimmed);
        return trimmed;
      }
    } catch (error) {
      console.warn('[GameSession] Lettura magazzino non disponibile:', error);
    }
    // Il magazzino nasce dai dati di partenza della nazione (province iniziali
    // del mondo), non dallo stato corrente di una partita già avanzata.
    const account = this.ctx.initialAccounts()[polityId]
      ?? this.ctx.sessionAccounts()[polityId];
    if (!account) {
      // Nessun conto: non si persiste un magazzino vuoto (sarebbe una
      // tesoreria a zero permanente). Al prossimo tick, con un conto, si semina.
      return normalizeStock({});
    }
    const seeded = this.seedNationalStock(account, polityId);
    this.saveSeededStock(polityId, seeded);
    return seeded;
  }

  /** Adotta in cache uno stock già persistito da una transazione cross-authority. */
  adoptResourceStock(polityId: string, stock: ResourceStock): void {
    this.resourceStocks.set(polityId, stock);
  }

  /**
   * Salva una scorta **appena seminata** e riallinea l'ancora di prontezza
   * iniziale degli oggetti: la firma canonica include lo stock e il bootstrap
   * dei reparti precede la semina delle scorte (la capacità nasce dai reparti).
   */
  private saveSeededStock(polityId: string, stock: ResourceStock): void {
    this.saveResourceStock(polityId, stock);
    try {
      this.ctx.operationalObjects?.()?.refreshInitialReadinessSignature?.();
    } catch (error) {
      console.warn('[GameSession] Ancora di prontezza iniziale non riallineata:', error);
    }
  }

  /** Invalida una sola polity: la prossima lettura torna all'authority DB. */
  invalidateResourceStock(polityId: string): void {
    this.resourceStocks.delete(polityId);
  }

  saveResourceStock(polityId: string, stock: ResourceStock): void {
    this.resourceStocks.set(polityId, stock);
    try {
      resourceRepository.upsert(this.ctx.gameId, polityId, stock, this.ctx.currentTurn(), this.ctx.currentDate());
    } catch (error) {
      console.warn('[GameSession] Impossibile salvare il magazzino:', error);
    }
  }

  /**
   * Bonifica del magazzino secondo l'epoca. Nei mondi storici il debito
   * ereditato dal registro 2024 è anacronistico: va rimosso anche dai
   * salvataggi scritti prima di questa correzione. Se la nazione non ha ancora
   * emesso debito proprio, la riga è un residuo della semina moderna e va
   * riseminata dai dati storici (altrimenti cassa e scorte restano su scala
   * 2024, incoerenti col PIL dell'epoca).
   *
   * Nei mondi moderni lo stock ereditato resta, ma **al tasso effettivo di
   * carry**: la semina vecchia applicava il premio di rischio pieno a tutto il
   * capitale, e i paesi più indebitati (Italia, Giappone, Singapore, Grecia,
   * USA) partivano in crisi di insolvenza critica prima che il giocatore
   * potesse agire. La bonifica è idempotente e non tocca il debito emesso dal
   * giocatore.
   *
   * È una funzione **pura**: classifica e proietta, non scrive e non mette in
   * cache. `account` esplicito (anche `null`) serve alle letture a scritture
   * zero, che non possono passare da `sessionAccounts()` — il cui percorso
   * delle scorte ripara e salva.
   */
  private stockForEra(
    polityId: string,
    stock: ResourceStock,
    accountOverride?: NationalAccount | null,
  ): { stock: ResourceStock; changed: boolean; legacyModernSeed: boolean } {
    if (!this.ctx.worldStateOptions().modernFacts && !this.ctx.worldStateOptions().initialProfiles?.[polityId]) {
      const debts = Array.isArray(stock.debts) ? stock.debts : [];
      const hadInherited = debts.some(debt => String(debt.id || '').startsWith('debt-inherited-'));
      if (!hadInherited) return { stock, changed: false, legacyModernSeed: false };
      const cleaned = dropRegistryInheritedDebt(stock);
      return { stock: cleaned, changed: true, legacyModernSeed: cleaned.debts.length === 0 };
    }
    // Mondo moderno: tasso dello stock ereditato al carry **e** date sulla scala
    // del mondo. La semina avveniva prima che la sessione conoscesse la data del
    // mondo, quindi un mondo del 2000 nasceva con titoli datati 1951 e **scaduti
    // da decenni** (scadenza media del dossier a zero). Vale anche per i
    // salvataggi scritti prima della correzione dell'ordine.
    const account = accountOverride !== undefined
      ? accountOverride
      : this.ctx.initialAccounts()[polityId] ?? this.ctx.sessionAccounts()[polityId];
    const debtRatioPct = Math.max(0, Number(account?.debtBurdenPct || 0));
    // La data di partenza del mondo: `startDate` del motore, con ripiego sulla
    // data corrente di gioco (che per una partita appena nata è quella).
    const worldStartDate = this.ctx.worldStateOptions().startDate || this.ctx.currentDate();
    if (!worldStartDate) return { stock, changed: false, legacyModernSeed: false };
    if (!hasUnnormalizedInheritedDebt(stock, debtRatioPct, worldStartDate)) {
      return { stock, changed: false, legacyModernSeed: false };
    }
    return {
      stock: normalizeInheritedDebtStock(stock, debtRatioPct, worldStartDate),
      changed: true,
      legacyModernSeed: false,
    };
  }

  /**
   * Crea — se mancante — il magazzino della polity controllata dai suoi dati di
   * partenza. Le altre nazioni vengono seminate al primo tick che le riguarda
   * (`advanceResources`), sempre dai dati iniziali del mondo. Lazy di proposito:
   * un seed eager di tutte le nazioni costerebbe decine di secondi all'avvio.
   */
  seedInitialResources(): void {
    if (this.ctx.isStrictGame() || !this.ctx.playerPolityId()) return;
    const playerPolityId = this.ctx.playerPolityId();
    if (this.resourceStocks.has(playerPolityId)) return;
    try {
      if (resourceRepository.get(this.ctx.gameId, playerPolityId)) return;
    } catch { /* tabella non ancora pronta: si semina comunque */ }
    const account = this.ctx.initialAccounts()[playerPolityId];
    if (!account || account.provinces === 0) return;
    // Le scorte iniziali nascono dalle risorse naturali reali della nazione,
    // come nel percorso di riparazione: i due seed devono coincidere.
    this.saveSeededStock(playerPolityId, this.seedNationalStock(account, playerPolityId));
  }

  // ── Riserve naturali ────────────────────────────────────────────────────

  /** Riserva naturale: cache → DB → semina dal giacimento immutabile. */
  resourceLedger(polityId: string): ResourceLedger {
    const known = this.peekResourceLedger(polityId);
    if (known) return known;
    const seeded = seedLedger(naturalResourcesFor(polityId));
    this.saveResourceLedger(polityId, seeded);
    return seeded;
  }

  /**
   * Riserva naturale **già nota** (cache o DB), senza seminarne una nuova: è la
   * lettura pura che serve ai segnali, che non devono materializzare stato.
   */
  private peekResourceLedger(polityId: string): ResourceLedger | null {
    const cached = this.resourceLedgers.get(polityId);
    if (cached) return cached;
    try {
      const stored = naturalResourceRepository.get(this.ctx.gameId, polityId);
      if (!stored) return null;
      this.resourceLedgers.set(polityId, stored.ledger);
      return stored.ledger;
    } catch (error) {
      console.warn('[GameSession] Lettura risorse naturali non disponibile:', error);
      return null;
    }
  }

  saveResourceLedger(polityId: string, ledger: ResourceLedger): void {
    this.resourceLedgers.set(polityId, ledger);
    try {
      naturalResourceRepository.upsert(this.ctx.gameId, polityId, ledger, this.ctx.currentTurn(), this.ctx.currentDate());
    } catch (error) {
      console.warn('[GameSession] Impossibile salvare le risorse naturali:', error);
    }
  }

  // ── Modificatori nazionali ──────────────────────────────────────────────

  /** Modificatori di una polity: cache → DB → neutralità. */
  modifiersFor(polityId: string): NationalModifiers {
    if (!this.modifiersLoaded) {
      try {
        for (const row of modifiersRepository.list(this.ctx.gameId)) this.nationalModifiers.set(row.polityId, row.modifiers);
      } catch (error) {
        console.warn('[GameSession] Lettura modificatori nazionali non disponibile:', error);
      }
      this.modifiersLoaded = true;
    }
    return this.nationalModifiers.get(polityId) || { ...EMPTY_MODIFIERS };
  }

  saveModifiers(polityId: string, modifiers: NationalModifiers): void {
    this.nationalModifiers.set(polityId, modifiers);
    try {
      modifiersRepository.upsert(this.ctx.gameId, polityId, modifiers, this.ctx.currentTurn(), this.ctx.currentDate());
    } catch (error) {
      console.warn('[GameSession] Impossibile salvare i modificatori nazionali:', error);
    }
  }

  // ── Mercato mondiale ────────────────────────────────────────────────────

  /** Mercato mondiale: riserve globali e pressione di prezzo. Una volta per partita. */
  ensureMarket(): WorldMarket {
    if (this.marketSeeded) return this.market;
    const endowments: Record<string, NaturalEndowment> = {};
    for (const polityId of Object.keys(this.ctx.initialAccounts())) {
      if (!polityId || polityId === 'neutral') continue;
      endowments[polityId] = naturalResourcesFor(polityId);
    }
    this.market = seedMarket(endowments);
    try {
      for (const record of naturalResourceRepository.list(this.ctx.gameId)) {
        const extracted: Partial<Record<NaturalResourceKind, number>> = {};
        for (const [kind, node] of Object.entries(record.ledger)) {
          extracted[kind as NaturalResourceKind] = node.extractedTotal;
        }
        applyGlobalExtraction(this.market, extracted);
      }
    } catch (error) {
      console.warn('[GameSession] Mercato risorse non ricostruibile:', error);
    }
    this.marketSeeded = true;
    return this.market;
  }

  // ── Pressioni di pace ───────────────────────────────────────────────────

  /** Vicini rilevanti per le pressioni esterne, dal più armato.
   *  Sono vicini solo i polity che possiedono almeno una regione confinante con
   *  una regione del giocatore (`region.borders`, id di regione già calcolati da
   *  `computeBorders`). Così un polity lontano non entra mai nelle pressioni estere
   *  solo perché molto armato. Senza adiacenza disponibile non si inventa un
   *  vicino: la lista resta vuota. */
  pressureNeighbours(): PressureNeighbour[] {
    const playerPolityId = this.ctx.playerPolityId();
    const regions = this.ctx.regions();

    // 1) Polity che toccano davvero il giocatore (confine regione-regione).
    const neighbourPolityIds = new Set<string>();
    for (const region of regions.values()) {
      if (region.owner !== playerPolityId) continue;
      for (const borderId of region.borders ?? []) {
        const owner = regions.get(borderId)?.owner;
        if (!owner || owner === 'neutral' || owner === playerPolityId) continue;
        neighbourPolityIds.add(owner);
      }
    }
    if (neighbourPolityIds.size === 0) return [];

    // 2) Potenza dei soli vicini reali, ordinata dalla più alta.
    const power = new Map<string, number>();
    for (const region of regions.values()) {
      const owner = region.owner;
      if (!owner || owner === 'neutral' || owner === playerPolityId) continue;
      if (!neighbourPolityIds.has(owner)) continue;
      power.set(owner, (power.get(owner) || 0) + (Number(region.militaryPower) || 0));
    }
    return [...power.entries()]
      .filter(([, value]) => value > 0)
      .sort((left, right) => right[1] - left[1])
      .slice(0, 8)
      .map(([polityId, militaryPower]) => ({
        polityId,
        name: this.ctx.publicPolityName(polityId),
        militaryPower,
        stance: this.ctx.relationToPlayer(polityId),
      }));
  }

  /**
   * Lettura alimentare del paese giocatore, in sola lettura: copertura dalle
   * scorte e saldo mensile del motore (produzione − consumo). Una sola lettura
   * di scorte, fabbisogno e giacimenti serve entrambe le grandezze: la
   * copertura e il saldo non possono raccontare due paesi diversi.
   *
   * Il saldo resta `null` quando il fabbisogno non è misurabile o la partita è
   * in modalità stretta (il magazzino non avanza): nessun pareggio inventato.
   */
  foodSituation(account?: NationalAccount): { coverageMonths: number | null; monthlyBalance: number | null; monthsToEmpty: number | null } {
    try {
      const polityId = this.ctx.playerPolityId();
      const acc = account ?? this.ctx.sessionAccounts()[polityId];
      const overlay = this.materialOverlay(polityId);
      const needs = effectiveMaterialNeeds(acc, overlay);
      const stock = this.resourceStock(polityId);
      const stockFood = Math.max(0, Number(stock.food || 0));
      const coverageMonths = needs.food > 0 ? stockFood / needs.food : null;
      // Giacimenti residui: si legge il registro se esiste, senza seminarne uno
      // nuovo (la lettura non materializza stato). Senza registro vale la
      // dotazione nominale, la stessa da cui nascono le scorte iniziali.
      const ledger = this.peekResourceLedger(polityId);
      const endowment = ledger ? effectiveEndowment(ledger, naturalResourcesFor(polityId)) : naturalResourcesFor(polityId);
      const monthlyBalance = this.ctx.isStrictGame() ? null : foodMonthlyBalance(acc, endowment, stock, overlay);
      // C5 — La magnitudine dell'allarme: mesi di scorta al saldo attuale, dalla
      // stessa lettura di cui sopra. Con produzione in pareggio (o in attivo)
      // non c'è esaurimento: `null`, non un infinito travestito.
      const monthsToEmpty = monthlyBalance !== null && monthlyBalance < 0 ? stockFood / -monthlyBalance : null;
      return { coverageMonths, monthlyBalance, monthsToEmpty };
    } catch {
      return { coverageMonths: null, monthlyBalance: null, monthsToEmpty: null };
    }
  }

  /** Mesi di cibo in magazzino del giocatore, `null` se non calcolabile. */
  foodCoverageMonths(account?: NationalAccount): number | null {
    return this.foodSituation(account).coverageMonths;
  }

  /** Fotografia degli indicatori per il detector dei segnali (read-only). */
  private pressureSnapshot(): PressureSnapshot {
    const playerPolityId = this.ctx.playerPolityId();
    const account = this.ctx.sessionAccounts()[playerPolityId];
    const gdp = Math.max(0, Number(account?.nominalGdpUsdBillions) || 0);
    const annualDeficitPct = gdp > 0
      ? Math.max(0, -(Number(account?.monthlyBalance || 0) * 12) / gdp * 100)
      : 0;
    // Una sola lettura alimentare serve copertura e saldo: la stessa regola di
    // `foodSituation`, senza materializzare scorte o giacimenti.
    const food = this.foodSituation(account);
    return {
      polityId: playerPolityId,
      name: this.ctx.publicPolityName(playerPolityId),
      turn: this.ctx.currentTurn(),
      date: this.ctx.currentDate(),
      seed: this.ctx.gameId,
      atWar: Number(account?.warEffort || 0) >= 60,
      stability: Number(account?.stability ?? 50),
      socialTension: Number(account?.socialTension ?? 20),
      annualGrowthRate: Number(account?.annualGrowthRate ?? 0.01),
      deficitRatioPct: annualDeficitPct,
      debtRatioPct: Number(account?.debtRatioPct ?? 0),
      taxRatePct: Number(account?.taxRatePct ?? 10),
      militaryPower: this.ctx.nationalMilitaryPower(playerPolityId),
      provinces: Number(account?.provinces ?? 0),
      mobilized: Number(account?.mobilized ?? 0),
      foodCoverageMonths: food.coverageMonths,
      foodMonthlyBalance: food.monthlyBalance,
      foodMonthsToEmpty: food.monthsToEmpty,
      neighbours: this.pressureNeighbours(),
    };
  }

  /**
   * LEGACY / DETECTOR ONLY — non genera più nulla: le Pressure non sono quest e
   * i segnali del momento li produce `RealitySignals` dai fatti verificati.
   */
  ensurePeacetimePressures(): void {
    // WS-GOV-REALITY-ADVISOR-HARDENING — Detector/read-only: non si aprono più
    // Pressure come ciclo di quest. Le righe legacy restano leggibili; i nuovi
    // segnali li produce `RealitySignals` dal VerifiedWorldSnapshot.
    void LEGACY_PRESSURE_MODE;
  }

  /**
   * LEGACY / DETECTOR ONLY — Finestra temporale di una riga Pressure già aperta,
   * rispetto alla data corrente: è un read model (tempo trascorso, tempo
   * rimasto), non una scadenza con effetti.
   */
  private pressureWindowOf(record: PressureRecord): PressureWindow {
    const fallback = record.createdDate;
    const from = fallback || this.ctx.currentDate();
    return pressureWindow(
      {
        createdDate: from,
        durationDays: record.durationDays,
        severity: record.severity,
        escalated: record.escalated,
      },
      this.ctx.currentDate(),
      daysBetween(from, this.ctx.currentDate()),
    );
  }

  /**
   * LEGACY / DETECTOR ONLY — Aggiorna lo stato di LETTURA delle righe Pressure
   * aperte (scaduta / inasprita) e nient'altro: nessun effetto canonico, nessuna
   * conseguenza, nessuna nuova questione. Il mondo cambia solo con ordini e atti
   * eseguiti dal motore.
   */
  refreshPeacetimePressures(): void {
    // DETECTOR / READ-ONLY (LEGACY_PRESSURE_MODE): l'unica mutazione ammessa è
    // lo stato di lettura della riga legacy. Nessun `applyPressureEffect`, nessuna
    // conseguenza, nessuna nuova Pressure: una decisione presa via Consulente o
    // Consiglio non può essere punita da una quest invisibile.
    try {
      for (const record of gameRepository.listPressures(this.ctx.gameId, 'active')) {
        const window = this.pressureWindowOf(record);
        if (window.expired) {
          // Nota di lettura: nessuna penalità è stata applicata.
          gameRepository.expirePressure(this.ctx.gameId, record.id, this.ctx.currentDate(),
            'Finestra di decisione terminata (legacy detector/read-only): nessun effetto applicato.');
          continue;
        }
        if (window.escalationDue) {
          gameRepository.markPressureEscalated(this.ctx.gameId, record.id, this.ctx.currentDate());
        }
      }
    } catch (error) {
      console.warn('[GameSession] Pressioni di pace non disponibili:', error);
    }
  }

  // ── Memoria politica delle fazioni (GAMEPLAY-LONG P1) ───────────────────

  /**
   * Registra nella memoria politica ciò che una decisione ha significato:
   * il motore ha già applicato l'effetto, qui si annota **chi** ne esce
   * favorito o danneggiato. Nessun umore inventato e nessuna scrittura di
   * numeri: la soddisfazione resta derivata dal bilancio.
   */
  recordPressureMemory(
    record: PressureRecord,
    optionId: string | null,
    effect: PressureEffect | null | undefined,
    optionLabel?: string | null,
  ): FactionMemoryEvent[] {
    if (this.ctx.isStrictGame()) return [];
    try {
      const events = factionMemoryFromPressure({
        pressureId: record.id,
        template: record.template,
        kind: record.kind,
        title: record.title,
        severity: Number(record.severity) || 1,
        gameDate: this.ctx.currentDate(),
        turn: this.ctx.currentTurn(),
        optionId,
        optionLabel: optionLabel ?? null,
        effect: effect ?? null,
      });
      factionMemoryRepository.insertMany(this.ctx.gameId, this.ctx.playerPolityId(), events);
      // WS-JEV-W2 — SIDECAR: gli stessi eventi entrano nella memoria narrativa.
      // Best-effort: un errore JEV non deve mai bloccare una decisione di gioco.
      try {
        const jevContext = {
          gameId: this.ctx.gameId,
          branchId: gameRepository.getHeadBranch(this.ctx.gameId),
          gameDate: this.ctx.currentDate(),
          turn: this.ctx.currentTurn(),
        };
        // WS-JEV-W2/W6 — SIDECAR: la stessa decisione entra nella memoria
        // narrativa di governo e in quella della singola fazione. Best-effort.
        ingestJevBatch([
          ...events.map(event => governmentEventInput(event, jevContext)),
          ...factionMemoryInputs(events, jevContext),
        ]);
      } catch (error) {
        console.warn('[JEV] ingestion eventi governo non riuscita:', error);
      }
      return events;
    } catch (error) {
      // La memoria non deve mai bloccare una decisione di gioco.
      console.warn('[NationStateService] Memoria delle fazioni non disponibile:', error);
      return [];
    }
  }

  /** Memoria politica della nazione giocatore, pronta per la fotografia del governo. */
  governmentMemory(): GovernmentMemoryInput | null {
    if (this.ctx.isStrictGame()) return null;
    try {
      const events = factionMemoryRepository.list(this.ctx.gameId, { polityId: this.ctx.playerPolityId() });
      if (events.length === 0) return null;
      return { events, today: this.ctx.currentDate() };
    } catch (error) {
      console.warn('[NationStateService] Memoria delle fazioni non leggibile:', error);
      return null;
    }
  }

  /** Pota la memoria dopo un salto indietro: il passato riscritto non lascia tracce. */
  pruneFactionMemoryAfterTurn(turn: number): number {
    try {
      return factionMemoryRepository.deleteAfterTurn(this.ctx.gameId, turn);
    } catch (error) {
      console.warn('[NationStateService] Potatura della memoria non riuscita:', error);
      return 0;
    }
  }

  /**
   * LEGACY / DETECTOR ONLY — Read model delle righe Pressure (finestra, priorità,
   * ultime chiuse) per il dossier e per il briefing. Non è una lista di quest da
   * risolvere: i problemi del momento arrivano dai segnali verificati.
   */
  getPeacetimePressures(hasEnding: boolean): {
    pressures: PressureView[];
    recent: PressureRecord[];
    foodCoverageMonths: number | null;
    /** P1.8 — i seguiti dovuti: il ministro torna a riferire con i fatti di oggi. */
    followUps: GovernmentFollowUp[];
    /** WS-GOV-ADVISOR-HUB — il briefing strutturato del Primo Consulente. */
    brief: GovernmentAdvisorBrief;
  } {
    const all = gameRepository.listPressures(this.ctx.gameId);
    // Dopo il collasso non c'è più niente da decidere.
    const active = hasEnding ? [] : all.filter(record => record.status === 'active');
    const windows: Record<string, Pick<PressureWindow, 'expired' | 'urgency' | 'daysElapsed' | 'daysLeft'>> = {};
    const withWindow = active.map(record => {
      const window = this.pressureWindowOf(record);
      windows[record.id] = window;
      return {
        ...record,
        window,
        priority: pressurePriority(record, window),
      };
    });
    const highlighted = highlightPressures(withWindow, windows);
    // WS-GOV-SITUATIONS — la stessa Pressure, letta come situazione del Consiglio:
    // i fatti vengono dalle misure reali della nazione, la provenienza dalla
    // storia già chiusa. Nessun effetto viene anticipato qui.
    const snapshot = this.pressureSnapshot();
    const facts: SituationFactSource = {
      socialTension: snapshot.socialTension,
      stability: snapshot.stability,
      deficitRatioPct: snapshot.deficitRatioPct,
      debtRatioPct: snapshot.debtRatioPct,
      taxRatePct: snapshot.taxRatePct,
      militaryPower: snapshot.militaryPower,
      mobilized: snapshot.mobilized,
      foodCoverageMonths: snapshot.foodCoverageMonths,
      foodMonthlyBalance: snapshot.foodMonthlyBalance,
      foodMonthsToEmpty: snapshot.foodMonthsToEmpty,
    };
    const history = all.map(record => ({ id: record.id, template: record.template, status: record.status, createdTurn: record.createdTurn }));
    // P1.8 — Il seguito di un atto chiuso: quando la data arriva, il ministro
    // competente torna con le misure di OGGI. Nessun effetto nuovo.
    // WS-GOV-REALITY-CLEANUP: SOLO una decisione realmente presa (`resolved`)
    // può avere un rapporto. Una Pressure legacy scaduta in modalità
    // detector/read-only (`expired`) NON è una decisione: mai follow-up.
    const today = this.ctx.currentDate();
    const followUps = all
      .filter(record => record.status === 'resolved' && record.resolvedDate)
      .map(record => {
        const dueDate = addDays(record.resolvedDate as string, SITUATION_FOLLOW_UP_DAYS);
        return { record, dueDate, daysLeft: daysBetween(today, dueDate) };
      })
      .filter(item => item.daysLeft <= 0)
      .sort((left, right) => left.daysLeft - right.daysLeft)
      .slice(0, 4)
      .map(item => buildGovernmentFollowUp({
        pressure: item.record,
        owner: leadMinisterFor(item.record),
        dueDate: item.dueDate,
        daysLeft: item.daysLeft,
        facts,
        priority: 'rilevante',
      }));
    // WS-GOV-ADVISOR-CHIEF-OF-STAFF P10 — I rapporti degli ATTI ESEGUITI: derivano
    // dal registro canonico dei processi (source_action_id), non da Pressure.
    const actFollowUps = this.executedActFollowUps(today, facts);
    const reports = [...followUps, ...actFollowUps]
      .sort((left, right) => left.daysLeft - right.daysLeft)
      .filter((item, index, list) => list.findIndex(other => other.id === item.id) === index)
      .slice(0, 4);
    const situations = withWindow.map(record => ({
      ...record,
      highlighted: highlighted.has(record.id),
      situation: buildGovernmentSituation({ pressure: record, window: record.window, priority: record.priority, facts, history }),
    }));
    // WS-GOV-ADVISOR-HUB — Il briefing del Primo Consulente: situazioni, rapporti,
    // roster dei sette ministri e decisioni recenti, dalle fonti canoniche.
    const brief = buildGovernmentAdvisorBrief({
      date: today,
      situations: situations.map(item => item.situation),
      followUps: reports,
      recentDecisions: all.filter(record => record.status !== 'active').slice(0, 8).map(record => ({ id: record.id, title: record.title, resolution: record.resolution })),
    });
    return {
      pressures: situations,
      recent: all.filter(record => record.status !== 'active').slice(0, 6),
      foodCoverageMonths: this.foodCoverageMonths(),
      followUps: reports,
      brief,
    };
  }

  /**
   * WS-GOV-ADVISOR-CHIEF-OF-STAFF P10 — I rapporti degli atti REALMENTE eseguiti.
   *
   * Fonte canonica: i processi in corso del motore con `source_action_id`
   * (un atto firmato che il motore ha accettato apre un processo). A 30 giorni
   * dall'avvio il ministro competente riferisce lo stato MISURATO di oggi; non
   * si ripropongono strade e non si inventano effetti.
   */
  private executedActFollowUps(today: string, facts: SituationFactSource): GovernmentFollowUp[] {
    // §1 — Fonte canonica: il registro dei processi del motore, sia in corso sia
    // COMPLETATI (un atto con esito accepted apre un processo; un processo
    // completato è un atto realmente eseguito). Esclusi annullati e falliti.
    let processes: any[] = [];
    try { processes = gameRepository.snapshotOngoingProcesses(this.ctx.gameId); } catch { return []; }
    const seenActions = new Set<string>();
    return processes
      .filter(process => process?.started_date && ['ongoing', 'completed'].includes(String(process.status)))
      .filter(process => {
        const key = String(process.source_action_id ?? process.id);
        if (seenActions.has(key)) return false;
        seenActions.add(key);
        return true;
      })
      .map(process => {
        const dueDate = addDays(process.started_date as string, SITUATION_FOLLOW_UP_DAYS);
        return { process, dueDate, daysLeft: daysBetween(today, dueDate) };
      })
      // §1 — Un rapporto è proposto quando è DOVUTO e per una finestra limitata:
      // così un vecchio processo completato non occupa per sempre gli slot e i
      // rapporti appena diventati dovuti passano davanti (`daysLeft` più alto).
      .filter(item => item.daysLeft <= 0 && item.daysLeft >= -ACT_REPORT_WINDOW_DAYS)
      .sort((left, right) => right.daysLeft - left.daysLeft)
      .slice(0, 2)
      .map(item => buildExecutedActFollowUp({
        act: {
          id: item.process.id, sourceActionId: item.process.source_action_id ?? null,
          title: item.process.title ?? 'Atto del Governo', startedDate: item.process.started_date,
          summary: item.process.summary ?? null,
        },
        owner: this.seatForAct(String(item.process.title ?? '')),
        dueDate: item.dueDate,
        daysLeft: item.daysLeft,
        facts,
      }));
  }

  /** Il ministro competente per un atto, dalle parole dell'atto: deterministico. */
  private seatForAct(title: string): CabinetSeat {
    const text = title.toLowerCase();
    // Confini di parola dove la radice è ambigua: «importazione» non è un porto.
    if (/ferrov|\bport[oi]\b|portual|strad|\bpont[ei]\b|infrastruttur|cantier|\boper[ae]\b|fabbric|industri/.test(text)) return 'lavori';
    if (/guerra|militar|difesa|trupp|flott|\bconfini?\b/.test(text)) return 'guerra';
    if (/scuol|universit|istruz|ricerc/.test(text)) return 'istruzione';
    if (/sanit|salute|ospedal/.test(text)) return 'sanita';
    if (/trattat|accord|\bester[oi]\b|diplomaz|ambasciat/.test(text)) return 'esteri';
    if (/ordine pubblic|sicurezza|\bintern[oi]\b/.test(text)) return 'interno';
    return 'tesoro';
  }

  // ── Crisi ───────────────────────────────────────────────────────────────

  private crisisInput(): CrisisInput {
    const playerPolityId = this.ctx.playerPolityId();
    const account = this.ctx.sessionAccounts()[playerPolityId];
    const gdp = Math.max(0, Number(account?.nominalGdpUsdBillions) || 0);
    let overdraftMld = 0;
    try {
      overdraftMld = overdraftOf(this.resourceStock(playerPolityId));
    } catch { /* magazzino non disponibile: nessuna misura inventata */ }
    // Copertura e saldo dalla stessa lettura (e dalla stessa regola del segnale).
    const food = this.foodSituation(account);
    const hostileNeighbours = this.pressureNeighbours()
      .filter(neighbour => neighbour.stance === 'hostile')
      .map(neighbour => ({ polityId: neighbour.polityId, name: neighbour.name, militaryPower: neighbour.militaryPower }));
    return {
      stability: Number(account?.stability ?? 50),
      socialTension: Number(account?.socialTension ?? 20),
      annualGrowthRate: Number(account?.annualGrowthRate ?? 0.01),
      monthlyBalance: Number(account?.monthlyBalance ?? 0),
      nominalGdpUsdBillions: gdp,
      // Debito e servizio EFFETTIVI: l'overlay dei conti li calcola già dal
      // magazzino (titoli + scoperto) su PIL ed entrate reali.
      debtRatioPct: Number(account?.debtRatioPct ?? account?.debtBurdenPct ?? 0),
      debtServicePct: Number(account?.debtServicePct ?? 0),
      baselineDebtRatioPct: Number(account?.debtBurdenPct ?? 0),
      overdraftMld,
      foodCoverageMonths: food.coverageMonths,
      foodMonthlyBalance: food.monthlyBalance,
      foodMonthsToEmpty: food.monthsToEmpty,
      taxRatePct: Number(account?.taxRatePct ?? 10),
      militaryPower: this.ctx.nationalEffectiveMilitaryPower(playerPolityId),
      hostileNeighbours,
      // Mobilitazione piena CONTRO un vicino ostile: senza i due segnali
      // insieme un esercito grande non è una guerra in corso.
      atWar: hostileNeighbours.length > 0 && Number(account?.warEffort || 0) >= 70,
    };
  }

  /**
   * Valuta la crisi senza scrivere nulla: serve al dossier e ai prompt.
   * `advance: false` non fa scorrere la scala.
   */
  peekCrisis(): CrisisState {
    const previous = gameRepository.getCrisisState(this.ctx.gameId);
    return advanceCrisis(this.crisisInput(), previous ?? {}, {
      turn: this.ctx.currentTurn(),
      date: this.ctx.currentDate(),
      advance: false,
    });
  }

  /**
   * Giorni di calendario trascorsi dall'ultima valutazione della crisi.
   *
   * GAMEPLAY-LONG: la crisi progredisce sul TEMPO TRASCORSO, non sul numero di
   * turni. La data dell'ultima valutazione è persistita in `game_crisis_state`,
   * quindi un salto di 7 giorni e uno di 365 pesano in modo diverso.
   *
   * CRISIS-RESIDUAL P0.1: al **primo** avanzamento di una partita non esiste
   * ancora uno stato di crisi (`previous === null`) e quindi non esiste una
   * data da cui misurare: senza i giorni del periodo il primo salto valeva 0 e
   * un anno simulato non accumulava nulla. Chi conosce il periodo simulato
   * (`advanceDate`, pipeline del turno, battito del mondo) passa qui i giorni
   * realmente trascorsi, che diventano la misura autorevole del primo passo.
   *
   * Dopo la prima valutazione resta la data persistita a fare da ancora: è il
   * tempo di calendario non ancora contabilizzato, e non può essere contato due
   * volte se nello stesso periodo la crisi viene valutata più di una volta.
   */
  private crisisElapsedDays(previous: { updatedDate?: string | null } | null, periodDays?: number): number {
    if (previous?.updatedDate) {
      const elapsed = daysBetween(previous.updatedDate, this.ctx.currentDate());
      if (Number.isFinite(elapsed) && elapsed >= 0) return elapsed;
    }
    return Math.max(0, Math.floor(Number(periodDays) || 0));
  }

  /**
   * Valuta la crisi. Con `advance` (default) fa scorrere la scala dei giorni
   * trascorsi; senza, è una lettura pura per il dossier. Se il collasso scatta,
   * chiude la partita una volta sola. `periodDays` = giorni di calendario
   * realmente simulati in questo avanzamento (7, 30, 90, 180, 365…).
   */
  evaluateCrisis(advance = true, periodDays?: number): CrisisState {
    const previous = gameRepository.getCrisisState(this.ctx.gameId);
    const state = advanceCrisis(this.crisisInput(), previous ?? {}, {
      turn: this.ctx.currentTurn(),
      date: this.ctx.currentDate(),
      advance,
      days: this.crisisElapsedDays(previous, periodDays),
    });
    try {
      gameRepository.saveCrisisState({
        gameId: this.ctx.gameId,
        criticalDays: state.criticalDays,
        episodes: state.episodes,
        overall: state.level,
        ending: state.ending ?? previous?.ending ?? null,
        updatedTurn: this.ctx.currentTurn(),
        updatedDate: this.ctx.currentDate(),
      });
    } catch (error) {
      console.warn('[GameSession] Stato di crisi non salvato:', error);
    }
    if (advance && state.ending) this.ctx.onCrisisEnding(state.ending);
    return state;
  }

  // ── Leve nazionali del modello (scorte, arsenale, modificatori) ──────────

  /**
   * Leve del modello sulla vita della nazione (scorte, arsenale, società,
   * economia). Ogni proposta è validata, quantizzata e limitata dal motore.
   */
  applyNationalEffects(raw: unknown): { applied: NationalEffect[]; bulletins: string[] } {
    if (this.ctx.isStrictGame()) return { applied: [], bulletins: [] };
    const effects = parseNationalEffects(raw);
    if (effects.length === 0) return { applied: [], bulletins: [] };
    const playerPolityId = this.ctx.playerPolityId();
    const byPolity = new Map<string, NationalEffect[]>();
    for (const effect of effects) {
      const target = effect.polityId ? this.ctx.resolvePolity(effect.polityId) : playerPolityId;
      const polityId = target || playerPolityId;
      const list = byPolity.get(polityId) || [];
      list.push(effect);
      byPolity.set(polityId, list);
    }
    const applied: NationalEffect[] = [];
    const bulletins: string[] = [];
    for (const [polityId, list] of byPolity) {
      const account = this.ctx.sessionAccounts()[polityId];
      // C2 — Il tetto del tick nasce dalla stessa grandezza dell'allarme dei
      // rifornimenti (civile + fabbisogno strutturale dei reparti), non dal
      // fabbisogno legacy del conto: per l'India la capacità armi legacy (4)
      // rendeva l'allarme irrisolvibile anche a magazzino pieno.
      const capacityNeeds = account ? this.capacityNeeds(account, polityId) : undefined;
      const stockResult = applyStockEffects(this.resourceStock(polityId), list, account, capacityNeeds);
      if (stockResult.applied.length > 0) this.saveResourceStock(polityId, stockResult.stock);
      const arsenalResult = applyArsenalEffects(this.ctx.arsenalUnits(polityId), list);
      if (arsenalResult.applied.length > 0) this.ctx.saveArsenal(polityId, arsenalResult.units);
      const modifierResult = applyModifierEffects(this.modifiersFor(polityId), list);
      if (modifierResult.applied.length > 0) this.saveModifiers(polityId, modifierResult.modifiers);
      const changed: NationalEffect[] = [
        ...stockResult.applied.map(entry => entry.effect),
        ...list.filter(effect => effect.kind === 'arsenal'
          && arsenalResult.applied.some(entry => entry.equipmentId === effect.equipmentId)),
        ...modifierResult.applied,
      ];
      applied.push(...changed);
      const name = this.ctx.publicPolityName(polityId);
      for (const line of describeNationalEffects(changed)) bulletins.push(`🏛️ ${name} — ${line}`);
      for (const reason of stockResult.rejected) {
        bulletins.push(`🏛️ ${name} — effetto ignorato (limite di turno): ${reason}`);
      }
    }
    console.log(`[GameSession] nationalEffects applicati: ${applied.length}`);
    return { applied, bulletins };
  }
}
