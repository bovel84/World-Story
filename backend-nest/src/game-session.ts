import { forceChronicleEvent } from './core/simulation/ForceChronicle';
/**
 * World Story — Game Session
 * ========================
 * Per-game session that encapsulates all game state and logic.
 * Each game gets its own GameSession instance via SessionRegistry.
 */

import { shortId } from './utils/short-id';
import { TimelineService, type TimelineEntry, type TimelineEventRecord, type TurnResultRecord } from './game/TimelineService';
import { RegionGeometryService } from './game/RegionGeometryService';
import { MilitaryService, createProductionNotices, type ProductionNotices } from './game/MilitaryService';
import { OrderExecutionService, type PendingAction } from './game/OrderExecutionService';
import { LLMRouter } from './llm';
import { CountryInitialProfileError, buildCountryInitialProfile, buildValidatedBootstrapFallback, describeCountryProfileProvenance, generateCountryInitialProfile, countryProfileRegions, validateCountryInitialProfile, mapPopulationsAreModern, militaryEstimateConstraints, COUNTRY_BOOTSTRAP_SECTION_MAX_TOKENS, type CountryInitialProfile, type CountryProfileInput } from './core/simulation/CountryInitialProfile';
import { BootstrapBusyError, BOOTSTRAP_QUEUE_MARGIN_MS, BOOTSTRAP_WINDOW_EXHAUSTED_MESSAGE, bootstrapWindowExhausted } from './game/BootstrapQueue';
import { countryInitialProfiles, type CountryInitialProfilesSnapshot } from './repositories/country-initial-profile.repository';
import { openingMacroPolicy, openingPolicyForScenario } from './core/simulation/OpeningMacroPolicy';
import { npcInitialEstimates } from './repositories/npc-initial-estimate.repository';
import { selectNpcCandidates, npcEstimatedMilitaryProfile, type NpcEstimateBasis } from './core/simulation/NpcInitialProfiles';
import { estimateNpcProfiles, NPC_ESTIMATE_SYSTEM, type NpcEstimateCandidate } from './game/NpcInitialEstimateService';
import type { WorldStateOptions } from './core/simulation/WorldStateEngine';
import { GameController } from './agents';
import { PromptBuilder, PromptEngine } from './prompt-builder';
import { buildMinisterWorldContext } from './prompts/national-context';
import { buildMinisterOpeningBrief, renderMinisterOpening, type SituationBrief } from './core/government/MinisterOpening';
import { memorySection } from './core/government/MinisterMemory';
import { governmentReplyText, MinisterReplyUnusableError } from './core/government/MinisterReplyText';
import {
  arsenalRepository, worldRepository, gameRepository, relationshipRepository, chatRepository, nationalAccountRepository, operationalObjectRepository, type PressureRecord, type CrisisStateRecord, type CrisisSnapshot, type OperationalObjectsSnapshot, type ArsenalSnapshot } from './repositories';
import { captureEconomicSnapshot } from './repositories/economy-snapshot.repository';
import {
  captureLegacyTreasurySnapshot,
  type LegacyTreasurySnapshot,
} from './repositories/legacy-treasury-snapshot.repository';
import {
  captureTransitConsultationSnapshot,
  type TransitConsultationSnapshot,
} from './repositories/transit-consultation-snapshot.repository';
import {
  closeTreasuryActs,
  listPendingTreasuryActs,
  listTreasuryActs,
  partitionTreasuryActs,
  readTreasuryAct,
  type TreasuryActCloseOutcome,
  type TreasuryActRecord,
} from './repositories/council-treasury-act.repository';
import type { ChatRecord, ChatSummary, ChatMessageRecord, GameChatSnapshot } from './repositories';
import { DiplomacyService } from './game/DiplomacyService';
import { backendBuildId } from './health/build-info';
import { GamePersistenceService, type PersistenceApplyState } from './game/GamePersistenceService';
import { NationStateService } from './game/NationStateService';
import { SimulationCoordinator } from './game/SimulationCoordinator';
import { WorldMutationService } from './game/WorldMutationService';
import { GameDataService } from './game/GameDataService';
import { buildVerifiedWorldSnapshot, type VerifiedWorldGameData, type VerifiedWorldSnapshot } from './core/government/VerifiedWorldSnapshot';
import { buildCouncilMemoryView, type CouncilMemoryView } from './core/government/CouncilMemoryView';
import { projectCouncilProposal, projectCouncilProposals, type CouncilProposalContext, type CouncilProposalExecution, type CouncilProposalView } from './core/government/CouncilProposalView';
import { normalizeCouncilIntentKey, normalizeCouncilProposalContent, type CouncilProposal } from './core/government/CouncilProposal';
import { parseCouncilProposalSpeech, stripCouncilProposalSpeech } from './core/government/CouncilRequestedProposal';
import { buildTreasuryRetirementMeasure } from './core/government/CouncilProposalCase';
import { quoteTreasuryDebtRetirement } from './core/simulation/TreasuryDebtRetirement';
import { readPreviousVerifiedWorldSnapshot } from './core/government/VerifiedWorldSnapshotHistory';
import { derivedInfrastructureObjects, mergeDerivedObjects } from './core/simulation/DerivedInfrastructure';
import { renderRealityConcerns } from './core/government/RealitySignals';
import { presetGovernments } from './game/PresetGovernments';
import { buildRealityAdvisorContext, guardRealityAdvisorOutput, verifiedRequestCorrection, renderSignedActs, advisorOpeningRequest, isAdvisorBriefingRequest, isAdvisorAdditionalProposalsRequest, withAdvisorStrategicContext, type RealityAdvisorContext, type RealityAdvisorResult } from './core/government/RealityAdvisor';
import { generateHistoricalBaseline, awaitHistoricalBaseline, renderPolityHistoricalBaselines, HISTORICAL_BASELINE_TIMEOUT_MS, type PolityHistoricalBaseline } from './core/government/HistoricalBaseline';
import { advisorReplyWithProposals, parseAdvisorResponse, resolveFocusSituation, type AdvisorResponse } from './core/government/AdvisorSituations';
import { advisorBriefingEngine, mergePaxBriefingMemory, paxBriefingMemory, type PaxBriefingMemory } from './core/government/PaxBriefing';
import { resolveCouncilIssue, MAX_BRIEFING_COUNCIL_ISSUES, type CouncilIssue } from './core/government/CouncilIssue';
import type { CurrentReactionAction } from './core/simulation/ReactionContext';
import { WorldIntelService } from './game/WorldIntelService';
import { NpcTurnService } from './game/NpcTurnService';
import { SessionStateStore } from './game/SessionStateStore';
import { composeDispatchLines } from './game/dispatchComposer';
import { PlaybackService } from './game/PlaybackService';
import { TurnPipelineService } from './game/TurnPipelineService';
import { SessionBootstrapService } from './game/SessionBootstrapService';
import { LiveTickService } from './game/LiveTickService';
import { HistoryService } from './game/HistoryService';
import { OutboxService } from './game/OutboxService';
import { WorldStateEngine, type NationalAccount } from './core/simulation/WorldStateEngine';
import { clampTaxRatePct, DEFAULT_FISCAL_POLICY, describeFiscalEffects, fiscalShockModifier, FISCAL_MAX_PCT, FISCAL_MIN_PCT, fiscalLabel, type FiscalPolicy } from './core/simulation/FiscalPolicy';
import { composePressureEffects, arePressureOptionsCompatible, type PressureEffect, type PressureOption } from './core/simulation/PeacetimePressures';
import { CABINET_SEATS, SEAT_LABEL, SEAT_READS, type CabinetAddress, type CabinetSession, type CabinetSeat } from './core/government/Cabinet';
import { loadHistoricalSheet, renderHistoricalSheet } from './scenario/historical-sheet';
import { type CrisisEnding, type CrisisState } from './core/simulation/NationCrisis';
import { governmentSnapshot } from './core/simulation/GovernmentFactions';
import { readCabinetSession, readGovernmentAgenda } from './game/GovernmentReadings';
import { buildCouncilProposalSignals, refreshCouncilProposals } from './game/CouncilProposalService';
import { buildTesoroPreparationProposal, buildTesoroRetirementContent, TESORO_PREPARATION_ACTION_TEXT } from './core/government/CouncilProposalCase';
import { TESORO_RETIREMENT_INTENT_KEY, formatTreasuryRetirementActionText, parseTreasuryRetirementActionText } from './repositories/council-treasury-act.repository';
import { canonicalOrderBlockers } from './core/feasibility/CanonicalOrderSafety';
import { readCanonicalOrderWorld } from './game/CanonicalOrderFacts';
import { semanticStateHash } from './domain/semantic-hash';
import type { CouncilProposalQuote } from './core/government/CouncilProposalReview';
import { COUNCIL_POLICY_TEXT, COUNCIL_POLICY_VERSION, isOpenCouncilProposal, type CouncilProposalSignal, type CouncilSeatAssessment } from './core/government/CouncilProposalPolicy';
import { readGovernmentDossier } from './core/government/GovernmentDossier';
import { briefingFor, openingMessage } from './core/government/MinisterChat';
import { mandateFor, type MinisterMemory, type MinisterMemoryScope } from './core/government/MinisterMemory';
import { ministerMemoryRepository } from './repositories/minister-memory.repository';
import { councilProposalRepository } from './repositories/council-proposal.repository';
import { captureCouncilProposalSnapshot, type CouncilProposalSnapshot } from './repositories/council-proposal-snapshot';
import { getJevConfig } from './core/government/jev/jev.config';
import type { FactionMemoryEvent } from './core/simulation/FactionMemory';
import { commitmentsWorthAttention, type Commitment } from './core/simulation/Commitments';
import type { CommitmentResult } from './game/CommitmentService';
import { NpcAgendaService } from './game/NpcAgendaService';
import { buildStorylineSeeds } from './game/StorylineSeeding';
import { activeStorylines } from './scenario/storylines';
import { loadPreset } from './utils/preset-loader';
import { generateNationSituation, renderNationSituation, type NationSituationRecord } from './core/government/NationSituation';
import type { Storyline, StorylinesFile } from './scenario/storylines';
import { CommitmentService } from './game/CommitmentService';
import type { GovernmentVoices } from './prompts/government';
import { annualDebtServiceMld, creditHeadroom, debtOf, issueSovereignDebt, MATERIAL_STOCK_KEYS, type MaterialFulfillment, type MaterialNeeds, type ResourceStock } from './core/simulation/MaterialEconomy';
import {
  projectProgress, stableRoll,
} from './core/simulation/MilitaryProduction';
import {
  applyDebtBurdenToAccounts, applyModifierEffects, applyModifiersToAccounts,
  type NationalEffect, type NationalModifiers,
} from './core/simulation/NationalEffects';
import { type OrderCostEstimate } from './core/simulation/OrderCost';
import { NATURAL_RESOURCE_KINDS, naturalResourcesFor, type NaturalResourceKind } from './core/simulation/MilitaryIndustry';
import { militaryManpower } from './core/simulation/MilitaryDoctrine';
import type { ArmyOperationalState, SeedArmyInput, SeedRegion, UnitOrder } from './core/simulation/OperationalState';
import { OperationalStateStore } from './game/OperationalStateStore';
import { WarFrontService, type UnitOrderImpact } from './game/WarFrontService';
import {
  executeTrade,
  marketQuote, tradePressureDelta,
  type ResourceLedger, type WorldMarket,
} from './core/simulation/ResourceMarket';
import { addDays, dateInPeriod, explicitDays, formatItalianDate } from './core/simulation/calendar';
import { type StrictEffect } from './core/simulation/EffectValidator';
import { runStrictTick } from './core/simulation/TurnOrchestrator';
import type { IndustrialMaintenanceInput } from './core/simulation/IndustrialCapacity';
import { refreshMandateStockDecisions } from './services/MandateDecisionService';
import { normalizeName, RegionResolver, PolityResolver } from './utils/name-resolver';
import { resolveWorldNaming, worldPolityDisplayName, type WorldPolityNaming } from './scenario/world-naming';
import { MovementIntent, analyzeMovementOrder, parseMovementOrder } from './utils/movement-orders';
import { extractWarTargets, planOffensive } from './core/simulation/WarOrders';
import { forceActSentences, isForceStateQuestion, looksLikeForceOrder, parseForceIntent, type ForceIntent, type ForceOperation, type ForceOrderPreview, type ForceOrderRow } from './core/simulation/ForceCommands';
import { isMilitaryOrderText } from './routes/games/helpers';
import { forceReceiptRepository, type ForceReceipt, type ForceReceiptSource, type ForceReceiptStatus } from './repositories/force-receipt.repository';
import { buildMovementNotices } from './game/movementNotices';
import { colorForPolity, normalizeHexColor } from './utils/color';
import path from 'path';
import { loadSimulationCatalog } from './scenario/loader';
import { scenarioDirectoryForWorld, boundScenarioPreset, resolveWorldPackage } from './scenario/package-binding';
import { advanceProject, commissionProject } from './game/ProjectWorks';
import type { WorkDefinition } from './scenario/types';
import { deliveredWorkFor, alreadyDelivered } from './game/WorkDelivery';
import { listStrictProjects } from './repositories/project-runtime.repository';
import { OrderAssessment } from "./core/feasibility/FeasibilityService";
import { type CostEstimate } from "./core/feasibility/costs";
import { Difficulty } from './prompts/difficulty';
import { countryRepository } from './repositories/country.repository';
import { hasModernReferenceFacts } from './utils/country-facts';
import { publicNarrativeText } from './utils/public-narrative';
import type { ActionOutcome, ConvertedAction, MapChange, SimulationChatStart, SimulationEvent } from './prompts/types';
import type { RelationshipType } from './core/RelationshipMatrix';
import type { SSEEventType } from './sse';

export interface RegionState {
  occupation?: { sovereignId: string; sovereignColor: string; previousStatus?: 'independent' } | null;
  id: string;
  name: string;
  color: string;
  owner: string;
  population: number;
  gdp: number;
  militaryPower: number;
  objects: any[];
  svgPath?: string;
  borders: string[];
  status: 'active' | 'occupied' | 'destroyed' | 'independent';
  /** Provincia con sbocco al mare: capacità navale di base del paese. */
  coastal?: boolean;
}

export interface PlayerInfo {
  id: string;
  name: string;
  regionId: string;
  color: string;
  /** Полития игрока (код страны для шаблонов, 'player' для кастомных карт) */
  polityId?: string;
}

export interface ActionRecord {
  id: string;
  playerId: string;
  turn: number;
  text: string;
  createdAt: string;
}

// Timeline/cronaca: tipi e read model vivono in `game/TimelineService`.
// Re-export per compatibilità con chi importa da `game-session`.
export type { TimelineEventRecord, TurnResultRecord };

export class SimulationInProgressError extends Error {
  constructor() {
    super('A simulation is already in progress for this game');
    this.name = 'SimulationInProgressError';
  }
}

/** Il salto non può partire mentre un playback attende una decisione. */
export class SimulationPausedError extends Error {
  constructor(public runId: string) {
    super('Un salto in pausa attende una decisione: Continua o Intervieni prima di avanzare di nuovo');
    this.name = 'SimulationPausedError';
  }
}

/** La partita è finita: la nazione è caduta (rivolta, default o invasione). */
export class GameOverError extends Error {
  constructor(public ending: CrisisEnding) {
    super(`game_over: ${ending.title}`);
    this.name = 'GameOverError';
  }
}

/** F04 passo 3: risposta tardiva rispetto a ramo/revisione — mai write-back
 * sul ramo nuovo con il contesto del ramo vecchio. */
export class ContextChangedError extends Error {
  constructor(public capturedBranchId: string | null, public capturedRevision: number) {
    super(`context_changed: ramo/revisione cambiati durante l'attesa (catturato ${capturedBranchId ?? 'n/d'}@${capturedRevision})`);
    this.name = 'ContextChangedError';
  }
}

/** G22: Intervene deve riferirsi al preciso evento/checkpoint in lettura,
 * non soltanto a un run generico o a un booleano senza contesto. */
export class SimulationStaleCheckpointError extends Error {
  constructor(public runId: string, public eventId?: string, public revision?: number) {
    super('Il checkpoint indicato non è più quello attivo: rileggi il lettore di sessione');
    this.name = 'SimulationStaleCheckpointError';
  }
}

/**
 * §9.3 — stato durevole del playback «un evento alla volta» per i salti
 * fissi. Le proposte future non applicate non sono canoniche: restano nel run
 * (colonna pending_state) finché il giocatore non autorizza il checkpoint
 * successivo con «Continua», oppure chiude il salto con «Intervieni qui».
 */
export interface PausedRunState {
  runId: string;
  periodStart: string;
  /** Data di destinazione richiesta dal giocatore. */
  destination: string;
  /** Turno logico del salto: cresce una sola volta, non per evento. */
  jumpTurn: number;
  /**
   * Legato per compatibilità dello stato persistito (pending_state di run
   * creati prima di F02): da F02 la revisione dei checkpoint proviene dal
   * contatore monotono games.world_revision e non viene più derivata da qui.
   */
  revisionBase: number;
  /** Eventi proposti e non ancora applicati (non canonici). */
  remainingEvents: SimulationEvent[];
  /** ID degli ordini presi in carico dal run (non vanno reinviati). */
  batchActionIds: string[];
  /** Pre-event movement intents survive playback/restart; absent legacy state never guesses. */
  movementIntents?: MovementIntent[];
  movementChanges?: MapChange[];
  /** Titolo evento → ordini che l'hanno causato. */
  headlineToActionIds: Record<string, string[]>;
  /** Lo stream è terminato senza record complete: budget esaurito (T36). */
  incomplete: boolean;
  /** Delta mappa cumulativo dei checkpoint applicati (per turn_complete). */
  changedRegions: Array<{
    id: string; owner: string; color: string; name: string;
    occupation?: RegionState['occupation']; status?: RegionState['status'];
    population: number; gdp: number; militaryPower: number; objects: any[];
  }>;
  /** Payload di chiusura della risposta LLM, applicato solo a fine salto. */
  completion: {
    narration: string;
    convertedActions: any[];
    actionOutcomes: any[];
    voided: any[];
    worldChanges: any;
    relationshipChanges: any;
    startChat: any;
    effects: StrictEffect[];
  };
  /** Indice del prossimo checkpoint per-evento (revisione = base + questo). */
  appliedCount: number;
  /** Ancora del checkpoint mostrato nel lettore G22. */
  currentEventId?: string;
  checkpointId?: string;
  revision?: number;
}

/** Esito del batch quando il salto fisso si ferma a un checkpoint. */
export interface PausedBatchResult {
  paused: true;
  type: 'awaiting_next';
  simulationId: string;
  event: {
    id: string;
    date: string;
    headline: string;
    detail: string;
    source: string;
    sourceActionIds?: string[];
    /** B2: regioni mutate da **questo** evento applicato, se provate. */
    regionIds?: string[];
  };
  remaining: number;
  destination: string;
  /** Ancora durevole del checkpoint mostrato (G22). */
  checkpointId: string;
  revision: number;
  newDate: string;
  newTurn: number;
  changedRegions: Array<Record<string, any>>;
}

/** Risposta di chiusura del playback: il run è terminato. */
export interface CompletedBatchResult {
  paused?: false;
  type: 'run_completed' | 'paused_budget' | 'intervened' | 'game_over';
  simulationId: string;
  actions: PendingAction[];
  result: {
    turn: number;
    narration: string;
    events: string[];
    eventDetails: any[];
    periodStart: string;
    periodEnd: string;
  };
  newDate: string;
  newTurn: number;
  destination?: string;
}

// La coda ordini e il suo tipo vivono in `game/OrderExecutionService`.
// Re-export per compatibilità con chi importa da `game-session`.
export type { PendingAction };

export interface WorldChanges {
  regionOwners?: Record<string, string>;
  regionColors?: Record<string, string>;
  regionGDP?: Record<string, number>;
  regionMilitary?: Record<string, number>;
  /**
   * Forma legacy del payload di simulazione, **sola lettura**: parsata e
   * conservata per compatibilità, mai applicata. La popolazione cresce solo
   * da `WorldStateEngine.advance` (~0,07%/mese) e i trasferimenti spostano gli
   * aggregati nazionali; la prosa non crea abitanti. In strict la chiave resta
   * vietata da `EffectValidator`.
   */
  regionPopulation?: Record<string, number>;
  /**
   * Leve del modello sulla vita della nazione: scorte, arsenale, società,
   * economia. Vengono validate e limitate dal motore (mai applicate alla
   * lettera). Solo percorso legacy: in strict vale il canale canonico.
   */
  nationalEffects?: unknown;
}

export interface SaveData {
  currentTurn: number;
  currentDate: string;
  players: PlayerInfo[];
  regions: [string, RegionState][]; // [regionId, state] pairs
  relationships?: Record<string, Record<string, string>>;
  /** Этап 2: история ходов — иначе rewind/лоад теряет контекст для LLM */
  actions?: ActionRecord[];
  results?: TurnResultRecord[];
  /** Этап 2: консолидированная история и граница её покрытия */
  consolidatedHistory?: string;
  consolidatedUpTo?: number;
  /** Этап 2: сложность игры */
  difficulty?: Difficulty;
  /** Ordini futuri: un salvataggio deve ripristinare anche la coda. Con
   * un playback in pausa include anche quelli presi in carico dal run. */
  pendingActions?: PendingAction[];
  /** Registro non firmato del checkpoint; le ricevute degli atti restano uniche. */
  councilProposals?: CouncilProposalSnapshot;
  /** Run «awaiting_next» a cui appartiene questo checkpoint: il playback
   * scaglionato sopravvive a save/load/restore (§9.3). */
  pausedSimulationId?: string;
  /** Chat e messaggi del ramo al checkpoint. */
  chats?: GameChatSnapshot[];
  /** Processi in corso/completati nel ramo del checkpoint. */
  ongoingProcesses?: any[];
  /** M02 µ5: ledger, riserve e finanza del ramo; legacy/ignoto resta inattivo. */
  economicState?: unknown;
  /**
   * CRISIS-RESIDUAL P0.2: stato di crisi del ramo al momento del checkpoint.
   * Un rewind o un restore devono riportare giorni critici, avvertimenti,
   * livello ed epilogo **esattamente** a questo punto, non azzerarli.
   * `undefined` = snapshot precedente a questa versione (nessuno stato da
   * ripristinare); `null` = nessuna crisi registrata a quel punto.
   */
  crisis?: CrisisSnapshot | null;
  /**
   * MILITARY/WARFRONT INTEGRITY P0-1: **tutto** lo stato degli oggetti
   * persistenti del ramo (personale, reparti, fronti, impianti, navi, flotte,
   * cantieri). Senza, un rewind riportava indietro le regioni ma lasciava le
   * unità e i fronti al futuro.
   *
   * Compatibilità: `undefined` = salvataggio **precedente** a questo campo →
   * non si applica nulla (lo stato corrente resta); `{ version: 1, rows: [...] }`
   * (anche `rows: []`) → si applica l'insieme, vuoto compreso.
   */
  operationalState?: OperationalObjectsSnapshot;
  /**
   * P5 — depositi militari completi del ramo. `undefined` mantiene compatibili
   * i save precedenti; uno snapshot presente (anche vuoto) viene ripristinato.
   */
  arsenalState?: ArsenalSnapshot;
  countryInitialProfiles?: CountryInitialProfilesSnapshot;
  /** P1 Task C2a: cassa e atti del Tesoro del giocatore, solo per partite
   * non-strict. `undefined` = salvataggio precedente a questo campo (nessuna
   * fonte da ripristinare, mai zeri inventati) **oppure** cattura non
   * affidabile (riga sporca senza scorta, scorta fuori dalla precisione del
   * motore): in entrambi i casi il ripristino resta quello legacy, senza
   * scritture e senza resurrezione di ordini tipizzati. Un campo presente è
   * già passato dalla stessa validazione del preflight di `loadFromSave`. */
  legacyTreasury?: LegacyTreasurySnapshot;
  /**
   * P3-B2a — consultazioni sui transiti del ramo: giornale confermato e prova
   * d'impegno del motore. `undefined` = salvataggio precedente a questo campo
   * (nessuna prova da ripristinare: il restore pulisce solo il namespace P3).
   * Un campo presente, anche con `offers: []`, è un fatto del checkpoint.
   */
  transitConsultation?: TransitConsultationSnapshot;
}

/**
 * Conti nazionali delle province INIZIALI, memorizzati per mondo. I dati di
 * partenza di un mondo sono statici: ricostruire 4475 regioni per ognuna delle
 * decine di sessioni attive sarebbe uno spreco. La cache è per processo.
 */
const worldInitialAccountsCache = new Map<string, Record<string, NationalAccount>>();
function worldInitialAccounts(worldId: string): Record<string, NationalAccount> {
  const cached = worldInitialAccountsCache.get(worldId);
  if (cached) return cached;
  let accounts: Record<string, NationalAccount> = {};
  try {
    const regions = (worldRepository.getRegions(worldId) as any[]).map(region => ({
      id: region.id,
      owner: region.owner,
      population: region.population,
      gdp: region.gdp,
      militaryPower: region.militaryPower,
      objects: region.objects || [],
      status: region.status,
      coastal: region.coastal,
    }));
    // I fatti 2024 (PIL, popolazione, debito) valgono solo per i mondi dal
    // 1990 in poi: i preset storici leggono esclusivamente la mappa.
    const startDate = worldRepository.findById(worldId)?.start_date;
    accounts = WorldStateEngine.accounts(regions, {
      modernFacts: hasModernReferenceFacts(startDate),
      startDate,
      // R5 — La forma di governo è quella dichiarata dal preset del mondo.
      governmentsByPolity: presetGovernments(worldRepository.getTemplateId(worldId), scenarioDirectoryForWorld(worldId)),
    });
  } catch (error) {
    console.warn('[GameSession] Dati iniziali del mondo non disponibili:', error);
  }
  worldInitialAccountsCache.set(worldId, accounts);
  return accounts;
}

export class GameSession {
  public readonly id: string;
  public readonly worldId: string;

  /** Proprietà dello stato vivo di sessione (Fase 1: spostata dall'oggetto). */
  private readonly state = new SessionStateStore();
  /** Catalogo impianti (termini di manutenzione) letto una volta per partita. */
  private maintenanceTermsCache?: {
    terms: Map<string, { name: string; baseUnits: string; periodDays: number }>;
    facilities: Array<{ id: string; typeId: string; ownerActorId: string; operational: boolean }>;
    actorsByPolity: Record<string, string[]>;
  } | null;

  // Session-specific agents (not shared!)
  private gameController: GameController;
  private promptEngine: PromptEngine;
  private llm: LLMRouter;
  private initialProfileCache?: ReturnType<typeof countryInitialProfiles.list>;

  private initialProfileBook(): ReturnType<typeof countryInitialProfiles.list> {
    return this.initialProfileCache ??= countryInitialProfiles.list(this.id);
  }
  /** Coalesce lazy generation; failed backgrounds are retried at most once per turn. */
  private historicalBaselineRequests = new Map<string, { turn: number; settled: boolean; promise: Promise<PolityHistoricalBaseline | null> }>();
  /** H05 — richieste in volo della situazione della nazione (single-flight), separate dalla baseline. */
  private nationSituationRequests = new Map<string, { turn: number; settled: boolean; promise: Promise<NationSituationRecord | null> }>();
  /** Read model della timeline e dei processi (Fase 1: estratto da GameSession). */
  private timeline: TimelineService;
  /** Geometria e risoluzione regioni (Fase 1: estratto da GameSession). */
  private geometry: RegionGeometryService<RegionState>;
  /** Arsenale e produzione militare (Fase 1: estratto da GameSession). */
  private military: MilitaryService;
  /** Ultimo reparto toccato dal consigliere di guerra: «dividila in due». */
  private readonly ministerForceFocus = new Map<string, string>();
  /** OP-OBJECTS PERSISTENT: stato proprio degli oggetti, creato pigramente. */
  private operationalStore: OperationalStateStore | null = null;
  /** Revisione delle regioni: avanza a ogni mutazione persistita (`syncRegionsToDB`). */
  private regionsRevision = 0;
  /**
   * Cache dei **conti base** del motore: l'aggregazione delle migliaia di
   * regioni del mondo, non gli overlay. Vive finché non cambia niente che la
   * componga (revisione regioni, forze persistite, aliquota); cassa, titoli e
   * modificatori restano fuori e si applicano vivi a ogni lettura.
   */
  private accountsBaseMemo: { key: string; value: Record<string, NationalAccount> } | null = null;
  /** MILITARY-UNITS PR2: fronti di guerra (strategici) e i loro ordini. */
  private warFronts!: WarFrontService;
  /** Economia e fattibilità degli ordini (Fase 1: estratto da GameSession). */
  private orders: OrderExecutionService;
  /** Relazioni internazionali (Fase 1: estratto da GameSession). */
  private diplomacy: DiplomacyService;
  private persistence: GamePersistenceService;
  /** Stato materiale delle nazioni (Fase 1: estratto da GameSession). */
  private nationState: NationStateService;
  /** Lock di sessione e ciclo di vita del run (Fase 1: estratto da GameSession). */
  private coordinator: SimulationCoordinator;
  /** Mutazione deterministica del mondo (Fase 1: estratto da GameSession). */
  private worldMutation: WorldMutationService;
  /** Read model GameData per prompt/LLM (Fase 1: estratto da GameSession). */
  private gameData: GameDataService;
  /** Intelligenza su regioni/polity/cronaca (Fase 1: estratto da GameSession). */
  private worldIntel: WorldIntelService;
  /**
   * B2 — Identità nominale del mondo, risolta pigramente UNA volta (preset,
   * data e testimonianza d'apertura). `null` = mondo senza provenienza: resta
   * il comportamento storico, nessun rename retroattivo. Nessuna lettura di
   * file o database per singola etichetta.
   */
  private namingResolved = false;
  private polityNamingCache: WorldPolityNaming | null = null;
  /** Turni NPC ed eventi casuali (Fase 1: estratto da GameSession). */
  private npcTurns: NpcTurnService;
  /** GAMEPLAY-LONG: obiettivi persistenti delle polity non giocanti. */
  private npcAgenda: NpcAgendaService;
  /** GAMEPLAY-LONG: registro strutturato degli impegni (trattati, promesse…). */
  private commitments: CommitmentService;
  /** Macchina a stati del playback scaglionato (Fase 1: estratto da GameSession). */
  private playback: PlaybackService;
  /** Orchestratore del lotto di ordini (Fase 1: estratto da GameSession). */
  private turnPipeline: TurnPipelineService;
  /** Ciclo di vita iniziale della sessione (Fase 1: estratto da GameSession). */
  private bootstrap: SessionBootstrapService;
  /** Battito live del mondo (Fase 1: estratto da GameSession). */
  private liveTick: LiveTickService;
  /** Consolidamento della cronaca (Fase 1: estratto da GameSession). */
  private history: HistoryService;
  /** Outbox durable degli eventi canonici (Fase 1: estratto da GameSession). */
  private outbox: OutboxService;

  // ── Stato vivo: accessor deleganti a SessionStateStore ────────────────────
  // I nomi sono identici ai campi precedenti: nessun call-site cambia.
  private get regions(): Map<string, RegionState> { return this.state.regions; }

  /** Regioni LIVE della partita per i guard canonici dell'ordine: la copia
   * dinamica è la realtà; il template del mondo resta congelato. */
  canonicalOrderRegions(): Array<{ id: string; name: string; owner: string; objects: readonly unknown[] }> {
    return [...this.regions.values()].map(region => ({ id: region.id, name: region.name, owner: region.owner, objects: region.objects ?? [] }));
  }
  private set regions(value: Map<string, RegionState>) { this.state.regions = value; }
  private get players(): PlayerInfo[] { return this.state.players; }
  private set players(value: PlayerInfo[]) { this.state.players = value; }
  private get currentTurn(): number { return this.state.currentTurn; }
  private set currentTurn(value: number) { this.state.currentTurn = value; }
  private get currentDate(): string { return this.state.currentDate; }
  private set currentDate(value: string) { this.state.currentDate = value; }
  private get maxTurns(): number { return this.state.maxTurns; }
  private set maxTurns(value: number) { this.state.maxTurns = value; }
  private get lastCommittedResult(): TurnResultRecord | null { return this.state.lastCommittedResult; }
  private set lastCommittedResult(value: TurnResultRecord | null) { this.state.lastCommittedResult = value; }
  private get worldName(): string { return this.state.worldName; }
  private set worldName(value: string) { this.state.worldName = value; }
  private get worldBasePrompt(): string { return this.state.worldBasePrompt; }
  private set worldBasePrompt(value: string) { this.state.worldBasePrompt = value; }
  private get worldStartDate(): string { return this.state.worldStartDate; }
  private set worldStartDate(value: string) { this.state.worldStartDate = value; }
  private get worldSimulationRules(): string | undefined { return this.state.worldSimulationRules; }
  private set worldSimulationRules(value: string | undefined) { this.state.worldSimulationRules = value; }
  private get playerPolityId(): string { return this.state.playerPolityId; }
  private set playerPolityId(value: string) { this.state.playerPolityId = value; }
  private get difficulty(): Difficulty { return this.state.difficulty; }
  private set difficulty(value: Difficulty) { this.state.difficulty = value; }
  private get taxRatePct(): number | null { return this.state.taxRatePct; }
  private set taxRatePct(value: number | null) { this.state.taxRatePct = value; }
  private get ending(): CrisisEnding | null { return this.state.ending; }
  private set ending(value: CrisisEnding | null) { this.state.ending = value; }
  private get pendingFundingNotes(): string | null { return this.state.pendingFundingNotes; }
  private set pendingFundingNotes(value: string | null) { this.state.pendingFundingNotes = value; }
  private get consolidatedHistory(): string { return this.state.consolidatedHistory; }
  private set consolidatedHistory(value: string) { this.state.consolidatedHistory = value; }
  private get consolidatedUpTo(): number { return this.state.consolidatedUpTo; }
  private set consolidatedUpTo(value: number) { this.state.consolidatedUpTo = value; }
  private get interveneRequested(): boolean { return this.state.interveneRequested; }
  private set interveneRequested(value: boolean) { this.state.interveneRequested = value; }
  private get actions(): ActionRecord[] { return this.state.actions; }
  private set actions(value: ActionRecord[]) { this.state.actions = value; }
  private get results(): TurnResultRecord[] { return this.state.results; }
  private set results(value: TurnResultRecord[]) { this.state.results = value; }
  private get status(): 'waiting' | 'playing' | 'finished' { return this.state.status; }
  private set status(value: 'waiting' | 'playing' | 'finished') { this.state.status = value; }
  private get pausedRun(): PausedRunState | null { return this.state.pausedRun; }
  private set pausedRun(value: PausedRunState | null) { this.state.pausedRun = value; }
  private get pendingNationalNotes(): string[] { return this.state.pendingNationalNotes; }
  private set pendingNationalNotes(value: string[]) { this.state.pendingNationalNotes = value; }
  private get governmentVoices(): { key: string; data: GovernmentVoices } | null { return this.state.governmentVoices; }
  private set governmentVoices(value: { key: string; data: GovernmentVoices } | null) { this.state.governmentVoices = value; }
  private get initialAccountsCache(): Record<string, NationalAccount> | undefined { return this.state.initialAccountsCache; }
  private set initialAccountsCache(value: Record<string, NationalAccount> | undefined) {
    this.state.initialAccountsCache = value;
    // Azzerare la cache dei profili iniziali (bootstrap, restore, rewind) è
    // anche il segnale che la fotografia dei conti base non è più valida:
    // profili e regioni possono essere cambiati sotto. Legata qui perché ogni
    // punto che rigenera quei profili azzera già `initialAccountsCache`.
    if (value === undefined) this.accountsBaseMemo = null;
  }
  private get liveSimEnabled(): boolean { return this.state.liveSimEnabled; }
  private set liveSimEnabled(value: boolean) { this.state.liveSimEnabled = value; }
  private get worldTickTimer(): ReturnType<typeof setInterval> | null { return this.state.worldTickTimer; }
  private set worldTickTimer(value: ReturnType<typeof setInterval> | null) { this.state.worldTickTimer = value; }

  /** True while a mutable simulation owns this session checkpoint. */
  isSimulationInProgress(): boolean {
    return this.coordinator.isSimulationInProgress();
  }

  /** F04 passo 3: un run è «attivo» anche quando il playback è in pausa in
   * lettura (§9.5: paused è uno stato del run). Chat e advisor non scrivono
   * nel contesto di un run attivo o sospeso. */
  hasActiveRun(): boolean {
    return this.coordinator.isProcessing || this.pausedRun !== null;
  }

  /** F05 µ2: arresto controllato — abort del run attivo fino agli adattatori. */
  abortActiveSimulation(): void {
    this.coordinator.abortActive();
  }

  private async withLock<T>(fn: () => Promise<T>): Promise<T | null> {
    return this.coordinator.withLock(fn);
  }

  // ── Simulazione live (battito del mondo) ─────────────────────────────────
  // Il mondo continua a vivere anche senza azioni del giocatore: ogni tick
  // avanza la data, processa un pizzico di paesi NPC (round-robin, costo LLM
  // limitato) e applica eventi casuali. Tutto viene trasmesso via SSE come
  // «world_event». Il tick parte solo con client collegati (nessuno guarda →
  // nessuna spesa). Le azioni del giocatore restano prioritarie: il lock salta
  // il tick se un turno è in elaborazione.
  // Il tempo è comandato dal giocatore: non deve avanzare in background.
  // La modalità live resta opzionale per eventuali sessioni sperimentali,
  // ma nasce spenta e non viene mai avviata automaticamente.
  private static readonly LIVE_TICK_MS = 30000;
  private static readonly LIVE_TICK_DAYS = 7;
  /** Reazioni NPC per turno giocatore: round-robin, per non congelare la
   * simulazione mentre decine di richieste LLM vengono eseguite in serie. */
  private static readonly TURN_NPC_LIMIT = 3;

  startLiveSim(): void {
    if (!this.liveSimEnabled || this.worldTickTimer) return;
    this.worldTickTimer = setInterval(() => {
      this.worldTick().catch(e =>
        console.error('[GameSession] Live sim tick failed:', e)
      );
    }, GameSession.LIVE_TICK_MS);
    console.log('[GameSession] Live sim avviata (tick ogni', GameSession.LIVE_TICK_MS, 'ms)');
  }

  stopLiveSim(): void {
    if (this.worldTickTimer) {
      clearInterval(this.worldTickTimer);
      this.worldTickTimer = null;
      console.log('[GameSession] Live sim fermata');
    }
  }

  setLiveSim(enabled: boolean): void {
    this.liveSimEnabled = enabled;
    if (enabled) this.startLiveSim();
    else this.stopLiveSim();
  }

  isLiveSim(): boolean {
    return this.liveSimEnabled;
  }

  /**
   * Un tick del mondo: data in avanti, NPC (sottoinsieme) + eventi casuali.
   * Non tocca la coda delle azioni del giocatore; se un turno è in corso, skip.
   */
  /** Un tick del mondo in modalità live (implementazione in LiveTickService). */
  async worldTick(): Promise<void> {
    return this.liveTick.worldTick();
  }

  /** Registra il punto storico dei conti nazionali del giocatore per la data
   * indicata. Best-effort: un errore di persistenza non deve interrompere il
   * tick economico, ma non deve nemmeno produrre una tendenza inventata. */
  private recordAccountSnapshot(
    date: string,
    accounts?: Record<string, NationalAccount>,
    options: { captureOpening?: boolean } = {},
  ): void {
    try {
      const branchId = gameRepository.getHeadBranch(this.id);
      if (!branchId) return;
      const baseAccount = (accounts ?? this.sessionAccounts())[this.playerPolityId];
      if (!baseAccount) return;
      // Il punto storico porta anche il magazzino materiale: così il Dossier può
      // mostrare come cresce o cala la tesoreria senza inventare serie. Con
      // conti grezzi (tick/ordini) la proiezione del bilancio avviene **qui**,
      // sulla stessa espressione del motore; un conto già proiettato riusa le
      // voci primarie e non somma due volte extra e interessi.
      const payload: Record<string, unknown> = { ...baseAccount };
      let account = baseAccount;
      try {
        const stock = this.resourceStock(this.playerPolityId);
        if (!this.isStrictGame()) {
          account = this.nationState.ordinaryBudgetAccount(baseAccount, this.playerPolityId, { stock });
          Object.assign(payload, account);
          payload.money = Number(stock.money) || 0;
          payload.debt = Math.round(debtOf(stock) * 100) / 100;
        }
        // C4 — La storia porta le **stesse** scorte e la stessa lettura
        // alimentare del motore: senza, ogni delta di cibo, armamenti o
        // carburante resta ignoto e il Consigliere non può dire «le scorte
        // sono calate» né «la produzione non copre il consumo».
        payload.stock = Object.fromEntries(MATERIAL_STOCK_KEYS.map(key => [key, stock[key]]));
        const food = this.nationState.foodSituation(account);
        payload.foodCoverageMonths = food.coverageMonths;
        payload.foodMonthlyBalance = food.monthlyBalance;
      } catch { /* magazzino non disponibile: il punto resta contabile */ }
      nationalAccountRepository.append(
        this.id, branchId, this.playerPolityId, this.currentTurn, date, payload,
        // La data Mondo distingue la fotografia «prima del gioco»: non si
        // riscrive sullo stesso giorno e la potatura non la elimina. Solo il
        // bootstrap può **catturarla** (`captureOpening`); ogni altro tick
        // scrive normalmente ma non può creare o sostituire quel turno 1.
        { openingDate: this.openingStartDate, captureOpening: options.captureOpening === true },
      );
    } catch (error) {
      console.warn('[GameSession] Impossibile registrare lo storico dei conti:', error);
    }
  }

  /** Serie storica dei conti del paese giocatore sul ramo corrente. */
  getNationalHistory(limit = 24) {
    const branchId = gameRepository.getHeadBranch(this.id);
    if (!branchId) return [];
    return nationalAccountRepository.list(this.id, branchId, this.playerPolityId, limit);
  }

  /**
   * Dossier — la baseline **verificata**: il punto di partenza registrato dal
   * bootstrap alla data Mondo, turno 1, sul ramo head o su un suo antenato.
   *
   * È una lettura pura (nessuna riga creata): `null` per i salvataggi legacy o
   * per uno storico troncato che inizia dopo il turno 1. In quel caso il
   * Dossier resta sul profilo stimato, dichiarandolo, e non retro-cattura il
   * turno 2 come «inizio».
   */
  getOpeningSnapshot(): { date: string; turn: number; account: Record<string, unknown> } | null {
    // STRICT — la riga dei conti non registra cassa e debito del motore strict
    // (il magazzino materiale è un'altra cosa, e il bootstrap strict non lo
    // semina). Pubblicarla come baseline «verificata» mescolerebbe una
    // popolazione reale con una tesoreria non verificata: il Dossier strict
    // resta sulla stima dichiarata, senza mescolare campo per campo.
    if (this.isStrictGame()) return null;
    const startDate = this.openingStartDate;
    if (!startDate) return null;
    const branchId = gameRepository.getHeadBranch(this.id);
    if (!branchId) return null;
    return nationalAccountRepository.findOpening(this.id, branchId, this.playerPolityId, startDate);
  }

  /** Avanza le variabili lente del mondo e restituisce un fatto verificabile
   * per il bollettino del paese giocatore. */
  private advanceWorldState(days: number, asOfDate: string = this.currentDate): string[] {
    if (this.isStrictGame()) {
      // Il tick strict è idempotente e consuma anche le scadenze odierne
      // (due_date <= asOfDate): non saltare mai il confine corrente.
      const branchId = gameRepository.getHeadBranch(this.id);
      if (!branchId) throw new Error('strict_branch_missing');
      const tick = runStrictTick(this.id, branchId, gameRepository.getWorldRevision(this.id), asOfDate);
      const worldRow = worldRepository.findById(this.worldId) as { template_id?: unknown } | undefined;
      const templateId = worldRow?.template_id;
      if (typeof templateId !== 'string' || !templateId) throw new Error('strict_catalog_binding_missing');
      const loaded = loadSimulationCatalog(scenarioDirectoryForWorld(this.worldId));
      if (!loaded.catalog) throw new Error(`strict_catalog_invalid: ${templateId}`);
      // M07 µ4: scorte possedute da attori della polity, non dai custodi.
      // Binding catalogo server: un LLM/client non può cambiare l'owner set.
      const ownerActorRefs = loaded.catalog.actors
        .filter(actor => actor.polityId === this.playerPolityId)
        .map(actor => actor.actorId);
      const mandateDecisions = refreshMandateStockDecisions(this.id, branchId, asOfDate, ownerActorRefs);
      // MG03 µ3 — i cantieri della filiera avanzano e consegnano QUI. Il ramo
      // strict ritorna prima di `advanceProjects`, che legge i progetti
      // nazionali legacy: senza questa chiamata un cantiere strict si creava e
      // non avanzava mai, con le riserve impegnate e nessun giorno che passava.
      const strictWorkLines = this.advanceStrictWorks(days, asOfDate);
      this.recordAccountSnapshot(asOfDate);
      return [
        ...tick.settledCashflows.map(flow => `Una scadenza finanziaria è stata regolata con stato ${this.publicText(flow.status)} e un pagamento di ${flow.paid}.`),
        ...mandateDecisions.map(decision => `Le scorte di ${decision.resourceId} sono pari a ${decision.availableStock}, sotto la soglia di ${decision.minStock}. Il governo di ${this.publicPolityName(this.playerPolityId)} deve autorizzare ${decision.kind === 'stock_shortfall_outside_authorization' ? 'un acquisto straordinario' : 'prezzo e quantità dell’intervento'}.`),
        ...strictWorkLines,
      ];
    }
    // `days` è intero per contratto (`explicitDays`, `daysBetween`): il tick
    // materiale suddivide in periodi interi e il `WorldStateEngine` rifiuta i
    // valori frazionari. Il controllo resta qui per non cambiare il contratto
    // dei chiamanti (una durata frazionaria è un errore, non un troncamento).
    if (!Number.isInteger(days) || days < 0) throw new Error('Invalid economic period');
    // Conti **prima** del salto: proiezione pura delle regioni (nessun tempo
    // consumato), identica a quella che il tick userebbe a durata zero. È
    // l'elenco delle polity e il ripiego dei percorsi senza mondo da avanzare.
    let finalAccounts = applyModifiersToAccounts(
      WorldStateEngine.accounts(this.regions.values(), this.worldStateOptions()),
      polityId => this.modifiersFor(polityId),
    );
    // Leve nazionali applicate al turno precedente, ora visibili in cronaca.
    const opening = this.pendingNationalNotes.length > 0 ? this.pendingNationalNotes.splice(0) : [];
    // OP-OBJECTS TIME-STEP + PARTIAL-PERIOD: il salto è **tanti periodi
    // materiali** e il mondo vive gli stessi periodi. Un solo loop temporale:
    // niente «mondo una volta, poi risorse, poi ordini». Il conto nazionale del
    // periodo entra nel magazzino di **quel** periodo, quindi la popolazione che
    // cresce, il saldo mensile che cambia e le entrate progressive maturano
    // davvero (P2).
    const notices = createProductionNotices();
    // P0-D: piano del periodo per la forza **dichiarata** (legacy). Vive un
    // substep: lo decide `beforeMaterialPeriod` e lo consumano sia il
    // fabbisogno materiale sia il tick del fronte, così il prezzo e la
    // battaglia parlano dello **stesso** ordine.
    let periodWarPlan: {
      legacyOrdersByFront: Record<string, Record<string, UnitOrder>>;
      legacyConsumptionFactors: Record<string, number>;
    } = { legacyOrdersByFront: {}, legacyConsumptionFactors: {} };
    const materialLines = this.nationState.advanceResources(days, finalAccounts, asOfDate, {
      // Il mondo avanza un periodo alla volta, dentro il ciclo dei periodi
      // materiali: `Σ step` ≡ `days` (popolazione, PIL e readiness crescono in
      // modo composto, quindi un anno è la stessa storia di dodici mesi).
      accountsForStep: ({ stepDays }) => {
        // `WorldStateEngine.advance` muta le regioni in memoria (popolazione,
        // PIL, forze): la revisione avanza qui, prima di qualunque lettura dei
        // conti durante lo stesso periodo.
        this.regionsRevision++;
        finalAccounts = applyModifiersToAccounts(
          WorldStateEngine.advance(this.regions.values(), stepDays, this.worldStateOptions()).accounts,
          polityId => this.modifiersFor(polityId),
        );
        return finalAccounts;
      },
      // P0-B — lo stato del fronte si assesta **prima** del fabbisogno del
      // periodo: un reparto appena trasferito fuori dal teatro viene sganciato
      // qui, quindi il tick materiale non gli fa pagare il coefficiente di una
      // guerra che non sta più vivendo. Gli eventi della sincronizzazione
      // (fronti che si aprono o si chiudono) entrano nella cronaca del turno.
      beforePlayerSlice: () => {
        try {
          return this.warFronts.syncFronts().events;
        } catch (error) {
          console.warn('[GameSession] Sincronizzazione dei fronti prima del periodo non applicata:', error);
          return [];
        }
      },
      // OP-OBJECTS SEED-DETERMINISM: l'ordine riceve anche la **data canonica**
      // del periodo. Il tiro di produzione dipende da quella, non dal turno:
      // un salto di 180 giorni e sei turni da 30 tirano gli stessi dadi.
      // La produzione del giocatore resta nel suo hook: usa i fattori dello
      // stesso passaggio di allocazione e non deve aspettare le polity legacy.
      onPlayerSlice: slice => this.advanceProduction(
        slice.stepDays, finalAccounts[this.playerPolityId], slice.factors, notices, { stepDate: slice.stepDate },
      ),
      // P0-C — dopo **tutte** le polity del substep il fronte riceve la
      // copertura che il MaterialEngine ha misurato per ciascuna di loro.
      // Player e NPC leggono quindi la stessa semantica di periodo; nessun
      // secondo loop e nessuna rilettura dello stock residuo.
      //
      // P0-D: insieme alla copertura passano gli ordini **pianificati** della
      // forza dichiarata (`beforeMaterialPeriod`), così il combattimento usa lo
      // stesso ordine che ha pagato il fabbisogno.
      onMaterialPeriod: period => this.advanceFronts(period.stepDays, period.stepDate, {
        supply: period.fulfillmentByPolity,
        // Ordini **per fronte**: costo e combattimento dello stesso piano.
        legacyOrdersByFront: periodWarPlan.legacyOrdersByFront,
      }),
      // P0-D — prima di ogni tick materiale: qual è l'ordine della forza
      // dichiarata e quanto costa. Una sola decisione per substep, nessun
      // ricalcolo e nessun secondo stato.
      beforeMaterialPeriod: ({ stepDays, stepDate }) => {
        // P6 — il movimento raggiunge prima la sua posizione fisica finale del
        // substep; solo dopo `syncFronts` può assegnarlo al teatro raggiunto.
        // Il `beforePlayerSlice` successivo è idempotente e non ripete eventi.
        let syncEvents: string[] = [];
        try {
          syncEvents = this.warFronts.advanceUnitMovements(stepDays, stepDate).events;
          syncEvents = [...syncEvents, ...this.warFronts.syncFronts().events];
          // P4 — pipeline del substep: `syncFronts` → materializzazione NPC →
          // assegnazione/ordini → (poi) fabbisogni materiali e tick dei fronti.
          // Best-effort: se il seed non riesce la polity resta legacy.
          syncEvents = [...syncEvents, ...this.warFronts.ensureNpcUnits(stepDays).events];
          // P5 — una sola manutenzione prima di costi, pressione e battaglia.
          // Le perdite di questo combattimento saranno eleggibili dal substep
          // successivo. Best-effort come `ensureNpcUnits`: se fallisce, la
          // polity resta legacy e il piano del periodo usa gli ordini persistiti.
          try {
            syncEvents = [...syncEvents, ...this.warFronts.maintainNpcUnits().events];
          } catch (maintenanceError) {
            console.warn('[GameSession] Manutenzione dei reparti NPC non applicata:', maintenanceError);
          }
          periodWarPlan = this.warFronts.planPeriod(stepDays);
        } catch (error) {
          console.warn('[GameSession] Piano di guerra del periodo non disponibile:', error);
          periodWarPlan = { legacyOrdersByFront: {}, legacyConsumptionFactors: {} };
        }
        return { legacyMilitaryFactorByPolity: periodWarPlan.legacyConsumptionFactors, lines: syncEvents };
      },
      // P4 — fabbisogno militare **per polity**: il giocatore usa l'overlay degli
      // oggetti, una NPC materializzata usa i **suoi** reparti (period = base ×
      // ordine, structural = base di pace). Nessun doppio conteggio col legacy.
      persistentMilitaryNeedsForPolity: polityId => this.persistentMilitaryNeedsForPolity(polityId),
    });
    const projectLines = this.advanceProjects(days, asOfDate);
    // Un cantiere dichiarato non resta un cantiere per sempre: alla data
    // prevista l'opera è consegnata. Senza questo, il giocatore che costruisce
    // una strada vede per sempre un cantiere e mai la strada.
    const constructionLines = this.completeDueConstructions(asOfDate);
    // MG03 µ3: i cantieri della filiera strict hanno il loro avanzamento —
    // `completeDueConstructions` chiude i cantieri LEGACY per data, e in strict
    // le opere nascono dal collaudo, non da una scadenza.
    const strictWorkLines = this.advanceStrictWorks(days, asOfDate);
    // Bollettino e conti del salto sono quelli **finali** (dopo l'ultimo
    // periodo) e vengono emessi una volta sola, nell'ordine di sempre.
    const lines: string[] = [...opening];
    // Bollettino e governo leggono lo **stesso** bilancio ordinario del tick:
    // entrate primarie + ricavi naturali, spese primarie + interessi. Il conto
    // finale del motore resta la base; la proiezione è la lettura canonica.
    const bulletinAccount = finalAccounts[this.playerPolityId]
      ? this.nationState.ordinaryBudgetAccount(finalAccounts[this.playerPolityId], this.playerPolityId, {
        stock: this.resourceStock(this.playerPolityId),
      })
      : undefined;
    const bulletin = WorldStateEngine.playerBulletin(bulletinAccount);
    if (bulletin) lines.push(`📊 ${bulletin}`);
    // Le anime del governo entrano nella cronaca del turno: chi preme e per
    // che cosa è un fatto della partita, non solo una schermata del dossier.
    const government = governmentSnapshot(bulletinAccount, this.nationState.governmentMemory());
    if (government.factions.length > 0) lines.push(`🏛️ Governo — ${government.headline}`);
    lines.push(...materialLines, ...projectLines, ...constructionLines, ...strictWorkLines);
    // Il punto storico è registrato a fine tick, dopo il magazzino, così la
    // tesoreria della data coincide con quella mostrata dal Dossier.
    this.recordAccountSnapshot(asOfDate, finalAccounts);
    return lines;
  }

  /**
   * Consegna i cantieri giunti alla loro data prevista.
   *
   * Un `construction_site` porta in `metadata` il tipo finale (`plannedType`) e
   * la data prevista (`expectedDate`). Fino a ieri quella data la leggeva **solo
   * il frontend**, che la mostrava come «Previsione (non garantita)»: il cantiere
   * non si chiudeva mai, e un'opera ordinata dal giocatore restava un cantiere a
   * vita — misurato: 51 cantieri aperti, 19 opere finite, **0 infrastrutture**.
   *
   * Qui si applica la stessa regola che il motore usa già per i progetti
   * nazionali (`advanceProjects`): alla scadenza **dichiarata** l'opera è
   * consegnata. Un cantiere senza tipo finale resta aperto e lo dichiara: non si
   * inventa *cosa* sarebbe diventato.
   *
   * Restituisce le righe da mettere in cronaca; `false` quando non c'è nulla da
   * fare (nessun cantiere, o partita strict in cui il tempo non avanza così).
   */
  private completeDueConstructions(asOfDate: string): string[] {
    const lines: string[] = [];
    for (const region of this.regions.values()) {
      const objects = (region as { objects?: any[] }).objects;
      if (!objects?.length) continue;
      for (const object of objects) {
        if (object?.type !== 'construction_site') continue;
        const metadata = object.metadata || {};
        const plannedType = typeof metadata.plannedType === 'string' ? metadata.plannedType : '';
        const expectedDate = typeof metadata.expectedDate === 'string' ? metadata.expectedDate : '';
        // Senza tipo finale non si sa cosa diventa; senza data non c'è scadenza
        // da rispettare. In entrambi i casi il cantiere resta aperto: meglio un
        // cantiere onesto che un'opera inventata.
        if (!plannedType || !expectedDate) continue;
        if (asOfDate < expectedDate) continue;
        object.type = plannedType;
        delete object.metadata?.plannedType;
        object.metadata = {
          ...(object.metadata || {}),
          status: 'operational',
          phase: 'completed',
          blocker: '',
          nextStep: '',
          completedDate: asOfDate,
        };
        lines.push(`🏗️ Opera consegnata: ${object.name} (${region.name}).`);
      }
    }
    return lines;
  }

  /** Magazzino già noto, senza seminarlo (implementazione in NationStateService). */
  private peekResourceStock(polityId: string, options: { repair?: boolean } = {}): ResourceStock | null {
    return this.nationState.peekResourceStock(polityId, options);
  }

  /** Magazzino materiale della polity (implementazione in NationStateService). */
  private resourceStock(polityId: string): ResourceStock {
    return this.nationState.resourceStock(polityId);
  }

  /** Conto nazionale delle province iniziali del mondo, per polity. */
  private initialAccounts(): Record<string, NationalAccount> {
    if (!this.initialAccountsCache) {
      const profiles = this.initialProfileBook();
      const world = worldRepository.findById(this.worldId);
      const macro = openingMacroPolicy(profiles.ITA);
      const openingPopulations = macro && world?.start_date === macro.startDate ? { [macro.polityId]: macro.population } : undefined;
      this.initialAccountsCache = Object.keys(profiles).length && world
        ? WorldStateEngine.accounts(countryProfileRegions(world.regions, world.start_date || '1951-01-01', openingPopulations),
          { startDate: world.start_date, modernFacts: hasModernReferenceFacts(world.start_date), initialProfiles: profiles, governmentsByPolity: this.governmentsByPolity() })
        : worldInitialAccounts(this.worldId);
    }
    return this.initialAccountsCache;
  }

  /**
   * R5 — Forme di governo del preset del mondo, lette una volta per sessione
   * (il file non cambia a runtime; `presetGovernments` è già memoizzato per
   * template). Il registro statico resta il ripiego per ciò che il preset non
   * dichiara: la scheda paese non dice «non registrata» un dato che ha.
   */
  private presetGovernmentsBook: Readonly<Record<string, string>> | null = null;
  private governmentsByPolity(): Readonly<Record<string, string>> {
    if (!this.presetGovernmentsBook) {
      this.presetGovernmentsBook = presetGovernments(worldRepository.getTemplateId(this.worldId), scenarioDirectoryForWorld(this.worldId));
    }
    return this.presetGovernmentsBook;
  }

  /**
   * Opzioni del motore coerenti con l'epoca dello scenario: i fatti 2024 si
   * applicano solo a date 2024; ogni altra epoca usa riferimenti storici.
   */
  private worldStateOptions(): WorldStateOptions & { modernFacts: boolean; startDate: string } {
    const profiles = this.initialProfileBook();
    const liveCounts: Record<string, number> = {};
    if (Object.keys(profiles).length) {
      for (const row of operationalObjectRepository.list(this.id, 'personnel')) {
        const known = row.data.unitRegistryPolities;
        if (Array.isArray(known)) for (const polityId of known) {
          if (typeof polityId === 'string') liveCounts[polityId] = 0;
        }
      }
      for (const row of operationalObjectRepository.list(this.id, 'unit')) {
        const polityId = String(row.data.polityId || this.playerPolityId);
        liveCounts[polityId] ??= 0;
        if (row.data.status !== 'destroyed') liveCounts[polityId]++;
      }
    }
    return {
      modernFacts: hasModernReferenceFacts(this.worldStartDate),
      startDate: this.worldStartDate,
      initialProfiles: profiles,
      governmentsByPolity: this.governmentsByPolity(),
      forceCountsByPolity: liveCounts,
      taxRateByPolity: this.taxRatePct !== null && this.playerPolityId
        ? { [this.playerPolityId]: this.taxRatePct }
        : undefined,
    };
  }

  /** Politica fiscale corrente del giocatore (aliquota e riferimento). */
  getFiscalPolicy(): FiscalPolicy & {
    label: string;
    minPct: number;
    maxPct: number;
    effects: string[];
    /** Aliquota calcolata dal profilo, usata finché il giocatore non sceglie. */
    defaultPct: number;
    /** True se il giocatore ha scelto esplicitamente l'aliquota. */
    configured: boolean;
  } {
    const defaultPct = this.engineBaseTaxPct();
    const taxRatePct = this.taxRatePct ?? defaultPct;
    return {
      taxRatePct,
      label: fiscalLabel(taxRatePct),
      minPct: FISCAL_MIN_PCT,
      maxPct: FISCAL_MAX_PCT,
      effects: describeFiscalEffects(taxRatePct, defaultPct),
      defaultPct,
      configured: this.taxRatePct !== null,
    };
  }

  /** Aliquota che il motore applicherebbe senza una scelta del giocatore. */
  private engineBaseTaxPct(): number {
    try {
      const base = WorldStateEngine.accounts(this.regions.values(), {
        ...this.worldStateOptions(), taxRateByPolity: undefined,
      })[this.playerPolityId];
      return Math.round(Number(base?.taxRatePct ?? DEFAULT_FISCAL_POLICY.taxRatePct) * 10) / 10;
    } catch {
      return DEFAULT_FISCAL_POLICY.taxRatePct;
    }
  }

  /**
   * Cambia la pressione fiscale scelta dal giocatore. Validata e persistita;
   * una manovra brusca lascia un costo politico transitorio (modificatore che
   * poi decade), mentre il livello scelto agisce in modo permanente sui conti.
   */
  setFiscalPolicy(taxRatePct: number): { policy: ReturnType<GameSession['getFiscalPolicy']>; note: string } {
    this.assertPlayable();
    const next = clampTaxRatePct(taxRatePct);
    const previous = this.taxRatePct ?? this.engineBaseTaxPct();
    this.taxRatePct = next;
    try {
      gameRepository.setTaxRatePct(this.id, next);
    } catch (error) {
      console.warn('[GameSession] Impossibile salvare l\'aliquota fiscale:', error);
    }
    // Costo politico della manovra (una volta sola), indipendente dal livello.
    const shock = fiscalShockModifier(previous, next);
    if (shock.stabilityDelta !== 0 || shock.tensionDelta !== 0) {
      const modifiers = this.modifiersFor(this.playerPolityId);
      this.saveModifiers(this.playerPolityId, {
        ...modifiers,
        stability: modifiers.stability + shock.stabilityDelta,
        socialTension: modifiers.socialTension + shock.tensionDelta,
      });
    }
    // Le voci del consiglio erano tarate sull'aliquota precedente: si invalidano.
    this.governmentVoices = null;
    const note = `Pressione fiscale al ${next}% del PIL (${fiscalLabel(next).toLowerCase()}).`;
    this.pendingNationalNotes.push(note);
    return { policy: this.getFiscalPolicy(), note };
  }

  /** Crea, se mancante, il magazzino della polity (implementazione in NationStateService). */
  seedInitialResources(): void {
    this.nationState.seedInitialResources();
  }

  private saveResourceStock(polityId: string, stock: ResourceStock): void {
    this.nationState.saveResourceStock(polityId, stock);
  }

  /**
   * Avanza il magazzino di ogni polity del periodo indicato. Le scorte sono
   * persistenti: qui maturano produzione, consumi, ricerca e tecnologie.
   */
  /** Avanza le scorte materiali del turno (implementazione in NationStateService). */
  private advanceResources(days: number, accounts?: Record<string, NationalAccount>, asOfDate: string = this.currentDate): string[] {
    return this.nationState.advanceResources(days, accounts, asOfDate);
  }

  /** Magazzino del paese giocatore, per API e dossier (implementazione in NationStateService). */
  getResources() {
    return this.nationState.getResources();
  }

  /**
   * Dossier Nazionale — la baseline canonica del Turno 0 (sola lettura).
   * È il `CountryInitialProfile` persistito dal bootstrap: non viene mai
   * rigenerato e serve solo come termine di confronto per lo stato attuale.
   * `null` per salvataggi legacy creati prima del bootstrap dei profili.
   */
  getCountryInitialProfile(): CountryInitialProfile | null {
    return countryInitialProfiles.get(this.id, this.playerPolityId);
  }

  /**
   * La nazione **fa debito**: emette titoli, incassa cassa oggi e si assume
   * interessi e scadenza. Il motore fissa il tasso di mercato (durata + rischio)
   * e rifiuta l'operazione oltre il tetto di credito. Ogni emissione ha un
   * riflesso sociale: il rapporto debito/PIL sale e con esso la tensione.
   */
  borrowSovereignDebt(amountMld: number, termYears = 10) {
    this.assertPlayable();
    const polityId = this.playerPolityId;
    const account = this.sessionAccounts()[polityId];
    const stock = this.resourceStock(polityId);
    const result = issueSovereignDebt(stock, account, { amountMld, termYears, date: this.currentDate });
    if (!result.ok) {
      throw new Error(result.error === 'amount_invalid'
        ? 'amount_invalid: importo non positivo'
        : 'credit_exhausted: tetto di credito raggiunto');
    }
    this.saveResourceStock(polityId, result.stock);
    const tranche = result.tranche!;
    const gdp = Math.max(0, Number(account?.nominalGdpUsdBillions) || 0);
    const debtRatioPct = gdp > 0 ? debtOf(result.stock) / gdp * 100 : 0;
    return {
      ok: true,
      tranche,
      stock: result.stock,
      debt: Math.round(debtOf(result.stock) * 100) / 100,
      annualInterest: Math.round(annualDebtServiceMld(result.stock) * 100) / 100,
      debtRatioPct: Math.round(debtRatioPct * 10) / 10,
      creditHeadroom: Math.round(creditHeadroom(result.stock, account) * 100) / 100,
    };
  }

  // ── Pressioni di pace: le sfide interne ed esterne del turno ──────────────

  /** Genera le sfide del turno se assenti (implementazione in NationStateService). */
  private ensurePeacetimePressures(): void {
    this.nationState.ensurePeacetimePressures();
  }

  /** Chiude il turno delle pressioni (implementazione in NationStateService). */
  private refreshPeacetimePressures(): void {
    this.nationState.refreshPeacetimePressures();
  }

  /** Applica la conseguenza di una scelta (o dell'inerzia) alla nazione. */
  private applyPressureEffect(effect: PressureEffect, reason: string): void {
    const modifierEffects: NationalEffect[] = [];
    if (effect.stability) modifierEffects.push({ kind: 'modifier', field: 'stability', delta: effect.stability, reason });
    if (effect.socialTension) modifierEffects.push({ kind: 'modifier', field: 'socialTension', delta: effect.socialTension, reason });
    if (effect.growthModifier !== undefined || effect.revenueMultiplierDelta !== undefined) {
      modifierEffects.push({
        kind: 'economy',
        growthModifierDelta: effect.growthModifier,
        revenueMultiplierDelta: effect.revenueMultiplierDelta,
        reason,
      });
    }
    if (modifierEffects.length > 0) {
      const { modifiers } = applyModifierEffects(this.modifiersFor(this.playerPolityId), modifierEffects);
      this.saveModifiers(this.playerPolityId, modifiers);
    }
    if (effect.moneyDeltaMld) {
      const stock = this.resourceStock(this.playerPolityId);
      const money = Math.round((Number(stock.money || 0) + effect.moneyDeltaMld) * 100) / 100;
      this.saveResourceStock(this.playerPolityId, { ...stock, money: Math.max(0, money) });
    }
    if (effect.relationship) {
      const { target, direction } = effect.relationship;
      if (direction === 'improve') this.diplomacy.matrix().improve(this.playerPolityId, target);
      else this.diplomacy.matrix().degrade(this.playerPolityId, target);
      try {
        relationshipRepository.upsertForGame(this.id, [{
          from: this.playerPolityId,
          to: target,
          newRelationship: this.diplomacy.matrix().get(this.playerPolityId, target),
          reason,
        }]);
      } catch (error) {
        console.warn('[GameSession] Relazione non salvata:', error);
      }
    }
    if (effect.note) this.pendingNationalNotes.push(`⚑ ${effect.note}`);
  }

  /** Le sfide del momento per il dossier (implementazione in NationStateService). */
  getPeacetimePressures(): {
    pressures: PressureRecord[];
    recent: PressureRecord[];
    foodCoverageMonths: number | null;
    /** P1.8 — i seguiti dovuti delle decisioni passate. */
    followUps: ReturnType<NationStateService['getPeacetimePressures']>['followUps'];
  } {
    return this.nationState.getPeacetimePressures(Boolean(this.ending));
  }

  /**
   * Il giocatore risponde a una sfida. La scelta è idempotente: risolvere due
   * volte la stessa pressione non applica l'effetto una seconda volta.
   */
  /**
   * Chiude una sfida con la scelta del Presidente: una sola opzione, oppure una
   * decisione COMPOSTA (P1.6) — «il battaglione per novanta giorni E il canale
   * diplomatico» è una decisione legittima, e i suoi effetti sono la somma di
   * quelli del motore, con gli stessi tetti. La risoluzione resta idempotente: su
   * una sfida già chiusa non produce un secondo effetto.
   */
  resolvePeacetimePressure(pressureId: string, optionIdOrIds: string | readonly string[], signatureKey?: string): {
    pressure: PressureRecord;
    effect: PressureEffect;
    account?: NationalAccount;
    /** GAMEPLAY-LONG: gli eventi di memoria politica registrati dalla decisione. */
    memory: FactionMemoryEvent[];
  } {
    this.assertPlayable();
    const found = gameRepository.listPressures(this.id).find(item => item.id === pressureId);
    if (!found) throw new Error('pressure_not_active: la sfida non è più aperta');
    if (found.status !== 'active') {
      // P1 — Idempotenza: la STESSA firma su una sfida già chiusa non applica
      // una seconda volta gli effetti e non è un errore: è "già fatto".
      if (signatureKey && found.resolvedSignatureKey === signatureKey) {
        const storedIds = String(found.resolvedOption ?? '').split(',').filter(Boolean);
        const stored = storedIds.map(id => found.options.find(option => option.id === id)).filter((option): option is PressureOption => Boolean(option));
        const effect = stored.length > 1 ? composePressureEffects(stored.map(option => option.effect)) : stored[0]?.effect ?? { note: found.resolution ?? '' };
        return { pressure: found, effect, account: this.sessionAccounts()[this.playerPolityId], memory: [] };
      }
      throw new Error('pressure_not_active: la sfida è stata già chiusa');
    }
    const record = found;
    const ids = (Array.isArray(optionIdOrIds) ? optionIdOrIds : [optionIdOrIds])
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    const options = ids
      .map(id => record.options.find(item => item.id === id))
      .filter((option): option is PressureOption => Boolean(option));
    if (options.length === 0) throw new Error('pressure_option_unknown: opzione non valida');
    if (options.length > 1 && !arePressureOptionsCompatible(record, ids)) {
      throw new Error('pressure_options_incompatible: queste misure si escludono a vicenda');
    }
    const effect = options.length === 1 ? options[0].effect : composePressureEffects(options.map(item => item.effect));
    if (effect.moneyDeltaMld && effect.moneyDeltaMld < 0) {
      const stock = this.resourceStock(this.playerPolityId);
      if (Number(stock.money || 0) + effect.moneyDeltaMld < 0) {
        throw new Error('insufficient_funds: cassa insufficiente per questa scelta');
      }
    }
    const label = options.map(item => item.label).join(' + ');
    this.applyPressureEffect(effect, `${record.title}: ${label}`);
    const resolvedOption = options.map(item => item.id).join(',');
    if (!gameRepository.resolvePressure(this.id, pressureId, resolvedOption, effect.note, this.currentDate, signatureKey)) {
      throw new Error('pressure_not_active: la sfida è stata già chiusa');
    }
    // GAMEPLAY-LONG P1: la fazione che premeva ricorda com'è stata trattata.
    const memory = this.nationState.recordPressureMemory(record, resolvedOption, effect, label);
    this.governmentVoices = null;
    return {
      pressure: { ...record, status: 'resolved', resolvedOption, resolution: effect.note, resolvedDate: this.currentDate, resolvedSignatureKey: signatureKey ?? null },
      effect,
      account: this.sessionAccounts()[this.playerPolityId],
      memory,
    };
  }

  // ── Crisi e fine partita ──────────────────────────────────────────────────

  /**
   * Blocca ogni azione quando la nazione è caduta: dopo il collasso non si
   * governa più, si può solo tornare indietro o ricominciare.
   */
  private assertPlayable(): void {
    if (this.ending) throw new GameOverError(this.ending);
  }

  /** Valuta la crisi senza scrivere nulla (implementazione in NationStateService). */
  private peekCrisis(): CrisisState {
    return this.nationState.peekCrisis();
  }

  /** Valuta la crisi e, se scatta il collasso, chiude la partita. */
  private evaluateCrisis(advance = true, periodDays?: number): CrisisState {
    return this.nationState.evaluateCrisis(advance, periodDays);
  }

  /**
   * Stato di crisi del ramo corrente, come viaggia dentro uno snapshot.
   * `null` = il ramo non ha mai valutato la crisi.
   */
  private crisisSnapshot(): CrisisSnapshot | null {
    const record = gameRepository.getCrisisState(this.id);
    if (!record) return null;
    const { gameId: _gameId, branchId: _branchId, ...snapshot } = record;
    return snapshot;
  }

  /**
   * Ripristina lo stato di crisi del checkpoint appena ripristinato.
   *
   * CRISIS-RESIDUAL P0.2: non basta non azzerare la crisi — va riportata
   * **esattamente** al punto del checkpoint (giorni critici, avvertimenti,
   * livello, epilogo, turno e data), sul ramo ora corrente. Gli snapshot
   * precedenti a questa versione non contengono la crisi: per loro non si
   * scrive nulla e resta la rete di sicurezza del rewind.
   */
  private restoreCrisisState(snapshot?: CrisisSnapshot | null): void {
    if (snapshot === undefined) return;
    const record: CrisisStateRecord = snapshot === null
      ? {
          gameId: this.id,
          criticalDays: { revolt: 0, insolvency: 0, invasion: 0 },
          episodes: { revolt: 0, insolvency: 0, invasion: 0 },
          overall: 'calm',
          ending: null,
          updatedTurn: 0,
          updatedDate: null,
        }
      : { ...snapshot, gameId: this.id };
    try {
      // `replaceEnding`: l'assenza di epilogo nello snapshot è un fatto
      // (partita giocabile), non un dato mancante da conservare.
      gameRepository.saveCrisisState(record, { replaceEnding: true });
      this.ending = record.ending ? { ...record.ending, criticalDimensions: [record.ending.dimension] } : null;
      this.status = record.ending ? 'finished' : 'playing';
    } catch (error) {
      console.warn('[GameSession] Stato di crisi non ripristinato:', error);
    }
  }

  /**
   * PLAYBACK-ATOMIC-OVER: il `game_over` di un collasso avvenuto dentro una
   * transazione non può uscire prima del commit — un rollback lo renderebbe
   * falso. Finché la profondità è > 0 il payload resta qui e chi ha aperto la
   * finestra lo pubblica (o lo scarta) alla fine della transazione.
   */
  private gameOverDeferDepth = 0;
  private deferredGameOver: { ending: CrisisEnding; turn: number; date: string } | null = null;

  /**
   * Apre la finestra di rinvio del `game_over`: durante la transazione il
   * collasso aggiorna lo stato deterministico (epilogo, stato, note, DB), ma il
   * client riceve l'evento **solo** a commit riuscito.
   */
  private deferGameOver(): { flush(): void; discard(): void } {
    this.gameOverDeferDepth += 1;
    this.deferredGameOver = null;
    const release = () => { this.gameOverDeferDepth = Math.max(0, this.gameOverDeferDepth - 1); };
    return {
      flush: () => {
        release();
        const payload = this.deferredGameOver;
        this.deferredGameOver = null;
        if (payload && this.gameOverDeferDepth === 0) this.broadcast('game_over', payload);
      },
      discard: () => {
        release();
        this.deferredGameOver = null;
      },
    };
  }

  /** Chiude la partita: stato, epilogo persistito ed evento ai client. */
  private finishGame(ending: CrisisEnding): void {
    if (this.ending) return;
    this.ending = ending;
    this.status = 'finished';
    try {
      gameRepository.setStatus(this.id, 'finished');
    } catch (error) {
      console.warn('[GameSession] Chiusura della partita non salvata:', error);
    }
    this.pendingNationalNotes.push(`⛔ ${ending.title}: ${ending.summary}`);
    // PLAYBACK-ATOMIC-OVER: dentro una transazione il `game_over` aspetta il
    // commit; un rollback lo scarta insieme allo stato RAM ripristinato.
    const payload = { ending, turn: this.currentTurn, date: this.currentDate };
    if (this.gameOverDeferDepth > 0) this.deferredGameOver = payload;
    else this.broadcast('game_over', payload);
  }

  /**
   * Ripristina l'epilogo salvato: una partita finita resta finita anche dopo
   * un riavvio o una ricostruzione della sessione.
   */
  private restoreEnding(): void {
    const saved = gameRepository.getCrisisState(this.id)?.ending;
    if (!saved) {
      this.ending = null;
      return;
    }
    this.ending = { ...saved, criticalDimensions: [saved.dimension] };
    this.status = 'finished';
  }

  /**
   * Stato di crisi per il dossier e l'HUD: rischi, giorni di criticità e
   * l'eventuale epilogo. Sola lettura: non fa avanzare la scala.
   */
  getCrisis(): { state: CrisisState; ending: CrisisEnding | null; finished: boolean; collapseDays: number } {
    const state = this.peekCrisis();
    return {
      state,
      ending: this.ending ?? state.ending,
      finished: Boolean(this.ending),
      collapseDays: state.collapseDays,
    };
  }

  /** True quando la nazione è caduta: la UI mostra l'epilogo. */
  isFinished(): boolean {
    return Boolean(this.ending);
  }

  getEnding(): CrisisEnding | null {
    return this.ending;
  }

  /** Compravendita di risorse naturali: cassa ↔ magazzino, prezzo di mercato. */
  tradeResource(mode: 'sell' | 'buy', kind: string, quantity: number) {
    this.assertPlayable();
    if (mode !== 'sell' && mode !== 'buy') throw new Error('trade_mode_invalid');
    if (!NATURAL_RESOURCE_KINDS.includes(kind as NaturalResourceKind)) throw new Error('unknown_resource');
    const resourceKind = kind as NaturalResourceKind;
    const ledger = this.resourceLedger(this.playerPolityId);
    const stock = this.resourceStock(this.playerPolityId);
    const market = this.ensureMarket();
    const result = executeTrade(ledger, stock, market, resourceKind, quantity, mode);
    if (!result.ok) throw new Error(result.error || 'trade_failed');
    this.saveResourceLedger(this.playerPolityId, result.ledger);
    this.saveResourceStock(this.playerPolityId, result.stock);
    const qty = Math.floor(quantity);
    market.pressure[resourceKind] = Math.max(-0.4, Math.min(0.8,
      (market.pressure[resourceKind] || 0) + tradePressureDelta(resourceKind, qty, mode)));
    return { ok: true, mode, kind: resourceKind, quantity: qty, unitPrice: result.unitPrice, total: result.total, quote: marketQuote(market, resourceKind) };
  }

  /** Riserva naturale della polity (implementazione in NationStateService). */
  private resourceLedger(polityId: string): ResourceLedger {
    return this.nationState.resourceLedger(polityId);
  }

  private saveResourceLedger(polityId: string, ledger: ResourceLedger): void {
    this.nationState.saveResourceLedger(polityId, ledger);
  }

  /** Mercato mondiale (implementazione in NationStateService). */
  private ensureMarket(): WorldMarket {
    return this.nationState.ensureMarket();
  }

  // ── Militare (Fase 1): implementazione in `game/MilitaryService` ──────────
  /**
   * Potenza militare effettiva = potenza della mappa × fattore dell'arsenale
   * (qualità media delle armi e copertura rispetto alle forze). È il valore che
   * pesa sui combattimenti narrati dal modello e sull'attrito delle conquiste.
   */
  effectiveMilitaryPower(polityId = this.playerPolityId): number {
    return this.nationalEffectiveMilitaryPower(polityId);
  }

  /**
   * OP-OBJECTS — la sala di governo. Metodi della sessione sulle regioni del
   * mondo giocatore: le regioni (per gli oggetti concreti) e l'aggiunta di un
   * oggetto `army` quando il giocatore forma un reparto.
   *
   * FREEZE: nessuna regola nuova del motore, nessun secondo stato. Il reparto è
   * un **oggetto del mondo** (`regions.objects`), cioè esattamente il fatto da
   * cui `WorldStateEngine.accounts` deriva `forces`: forze, manpower, fabbisogni,
   * spesa e prontezza si muovono di conseguenza perché la fonte è la stessa.
   * Le regioni sono persistite da `syncRegionsToDB`, come ogni altro oggetto
   * creato dagli eventi (capitali, battaglioni, cantieri).
   */
  private playerRegionsForObjects(): Array<{
    id: string; name: string; owner?: string; population?: number; gdp?: number; militaryPower?: number;
    coastal?: boolean; borders?: string[];
    objects?: Array<{ id?: string; type?: string; name?: string; level?: number }>;
  }> {
    return Array.from(this.regions.values())
      .filter(region => region.owner === this.playerPolityId)
      .map(region => ({
        id: region.id,
        name: region.name,
        // P1-3: il movimento dei reparti ha bisogno della geografia **vera**
        // (confini della mappa e proprietario), non solo del nome della provincia.
        owner: region.owner,
        population: region.population,
        gdp: region.gdp,
        militaryPower: region.militaryPower,
        coastal: (region as { coastal?: boolean }).coastal,
        borders: region.borders || [],
        objects: region.objects,
      }));
  }

  /**
   * Regioni con i **fatti di seed** per il solo bootstrap del player: il paese
   * (`flag`, codice ISO geografico) e la capitale verificata (`is_capital`).
   * Una sola lettura al bootstrap; le letture normali usano
   * `playerRegionsForObjects` e non riscorrono tutta la mappa.
   */
  private playerSeedRegionsForBootstrap(): SeedRegion[] {
    let facts = new Map<string, { country: string; isCapital: boolean }>();
    try {
      facts = new Map(worldRepository.regionFacts(this.worldId).map(fact => [
        String(fact.id),
        { country: String(fact.country || ''), isCapital: Boolean(fact.isCapital) },
      ]));
    } catch {
      facts = new Map();
    }
    return this.playerRegionsForObjects().map(region => {
      const fact = facts.get(String(region.id));
      return {
        ...region,
        country: fact?.country ?? '',
        isCapital: fact?.isCapital === true,
      };
    });
  }

  /**
   * Aggiunge un oggetto `army` al mondo: 1 unità di livello = 1 reparto.
   * Se l'armata esiste già cresce di livello; altrimenti nasce un'armata nuova
   * nella provincia più popolosa della nazione.
   */
  private addArmyObjectForSession(input: { armyId?: string | null; name: string; formations: number }) {
    const formations = Math.max(1, Math.round(Number(input.formations) || 1));
    if (input.armyId) {
      for (const region of this.regions.values()) {
        if (region.owner !== this.playerPolityId) continue;
        const object = (region.objects || []).find(item => String(item.id) === String(input.armyId));
        if (!object) continue;
        object.level = Math.max(1, Math.round(Number(object.level) || 1)) + formations;
        this.syncRegionsToDB();
        return { regionId: region.id, regionName: region.name, name: String(object.name || input.name), armyId: String(object.id) };
      }
    }
    const owned = this.playerRegionsForObjects();
    const target = [...owned].sort((a, b) => (Number(b.population) || 0) - (Number(a.population) || 0))[0];
    if (!target) return null;
    const live = this.regions.get(target.id);
    if (!live) return null;
    live.objects ||= [];
    const armyId = `army-${shortId(8)}`;
    live.objects.push({
      id: armyId,
      type: 'army',
      name: input.name,
      level: formations,
      owner: this.playerPolityId,
      metadata: { createdBy: 'player', createdDate: this.currentDate },
    } as never);
    this.syncRegionsToDB();
    return { regionId: live.id, regionName: live.name, name: input.name, armyId };
  }

  // ── OP-OBJECTS PERSISTENT: stato proprio degli oggetti ───────────────────

  /**
   * Gli oggetti `army` della mappa come seed dello stato persistente: 1 livello =
   * 1 reparto. È il fatto da cui il motore deriva `forces`.
   */
  private armySeedsForObjects(): SeedArmyInput[] {
    const seeds: SeedArmyInput[] = [];
    for (const region of this.playerRegionsForObjects()) {
      for (const object of region.objects || []) {
        if (object.type !== 'army' && object.type !== 'battalion') continue;
        const formations = Math.max(1, Math.round(Number(object.level) || 1));
        // P1-2: quanti reparti **reali** ha oggi questa armata. È un fatto
        // scritto sull'oggetto (come uomini ed equipaggiamento), non un secondo
        // stato: serve a non ricrearli dal livello dichiarato dopo un reload.
        const persisted = Number((object as { formations?: unknown }).formations);
        seeds.push({
          id: String(object.id || `army-${region.id}-${seeds.length + 1}`),
          name: String(object.name || 'Armata'),
          regionId: region.id,
          regionName: region.name || null,
          formations,
          objectId: object.id ? String(object.id) : null,
          persistedFormations: Number.isFinite(persisted) ? Math.max(0, Math.round(persisted)) : undefined,
        });
      }
    }
    return seeds;
  }

  /**
   * Scrive i campi operativi dell'armata **sugli oggetti reali della mappa**
   * (personale, equipaggiamento assegnato, fabbisogni, stato) e li persiste:
   * un solo record per armata, nessuna duplicazione dello stato.
   */
  private saveArmiesForSession(armies: readonly ArmyOperationalState[]): void {
    const byId = new Map(armies.filter(army => army.objectId).map(army => [String(army.objectId), army]));
    if (byId.size === 0) return;
    let changed = false;
    for (const region of this.regions.values()) {
      if (region.owner !== this.playerPolityId) continue;
      for (const object of region.objects || []) {
        const state = byId.get(String(object.id));
        if (!state) continue;
        object.personnel = state.personnel;
        object.equipment = { ...state.equipment };
        object.monthlyNeeds = { ...state.monthlyNeeds };
        object.status = state.status;
        object.operational = true;
        // P1-2: il numero **reale** di reparti dell'armata viaggia con l'oggetto
        // della mappa (persistito in `game_regions.objects` e nel checkpoint).
        // Il `level` resta la dichiarazione del mondo: qui si registra il fatto.
        object.formations = Math.max(0, Math.round(Number(state.formations) || 0));
        changed = true;
      }
    }
    if (changed) this.syncRegionsToDB();
  }

  /**
   * Fabbisogno militare **canonico** di una polity: i suoi reparti persistiti
   * (materializzazione lazy compresa) e la base di pace. È l'unica derivazione:
   * tick, semina delle scorte e tetto del magazzino leggono questa.
   */
  private persistentMilitaryNeedsForPolity(polityId: string): { period: MaterialNeeds; structural: MaterialNeeds } | null {
    try {
      const store = this.operationalStoreFor();
      if (store.unitsForPolity(polityId).length === 0) return null;
      return { period: store.militaryNeedsForPolity(polityId), structural: store.baseMilitaryNeedsForPolity(polityId) };
    } catch {
      return null;
    }
  }

  /**
   * Stessa grandezza, sui soli reparti **già persistiti**: lettura pura, senza
   * materializzare lo stato militare. La usano le letture (peek dei conti).
   */
  private persistedMilitaryNeedsForPolity(polityId: string): MaterialNeeds | null {
    try {
      return this.operationalStoreFor().persistedStructuralMilitaryNeeds(polityId);
    } catch {
      return null;
    }
  }

  /**
   * Fabbisogno **del periodo** dei soli reparti persistiti, in sola lettura:
   * stesso gancio, stesso stato, ma con il coefficiente d'ordine che il tick
   * applica davvero. La usano le letture che devono misurare la copertura reale
   * (prompt e segnali), mai una scrittura.
   */
  private persistedPeriodMilitaryNeedsForPolity(polityId: string): MaterialNeeds | null {
    try {
      return this.operationalStoreFor().persistedPeriodMilitaryNeeds(polityId);
    } catch {
      return null;
    }
  }

  /**
   * Store dello stato proprio degli oggetti (impianti, navi, flotte, cantieri,
   * equipaggi). Il **seed lazy** avviene qui, una volta sola, dagli aggregati
   * correnti: non cambia il risultato nazionale (le navi escono dal deposito,
   * le armate nascono con i loro uomini derivati dalla dottrina).
   *
   * FREEZE: nessuna regola nuova del motore; lo store legge gli stessi fatti
   * (conti, scorte, regioni, progetti) e li espone come oggetti con stato.
   */
  private operationalStoreFor(): OperationalStateStore {
    if (!this.operationalStore) {
      this.operationalStore = new OperationalStateStore({
        gameId: this.id,
        playerPolityId: () => this.playerPolityId,
        currentDate: () => this.currentDate,
        epoch: () => this.military.epoch(),
        depotUnits: () => this.military.peekArsenal(this.playerPolityId)
          ?? this.military.arsenalUnits(this.playerPolityId),
        saveDepotUnits: units => this.military.saveArsenal(this.playerPolityId, units),
        factories: () => Number(this.sessionAccounts()[this.playerPolityId]?.factories || 0),
        ports: () => Number(this.sessionAccounts()[this.playerPolityId]?.ports || 0),
        universities: () => Number(this.sessionAccounts()[this.playerPolityId]?.universities || 0),
        regions: () => this.playerRegionsForObjects(),
        // Fatti di seed letti **solo** quando il bootstrap player li chiede.
        bootstrapRegions: () => this.playerSeedRegionsForBootstrap(),
        armyObjects: () => this.armySeedsForObjects(),
        totalFormations: () => Number(this.sessionAccounts()[this.playerPolityId]?.forces || 0),
        manpower: () => {
          const account = this.sessionAccounts()[this.playerPolityId];
          return militaryManpower({
            population: Number(account?.population || 0),
            formations: Number(account?.forces || 0),
            mobilizedFormations: Number(account?.mobilized || 0),
            epoch: this.military.epoch(),
          });
        },
        endowment: () => naturalResourcesFor(this.playerPolityId),
        projects: () => this.getOngoingProcesses(),
        stock: () => this.resourceStock(this.playerPolityId),
        ledger: () => this.resourceLedger(this.playerPolityId),
        account: () => this.sessionAccounts()[this.playerPolityId],
        activity: () => {
          const capacity = this.military.industrialCapacity(this.playerPolityId);
          return capacity.blocked ? 0 : capacity.overflowFactor;
        },
        saveArmies: armies => this.saveArmiesForSession(armies),
        // I mondi strict hanno inventari authored: il bootstrap dal profilo
        // (mezzi, province, prontezza) non si applica.
        isStrictGame: () => this.isStrictGame(),
        // Scope esplicito: il nuovo profilo di terra vale solo per il player
        // non-strict. Strict e percorsi diretti restano sul bootstrap storico.
        playerBootstrapScope: () => (this.isStrictGame() ? 'legacy' : 'player'),
        onWarn: (label, error) => console.warn(`[GameSession] ${label}:`, error),
      });
    }
    return this.operationalStore;
  }

  /** Chiusura dei cantieri finiti: a lavori completati nasce l'impianto. */
  private settleConstructions(): void {
    try {
      this.operationalStoreFor().syncConstructions();
    } catch (error) {
      console.warn('[GameSession] Cantieri persistenti non aggiornati:', error);
    }
  }

  /** Anteprima della creazione di reparti: PRIMA → DOPO, numeri del motore. */
  formationPreview(input: { formations?: number; armyId?: string | null; name?: string } = {}) {
    this.assertPlayable();
    return this.military.formationPreview(input);
  }

  /** Crea i reparti: paga il materiale, lo toglie dal deposito, crea il fatto. */
  raiseFormation(input: { formations?: number; armyId?: string | null; name?: string } = {}) {
    this.assertPlayable();
    return this.military.raiseFormation(input);
  }

  /** MILITARY-UNITS — reparti (unità) persistenti: la granularità sotto l'armata. */
  militaryUnits() {
    return this.military.militaryUnits();
  }

  /**
   * MILITARY-UNITS — azione su un reparto: `dryRun` è l'anteprima PRIMA → DOPO,
   * altrimenti l'azione vera (riserva, deposito, movimento: regole del motore).
   */
  unitAction(input: {
    action: 'reinforce' | 'reequip' | 'transfer' | 'reassign' | 'reconstitute';
    unitId: string;
    men?: number;
    equipmentId?: string;
    quantity?: number;
    regionId?: string;
    armyId?: string;
    dryRun?: boolean;
  }) {
    this.assertPlayable();
    const outcome = this.military.unitAction(input);
    if (!input.dryRun && outcome.applied && !outcome.blocked) {
      const title = ({ reinforce: 'Rinforzo', reequip: 'Riequipaggiamento', transfer: 'Movimento', reassign: 'Cambio di armata', reconstitute: 'Ricostituzione' } as const)[input.action];
      const duration = (outcome.rows as ForceOrderRow[]).find(row => row.label === 'Durata stimata');
      const cash = (outcome.rows as ForceOrderRow[]).find(row => row.label === 'Cassa');
      this.recordForceReceipt({
        source: 'forze', status: 'eseguito', title: `${title} di «${outcome.unitName}»`, summary: outcome.note || title,
        rows: outcome.rows as ForceOrderRow[],
        costMld: cash ? Math.max(0, cash.before - cash.after) : 0,
        timing: duration ? `partenza immediata, arrivo in ${Math.round(duration.after)} giorni` : 'effetto immediato',
      });
    }
    return outcome;
  }

  /**
   * MILITARY-UNITS PR2 — fronti di guerra (livello strategico): nascita dal
   * contatto reale, unità coinvolte, obiettivo, pressione e stato.
   */
  publicFronts() {
    return this.warFrontsFor();
  }

  /**
   * MILITARY-UNITS PR2 — ordine di un reparto sul fronte (`dryRun` = anteprima
   * PRIMA → DOPO: pressione, perdite attese, consumi di guerra).
   */
  unitOrder(input: { unitId: string; order: 'attack' | 'defend' | 'reserve' | 'withdraw'; dryRun?: boolean }) {
    this.assertPlayable();
    return this.warFronts.unitOrder(input);
  }

  /** Vero se la coppia e' gia' un fronte con reparti (conquista al FrontEngine). */
  private frontBetween(a: string, b: string): boolean {
    try {
      return this.warFronts.frontBetween(a, b);
    } catch (error) {
      console.warn('[GameSession] Fronte non disponibile:', error);
      return false;
    }
  }

  /** Fronti correnti, sincronizzati con il mondo (lettura pronta per l'API). */
  private warFrontsFor() {
    try {
      return this.warFronts.warFronts();
    } catch (error) {
      console.warn('[GameSession] Fronti non disponibili:', error);
      return [];
    }
  }

  /** Stato militare persistente: reparti o fronti già materializzati. */
  private hasPersistentMilitary(): boolean {
    try {
      const store = this.operationalStoreFor();
      return store.fronts().length > 0 || store.units().length > 0;
    } catch {
      return false;
    }
  }

  /**
   * Arsenale, risorse naturali, capacità industriale e catalogo completo con la
   * fattibilità di costruzione/acquisto per ogni voce.
   */
  getArsenal() {
    return this.military.getArsenal();
  }

  /** P1 Forze — organizzazione libera delle divisioni (piano puro + scrittura atomica). */
  organizeForces(input: Parameters<MilitaryService['organizeForces']>[0]) {
    const outcome = this.military.organizeForces(input);
    if (!input.dryRun && outcome.applied && !outcome.blocked) {
      const title = ({ create: 'Nuova divisione', rename: 'Rinomina', split: 'Divisione di un reparto', merge: 'Fusione di reparti', mergeMany: 'Fusione di reparti', dissolve: 'Scioglimento', reallocate: 'Riassegnazione', establishment: 'Organico autorizzato' } as Record<string, string>)[input.op] || 'Organizzazione';
      this.recordForceReceipt({
        source: 'forze', status: 'eseguito', title, summary: outcome.note || title,
        rows: outcome.rows as ForceOrderRow[], costMld: 0, timing: 'effetto immediato',
      });
    }
    return outcome;
  }

  /** Ordini di produzione del giocatore, per API e dossier. */
  getProduction() {
    return this.military.getProduction();
  }

  /** Costruisce o importa equipaggiamento militare (implementazione nel servizio). */
  procureEquipment(mode: 'build' | 'buy', equipmentId: string, quantity = 1) {
    const before = Math.round(Number(this.resourceStock(this.playerPolityId).money ?? 0) * 1000) / 1000;
    const result = this.military.procureEquipment(mode, equipmentId, quantity);
    const after = Math.round(Number(this.resourceStock(this.playerPolityId).money ?? 0) * 1000) / 1000;
    const qty = Number((result as { quantity?: number }).quantity ?? quantity);
    const name = String((result as { name?: string }).name ?? equipmentId);
    let timing = 'effetto immediato';
    if (mode === 'build') {
      const orderId = String((result as { order?: { id?: string } }).order?.id ?? '');
      let expectedDate: string | null = null;
      try {
        expectedDate = (this.military.getProduction().orders.find(order => order.id === orderId) as { expectedDate?: string | null } | undefined)?.expectedDate ?? null;
      } catch { expectedDate = null; }
      timing = expectedDate
        ? `in corso — consegna prevista ${this.italianDate(expectedDate)}`
        : 'in corso — consegna sospesa finché l’impianto è fermo o senza materiali';
    }
    this.recordForceReceipt({
      source: 'forze', status: mode === 'buy' ? 'eseguito' : 'in_corso',
      title: mode === 'buy' ? 'Importazione' : 'Ordine di produzione avviato',
      summary: mode === 'buy'
        ? `${qty.toLocaleString('it-IT')} × ${name} importati in deposito.`
        : `${qty.toLocaleString('it-IT')} × ${name} in produzione (${timing}).`,
      rows: [{ label: 'Tesoreria', before, after, unit: 'mld' }],
      costMld: Math.max(0, Math.round((before - after) * 1000) / 1000),
      timing,
    });
    return result;
  }

  /** Avanza gli ordini di produzione del giocatore (stato nel servizio). */
  private advanceProduction(
    days: number, account?: NationalAccount, factors?: Record<string, number>, notices?: ProductionNotices,
    temporal?: { stepDate?: string },
  ): string[] {
    return this.military.advanceProduction(days, account, factors, notices, temporal);
  }

  /**
   * Termini di manutenzione degli impianti posseduti dalla polity giocante.
   *
   * **Sola lettura e nessuna decisione**: il catalogo dichiara i termini per
   * tipo di impianto (`FacilityType.maintenance`), gli attori della polity
   * dichiarano chi possiede che cosa. Serve alla **capacità industriale**
   * pubblicata da `/arsenal`: la manutenzione è lavoro che occupa linee, e
   * senza questo dato il quadro industriale racconterebbe solo metà storia.
   * Il catalogo è letto una volta per partita (memo), non a ogni richiesta.
   */
  private maintenanceCapacityObligations(): IndustrialMaintenanceInput[] {
    try {
      const cache = this.maintenanceTermsCache ??= this.loadMaintenanceTerms();
      if (!cache || cache.terms.size === 0) return [];
      const owned = new Set(cache.actorsByPolity[this.playerPolityId] || []);
      return cache.facilities
        .filter(facility => owned.has(facility.ownerActorId))
        .flatMap(facility => {
          const term = cache.terms.get(facility.typeId);
          if (!term) return [];
          return [{
            facilityId: facility.id,
            typeName: term.name,
            baseUnits: term.baseUnits,
            periodDays: term.periodDays,
            operational: facility.operational,
          }];
        });
    } catch (error) {
      // Nessun impianto modellato ⇒ nessuna manutenzione da contare: il quadro
      // industriale resta valido (produzione e progetti).
      console.warn('[GameSession] Termini di manutenzione non disponibili:', error);
      return [];
    }
  }

  /** Catalogo degli impianti del preset della partita, letto una sola volta. */
  private loadMaintenanceTerms(): {
    terms: Map<string, { name: string; baseUnits: string; periodDays: number }>;
    facilities: Array<{ id: string; typeId: string; ownerActorId: string; operational: boolean }>;
    actorsByPolity: Record<string, string[]>;
  } | null {
    const worldRow = worldRepository.findById(this.worldId) as { template_id?: unknown } | undefined;
    const templateId = worldRow?.template_id;
    if (typeof templateId !== 'string' || !templateId) return null;
    const loaded = loadSimulationCatalog(scenarioDirectoryForWorld(this.worldId));
    if (!loaded.catalog) return null;
    const terms = new Map<string, { name: string; baseUnits: string; periodDays: number }>();
    for (const type of loaded.catalog.facilityTypes || []) {
      if (!type.maintenance) continue;
      terms.set(type.id, {
        name: type.name,
        baseUnits: type.maintenance.baseUnits,
        periodDays: type.maintenance.periodDays,
      });
    }
    const actorsByPolity: Record<string, string[]> = {};
    for (const actor of loaded.catalog.actors || []) {
      (actorsByPolity[actor.polityId] ??= []).push(actor.actorId);
    }
    return { terms, facilities: loaded.catalog.initialState.facilities || [], actorsByPolity };
  }

  /**
   * Percentuale di completamento dei progetti in corso, con rischio di
   * slittamento della scadenza: non sempre le cose vanno come previsto.
   */
  /**
   * MG03 µ3 — I cantieri della filiera strict avanzano, e alla fine consegnano.
   *
   * `advanceProjects` (sotto) legge `ongoing_processes`, che è il modello dei
   * progetti NAZIONALI legacy: in strict esce subito, e i cantieri nati da
   * `commitWork` non avanzerebbero mai. Il difetto era esattamente questo: un
   * cantiere creato, le riserve impegnate, e nessun giorno che passa.
   *
   * Qui si legge `project_runtime_states` — il modello dei progetti della
   * filiera — si avanza di `days` giorni e, quando il collaudo è raggiunto, si
   * consegna l'opera sulla mappa. Il collaudo è ESPLICITO: i giorni non
   * attivano l'asset da soli (invariante MG-I3), e la consegna avviene solo se
   * il progetto ha davvero superato il collaudo.
   */
  private advanceStrictWorks(days: number, asOfDate: string): string[] {
    if (!this.isStrictGame() || days < 0) return [];
    const branchId = this.fenceContext().branchId;
    if (!branchId) return [];
    const worldRow = worldRepository.findById(this.worldId) as { template_id?: unknown } | undefined;
    const templateId = worldRow?.template_id;
    if (typeof templateId !== 'string' || !templateId) return [];
    const loaded = loadSimulationCatalog(scenarioDirectoryForWorld(this.worldId));
    if (!loaded.catalog) return [];

    const lines: string[] = [];
    for (const project of listStrictProjects(this.id, branchId)) {
      const work = loaded.catalog.works?.find(item => item.id === project.workId);
      if (!work) continue;

      const outcomes = advanceProject({
        gameId: this.id,
        branchId,
        projectId: project.projectId,
        elapsedDays: days,
        asOfDate,
        materialHolder: project.context.materialActorId,
        moneyHolder: project.context.payerActorId,
        expectedVersion: project.version,
      });

      const blocked = outcomes.find(outcome => outcome.kind === 'blocked');
      if (blocked?.kind === 'blocked') {
        // Il cantiere resta fermo e lo dice: un blocco che si spiega, non un
        // silenzio. La cronaca del turno porta il numero mancante.
        lines.push(`⛔ Cantiere «${work.name}»: ${blocked.missing.join(', ')}`);
        continue;
      }

      // Collaudo raggiunto: si consegna l'opera. È l'unico punto in cui l'asset
      // diventa operativo, e la data è quella del collaudo.
      const commissioning = outcomes.find(outcome => outcome.kind === 'commissioning');
      if (commissioning?.kind === 'commissioning') {
        const commissioned = commissionProject({
          gameId: this.id, branchId, projectId: project.projectId, phaseId: commissioning.phaseId,
        });
        if (commissioned?.assetId) {
          const delivered = this.deliverWorkOnMap(work, project.projectId, project.context.regionId, asOfDate);
          if (delivered) lines.push(`✅ Opera consegnata: ${work.name}`);
        }
      }
    }
    return lines;
  }

  /**
   * Scrive l'opera consegnata nella regione. La geometria viene dal centro
   * della regione: dove non c'è un centro, l'opera non si colloca e si dice —
   * mai una posizione inventata (§ «mai geografia inventata»).
   */
  private deliverWorkOnMap(
    work: WorkDefinition,
    projectId: string,
    regionId: string,
    completedDate: string,
  ): boolean {
    const region = [...this.regions.values()].find(candidate => candidate.id === regionId);
    if (!region) return false;
    const objects = (region as { objects?: any[] }).objects ||= [];
    if (alreadyDelivered(objects, projectId)) return true;
    const center = this.geometry.regionCenter(region);
    if (!center) return false;
    objects.push(deliveredWorkFor({
      work,
      regionId,
      regionOwner: region.owner,
      center,
      completedDate,
      projectId,
    }));
    return true;
  }

  private advanceProjects(days: number, asOfDate: string): string[] {
    // `days === 0` è ammesso: serve a rinfrescare l'avanzamento alla data
    // corrente (chiusura di un run) senza inventare tempo trascorso.
    if (this.isStrictGame() || days < 0) return [];
    const processes = gameRepository.getOngoingProcesses(this.id);
    if (processes.length === 0) return [];
    const account = this.sessionAccounts()[this.playerPolityId];
    const stability = Number(account?.stability ?? 50);
    const tension = Number(account?.socialTension ?? 0);
    const risk = Math.min(0.5, 0.05 + Math.max(0, 60 - stability) / 300 + Math.max(0, tension - 30) / 500);
    const bulletins: string[] = [];
    for (const process of processes) {
      // Un progetto non torna mai indietro: lo slittamento sposta la scadenza,
      // non cancella i mesi già trascorsi.
      const progress = Math.max(
        Number.isFinite(Number(process.progress)) ? Math.max(0, Number(process.progress)) : 0,
        projectProgress(process.started_date, process.expected_date, asOfDate),
      );
      // Scadenza dichiarata raggiunta: il progetto è chiuso. Non resta
      // «in corso» al 99% quando la data prevista è ormai passata.
      if (process.expected_date && asOfDate >= process.expected_date) {
        gameRepository.completeOngoingProcessById(
          this.id,
          process.id,
          `${process.summary} Opera completata entro la scadenza prevista del ${process.expected_date}.`,
          asOfDate,
        );
        bulletins.push(`✅ Progetto «${process.title}»: completato alla scadenza prevista.`);
        continue;
      }
      const roll = stableRoll(`${this.id}:${process.id}:${this.currentTurn}`);
      let note = '';
      let expected: string | null = null;
      if (roll < risk && process.expected_date) {
        const slip = 15 + Math.round(stableRoll(`${this.id}:${process.id}:${this.currentTurn}:slip`) * 45);
        expected = addDays(process.expected_date, slip);
        note = `slittamento di ${slip} giorni (rischio ${Math.round(risk * 100)}%)`;
        bulletins.push(`⏳ Progetto «${process.title}»: ${note}. Avanzamento ${progress}%.`);
      }
      gameRepository.updateOngoingProcessProgress(this.id, process.id, progress, note, expected);
    }
    return bulletins;
  }

  // Relazioni internazionali: stato posseduto da DiplomacyService.


  /** Modificatori di una polity (implementazione in NationStateService). */
  private modifiersFor(polityId: string): NationalModifiers {
    return this.nationState.modifiersFor(polityId);
  }

  private saveModifiers(polityId: string, modifiers: NationalModifiers): void {
    this.nationState.saveModifiers(polityId, modifiers);
  }

  /**
   * Conti nazionali con l'overlay dei modificatori: ciò che il modello decide
   * sulla nazione entra davvero nei numeri che il motore usa (economia,
   * produzione, credito, dossier).
   */
  private sessionAccounts(
    regions?: Iterable<RegionState>,
    options: { repairStock?: boolean } = {},
  ): Record<string, NationalAccount> {
    const opts = this.worldStateOptions();
    // Le regioni di un mondo storico sono migliaia: `WorldStateEngine.accounts`
    // le aggrega tutte (~35 ms misurati) e questa lettura è richiesta molte
    // volte per la stessa fotografia (Dossier, crisi, risorse, oggetti). La
    // base viene quindi calcolata una volta e riusata finché non cambia niente
    // che la componga: le mutazioni delle regioni (la revisione avanza in
    // `syncRegionsToDB`) e le opzioni davvero variabili (forze persistite,
    // aliquota fiscale). Modificatori e debito restano fuori dalla cache: sono
    // overlay della cassa viva, non dell'aggregato delle regioni.
    let accounts: Record<string, NationalAccount>;
    if (regions) {
      accounts = WorldStateEngine.accounts(regions, opts);
    } else {
      const key = this.accountsBaseKey(opts);
      if (this.accountsBaseMemo?.key === key) {
        accounts = this.accountsBaseMemo.value;
      } else {
        accounts = WorldStateEngine.accounts(this.regions.values(), opts);
        this.accountsBaseMemo = { key, value: accounts };
      }
    }
    const overlaid = applyModifiersToAccounts(accounts, polityId => this.modifiersFor(polityId));
    // Il rapporto debito/PIL mostrato e usato dalle fazioni è quello EFFETTIVO
    // (titoli emessi + scoperto), per il giocatore e per gli NPC: le stesse
    // regole materiali valgono per tutti. Il debito alto pesa su tensione e
    // stabilità di chiunque lo contragga.
    // Il magazzino letto qui serve anche alla proiezione del bilancio: una sola
    // lettura per polity, non due (e nessuna scrittura con `repairStock: false`).
    const stocks = new Map<string, ResourceStock | null>();
    const withDebt = applyDebtBurdenToAccounts(overlaid, polityId => {
      // Si usano i valori di base del motore (non quelli già modificati dal
      // modello): l'effetto sociale del debito non deve muoversi con le
      // fluttuazioni di un turno, ma con la ricchezza reale della nazione.
      const base = accounts[polityId] ?? overlaid[polityId];
      const gdp = Math.max(0, Number(base?.nominalGdpUsdBillions) || 0);
      if (gdp <= 0) return null;
      // Il magazzino del giocatore è sempre noto (anche da DB). Quello degli NPC
      // si legge solo se già in cache: un tick lo popola per tutte le nazioni,
      // e così una lettura dei conti non diventa N query al database.
      // `repairStock: false` è la lettura che non deve bonificare né scrivere.
      const stock = polityId === this.playerPolityId
        ? this.peekResourceStock(polityId, { repair: options.repairStock !== false })
        : this.nationState.peekStockCached(polityId);
      stocks.set(polityId, stock);
      if (!stock) return null;
      const revenue = Math.abs(Number(base?.monthlyRevenue) || 0) * 12;
      return {
        debtRatioPct: debtOf(stock) / gdp * 100,
        serviceRatioPct: revenue > 0 ? annualDebtServiceMld(stock) / revenue * 100 : 0,
      };
    });
    // Task 3b — il conto del giocatore in lettura porta lo **stesso** bilancio
    // del tick: entrate primarie + ricavi naturali, spese primarie + interessi.
    // Il metadata conserva le voci primarie, così le proiezioni successive
    // (cronologia, Dossier) non sommano due volte. Gli NPC restano sul conto
    // del motore: la proiezione è una lettura del paese giocatore, non una
    // seconda contabilità per tutti.
    const playerId = this.playerPolityId;
    const playerAccount = withDebt[playerId];
    if (playerAccount && !this.isStrictGame()) {
      withDebt[playerId] = this.nationState.ordinaryBudgetAccount(playerAccount, playerId, {
        stock: stocks.get(playerId) ?? null,
        repairStock: options.repairStock !== false,
      });
    }
    return withDebt;
  }

  /**
   * Chiave della cache dei conti base: la revisione delle regioni più le sole
   * opzioni che possono cambiare a runtime (forze persistite per polity,
   * aliquota fiscale del giocatore). Profili iniziali, data e fatti moderni
   * sono fissi per sessione e non entrano nella chiave.
   */
  private accountsBaseKey(opts: {
    forceCountsByPolity?: Record<string, number>;
    taxRateByPolity?: Record<string, number>;
  }): string {
    const forces = Object.entries(opts.forceCountsByPolity ?? {})
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([polityId, count]) => `${polityId}:${count}`)
      .join(',');
    const tax = opts.taxRateByPolity ? JSON.stringify(opts.taxRateByPolity) : '';
    return `${this.regionsRevision}|${tax}|${forces}`;
  }

  /**
   * Leve del modello sulla vita della nazione (scorte, arsenale, società,
   * economia). Ogni proposta è validata, quantizzata e limitata dal motore.
   */
  /** Leve nazionali del modello (implementazione in NationStateService). */
  private applyNationalEffects(raw: unknown): { applied: NationalEffect[]; bulletins: string[] } {
    return this.nationState.applyNationalEffects(raw);
  }


  // SSE broadcaster for real-time updates
  private sseBroadcaster: ((type: SSEEventType, data: any) => boolean | void) | null = null;

  constructor(gameId: string, worldId: string, provider: LLMRouter) {
    this.id = gameId;
    this.worldId = worldId;
    this.llm = provider;
    this.coordinator = new SimulationCoordinator();
    this.worldIntel = new WorldIntelService({
      gameId: this.id,
      regions: () => this.regions,
      playerPolityId: () => this.playerPolityId,
      publicPolityName: polityId => this.publicPolityName(polityId),
      results: () => this.results,
      relationship: (from, to) => this.diplomacy.matrix().get(from, to),
      arsenalUnits: polityId => this.military.arsenalUnits(polityId),
      nationalUnits: polityId => this.military.nationalUnits(polityId),
      worldStateOptions: () => this.worldStateOptions(),
      // B2 — il resolver riconosce anche il nome canonico del registro
      // (es. «Repubblica Federale di Jugoslavia» → SRB), senza mai dedurlo dal
      // nome o mutare l'owner.
      polityAliases: polityId => this.polityNaming()?.aliasesFor(polityId) ?? [],
      scenarioPolityName: polityId => this.polityNaming()?.canonicalName(polityId) ?? null,
      // GAMEPLAY-LONG: l'agenda strategica entra nel dossier NPC.
      npcAgenda: polityId => this.npcAgenda.describe(polityId),
    });
    this.npcAgenda = new NpcAgendaService({
      gameId: this.id,
      currentDate: () => this.currentDate,
      currentTurn: () => this.currentTurn,
      isStrictGame: () => this.isStrictGame(),
      // H12 — l'agenda è per **ramo**: dopo un fork la strategia del ramo nuovo
      // non deve leggere quella del ramo di partenza. Prima era `main` fisso.
      branchId: () => this.fenceContext().branchId,
    });
    this.commitments = new CommitmentService({
      gameId: this.id,
      currentDate: () => this.currentDate,
      currentTurn: () => this.currentTurn,
      isStrictGame: () => this.isStrictGame(),
    });
    this.gameController = new GameController(provider);
    this.promptEngine = new PromptEngine(provider);
    this.npcTurns = new NpcTurnService({
      regions: () => this.regions,
      playerPolityId: () => this.playerPolityId,
      currentTurn: () => this.currentTurn,
      results: () => this.results,
      gameController: this.gameController,
      relationship: (from, to) => this.diplomacy.matrix().get(from, to),
      transferRegion: (region, owner, color) => this.transferRegion(region, owner, color, 'occupy'),
      seed: () => this.id,
      degradeRelationship: (from, to) => this.diplomacy.matrix().degrade(from, to),
      // MILITARY-UNITS PR2: quando la coppia e' gia' un fronte con reparti la
      // conquista la decide il `FrontEngine`: il tick legacy non tiene un secondo
      // sistema di conquista in parallelo sulle stesse province.
      frontBetween: (a: string, b: string) => this.frontBetween(a, b),
      // GAMEPLAY-LONG: gli eventi causali del tick live parlano la lingua del mondo.
      publicPolityName: polityId => this.publicPolityName(polityId),
      scenarioPolityName: polityId => this.polityNaming()?.canonicalName(polityId) ?? null,
      nationalMilitaryPower: polityId => this.nationalMilitaryPower(polityId),
    });
    this.timeline = new TimelineService(gameId, value => this.publicText(value));
    this.geometry = new RegionGeometryService<RegionState>(() => this.regions);
    this.military = new MilitaryService({
      gameId,
      currentTurn: () => this.currentTurn,
      currentDate: () => this.currentDate,
      playerPolityId: () => this.playerPolityId,
      isStrictGame: () => this.isStrictGame(),
      accounts: () => this.sessionAccounts(),
      initialAccounts: () => this.initialAccounts(),
      resourceStock: polityId => this.resourceStock(polityId),
      saveResourceStock: (polityId, stock) => this.saveResourceStock(polityId, stock),
      adoptResourceStock: (polityId, stock) => this.nationState.adoptResourceStock(polityId, stock),
      invalidateResourceStock: polityId => this.nationState.invalidateResourceStock(polityId),
      // Dottrina militare (COUNTRY-CLARITY ENGINE): l'epoca viene dalla data
      // d'inizio dello scenario; progetti e manutenzione alimentano il quadro
      // della capacità industriale senza che il servizio tocchi il database.
      worldStartDate: () => this.worldStartDate,
      worldStateOptions: () => this.worldStateOptions(),
      ongoingProcesses: () => this.getOngoingProcesses(),
      maintenanceObligations: () => this.maintenanceCapacityObligations(),
      // OP-OBJECTS: le regioni del giocatore alimentano gli oggetti concreti;
      // l'aggiunta di un'armata è una mutazione del mondo persistita come le
      // altre. Nessun secondo stato delle forze.
      playerRegions: () => this.playerRegionsForObjects(),
      addArmyObject: input => this.addArmyObjectForSession(input),
      // OP-OBJECTS PERSISTENT: oggetti con stato proprio (seed lazy compreso).
      operationalObjects: () => this.operationalStoreFor(),
      // MILITARY-UNITS PR2: i fronti sono oggetti persistenti come i reparti; il
      // quadro operativo li mostra (con i reparti che arrivano dal loro `frontId`)
      // e la conquista passa dall'unico `transferRegion` del mondo.
      warFronts: () => this.warFrontsFor(),
      worldRegions: () => [...this.regions.values()].map(region => ({ id: region.id, name: region.name })),
    });
    this.warFronts = new WarFrontService({
      gameId: this.id,
      playerPolityId: () => this.playerPolityId,
      currentDate: () => this.currentDate,
      // Ancora strict del profilo NPC: la riga deve essere di questa partita e
      // di questa data d'inizio, non di un'altra epoca.
      startDate: () => this.worldStartDate,
      epoch: () => this.military.epoch(),
      operationalObjects: () => this.operationalStoreFor(),
      regions: () => this.regions,
      relationship: (from, to) => this.diplomacy.matrix().get(from, to),
      transferRegion: (region, owner, color) => this.transferRegion(region, owner, color, 'occupy'),
      regionColorOf: polityId => this.buildResolvers().polities.colorOf(polityId),
      resourceStock: polityId => this.resourceStock(polityId),
      saveResourceStock: (polityId, stock) => this.saveResourceStock(polityId, stock),
      polityLabel: polityId => this.publicPolityName(polityId),
      // P4 — sorgenti per la materializzazione **lazy** dei reparti NPC: le
      // stesse authority del gioco (conto nazionale, regioni, deposito
      // persistito). Nessuna seconda contabilità e nessun pezzo inventato.
      formationsForPolity: polityId => Math.max(0, Math.round(Number(this.sessionAccounts()[polityId]?.forces) || 0)),
      accountForPolity: polityId => this.sessionAccounts()[polityId],
      polityRegionsFor: polityId => [...this.regions.values()]
        .filter(region => String(region.owner) === String(polityId) && region.status !== 'destroyed')
        .map(region => ({ id: region.id, name: region.name, militaryPower: region.militaryPower })),
      depotForPolity: polityId => {
        try {
          return arsenalRepository.get(this.id, polityId)?.units ?? {};
        } catch {
          return {};
        }
      },
      // P4.1 — `MilitaryService` resta l'owner della cache: il fronte gli passa
      // il deposito solo dopo il commit atomico reparti + arsenali.
      adoptArsenal: (polityId, units) => this.military.adoptArsenal(polityId, units),
      invalidateArsenalCache: () => this.military.invalidateArsenalCache(),
      currentTurn: () => this.currentTurn,
      note: note => this.pendingNationalNotes.push(note),
    });
    this.orders = new OrderExecutionService({
      gameId: this.id,
      assertPlayable: () => this.assertPlayable(),
      worldId: this.worldId,
      isStrictGame: () => this.isStrictGame(),
      playerPolityId: () => this.playerPolityId,
      playerPolity: () => this.getPlayer()?.polityId,
      // MG02 µ1 — la rotta da testo libero legge lo stesso ledger della rotta
      // `evaluate`: ramo head della partita e modalità economica.
      branchId: () => this.fenceContext().branchId,
      economyMode: () => (this.isStrictGame() ? 'strict' : 'legacy'),
      accounts: () => this.sessionAccounts(),
      resourceStock: polityId => this.resourceStock(polityId),
      saveResourceStock: (polityId, stock) => this.saveResourceStock(polityId, stock),
      buildGameData: () => this.buildGameData(),
      enhanceOrder: (gameData, text) => this.gameController.enhanceAction(gameData, text),
      convertActionsBatch: (gameData, actions) => this.promptEngine.convertActionsBatch(gameData, actions, undefined),
      liveRegions: () => this.regions.values(),
    });
    this.nationState = new NationStateService({
      gameId: this.id,
      currentTurn: () => this.currentTurn,
      currentDate: () => this.currentDate,
      isStrictGame: () => this.isStrictGame(),
      playerPolityId: () => this.playerPolityId,
      worldStateOptions: () => this.worldStateOptions(),
      initialAccounts: () => this.initialAccounts(),
      sessionAccounts: () => this.sessionAccounts(),
      regions: () => this.regions,
      publicPolityName: polityId => this.publicPolityName(polityId),
      relationToPlayer: polityId => this.diplomacy.matrix().get(polityId, this.playerPolityId),
      nationalMilitaryPower: polityId => this.nationalMilitaryPower(polityId),
      nationalEffectiveMilitaryPower: polityId => this.nationalEffectiveMilitaryPower(polityId),
      applyPressureEffect: (effect, reason) => this.applyPressureEffect(effect, reason),
      onCrisisEnding: ending => this.finishGame(ending),
      resolvePolity: name => this.buildResolvers().polities.resolve(name)?.polityId,
      arsenalUnits: polityId => this.military.arsenalUnits(polityId),
      saveArsenal: (polityId, units) => this.military.saveArsenal(polityId, units),
      // OP-OBJECTS FLOW: gli oggetti reali forniscono produzione e consumi al
      // tick materiale. `null` = percorso legacy (nessun doppio conteggio).
      // TIME-STEP: nel substep l'estrazione è già nel silo (`monthlyExtraction:
      // false`), nella lettura del Dossier no.
      materialOverlay: (options?: { monthlyExtraction?: boolean; stepDays?: number }) => this.operationalStoreFor().materialFlow(options),
      // OP-OBJECTS PERSISTENT: le scorte militari iniziali nascono dai reparti
      // reali, non dal fabbisogno legacy del conto. Stessa grandezza del tick e
      // dell'allarme dei rifornimenti (una sola contabilità): il gancio canonico
      // per le scritture, la lettura pura dei reparti persistiti per i peek.
      persistentMilitaryNeedsForPolity: polityId => this.persistentMilitaryNeedsForPolity(polityId),
      persistedMilitaryNeedsForPolity: polityId => this.persistedMilitaryNeedsForPolity(polityId),
      // Solo l'ancora di prontezza iniziale: nessuna seconda derivazione del
      // fabbisogno passa da qui.
      operationalObjects: () => this.operationalStoreFor(),
    });
    this.gameData = new GameDataService({
      gameId: this.id,
      players: () => this.players,
      regions: () => this.regions,
      playerPolityId: () => this.playerPolityId,
      currentDate: () => this.currentDate,
      currentTurn: () => this.currentTurn,
      difficulty: () => this.difficulty,
      consolidatedHistory: () => this.consolidatedHistory,
      keepRawTail: () => this.llm.consolidation.keepRawTail,
      worldName: () => this.worldName,
      worldBasePrompt: () => this.worldBasePrompt,
      worldStartDate: () => this.worldStartDate,
      worldSimulationRules: () => this.worldSimulationRules,
      isStrictGame: () => this.isStrictGame(),
      publicPolityName: polityId => this.publicPolityName(polityId),
      sessionAccounts: () => this.sessionAccounts(),
      arsenalUnits: polityId => this.military.arsenalUnits(polityId),
      peekArsenal: polityId => this.military.peekArsenal(polityId),
      resourceStock: polityId => this.resourceStock(polityId),
      resourceLedger: polityId => this.resourceLedger(polityId),
      // C6 — il prompt legge la stessa grandezza dei segnali, senza
      // materializzare reparti: la fotografia dei soli reparti persistiti.
      persistedMilitaryNeedsForPolity: polityId => this.persistedMilitaryNeedsForPolity(polityId),
      // Round 2 — la **copertura** si misura sul fabbisogno del periodo (quello
      // che il tick sottrae e che i segnali confrontano con le scorte), mentre
      // il tetto dei magazzini resta sulla base strutturale di pace.
      persistedPeriodMilitaryNeedsForPolity: polityId => this.persistedPeriodMilitaryNeedsForPolity(polityId),
      modifiersFor: polityId => this.modifiersFor(polityId),
      productionOrders: () => this.getProduction().orders,
      governmentVoices: () => this.governmentVoices,
      governmentVoiceKey: () => this.governmentVoiceKey(),
      peekCrisis: () => this.peekCrisis(),
      ending: () => this.ending,
      pendingFundingNotes: () => this.pendingFundingNotes,
      buildNpcStrategicDossiers: (focusTexts, accounts) => {
        // Prima di raccontare la strategia delle potenze, il motore la rivede
        // (memoizzata per turno): il modello legge uno stato, non lo decide.
        this.refreshNpcAgenda();
        return this.buildNpcStrategicDossiers(focusTexts, accounts);
      },
      activeCommitments: () => this.commitments.describeForPrompt(),
      activeNpcObjectives: () => {
        this.refreshNpcAgenda();
        return Object.values(this.npcAgenda.agendaFor()).flat();
      },
      // H09 — i filoni attivi del mondo (tutte le parti, non solo il giocatore):
      // il respiro del mondo racconta anche le nazioni non giocate.
      activeStorylinesForWorld: () => this.activeWorldStorylines(),
      relationships: () => this.diplomacy.toJSON(),
      chatTranscripts: () => this.diplomacy.buildChatTranscripts(),
      actions: () => this.actions,
      results: () => this.results,
    });
    this.worldMutation = new WorldMutationService({
      regions: () => this.regions,
      isStrictGame: () => this.isStrictGame(),
      currentDate: () => this.currentDate,
      playerPolityId: () => this.playerPolityId,
      buildResolvers: () => this.buildResolvers(),
      polityAliases: polityId => this.polityNaming()?.aliasesFor(polityId) ?? [],
      worldStateOptions: () => this.worldStateOptions(),
      transferRegion: (region, newOwner, explicitColor, effect) => this.transferRegion(region, newOwner, explicitColor, effect),
      geometry: {
        frontierPosition: (region, target) => this.geometry.frontierPosition(region, target),
        regionCenter: region => this.geometry.regionCenter(region),
        resolveRegionFlexible: (key, resolver) => this.geometry.resolveRegionFlexible(key, resolver),
      },
      applyNationalEffects: raw => this.applyNationalEffects(raw),
      pushNationalNote: note => this.pendingNationalNotes.push(note),
      mentionedNpcPolityIds: texts => this.mentionedNpcPolityIds(texts),
      eventDetail: event => this.eventDetail(event),
      arsenalUnits: polityId => this.military.arsenalUnits(polityId),
      nationalArsenalUnits: polityId => this.military.nationalUnits(polityId),
      applyArsenalAttrition: (polityId, intensity) => this.military.applyArsenalAttrition(polityId, intensity),
      saveArsenal: (polityId, units) => this.military.saveArsenal(polityId, units),
      resourceStock: polityId => this.resourceStock(polityId),
      saveResourceStock: (polityId, stock) => this.saveResourceStock(polityId, stock),
    });
    this.persistence = new GamePersistenceService({
      gameId: this.id,
      captureState: () => this.captureCheckpointData(),
      currentTurn: () => this.currentTurn,
      isStrictGame: () => this.isStrictGame(),
      // P1 Task C2a: la polity primaria è quella del giocatore; il restore
      // invalida la cache della scorta dopo commit e rollback (mai prima:
      // dentro la transazione la lettura sarebbe uno stato intermedio).
      playerPolityId: () => this.playerPolityId,
      invalidateStockCache: () => this.nationState.invalidateResourceStock(this.playerPolityId),
      adoptStockCache: (polityId, stock) => this.nationState.adoptResourceStock(polityId, stock),
      captureApplyState: () => this.captureApplyState(),
      applyState: state => this.applyPersistenceState(state),
      prepareRestore: () => this.prepareRestoreState(),
      syncRegionsToDB: () => this.syncRegionsToDB(),
      // CRISIS-RESIDUAL P0.2: il restore consegna lo stato di crisi del checkpoint.
      afterRestore: restored => this.afterRestoreState(restored),
    });
    this.diplomacy = new DiplomacyService({
      gameId: this.id,
      playerPolityId: () => this.playerPolityId,
      players: () => this.players,
      regions: () => this.regions,
      buildResolvers: () => this.buildResolvers(),
      publicPolityName: polityId => this.publicPolityName(polityId),
      polityColor: (polityId, excludeRegionId) => this.polityColor(polityId, excludeRegionId),
      publicText: value => this.publicText(value),
      crisisRelevantPolityIds: (texts, seed) => this.crisisRelevantPolityIds(texts, seed),
      hasGeographicAdjacency: () => this.hasGeographicAdjacency(),
      assertNoActiveRun: () => {
        if (this.hasActiveRun()) throw new SimulationInProgressError();
      },
      fenceContext: () => this.fenceContext(),
      assertFenceValid: fence => this.assertFenceValid(fence),
      currentTurn: () => this.currentTurn,
      currentDate: () => this.currentDate,
      results: () => this.results,
      worldBasePrompt: () => this.worldBasePrompt,
      worldSimulationRules: () => this.worldSimulationRules,
      difficulty: () => this.difficulty,
      llm: this.llm,
      broadcast: (type, data) => this.broadcast(type, data),
      worldStateOptions: () => this.worldStateOptions(),
      nationalEffectiveMilitaryPower: (polityId, accounts) => this.nationalEffectiveMilitaryPower(polityId, accounts),
      hostileNeighbourCount: polityId => this.hostileNeighbourCount(polityId),
      recentStrategicMemory: (polityId, limit) => this.recentStrategicMemory(polityId, limit),
      strategicAgenda: polityId => {
        this.refreshNpcAgenda();
        return this.npcAgenda.describe(polityId);
      },
      commitmentsForPolity: polityId => this.commitments.describeForPolity(polityId),
      historicalBaselinesCached: (playerPolityId, polityId) => this.persistedPolityHistoricalBaselines([playerPolityId, polityId]),
    });
    // F04 §9.4: ogni partita nasce (o riapre) sul suo ramo principale.
    // Idempotente: le sessioni ricostruite dal DB non duplicano il ramo.
    this.playback = new PlaybackService({
      gameId: this.id,
      state: this.state,
      coordinator: this.coordinator,
      diplomacy: this.diplomacy,
      orders: this.orders,
      recordCommitments: input => this.recordCommitments(input),
      isStrictGame: () => this.isStrictGame(),
      publicText: value => this.publicText(value),
      publicPolityName: polityId => this.publicPolityName(polityId),
      broadcast: (type, data) => this.broadcast(type, data),
      buildResolvers: () => this.buildResolvers(),
      captureCheckpointData: () => this.captureCheckpointData(),
      // PLAYBACK-ATOMIC-OVER: il `game_over` del playback esce solo a commit riuscito.
      deferGameOver: () => this.deferGameOver(),
      captureMovementIntents: actions => this.captureMovementIntents(actions),
      claimForceChronicle: turn => this.claimForceChronicle(turn),
      outcomesByActionId: (...args: any[]) => (this.outcomesByActionId as any)(...args),
      advanceWorldState: (days, asOfDate) => this.advanceWorldState(days, asOfDate),
      // CRISIS-RESIDUAL P0.1: il playback scaglionato avanza la crisi come il salto.
      evaluateCrisis: periodDays => this.evaluateCrisis(true, periodDays),
      applyFrontierPlacements: (...args: any[]) => (this.applyFrontierPlacements as any)(...args),
      applyMapChanges: (...args: any[]) => (this.applyMapChanges as any)(...args),
      applyWorldChanges: changes => this.applyWorldChanges(changes),
      reconcileNpcMaterialMeasures: event => this.reconcileNpcMaterialMeasures(event),
      reactionChatStarts: (...args: any[]) => (this.reactionChatStarts as any)(...args),
      recordAccountSnapshot: (...args: any[]) => (this.recordAccountSnapshot as any)(...args),
      enqueueOutboxRows: (...args: any[]) => (this.enqueueOutboxRows as any)(...args),
      publishPendingOutbox: limit => this.publishPendingOutbox(limit),
      syncRegionsToDB: () => this.syncRegionsToDB(),
      maybeConsolidate: () => this.maybeConsolidate(),
      getAdvisorUnchecked: (...args: any[]) => (this.getAdvisorUnchecked as any)(...args),
      refreshProjectProgress: asOfDate => this.refreshProjectProgress(asOfDate),
      settleOrderCosts: (...args: any[]) => (this.settleOrderCosts as any)(...args),
      // P1 Task C2b — l'atto tipizzato del Tesoro si chiude nella stessa
      // transazione del run: il lotto è filtrato dalla firma (zero giorni ⇒
      // rimandato) e la cache RAM viene scartata se la transazione fallisce.
      treasuryActBatch: (actionIds, endDate) => this.treasuryActBatch(actionIds, endDate),
      closeTreasuryActs: (actionIds, endDate, turn) => this.closeTreasuryActsForBatch(actionIds, endDate, turn),
      invalidatePlayerStockCache: () => this.invalidatePlayerStockCache(),
      reconcileAcceptedMoves: (...args: any[]) => (this.reconcileAcceptedMoves as any)(...args),
      movementNotices: (...args: any[]) => (this.movementNotices as any)(...args),
    });
    this.turnPipeline = new TurnPipelineService({
      gameId: this.id,
      worldId: this.worldId,
      state: this.state,
      coordinator: this.coordinator,
      diplomacy: this.diplomacy,
      orders: this.orders,
      playback: this.playback,
      gameController: this.gameController,
      isStrictGame: () => this.isStrictGame(),
      publicText: value => this.publicText(value),
      publicPolityName: polityId => this.publicPolityName(polityId),
      broadcast: (type, data) => this.broadcast(type, data),
      buildGameData: (...args: any[]) => (this.buildGameData as any)(...args),
      preparePolityHistoricalBaselines: (ids, signal) => this.preparePolityHistoricalBaselines(ids, signal),
      // H06 — la situazione (e la direzione) degli NPC del teatro.
      preparePolityNationSituations: (ids, signal) => this.preparePolityNationSituations(ids, signal),
      buildResolvers: () => this.buildResolvers(),
      canonicalizeEventReactions: (...args: any[]) => (this.canonicalizeEventReactions as any)(...args),
      captureCheckpointData: () => this.captureCheckpointData(),
      captureMovementIntents: actions => this.captureMovementIntents(actions),
      applySignedForceOrders: actions => this.applySignedForceOrders(actions),
      claimForceChronicle: turn => this.claimForceChronicle(turn),
      outcomesByActionId: (...args: any[]) => (this.outcomesByActionId as any)(...args),
      advanceWorldState: (...args: any[]) => (this.advanceWorldState as any)(...args),
      applyFrontierPlacements: (...args: any[]) => (this.applyFrontierPlacements as any)(...args),
      applyMapChanges: (...args: any[]) => (this.applyMapChanges as any)(...args),
      applyWorldChanges: changes => this.applyWorldChanges(changes),
      mentionedNpcPolityIds: texts => this.mentionedNpcPolityIds(texts),
      reactionChatStarts: (...args: any[]) => (this.reactionChatStarts as any)(...args),
      recordAccountSnapshot: (...args: any[]) => (this.recordAccountSnapshot as any)(...args),
      enqueueOutboxRows: (...args: any[]) => (this.enqueueOutboxRows as any)(...args),
      publishPendingOutbox: limit => this.publishPendingOutbox(limit),
      syncRegionsToDB: () => this.syncRegionsToDB(),
      saveRewindSnapshot: () => this.saveRewindSnapshot(),
      maybeConsolidate: () => this.maybeConsolidate(),
      getAdvisorUnchecked: (...args: any[]) => (this.getAdvisorUnchecked as any)(...args),
      refreshProjectProgress: asOfDate => this.refreshProjectProgress(asOfDate),
      refreshPeacetimePressures: () => this.refreshPeacetimePressures(),
      recordCommitments: input => this.recordCommitments(input),
      // CRISIS-RESIDUAL P0.1: la crisi riceve i giorni realmente simulati del periodo.
      evaluateCrisis: (advance, periodDays) => this.evaluateCrisis(advance, periodDays),
      settleOrderCosts: (...args: any[]) => (this.settleOrderCosts as any)(...args),
      orderFundingNotes: actions => this.orderFundingNotes(actions),
      // P1 Task C2b — l'atto tipizzato del Tesoro si chiude nella stessa
      // transazione del turno: il lotto è filtrato dalla firma (zero giorni ⇒
      // rimandato) e la cache RAM viene scartata se la transazione fallisce.
      treasuryActBatch: (actionIds, endDate) => this.treasuryActBatch(actionIds, endDate),
      closeTreasuryActs: (actionIds, endDate, turn) => this.closeTreasuryActsForBatch(actionIds, endDate, turn),
      invalidatePlayerStockCache: () => this.invalidatePlayerStockCache(),
      reconcileAcceptedMoves: (...args: any[]) => (this.reconcileAcceptedMoves as any)(...args),
      movementNotices: (...args: any[]) => (this.movementNotices as any)(...args),
      withLock: fn => this.withLock(fn),
    });
    this.bootstrap = new SessionBootstrapService({
      initializeCountryProfiles: (estimate, deadlineAt) => this.initializeCountryProfiles(estimate, deadlineAt),
      gameId: this.id,
      worldId: this.worldId,
      state: this.state,
      diplomacy: this.diplomacy,
      orders: this.orders,
      gameController: this.gameController,
      buildGameData: (...args: any[]) => (this.buildGameData as any)(...args),
      ensurePeacetimePressures: () => this.ensurePeacetimePressures(),
      restoreEnding: () => this.restoreEnding(),
      seedInitialResources: () => this.seedInitialResources(),
      materializeDerivedInfrastructure: () => this.materializeDerivedInfrastructure(),
      recordAccountSnapshot: date => this.recordAccountSnapshot(date, undefined, { captureOpening: true }),
      syncRegionsToDB: () => this.syncRegionsToDB(),
      revivePausedRunFromRow: row => this._revivePausedRunFromRow(row),
    });
    this.liveTick = new LiveTickService({
      gameId: this.id,
      state: this.state,
      coordinator: this.coordinator,
      isStrictGame: () => this.isStrictGame(),
      publicText: value => this.publicText(value),
      publicPolityName: polityId => this.publicPolityName(polityId),
      broadcast: (type, data) => this.broadcast(type, data),
      applyRandomEvents: () => this.applyRandomEvents(),
      applyWorldConflicts: () => this.applyWorldConflicts(),
      worldStateOptions: () => this.worldStateOptions(),
      // CRISIS-RESIDUAL P0.1: il battito del mondo avanza la crisi come i salti.
      evaluateCrisis: periodDays => { this.evaluateCrisis(true, periodDays); },
      syncRegionsToDB: () => this.syncRegionsToDB(),
      withLock: fn => this.withLock(fn),
    });
    this.history = new HistoryService({ gameId: this.id, state: this.state, llm: this.llm });
    this.outbox = new OutboxService({
      gameId: this.id,
      hasClient: () => this.sseBroadcaster !== null,
      broadcast: (type, data) => this.broadcast(type, data),
    });
    gameRepository.ensureMainBranch(gameId);
  }

  /**
   * Set SSE broadcaster for real-time updates
   */
  setSSEBroadcaster(broadcaster: (type: SSEEventType, data: any) => boolean | void): void {
    this.sseBroadcaster = broadcaster;
  }

  /**
   * Broadcast event to SSE clients
   */
  private broadcast(type: SSEEventType, data: any): boolean {
    if (!this.sseBroadcaster) return false;
    try {
      return this.sseBroadcaster(type, data) !== false;
    } catch (error) {
      // SSE è post-commit/best-effort: non può attivare un falso rollback RAM.
      console.error('[GameSession] SSE broadcast failed:', type, error);
      return false;
    }
  }

  /** Nome nazionale destinato a cronaca, diplomazia e prompt pubblici. */
  private publicPolityName(polityId: string): string {
    const canonical = this.polityNaming()?.canonicalName(polityId);
    if (canonical) return canonical;
    const owned = Array.from(this.regions.values())
      .filter(region => region.owner === polityId)
      .map(region => region.name);
    return worldPolityDisplayName({
      polityId,
      registeredName: countryRepository.findByCode(polityId)?.name,
      regionNames: owned,
    });
  }

  /**
   * B2 — Identità nominale del mondo, con provenienza esplicita. Risolta una
   * sola volta per sessione: la hot path delle etichette non legge file né DB.
   * Una sessione senza testimonianza d'apertura non applica nessun registro
   * (i salvataggi già esistenti restano con i loro nomi).
   */
  private polityNaming(): WorldPolityNaming | null {
    if (!this.namingResolved) {
      this.namingResolved = true;
      this.polityNamingCache = resolveWorldNaming(worldRepository.openingIdentity(this.worldId));
    }
    return this.polityNamingCache;
  }

  /** Applica il filtro editoriale usando sempre l'identità nazionale corrente. */
  private publicText(value: unknown): string {
    return publicNarrativeText(value, this.publicPolityName(this.playerPolityId));
  }

  /**
   * Build game data object for prompt engine
   */
  /** Read model GameData per il motore di prompt (implementazione in GameDataService). */
  private buildGameData(focusTexts: string[] = [], currentActions: CurrentReactionAction[] = []): any {
    const data = this.gameData.build(focusTexts, currentActions);
    data.historicalSheet = renderHistoricalSheet(
      loadHistoricalSheet(scenarioDirectoryForWorld(this.worldId)), this.playerPolityId, this.historicalStartDate || this.currentDate,
    );
    const own = this.cachedHistoricalBaseline(this.playerPolityId);
    return { ...data, world: { ...data.world, startDate: this.historicalStartDate || data.world.startDate },
      polityHistoricalBaselines: own ? [own] : [] };
  }

  /**
   * WS-GOV-PRESET-REALITY-PIPELINE §1 — Materializza UNA VOLTA la rappresentazione
   * canonica della capacità iniziale per il paese giocatore non-authored: se il
   * preset non ha popolato infrastrutture, i porti (solo su coste reali) e gli
   * stabilimenti diventano oggetti di mappa deterministici, marcati come derivati.
   * Dove esistono già infrastrutture authored non si tocca nulla.
   */
  materializeDerivedInfrastructure(): void {
    try {
      const polityId = this.playerPolityId;
      const account = this.getNationalAccounts()[polityId];
      const additions = derivedInfrastructureObjects(
        [...this.regions.values()].map(region => ({
          id: region.id, name: region.name, owner: region.owner,
          coastal: (region as { coastal?: boolean }).coastal, population: region.population, objects: region.objects,
        })),
        polityId,
        { ports: Number(account?.ports ?? 0), factories: Number(account?.factories ?? 0) },
      );
      if (additions.size === 0) return;
      for (const [regionId, objects] of additions) {
        const region = this.regions.get(regionId);
        if (!region) continue;
        // Upsert per id: se la capacità del conto cresce, l'oggetto derivato
        // della regione viene **sostituito** (livello totale), non duplicato
        // con lo stesso `derived-<type>-<region>`.
        region.objects = mergeDerivedObjects(region.objects, objects);
      }
      this.syncRegionsToDB();
    } catch (error) {
      console.warn('[GameSession] Infrastrutture derivate non materializzate:', error);
    }
  }

  /** Verified server-side reality; a prior getter call is not a turn baseline. */
  getVerifiedWorldSnapshot(previousSnapshot?: VerifiedWorldSnapshot | null): VerifiedWorldSnapshot {

    const gameData = this.buildGameData();
    const branchId = gameRepository.getHeadBranch(this.id);
    const operationalRows = operationalObjectRepository.list(this.id);
    // Una sola lettura del motore per copertura e saldo alimentare: l'allarme
    // giudica le scorte **e** la produzione, non solo le settimane di magazzino.
    const food = this.nationState.foodSituation();
    const profile = countryInitialProfiles.get(this.id, this.playerPolityId);
    const initialReadinessPct = profile && this.currentDate === profile.startDate
      && this.operationalStoreFor().initialReadinessUnchangedFromRows(operationalRows)
      ? profile.military.readinessPct : null;
    const snapshot = buildVerifiedWorldSnapshot({
      gameData,
      branchId,
      // Read registered rows, not the operational getter that materializes
      // legacy capacity into synthetic facilities/armies on first access.
      operationalRows,
      initialReadinessPct,
      // Round 2 — la copertura dei segnali si misura sullo stesso fabbisogno del
      // periodo che il prompt mostra; `null` senza reparti persistiti, così si
      // resta sui `monthlyNeeds` registrati.
      periodMilitaryNeeds: this.persistedPeriodMilitaryNeedsForPolity(this.playerPolityId),
      commitments: this.commitments.all(),
      foodCoverageMonths: food.coverageMonths,
      foodMonthlyBalance: food.monthlyBalance,
      foodMonthsToEmpty: food.monthsToEmpty,
      decisions: gameRepository.listPressures(this.id).map(record => ({
        id: record.id, title: record.title, status: record.status,
        resolution: record.resolution, resolvedDate: record.resolvedDate, createdTurn: record.createdTurn,
      })),
      // WS-GOV-TURN-AWARENESS — Gli ATTI FIRMATI vivi: proiezione server-side
      // della coda canonica. Il client non è mai la fonte.
      signedActs: this.getPendingActions()
        .filter(action => action.status === 'pending')
        .map(action => ({ id: action.id, text: action.text, status: 'signed_pending_execution' as const, createdAt: action.createdAt })),
      // Re-read canonical persistence on every request: no cached observations,
      // parent-branch baselines, or stale snapshots surviving session restore.
      previousSnapshot: previousSnapshot === undefined ? readPreviousVerifiedWorldSnapshot(gameData, branchId) : previousSnapshot,
      // H07 — i filoni del presets che toccano il giocatore: diventano segnali e
      // anchor, così il Consulente può proporne la storia. Significato del mondo,
      // non un fatto del motore.
      storylines: this.playerStorylines(),
    });
    snapshot.dossier = readGovernmentDossier(snapshot);
    return snapshot;
  }

  /**
   * Task 1 — La memoria del Consiglio, in sola lettura.
   *
   * Il ramo è quello head, il mandato è derivato server-side dal governo in
   * carica, e i record sono letti per sedia dallo store esistente. Il modello
   * puro non tocca il database: questo adapter raccoglie solo fonti canoniche
   * già presenti nella sessione.
   *
   * Round 2 — **Nessuno snapshot caldo.** `getVerifiedWorldSnapshot()` passa da
   * `GameDataService.build()`, che materializza scorte (`resourceStock`),
   * crisi (`peekCrisis`), arsenali e relazioni. Qui si costruisce il sottoinsieme
   * minimo di `VerifiedWorldGameData` che il costruttore puro usa davvero:
   * conto del giocatore, nome, data/turno, risultati già raccolti, coda corrente
   * e sola scorta **già nota** (lettura non riparante). Nessun seed, nessuna
   * bonifica d'epoca, nessuna chiamata al provider.
   */
  getCouncilMemoryView(): CouncilMemoryView {
    const polityId = this.playerPolityId;
    // Un solo conto, con lo stesso overlay dei modificatori del governo; la
    // scorta in sola lettura non ripara righe legacy né ne crea di nuove.
    const accounts = this.sessionAccounts(undefined, { repairStock: false });
    const account = accounts[polityId] ?? null;
    const pending = this.getPendingActions();
    const gameData: VerifiedWorldGameData = {
      id: this.id,
      currentDate: this.currentDate,
      currentTurn: this.currentTurn,
      playerPolityId: polityId,
      playerPolityName: this.publicPolityName(polityId),
      worldState: {
        ...(account ? { accounts: { [polityId]: account } } : {}),
        resources: { stock: this.peekResourceStock(polityId, { repair: false }) ?? undefined },
      },
      // Solo letture già in sessione: i risultati canonici per gli eventi
      // recenti e la coda corrente (sotto) per gli atti firmati.
      actions: this.actions,
      results: this.results,
    };
    const snapshot = buildVerifiedWorldSnapshot({
      gameData,
      branchId: gameRepository.getHeadBranch(this.id),
      signedActs: pending
        .filter(action => action.status === 'pending')
        .map(action => ({
          id: action.id, text: action.text,
          status: 'signed_pending_execution' as const, createdAt: action.createdAt,
        })),
    });
    // Stessa lettura dei conti per il governo: nessuna seconda `sessionAccounts`
    // e nessun percorso riparante. La coesione resta la misura già del motore.
    const government = governmentSnapshot(account, this.nationState.governmentMemory());
    const memoryBySeat = {} as Record<CabinetSeat, ReturnType<typeof ministerMemoryRepository.listMemory>>;
    for (const seat of CABINET_SEATS) {
      memoryBySeat[seat] = ministerMemoryRepository.listMemory({
        gameId: this.id,
        branchId: snapshot.branchId,
        seat,
        mandate: mandateFor(seat, government, snapshot.polityId),
      });
    }
    // Task 2 — Le proposte di prima classe sono lette dallo stesso journal per
    // la stessa sedia/mandato e proiettate con la coda corrente. La scheda del
    // ministro e la rotta `council-proposals` mostrano così lo stesso `id`,
    // stato e `actionId`, senza dedurre «eseguito» dall'assenza dell'ordine.
    const proposalsBySeat = {} as Record<CabinetSeat, CouncilProposalView[]>;
    const treasuryActs = this.councilTreasuryExecutions(snapshot.branchId, snapshot.polityId);
    for (const seat of CABINET_SEATS) {
      proposalsBySeat[seat] = this.councilProposalViews(
        seat, snapshot.branchId, government, snapshot.polityId, pending, treasuryActs,
      );
    }
    return buildCouncilMemoryView({
      snapshot,
      worldRevision: gameRepository.getWorldRevision(this.id),
      // La misura esatta già calcolata dal governo in carica: nessuna seconda
      // formula e nessuna deduzione dalla pressione politica.
      governmentCohesion: government.cohesion,
      memoryBySeat,
      proposalsBySeat,
    });
  }

  /** Un solo preventivo per la misura in esame; mai una stima generica per Forze o titoli. */
  councilOrderQuote(text: string, civilEffect = '', allowPreparation = false): CouncilProposalQuote | null {
    if (!text.trim()) return null;
    const mld = (amount: number) => `${amount.toLocaleString('it-IT', { maximumFractionDigits: 3 })} mld USD`;
    const priced = (cost: string, duration: string | null, effect: string, material: unknown) =>
      ({ cost, duration, effect, fingerprint: semanticStateHash(material) });
    const force = this.previewForceAct(text);
    if (force) {
      if (force.blockers.length || !force.operations.length || force.costMld == null) return null;
      return priced(mld(force.costMld), force.timing, force.summary,
        [force.operations, force.costMld, force.timeDays, force.timing, force.summary]);
    }
    const retirement = parseTreasuryRetirementActionText(text);
    if (retirement != null) {
      const current = this.getCouncilProposalContext('tesoro').measure;
      if (!current || retirement > (current.maxAmountMld ?? current.amountMld)) return null;
      const duration = `Prima chiusura utile dal ${formatItalianDate(current.earliestDate)}`;
      const effect = `Debito lordo ridotto di ${mld(retirement)}; debito netto invariato.`;
      return priced(mld(retirement), duration, effect, [retirement, current.earliestDate, effect]);
    }
    if (text === TESORO_PREPARATION_ACTION_TEXT) {
      return allowPreparation ? priced('Nessuna spesa impegnata', 'Alla prossima elaborazione',
        'Piano da discutere; nessun esborso né riduzione del debito.', [text]) : null;
    }
    if (isMilitaryOrderText(text) || this.isStrictGame()) return null;
    const blockers = canonicalOrderBlockers(text, this.playerPolityId,
      readCanonicalOrderWorld(this.id, this.worldId, this.canonicalOrderRegions(), this.playerPolityId));
    if (blockers.length || !civilEffect) return null;
    const estimate = this.estimateOrderCost(text);
    if (!Number.isFinite(estimate.amountMld) || estimate.amountMld < 0 || !Number.isFinite(estimate.timeDays)) return null;
    const result = priced(`${mld(estimate.amountMld)} (stima del motore)`, `${estimate.timeDays} giorni (stima)`,
      civilEffect, [text, estimate.amountMld, estimate.timeDays, civilEffect, estimate.category]);
    return { ...result, legacyCost: estimate };
  }

  private councilRefreshKey = '';
  private councilAssessments: CouncilSeatAssessment[] = [];

  getCouncilProposalOffice() {
    const context = this.getCouncilProposalContext('tesoro');
    const pending = this.getPendingActions();
    const rows = councilProposalRepository.listByBranch(this.id, context.branchId);
    const open = rows.filter(isOpenCouncilProposal);
    const history = rows.filter(row => !isOpenCouncilProposal(row))
      .sort((a, b) => b.changedDate.localeCompare(a.changedDate)).slice(0, 100);
    const priority = (p: CouncilProposal) => p.review?.priority ?? 0;
    open.sort((a, b) => priority(b) - priority(a) || b.createdDate.localeCompare(a.createdDate)
      || a.scope.seat.localeCompare(b.scope.seat) || a.intentKey.localeCompare(b.intentKey));
    const key = JSON.stringify([context.branchId,
      { turn: context.turn, date: context.date, worldRevision: context.worldRevision }, context.queueVersion]);
    const assessments = CABINET_SEATS.map(seat => {
      const current = this.councilRefreshKey === key ? this.councilAssessments.find(entry => entry.seat === seat) : undefined;
      return current ?? { seat, reason: open.some(p => p.scope.seat === seat)
        ? 'Misure nel registro.' : 'Nessuna nuova proposta in attesa per questa sedia.' };
    });
    return { branchId: context.branchId, date: context.date, turn: context.turn, worldRevision: context.worldRevision,
      queueVersion: context.queueVersion, rule: COUNCIL_POLICY_TEXT, assessments, measure: context.measure,
      pendingCount: open.filter(p => p.review?.disposition !== 'unverified').length,
      proposals: projectCouncilProposals([...open, ...history], pending, this.councilTreasuryExecutions(context.branchId, context.polityId)),
      treasuryActs: context.treasuryActs,
    };
  }

  prepareCouncilProposalRequest(seat: CabinetSeat) {
    const fence = this.fenceContext();
    const queueVersion = this.getQueueVersion();
    const verified = this.getVerifiedWorldSnapshot();
    const allowed: Record<CabinetSeat, string[]> = {
      tesoro: ['treasury', 'monthlyBalance', 'debt', 'debtServicePct', 'debtRatioPct'],
      lavori: ['roads', 'railways', 'ports', 'factories', 'constructionSites', 'treasury'],
      istruzione: ['socialTension', 'population', 'expenditure'],
      sanita: ['stability', 'population', 'foodCoverageMonths', 'foodMonthlyBalance'],
      esteri: [], interno: ['socialTension', 'stability', 'population'],
      guerra: ['forces', 'mobilized', 'factories'],
    };
    const facts: Record<string, string> = {};
    for (const key of allowed[seat]) {
      const entry = verified.facts[key];
      if (entry) facts[key] = `${entry.label}: ${entry.value}`.slice(0, 200);
    }
    if (seat === 'esteri') {
      for (const relation of verified.diplomacy.relations?.slice(0, 24) ?? []) {
        facts[`relation:${relation.polityId}`] = `${relation.polityName ?? relation.polityId}: ${relation.relationship}`.slice(0, 200);
      }
    }
    const prompt = '\n\nRichiesta esplicita di una proposta. Rispondi in breve. Se hai una misura concreta, aggiungi un solo blocco '
      + '```council_proposal con JSON {"title":"max 8 parole","action":"atto concreto","risk":"rischio","expectedEffect":"effetto ipotetico","factKeys":["chiave"]}. '
      + 'Non stimare cifre, non emettere un blocco decision; usa solo questi fatti del motore: ' + JSON.stringify(facts);
    return { fence, queueVersion, facts, prompt };
  }

  recordCouncilProposalSpeech(
    seat: CabinetSeat, request: ReturnType<GameSession['prepareCouncilProposalRequest']>,
    speech: string, signal?: AbortSignal, force?: ForceOrderPreview,
  ): { reply: string; proposalId?: string } {
    signal?.throwIfAborted();
    this.assertFenceValid(request.fence);
    if (this.getQueueVersion() !== request.queueVersion) throw new ContextChangedError(request.fence.branchId, request.fence.revision);
    const visible = stripCouncilProposalSpeech(speech, true);
    const fallback = visible ? visible + '\n\n' : '';
    const forceAction = seat === 'guerra' && force && !force.blockers.length
      ? this.military.forceOperationsText(force.operations) : '';
    const parsed = forceAction && force
      ? { keys: ['forces'], evidence: [force.summary.slice(0, 200)],
        content: normalizeCouncilProposalContent({
          title: force.title.split(/\s+/).slice(0, 8).join(' '), problem: force.summary.slice(0, 200),
          action: forceAction, risk: 'Rivalutare i requisiti prima della firma.', expectedEffect: null, cost: null,
        }) }
      : parseCouncilProposalSpeech(speech, request.facts);
    if (!parsed) return { reply: fallback + 'Non ho registrato una proposta: la misura o la prova non è verificabile.' };
    const context = this.getCouncilProposalContext(seat);
    const action = parsed.content.action;
    const intent = `chat ${seat} ${semanticStateHash(normalizeCouncilIntentKey(action))}`;
    const signed = this.getPendingActions().some(p => p.text === action && (p.status === 'pending' || p.status === 'processing'));
    if (signed) return { reply: fallback + 'Questo atto è già in coda: non ho aggiunto una proposta duplicata.' };
    const existing = councilProposalRepository.listByBranch(this.id, context.branchId)
      .find(p => p.scope.seat === seat && p.scope.mandate === context.mandate && normalizeCouncilIntentKey(p.content.action) === normalizeCouncilIntentKey(action));
    if (existing && !isOpenCouncilProposal(existing)) {
      return { reply: fallback + 'La stessa misura è già stata trattata nel registro.' };
    }
    const quote = this.councilOrderQuote(action, parsed.content.expectedEffect ?? '', seat === 'tesoro');
    const proposal = existing ?? councilProposalRepository.create({
      scope: context.scope, anchor: { turn: context.turn, date: context.date, worldRevision: context.worldRevision },
      intentKey: intent, content: { ...parsed.content, cost: quote?.cost ?? null, expectedEffect: quote?.effect ?? parsed.content.expectedEffect },
      review: { origin: 'requested', subjectKey: intent, priority: 1, evaluatedAt: context.date,
        evidence: parsed.evidence, evidenceKey: parsed.keys.join(' '), reason: 'Misura sollecitata sui fatti registrati.',
        disposition: quote ? 'current' : 'unverified', quote, policyVersion: COUNCIL_POLICY_VERSION },
    }).proposal;
    return { reply: [visible, `«${proposal.content.title}» è nel registro Proposte.`,
      proposal.review?.quote ? `Costo: ${proposal.review.quote.cost ?? 'Non verificato'} · Durata: ${proposal.review.quote.duration ?? 'Non verificata'}.`
        : 'Costo o fattibilità da verificare prima della firma.',
    ].filter(Boolean).join('\n\n'), proposalId: proposal.id };
  }

  /** Stato già committato; letture senza materializzare scorte, nessun provider. */
  refreshCouncilAtStablePoint(): void {
    if (!this.playerPolityId) return;
    try {
      const branchId = gameRepository.getHeadBranch(this.id) ?? gameRepository.ensureMainBranch(this.id);
      const anchor = { turn: this.currentTurn, date: this.currentDate, worldRevision: gameRepository.getWorldRevision(this.id) };
      const key = JSON.stringify([branchId, anchor, this.getQueueVersion()]);
      if (this.councilRefreshKey === key) return;
      const polityId = this.playerPolityId;
      const account = this.sessionAccounts(undefined, { repairStock: false })[polityId] ?? null;
      const stock = this.peekResourceStock(polityId, { repair: false }) ?? null;
      const gov = governmentSnapshot(account, this.nationState.governmentMemory());
      const rows = councilProposalRepository.listByBranch(this.id, branchId)
        .filter(row => row.scope.mandate === mandateFor(row.scope.seat, gov, polityId));
      const data: VerifiedWorldGameData = {
        id: this.id, playerPolityId: polityId, currentTurn: anchor.turn, currentDate: anchor.date,
        playerPolityName: this.publicPolityName(polityId), world: { regions: Object.fromEntries(this.regions) },
        worldState: { accounts: account ? { [polityId]: account } : {}, resources: stock ? { stock } : undefined },
        relationships: this.getRelationships(), actions: this.actions, results: this.results,
      };
      const pending = this.getPendingActions().filter(action => action.status === 'pending' || action.status === 'processing');
      const snapshot = buildVerifiedWorldSnapshot({ gameData: data, branchId,
        operationalRows: operationalObjectRepository.list(this.id), commitments: this.commitments.all(),
        previousSnapshot: readPreviousVerifiedWorldSnapshot(data, branchId),
      });
      const agenda = readGovernmentAgenda({ gameId: this.id, branchId, playerPolityId: polityId, government: gov, account, snapshot });
      const fiscal = agenda.voices.find(voice => voice.id === 'debt_service' || voice.id === 'treasury_condition');
      let treasury: CouncilProposalSignal | undefined;
      if (fiscal && !this.isStrictGame()) {
        const context = this.getCouncilProposalContext('tesoro');
        const measure = context.measure;
        const retirement = measure ? buildTesoroRetirementContent({ ...measure,
          actionText: formatTreasuryRetirementActionText(measure.amountMld) }) : null;
        const proposal = retirement ? { content: retirement, intentKey: TESORO_RETIREMENT_INTENT_KEY }
          : buildTesoroPreparationProposal(context.metrics);
        if (!('ok' in proposal) || proposal.ok) {
          const content = proposal.content;
          treasury = { seat: 'tesoro', subjectKey: 'treasury:debt', state: 'present', priority: fiscal.urgency === 'critica' ? 3 : 2,
            evidenceKey: `${proposal.intentKey} ${fiscal.urgency}`, evidence: [fiscal.because.slice(0, 360)],
            reason: fiscal.because.slice(0, 360),
            proposal: { ...proposal, quote: this.councilOrderQuote(content.action, '', true) } };
        }
      }
      const signals = buildCouncilProposalSignals({ agenda, snapshot, rows, treasury,
        quoteCivil: (text, effect) => this.councilOrderQuote(text, effect),
      });
      const quotes = new Map<string, CouncilProposalQuote | null>();
      for (const p of rows) {
        if (!p.review || p.status === 'signed' || p.status === 'rejected' || p.review.disposition === 'withdrawn') continue;
        const typed = p.scope.seat === 'tesoro' || p.scope.seat === 'guerra';
        if (typed || p.review.origin === 'requested') {
          quotes.set(p.id, this.councilOrderQuote(p.content.action, p.content.expectedEffect ?? '', p.scope.seat === 'tesoro'));
        }
        if (p.scope.seat === 'tesoro' && stock && typeof stock.money === 'number' && stock.money < 0.01
          && parseTreasuryRetirementActionText(p.content.action) != null) {
          const reason = 'La cassa misurata non copre più neppure il rimborso minimo.';
          const i = signals.findIndex(s => s.seat === 'tesoro' && s.subjectKey === p.review!.subjectKey);
          const invalid: CouncilProposalSignal = { seat: 'tesoro', subjectKey: p.review.subjectKey, state: 'blocked',
            priority: 0, evidence: [reason], evidenceKey: 'treasury cash below minimum', reason };
          if (i < 0) signals.push(invalid);
          else signals[i] = invalid;
        }
      }
      const result = refreshCouncilProposals({ date: anchor.date, rows, signals, anchor,
        individualQuotes: quotes, signedTexts: pending.map(p => p.text),
        scope: seat => ({ gameId: this.id, branchId, seat, mandate: mandateFor(seat, gov, polityId) }),
        isCurrent: () => this.currentDate === anchor.date && this.currentTurn === anchor.turn
          && gameRepository.getHeadBranch(this.id) === branchId && gameRepository.getWorldRevision(this.id) === anchor.worldRevision,
      });
      if (result) {
        this.councilAssessments = result;
        this.councilRefreshKey = key;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const build = backendBuildId();
      console.error(`[Consiglio] Rivalutazione non riuscita build=${build} per ${this.id}:`, error);
      this.councilAssessments = CABINET_SEATS.map(seat => ({ seat, reason: 'Rivalutazione non disponibile. Riprova dopo il prossimo avanzamento.' }));
      try { this.broadcast('council_proposals_failed', { message, build }); } catch { /* il log resta la prova */ }
    }
  }

  /**
   * Task 2 — Il contesto caldo di una sedia per il registro delle proposte.
   *
   * È la stessa lettura non riparante della memoria del Consiglio: un solo
   * conto con l'overlay del governo, nessuna scorta creata o corretta, nessun
   * provider. Lo scope (partita, ramo head, sedia, mandato) e l'ancora
   * (turno/data/revisione correnti) sono derivati dal server; il client non li
   * compone. `queueVersion` è esposto perché il ripristino lo incrementa anche
   * quando ramo, turno e revisione restano uguali.
   */
  getCouncilProposalContext(seat: CabinetSeat): CouncilProposalContext {
    const accounts = this.sessionAccounts(undefined, { repairStock: false });
    const account = accounts[this.playerPolityId] ?? null;
    const government = governmentSnapshot(account, this.nationState.governmentMemory());
    const branchId = gameRepository.getHeadBranch(this.id);
    const pending = this.getPendingActions();
    const stock = this.peekResourceStock(this.playerPolityId, { repair: false }) ?? null;
    const mandate = mandateFor(seat, government, this.playerPolityId);
    const scope = { gameId: this.id, branchId, seat, mandate };
    const numberOrNull = (value: unknown): number | null =>
      typeof value === 'number' && Number.isFinite(value) ? value : null;
    // D1 — la misura nasce solo dalla scorta già nota, solo per il Tesoro e
    // solo fuori dallo strict: nessuna semina, nessuna riparazione, nessun
    // provider, nessun preventivo pagato per sedie che non lo usano. Se il
    // motore non riconosce una misura sostenibile (o la data ancora non è
    // calendario), il contesto lo dice con `null`.
    const strict = this.isStrictGame();
    const quote = strict || seat !== 'tesoro' || !stock
      ? null
      : quoteTreasuryDebtRetirement(stock);
    const measure = quote ? buildTreasuryRetirementMeasure(quote, this.currentDate) : null;
    const proposals = councilProposalRepository.activeByScope(scope);
    const included = new Set(proposals.map(p => p.id));
    proposals.push(...councilProposalRepository.listOpenByBranch(this.id, branchId)
      .filter(p => p.scope.seat === seat && p.scope.mandate === mandate && !included.has(p.id)));
    const treasuryActs = this.councilTreasuryExecutions(branchId, this.playerPolityId);
    return {
      gameId: this.id,
      seat,
      branchId,
      turn: this.currentTurn,
      date: this.currentDate,
      worldRevision: gameRepository.getWorldRevision(this.id),
      queueVersion: this.getQueueVersion(),
      mandate,
      scope,
      polityId: this.playerPolityId,
      strict,
      measure,
      treasuryActs: [...treasuryActs.values()],
      metrics: {
        debtRatioPct: numberOrNull(account?.debtRatioPct),
        monthlyBalanceUsdBillions: numberOrNull(account?.monthlyBalance),
        treasuryUsdBillions: numberOrNull(stock?.money),
      },
      proposals: projectCouncilProposals(proposals, pending, treasuryActs),
    };
  }

  /**
   * La proiezione di risposta di una singola proposta: stessa coda e stessa
   * prova strutturata della GET. Lo scope è derivato dal server, mai dal client.
   */
  projectCouncilProposalView(proposal: CouncilProposal): CouncilProposalView {
    const branchId = gameRepository.getHeadBranch(this.id);
    const record = proposal.actionId
      ? readTreasuryAct({
        gameId: this.id,
        branchId,
        polityId: this.playerPolityId,
        actionId: proposal.actionId,
      })
      : null;
    return projectCouncilProposal(
      proposal,
      this.getPendingActions(),
      record ? this.councilExecutionFromTreasuryAct(record) : undefined,
    );
  }

  /** Atti tipizzati dello scope nella forma pubblica (solo prove persistite). */
  private councilTreasuryExecutions(
    branchId: string | null,
    polityId: string,
  ): ReadonlyMap<string, CouncilProposalExecution> {
    const executions = new Map<string, CouncilProposalExecution>();
    for (const record of listTreasuryActs({ gameId: this.id, branchId, polityId })) {
      executions.set(record.actionId, this.councilExecutionFromTreasuryAct(record));
    }
    return executions;
  }

  private councilExecutionFromTreasuryAct(record: TreasuryActRecord): CouncilProposalExecution {
    return {
      state: record.status === 'pending' ? 'queued' : record.status,
      actionId: record.actionId,
      amountMld: record.amountMld,
      signedDate: record.signedDate,
      appliedDate: record.appliedDate,
      receipt: record.receipt,
    };
  }

  /** Proiezione unica del journal per una sedia: stessa query per GET e scheda. */
  private councilProposalViews(
    seat: CabinetSeat,
    branchId: string | null,
    government: ReturnType<typeof governmentSnapshot>,
    polityId: string,
    pending: readonly PendingAction[],
    executions: ReadonlyMap<string, CouncilProposalExecution>,
  ): CouncilProposalView[] {
    return projectCouncilProposals(
      councilProposalRepository.activeByScope({
        gameId: this.id,
        branchId,
        seat,
        mandate: mandateFor(seat, government, polityId),
      }),
      pending,
      executions,
    );
  }

  // =========================================================================
  // Chat diplomatiche (stile Pax Historia): uno-a-uno e di gruppo,
  // «next speaker» deciso dall'LLM, auto-continuazione tra nazioni.
  // =========================================================================

  /** Elenco chat del gioco (implementazione in DiplomacyService). */
  getChats(includeArchived = false): ChatSummary[] {
    return this.diplomacy.getChats(includeArchived);
  }

  /** Archivia una discussione. */
  archiveChat(chatId: string): void {
    this.diplomacy.archiveChat(chatId);
  }

  /** Riapre una discussione archiviata. */
  unarchiveChat(chatId: string): void {
    this.diplomacy.unarchiveChat(chatId);
  }

  /** Messaggi della chat. */
  getChatMessages(chatId: string): ChatMessageRecord[] {
    return this.diplomacy.getChatMessages(chatId);
  }

  /** Segna i messaggi delle politie della chat come letti. */
  markChatRead(chatId: string): void {
    this.diplomacy.markChatRead(chatId);
  }

  /** Trova o crea la chat con le nazioni indicate (implementazione in DiplomacyService). */
  ensureChat(polityNames: string[], options: {
    dedupeKey?: string;
    subject?: string;
    origin?: 'player' | 'simulation';
  } = {}): ChatRecord {
    return this.diplomacy.ensureChat(polityNames, options);
  }

  /** Conserva soltanto reazioni attribuite a politie realmente presenti. */
  private canonicalizeEventReactions(event: SimulationEvent, actionTexts: string[] = []): SimulationEvent {
    const resolver = this.buildResolvers().polities;
    const seen = new Set<string>();
    // Una reazione è valida solo se la politia è pertinente al teatro della
    // crisi (nominata, vicina o con un rapporto). Le potenze lontane senza
    // interesse documentato restano fuori dal dispaccio e dalle chat.
    //
    // `seed` = gli attori che il **contratto** ha già ammesso per questo evento
    // (actorId validati dal ReactionContext). La loro scelta è del motore, non
    // del testo: senza questo seme una controparte ammessa dal contratto ma non
    // nominata nella frase veniva scartata — e la sua chat spariva.
    const contractActors = Array.from(new Set(
      (event.reactions || [])
        .map(reaction => (typeof reaction.actorId === 'string' ? reaction.actorId.trim() : ''))
        .filter(actorId => actorId && actorId !== 'neutral'),
    ));
    const relevantPolities = this.crisisRelevantPolityIds([event.headline, event.description, ...actionTexts], contractActors);
    const knownOwners = new Set(Array.from(this.regions.values()).map(region => region.owner));
    const reactions = (event.reactions || []).flatMap(reaction => {
      // Il contratto ha già validato `actorId` contro il ReactionContext: se
      // c'è, è la fonte autorevole dell'attribuzione e la selezione degli
      // attori è del motore, non del testo dell'evento. Senza `actorId`
      // (dato legacy) resta il percorso storico su `polityName`.
      const actorId = typeof reaction.actorId === 'string' ? reaction.actorId.trim() : '';
      const validatedActor = actorId && knownOwners.has(actorId);
      const resolution = validatedActor ? { polityId: actorId, isNew: false } : resolver.resolve(reaction.polityName);
      if (!resolution || resolution.isNew || resolution.polityId === 'neutral'
          || resolution.polityId === this.playerPolityId || seen.has(resolution.polityId)) return [];
      if (!validatedActor && !relevantPolities.has(resolution.polityId)) return [];
      seen.add(resolution.polityId);
      return [{
        ...reaction,
        // `actorId` è aggiunto/canonicalizzato SOLO quando il contratto l'ha già
        // validato: una reaction legacy senza `actorId` non viene riscritta (§5).
        actorId: validatedActor ? resolution.polityId : reaction.actorId,
        polityName: this.publicPolityName(resolution.polityId),
        priority: reaction.priority ? this.publicText(reaction.priority) : undefined,
        response: this.publicText(reaction.response),
        note: reaction.note ? this.publicText(reaction.note) : undefined,
        counterAction: reaction.counterAction ? this.publicText(reaction.counterAction) : undefined,
      }];
    });
    const canonical = { ...event, description: this.publicText(event.description), reactions };
    return this.reconcileNpcMaterialMeasures({ ...canonical, description: this.eventDetail(canonical) });
  }

  /** Il dispaccio mostra esplicitamente le decisioni delle controparti. */
  private eventDetail(event: SimulationEvent): string {
    const base = (event.description || '').trim();
    if (!event.reactions?.length) return base;
    const stanceLabels: Record<string, string> = {
      supportive: 'favorevole',
      opposed: 'contraria',
      conditional: 'condizionata',
      neutral: 'neutrale',
    };
    const reactions = event.reactions.map(reaction => {
      const priority = reaction.priority ? ` La decisione tutela ${reaction.priority}.` : '';
      const counterAction = reaction.counterAction ? ` La misura annunciata è: ${reaction.counterAction}.` : '';
      return `• ${reaction.polityName} si dichiara ${stanceLabels[reaction.stance] || reaction.stance}: ${reaction.response}${priority}${counterAction}`;
    });
    return `${base}${base ? '\n\n' : ''}Reazioni internazionali:\n${reactions.join('\n')}`;
  }

  /** Ogni reazione strutturata diventa anche un messaggio diplomatico reale. */
  private reactionChatStarts(events: SimulationEvent[], pruneIrrelevant = true): SimulationChatStart[] {
    const resolver = pruneIrrelevant ? this.buildResolvers().polities : null;
    const actionTexts = pruneIrrelevant ? this.actions.slice(-10).map(action => action.text) : [];
    return events.flatMap(event => {
      // Canonical actor IDs were vetted by ReactionContext; their presence in
      // the event is stronger evidence than a mention in a short headline.
      const contractActors = (event.reactions || [])
        .map(reaction => reaction.actorId || '')
        .filter(id => id && id !== 'neutral');
      const relevant = pruneIrrelevant
        ? this.crisisRelevantPolityIds([event.headline, event.description, ...actionTexts], contractActors)
        : null;
      return (event.reactions || []).flatMap(reaction => {
        // An observer's commentary is not a diplomatic invitation. Require a
        // direct counterparty/mediator or an actual message written to us.
        if (reaction.role === 'observer' && !reaction.note?.trim()) return [];
        const resolved = resolver?.resolve(reaction.actorId || reaction.polityName);
        if (relevant && (!resolved || resolved.isNew || !relevant.has(resolved.polityId))) return [];
        const polityId = resolved?.polityId || reaction.actorId || reaction.polityName;
        // A new diplomatic thread requires an explicit note. A previously
        // opened bilateral negotiation may also receive a validated NPC
        // response on later turns, even if a compact LLM omits the note.
        // GameSession stores the canonical game ID in `this.id` (not gameId).
        const liveNegotiation = chatRepository.getActiveChatByParticipantIds(
          this.id, [this.playerPolityId, polityId],
        );
        if (!reaction.note?.trim() && !liveNegotiation) return [];
        return [{
          polityName: polityId,
          participants: [polityId],
          // Keep the subject separate from the nation's complete spoken note.
          topic: event.headline,
          message: (reaction.note && reaction.note.trim())
            || [reaction.response, reaction.counterAction].filter(Boolean).join(' '),
          kind: 'statement' as const,
          eventHeadline: event.headline,
          // La decisione è già nel dispaccio dell'evento, nel blocco
          // «Reazioni internazionali»: la chat si apre perché il giocatore
          // possa rispondere, ma non genera una seconda voce di cronaca che
          // ripeta la stessa posizione nello stesso giorno.
          alreadyNarrated: true,
        }];
      });
    });
  }

  /**
   * Invia un messaggio del giocatore (implementazione in DiplomacyService).
   */
  async sendChatMessage(chatId: string, content: string) {
    return this.diplomacy.sendChatMessage(chatId, content);
  }

  /** «Lascia che parlino»: le nazioni proseguono tra loro (implementazione in DiplomacyService).
   *  `replyToLastPlayer` riprende una nota registrata rimasta senza replica
   *  rispondendo alla delegazione interpellata, senza rispedire la nota. */
  async continueChat(
    chatId: string,
    exchanges: number = 2,
    options: { replyToLastPlayer?: boolean } = {},
  ): Promise<{ replies: ChatMessageRecord[] }> {
    return this.diplomacy.continueChat(chatId, exchanges, options);
  }

  /**
   * Initialize session from existing world data
   */
  /** Nuova partita da un mondo (implementazione in SessionBootstrapService). */
  async initialize(
    playerRegionId: string,
    playerName: string,
    playerColor: string = '#FF0000',
    difficulty?: string,
    estimateInitialProfile = false,
    options: { profileDeadlineAt?: number; syncInitFloorMs?: number } = {},
  ): Promise<string> {
    return this.bootstrap.initialize(playerRegionId, playerName, playerColor, difficulty, estimateInitialProfile, options);
  }

  /** Exactly one final bootstrap write per polity, before any stock/read model.
   * I profili deterministici sono preparati in memoria; il profilo del
   * giocatore (priorità di budget) viene completato per primo, poi si prova la
   * stima aggregata degli NPC e solo alla fine si scrivono le righe definitive.
   * Reconstruction intentionally never calls this (legacy games stay compatible). */
  private initializeCountryProfiles(estimate: boolean, profileDeadlineAt?: number): void | Promise<void> {
    if (this.isStrictGame()) return; // Strict authored ledgers/inventories already own initialization.
    // R1 — L'epoca della mappa si decide sulle regioni GREZZE: la riga sotto
    // riscrive le popolazioni con la serie storica, e un verdetto preso dopo
    // quella riscrittura misurerebbe la reference, non la mappa del mondo.
    const rawRegions = [...this.regions.values()];
    const mapIsModern = mapPopulationsAreModern(rawRegions);
    const openingPolicy = openingPolicyForScenario(this.polityNaming());
    const macro = openingMacroPolicy({ openingPolicy, polityId: 'ITA', startDate: this.worldStartDate });
    const openingPopulations = macro ? { [macro.polityId]: macro.population } : undefined;
    for (const normalized of countryProfileRegions(rawRegions, this.worldStartDate, openingPopulations)) {
      const region = this.regions.get(normalized.id);
      if (region) region.population = normalized.population;
    }
    const regions = [...this.regions.values()];
    const owners = [...new Set(regions.map(r => r.owner))].filter(id => id && id !== 'neutral');
    // Preparazione in memoria: nessuna riga NPC prima della stima del
    // giocatore. `insertOnce` resta immutabile, quindi la scrittura definitiva
    // è un solo passaggio finale, dopo la stima NPC e prima della semina.
    const prepared: Array<{ profile: CountryInitialProfile; input: CountryProfileInput }> = [];
    for (const polityId of owners) {
      if (countryInitialProfiles.get(this.id, polityId) || (estimate && polityId === this.playerPolityId)) continue;
      const input: CountryProfileInput = { polityId, startDate: this.worldStartDate, regions, mapIsModern,
        openingPolicy: macro?.polityId === polityId ? macro.id : undefined };
      const profile = buildCountryInitialProfile(input);
      if (validateCountryInitialProfile(profile, input)) prepared.push({ profile, input });
      else console.warn(`[CountryInitialProfile] Invalid authored inputs for ${polityId}; preserving the legacy engine fallback.`);
    }
    this.initialAccountsCache = undefined;
    this.initialProfileCache = undefined;
    const writeProfiles = (profiles: Iterable<CountryInitialProfile>): void => {
      const written = [...profiles];
      for (const profile of written) countryInitialProfiles.insertOnce(this.id, profile);
      this.initialAccountsCache = undefined;
      this.initialProfileCache = undefined;
      // Task 3 (blocker review) — il deposito iniziale degli NPC **stimati**
      // nasce QUI, dopo le righe definitive e l'invalidazione della cache dei
      // conti, prima di ogni lettura o materializzazione (semina risorse,
      // fronti, Dossier). Prima dipendeva dalla prima lettura di
      // `game_arsenals`: un fronte poteva materializzare reparti senza pezzi e
      // una lettura incidentale poteva cambiare l'esito.
      this.seedEstimatedNpcDepots(written);
    };
    if (!estimate || countryInitialProfiles.get(this.id, this.playerPolityId)) {
      writeProfiles(prepared.map(item => item.profile));
      return;
    }
    const polityId = this.playerPolityId;
    // R2 — Idratazione del mondo e passata deterministica per politia sono
    // sincrone e non interrompibili: se la finestra del client si è chiusa nel
    // frattempo, non si chiede nemmeno la stima (una richiesta LLM non potrebbe
    // più finire dentro la finestra). Errore leggibile, partita `failed`.
    if (bootstrapWindowExhausted(profileDeadlineAt)) throw new BootstrapBusyError(BOOTSTRAP_WINDOW_EXHAUSTED_MESSAGE);
    const profileInput: CountryProfileInput = { polityId, startDate: this.worldStartDate, regions, mapIsModern,
      openingPolicy: macro?.polityId === polityId ? macro.id : undefined };
    // Reuse the existing bounded, deduplicated, persisted history path before
    // completing the player's profile. A failed baseline resolves null safely.
    // Lascia tempo al ripiego, alla semina e al salvataggio anche se la stima
    // usa tutto il proprio budget. Non cambia la scadenza esterna della coda.
    const estimateDeadline = profileDeadlineAt === undefined ? undefined : profileDeadlineAt - BOOTSTRAP_QUEUE_MARGIN_MS;
    const history = bootstrapWindowExhausted(estimateDeadline, Date.now() + HISTORICAL_BASELINE_TIMEOUT_MS)
      ? Promise.resolve(null) : this.getPolityHistoricalBaseline(polityId);
    return history.then(baseline => generateCountryInitialProfile({
      ...profileInput,
      countryName: this.publicPolityName(polityId),
      historicalBaseline: baseline?.historicalBackground,
    }, async (system, prompt, signal, sectionOptions) => {
      // `singleAttempt`: il retry con budget maggiore (e il proprio timer) è di
      // `completeSection`, che conosce il budget complessivo del bootstrap; un
      // secondo retry del provider raddoppierebbe la latenza della sezione.
      // Il budget di default è quello della sezione: mai 1200 token, che un
      // modello reasoning spende solo in `reasoning` (risposta vuota).
      const response = await this.llm.generate('advisor', system, prompt, {
        temperature: 0.2,
        maxTokens: sectionOptions?.maxTokens
          ?? COUNTRY_BOOTSTRAP_SECTION_MAX_TOKENS[sectionOptions?.section ?? 'economy'],
        signal,
        singleAttempt: true,
      });
      return String(response.content ?? '');
    }, { requireEstimate: true, deadlineAt: estimateDeadline })).then(async profile => {
      if (!validateCountryInitialProfile(profile, profileInput)) {
        throw new CountryInitialProfileError('profilo non conforme ai vincoli di validazione');
      }
      // Stime NPC DOPO il profilo del giocatore (che ha la priorità sul budget)
      // e PRIMA di qualsiasi scrittura/semina: la partita legge una sola riga
      // definitiva per paese.
      const finals = await this.npcProfilesForBootstrap(prepared, profileDeadlineAt);
      writeProfiles([profile, ...prepared.map(item => finals.get(item.profile.polityId) ?? item.profile)]);
    }, error => {
      // Un provider assente, lento o con una risposta non valida non rende
      // ingiocabile la mappa. Non intercettare errori di scrittura/semina.
      if (!(error instanceof CountryInitialProfileError)) throw error;
      if (bootstrapWindowExhausted(profileDeadlineAt)) throw new BootstrapBusyError(BOOTSTRAP_WINDOW_EXHAUSTED_MESSAGE);
      const fallback = buildValidatedBootstrapFallback(profileInput);
      if (!fallback) throw new CountryInitialProfileError('anche il profilo deterministico del motore non è valido');
      console.info(`[CountryInitialProfile] ${polityId} avviato con profilo deterministico validato`);
      // Nessuna seconda chiamata al provider per gli NPC nel percorso degradato.
      writeProfiles([fallback, ...prepared.map(item => item.profile)]);
    });
  }

  /**
   * Task 3 (blocker review) — deposito iniziale degli NPC **stimati**.
   *
   * Il primo seed dei reparti NPC (`WarFrontService`, `materializeNpcMilitary`)
   * legge il deposito **persistito** (`game_arsenals`) senza seed: se la riga
   * non esiste, i pezzi non si inventano. Per gli NPC appena stimati la riga
   * deve quindi esistere prima di ogni lettura/materializzazione, non nascere
   * come effetto collaterale della prima lettura di `MilitaryService`.
   *
   * Si semina solo chi è stato **appena accettato** con la sezione militare
   * esplicitamente stimata; lo stesso predicato strict del fronte
   * (`npcEstimatedMilitaryProfile`) evita di seminare i profili deterministici.
   * `arsenalUnits` resta l'unico seed/validatore dei pezzi: legge prima il DB,
   * quindi una riga già persistita — anche vuota o consumata — resta com'è e
   * non viene mai riempita di nuovo.
   */
  private seedEstimatedNpcDepots(profiles: readonly CountryInitialProfile[]): void {
    const player = String(this.playerPolityId || '');
    const startDate = this.worldStartDate;
    const ordered = [...profiles].sort((a, b) => String(a.polityId).localeCompare(String(b.polityId)));
    for (const profile of ordered) {
      if (!profile || String(profile.polityId) === player) continue;
      if (!npcEstimatedMilitaryProfile(profile, profile.polityId, startDate)) continue;
      this.military.arsenalUnits(String(profile.polityId));
    }
  }

  /**
   * Stima aggregata dei candidati NPC, al massimo tre, nel tempo residuo del
   * bootstrap. La selezione usa i filoni del preset e i rapporti del MONDO
   * (`getForWorld`, prima che la partita copi la sua diplomazia), mai lo stato
   * mutato dei turni. Un errore del provider o della cache è un ripiego
   * silenzioso sui profili deterministici: non rende `failed` una partita
   * altrimenti pronta e non allunga il budget del giocatore.
   */
  private async npcProfilesForBootstrap(
    prepared: readonly { profile: CountryInitialProfile; input: CountryProfileInput }[],
    profileDeadlineAt?: number,
  ): Promise<ReadonlyMap<string, CountryInitialProfile>> {
    const finals = new Map(prepared.map(item => [item.profile.polityId, item.profile]));
    if (!prepared.length || profileDeadlineAt === undefined) return finals;
    try {
      const storylineFile = this.presetStorylineFile();
      const stances = this.playerRelationshipStances();
      const selected = selectNpcCandidates({
        playerPolityId: this.playerPolityId,
        // Solo le politie ancora senza profilo sono stimabili: una riga già
        // persistita non si ricalcola né si sovrascrive.
        ownedPolityIds: prepared.map(item => item.profile.polityId),
        storylinePolityIds: this.npcStorylinePartyIds(storylineFile),
        neighbourPolityIds: this.playerNeighbourPolityIds(),
        alliedPolityIds: stances.allied,
        hostilePolityIds: stances.hostile,
      });
      const byPolity = new Map(prepared.map(item => [item.profile.polityId, item]));
      const candidates: NpcEstimateCandidate[] = [];
      for (const polityId of selected) {
        const item = byPolity.get(polityId);
        if (!item) continue;
        const basis: NpcEstimateBasis = {
          polityId: item.profile.polityId,
          countryName: this.publicPolityName(item.profile.polityId),
          startDate: item.profile.startDate,
          context: this.npcEstimateContext(item.profile.polityId, storylineFile),
          baseline: item.profile,
          // Vincoli REALI del firewall, con la popolazione del profilo
          // deterministico: non il totale di mappa né il registro statico.
          constraints: militaryEstimateConstraints(item.input, item.profile.population),
        };
        candidates.push({ base: item.profile, input: item.input, basis });
      }
      if (!candidates.length) return finals;
      const estimates = await estimateNpcProfiles(candidates, {
        repository: npcInitialEstimates,
        complete: async (prompt, signal) => {
          const response = await this.llm.generate('advisor', NPC_ESTIMATE_SYSTEM, prompt, {
            temperature: 0.2,
            maxTokens: COUNTRY_BOOTSTRAP_SECTION_MAX_TOKENS['military-resources'],
            signal,
            singleAttempt: true,
          });
          return String(response.content ?? '');
        },
        deadlineAt: profileDeadlineAt,
      });
      for (const [polityId, profile] of estimates) finals.set(polityId, profile);
      return finals;
    } catch (error) {
      console.warn('[NpcInitialEstimate] Stima NPC non disponibile, si prosegue con i profili deterministici:', error);
      return finals;
    }
  }

  /** Partecipanti ai filoni del preset attivi alla data che toccano il
   * giocatore: il livello più alto della selezione NPC. */
  private npcStorylinePartyIds(file: StorylinesFile | undefined): string[] {
    if (!file) return [];
    const player = String(this.playerPolityId || '').toUpperCase();
    const ids = new Set<string>();
    for (const storyline of activeStorylines(file, this.worldStartDate)) {
      const parties = (storyline.parties ?? []).map(party => String(party));
      if (!parties.some(party => party.toUpperCase() === player)) continue;
      for (const party of parties) if (party.toUpperCase() !== player) ids.add(party);
    }
    return [...ids];
  }

  /** Vicini geografici del giocatore, dalla sola adiacenza della mappa. */
  private playerNeighbourPolityIds(): string[] {
    const player = this.playerPolityId;
    const ids = new Set<string>();
    for (const region of this.regions.values()) {
      if (region.owner !== player) continue;
      for (const borderId of region.borders || []) {
        const other = this.regions.get(borderId)?.owner;
        if (other && other !== player && other !== 'neutral') ids.add(other);
      }
    }
    return [...ids].sort();
  }

  /** Controparti con un rapporto registrato nel MONDO (baseline, non la
   * diplomazia mutata della partita). */
  private playerRelationshipStances(): { allied: string[]; hostile: string[] } {
    const player = String(this.playerPolityId || '').toUpperCase();
    const allied = new Set<string>();
    const hostile = new Set<string>();
    if (!player) return { allied: [], hostile: [] };
    try {
      for (const rel of relationshipRepository.getForWorld(this.worldId)) {
        const from = String(rel.from || '').toUpperCase();
        const to = String(rel.to || '').toUpperCase();
        if (from !== player && to !== player) continue;
        const other = from === player ? rel.to : rel.from;
        if (!other || String(other).toUpperCase() === player) continue;
        if (rel.type === 'ally') allied.add(other);
        else if (rel.type === 'hostile') hostile.add(other);
      }
    } catch (error) {
      console.warn('[NpcInitialEstimate] Rapporti del mondo non leggibili, selezione senza diplomazia:', error);
      return { allied: [], hostile: [] };
    }
    return { allied: [...allied].sort(), hostile: [...hostile].sort() };
  }

  /** Contesto di scenario limitato per una politia: nome/data del mondo,
   * premessa e filoni attivi che la riguardano o riguardano il giocatore. */
  private npcEstimateContext(polityId: string, file?: StorylinesFile): string {
    const parts = [`Scenario ${this.state.worldName || this.worldId}, data iniziale ${this.worldStartDate}.`];
    if (this.state.worldBasePrompt) parts.push(this.state.worldBasePrompt);
    if (file) {
      const player = String(this.playerPolityId || '').toUpperCase();
      const target = String(polityId || '').toUpperCase();
      const lines = activeStorylines(file, this.worldStartDate)
        .filter(storyline => (storyline.parties ?? []).some(party => {
          const id = String(party).toUpperCase();
          return id === target || id === player;
        }))
        .map(storyline => `${storyline.title}: ${storyline.summary}`);
      if (lines.length) parts.push(lines.join(' '));
    }
    return parts.join(' ');
  }

  /** Ricostruzione da stato DB (implementazione in SessionBootstrapService). */
  reconstructFromDB(data: {
    currentTurn: number;
    currentDate: string;
    players: PlayerInfo[];
    regionStates?: [string, RegionState][];
    basePrompt?: string;
    difficulty?: string;
    consolidatedHistory?: string;
    consolidatedUpTo?: number;
  }): void {
    this.bootstrap.reconstructFromDB(data);
  }

  getRegion(regionId: string): RegionState | undefined {
    return this.regions.get(regionId);
  }

  /**
   * Get all regions
   */
  getAllRegions(): RegionState[] {
    return Array.from(this.regions.values());
  }

  /**
   * Get player info
   */
  getPlayer(): PlayerInfo | undefined {
    return this.players[0];
  }

  /**
   * Get current turn
   */
  getCurrentTurn(): number {
    return this.currentTurn;
  }

  /**
   * Get current date
   */
  getCurrentDate(): string {
    return this.currentDate;
  }

  /**
   * Get game status
   */
  getStatus(): string {
    return this.status;
  }

  /**
   * Get game results history
   */
  getResults(): TurnResultRecord[] {
    return this.results;
  }

  /**
   * Timeline del mondo: eventi strutturati della simulazione più passaggi
   * diplomatici significativi (accordi, rifiuti, ultimatum e chat avviate
   * dalle nazioni). I vecchi risultati vengono convertiti senza perdere dati.
   */
  getTimeline(): TimelineEntry[] {
    return this.timeline.getTimeline(this.results);
  }

  /**
   * Pagina la cronaca persistita dal DB (§10.1). `afterTurn` è il cursore
   * (turno da cui continuare); `limit` è la dimensione della pagina. Restituisce
   * `hasMore` e `nextAfter` per il recupero progressivo, così il registro non
   * è limitato irreversibilmente ai turni in memoria o agli ultimi N eventi.
   */
  getTimelinePage(afterTurn: number, limit: number): {
    timeline: TimelineEntry[];
    hasMore: boolean;
    nextAfter: number;
  } {
    return this.timeline.getTimelinePage(afterTurn, limit);
  }

  /**
   * Build name resolvers from the current region state.
   * "ИИ по именам, движок по id": LLM видит только имена, движок резолвит их
   * обратно в regionId/polityId (bug fix: раньше LLM просили вернуть regionId,
   * который он никогда не видел, поэтому mapChanges почти никогда не применялись).
   */
  /** Name resolvers correnti (implementazione in WorldIntelService). */
  private buildResolvers(): { regions: RegionResolver; polities: PolityResolver } {
    return this.worldIntel.buildResolvers();
  }

  /** Politie nominate nei testi (implementazione in WorldIntelService). */
  private mentionedNpcPolityIds(texts: string[]): string[] {
    return this.worldIntel.mentionedNpcPolityIds(texts);
  }

  /** Il mondo offre informazioni di adiacenza (implementazione in WorldIntelService). */
  private hasGeographicAdjacency(): boolean {
    return this.worldIntel.hasGeographicAdjacency();
  }

  /** Politie pertinenti a una crisi (implementazione in WorldIntelService). */
  private crisisRelevantPolityIds(texts: string[], seedPolityIds: string[] = []): Set<string> {
    return this.worldIntel.crisisRelevantPolityIds(texts, seedPolityIds);
  }

  /** Misure materiali delle controparti (implementazione in WorldIntelService). */
  private reconcileNpcMaterialMeasures(event: SimulationEvent): SimulationEvent {
    return this.worldIntel.reconcileNpcMaterialMeasures(event);
  }

  /** Potenza militare di mappa (implementazione in WorldIntelService). */
  private nationalMilitaryPower(polityId: string): number {
    return this.worldIntel.nationalMilitaryPower(polityId);
  }

  /** Potenza militare effettiva (implementazione in WorldIntelService). */
  private nationalEffectiveMilitaryPower(polityId: string, accounts?: Record<string, NationalAccount>): number {
    return this.worldIntel.nationalEffectiveMilitaryPower(polityId, accounts);
  }

  /** Vicini ostili (implementazione in WorldIntelService). */
  private hostileNeighbourCount(polityId: string): number {
    return this.worldIntel.hostileNeighbourCount(polityId);
  }

  /** Memoria strategica verificabile (implementazione in WorldIntelService). */
  private recentStrategicMemory(polityId: string, limit = 3): string[] {
    return this.worldIntel.recentStrategicMemory(polityId, limit);
  }

  /** Dossier NPC per il simulatore (implementazione in WorldIntelService). */
  private buildNpcStrategicDossiers(
    focusTexts: string[],
    accounts: ReturnType<typeof WorldStateEngine.accounts>,
  ): string {
    return this.worldIntel.buildNpcStrategicDossiers(focusTexts, accounts);
  }

  /** Colore canonico di una politia (implementazione in WorldIntelService). */
  private polityColor(polityId: string, excludeRegionId?: string): string | undefined {
    return this.worldIntel.polityColor(polityId, excludeRegionId);
  }

  /**
   * Unico punto di trasferimento territoriale: owner E colore cambiano insieme.
   * Evita province conquistate che conservano il colore della vecchia nazione.
   *
   * Regola non negoziabile: il colore del territorio è quello della nazione che
   * lo controlla. Per una politia già nota vince il suo colore canonico; per una
   * politia nuova si accetta il colore esplicito dichiarato e, in mancanza, se ne
   * deriva uno stabile dall'id. Un `newColor` sbagliato proposto dal modello non
   * può lasciare una provincia occupata del colore del vecchio sovrano.
   */
  private transferRegion(region: RegionState, newOwner: string, explicitColor?: string, effect?: MapChange['territorialEffect']): void {
    const prior = region.occupation;
    // Duplicate reports of control (including worldChanges) cannot ratify an annexation.
    if (newOwner === region.owner && effect !== 'annex') return;
    if (effect === 'liberate' && prior?.sovereignId !== newOwner) return;
    if (effect === 'occupy' && prior?.sovereignId !== newOwner && region.owner !== 'neutral') {
      region.occupation = prior ?? { sovereignId: region.owner, sovereignColor: region.color,
        ...(region.status === 'independent' ? { previousStatus: 'independent' as const } : {}) };
      region.status = 'occupied';
    } else if (prior) {
      region.occupation = null;
      region.status = effect === 'annex' ? 'active' : prior.previousStatus || 'active';
      if (newOwner === region.owner) return;
      if (newOwner === prior.sovereignId) {
        region.owner = newOwner;
        region.color = prior.sovereignColor;
        return;
      }
    }
    const canonical = this.polityColor(newOwner, region.id);
    const explicit = explicitColor ? normalizeHexColor(explicitColor) || undefined : undefined;
    region.owner = newOwner;
    region.color = canonical || explicit || colorForPolity(newOwner);
  }

  /** M06 µ3: la partita è strict se il catalogo server-side lo dichiara. */
  private isStrictGame(): boolean {
    return gameRepository.getEconomyMode(this.id) === 'strict';
  }

  /** Modifiche al mondo (implementazione in WorldMutationService). */
  private applyWorldChanges(changes: WorldChanges): void {
    this.worldMutation.applyWorldChanges(changes);
  }

  /** Materializza le formazioni di frontiera (implementazione in WorldMutationService). */
  private applyFrontierPlacements(
    event: SimulationEvent,
    changed: RegionState[],
    actionTexts: string[] = [],
  ): RegionState[] {
    return this.worldMutation.applyFrontierPlacements(event, changed, actionTexts);
  }

  /** Applica i mapChanges di un evento (implementazione in WorldMutationService). */
  private applyMapChanges(mapChanges: MapChange[] | undefined, movedDate = this.currentDate,
    intents: MovementIntent[] = []): RegionState[] {
    // Persistent movements have a single executor. A model echo must not
    // also move a legacy object or emit a contradictory legacy failure.
    const changes = mapChanges?.filter(change => {
      if (change.type !== 'move_unit' && change.type !== 'move_battalion') return true;
      const feature = change.feature;
      return !intents.some(intent => intent.persistent && (feature?.id
        ? intent.unitId === feature.id
        : !!feature?.name && normalizeName(intent.unitName) === normalizeName(feature.name)));
    });
    return this.worldMutation.applyMapChanges(changes, movedDate);
  }

  private captureMovementIntents(actions: PendingAction[]): MovementIntent[] {
    if (this.isStrictGame()) return [];
    if (!actions.length) return [];
    const regions = [...this.regions.values()];
    const units = this.operationalStoreFor().persistedUnits();
    return actions.flatMap(action => {
      // Only explicitly named persistent units enter the existing order grammar.
      // Do not turn generic legacy or collective instructions into new orders.
      const text = ' ' + normalizeName(action.text) + ' ';
      const named = units.filter(unit => unit.polityId === this.playerPolityId && unit.regionId && unit.status !== 'destroyed'
        && unit.name && text.includes(' ' + normalizeName(unit.name) + ' '));
      if (!named.length) return parseMovementOrder(action.text, regions, this.playerPolityId, action.id);
      const candidates = regions.map(region => {
        const here = named.filter(unit => unit.regionId === region.id);
        if (!here.length) return region;
        const objects = [...region.objects || []];
        for (const unit of here) {
          if (!objects.some(obj => obj.id === unit.id)) {
            objects.push({ id: unit.id, name: unit.name, owner: unit.polityId, type: 'battalion' });
          }
        }
        return { ...region, objects };
      });
      return parseMovementOrder(action.text, candidates, this.playerPolityId, action.id)
        .map(intent => named.some(unit => unit.id === intent.unitId) ? { ...intent, persistent: true } : intent);
    });
  }

  /**
   * Un ordine di movimento accettato dal modello ma senza `move_unit`
   * lascerebbe l'unità ferma: il motore applica allora il movimento dovuto.
   * Agisce solo su esiti `accepted`, con unità e destinazione realmente
   * esistenti, e mai due volte sulla stessa unità.
   */
  private reconcileAcceptedMoves(
    actions: PendingAction[],
    outcomes: ActionOutcome[],
    intents = this.captureMovementIntents(actions),
    explicitChanges: MapChange[] = [],
    movedDate = this.currentDate,
  ): RegionState[] {
    if (this.isStrictGame()) return [];
    this.executeWarOrders(actions, outcomes);
    const accepted = this.acceptedActionIds(actions, outcomes);
    const eligible = intents.filter(intent => accepted.has(intent.actionId));
    const changed = new Map<string, RegionState>();
    for (const intent of eligible) {
      // Competing destinations or any explicit model move/removal take precedence.
      if (eligible.some(other => other.unitId === intent.unitId && other.targetId !== intent.targetId)) continue;
      if (intent.persistent) {
        const unit = this.operationalStoreFor().persistedUnits().find(item => item.id === intent.unitId);
        if (unit && unit.polityId === this.playerPolityId && unit.regionId === intent.originId
          && unit.name === intent.unitName && !unit.movement
          && this.regions.get(intent.targetId)?.owner === this.playerPolityId
          && !explicitChanges.some(change => change.feature?.id === unit.id && change.type === 'remove_unit')) {
          this.unitAction({ action: 'transfer', unitId: unit.id, regionId: intent.targetId });
        }
        continue;
      }
      if (explicitChanges.some(change => ['move_unit', 'move_battalion', 'remove_unit'].includes(change.type)
        && (change.feature?.id ? change.feature.id === intent.unitId
          : change.feature?.name ? normalizeName(change.feature.name) === normalizeName(intent.unitName)
            : change.type === 'move_battalion'))) continue;
      const origin = this.regions.get(intent.originId);
      const target = this.regions.get(intent.targetId);
      const unit = origin?.objects?.find(object => object.id === intent.unitId);
      // A partial advance, removal, ownership change or replacement is never undone.
      if (!origin || !target || !unit || origin.id === target.id
        || (unit.owner || origin.owner) !== this.playerPolityId
        || JSON.stringify(unit) !== intent.fingerprint) {
        continue;
      }
      const touched = this.applyMapChanges([{
        type: 'move_unit', regionId: origin.id, targetRegionName: target.id,
        feature: { type: intent.unitType as any, id: intent.unitId, name: intent.unitName },
      }], movedDate);
      for (const region of touched) changed.set(region.id, region);
    }
    return [...changed.values()];
  }

  /**
   * Guerra offensiva — un atto firmato che dichiara guerra a uno Stato nominato
   * è una decisione sovrana: il motore la applica senza dipendere dal racconto.
   *  - relazione ostile nei due sensi (persistita), una sola volta;
   *  - i reparti veri del giocatore marciano (percorso amico, costo e tempi del
   *    trasferimento esistente) verso la provincia di confine più vicina e
   *    ricevono l'ordine «attacco»: il fronte nasce dal contatto reale e la
   *    battaglia/conquista restano del motore dei fronti;
   *  - ogni impedimento (respinto, Stato non riconosciuto, nessun confine,
   *    nessun reparto) diventa una nota italiana del turno, mai silenzio.
   */
  /**
   * Lettura condivisa da anteprima (verifica di fattibilità) ed esecuzione: lo
   * stesso testo produce gli stessi bersagli e lo stesso piano. Se l'atto nomina
   * reparti esistenti, solo quelli partono; altrimenti tutti i reparti liberi.
   */
  warPlansFor(text: string): Array<{
    name: string;
    targetId: string | null;
    enemyName: string | null;
    alreadyHostile: boolean;
    plan: ReturnType<typeof planOffensive> | null;
  }> {
    if (this.isStrictGame()) return [];
    const player = this.playerPolityId;
    const names = extractWarTargets(text);
    if (!names.length) return [];
    const store = this.operationalStoreFor();
    const all = store.snapshot().units.filter(unit => String(unit.polityId) === player);
    const folded = ' ' + normalizeName(text) + ' ';
    const named = all.filter(unit => unit.name && folded.includes(' ' + normalizeName(unit.name) + ' '));
    const units = (named.length ? named : all).map(unit => ({
      id: String(unit.id), name: unit.name, polityId: String(unit.polityId), regionId: unit.regionId,
      status: unit.status, frontId: unit.frontId, movement: unit.movement,
    }));
    const regions = [...this.regions.values()].map(region => ({ id: region.id, name: region.name, owner: region.owner, borders: region.borders || [] }));
    return names.map(name => {
      const resolved = this.buildResolvers().polities.resolve(name);
      const targetId = resolved && !resolved.isNew && resolved.polityId !== player ? resolved.polityId : null;
      if (!targetId) return { name, targetId: null, enemyName: null, alreadyHostile: false, plan: null };
      return {
        name, targetId, enemyName: this.publicPolityName(targetId),
        alreadyHostile: this.diplomacy.matrix().get(player, targetId) === 'hostile'
          && this.diplomacy.matrix().get(targetId, player) === 'hostile',
        plan: planOffensive({ playerId: player, targetId, regions, units }),
      };
    });
  }

  /** Anteprima leggibile del piano di guerra (sola lettura, nessuna scrittura). */
  previewWarPlan(text: string): Array<{ target: string; recognized: boolean; alreadyHostile: boolean; border: boolean;
    staging: string[]; units: Array<{ name: string; from: string; to: string; alreadyThere: boolean }>; blocker: string | null }> {
    const name = (id: string) => this.regions.get(id)?.name || id;
    return this.warPlansFor(text).map(entry => ({
      target: entry.enemyName || entry.name,
      recognized: Boolean(entry.targetId),
      alreadyHostile: entry.alreadyHostile,
      border: Boolean(entry.plan && !entry.plan.blockers.includes('no_border')),
      staging: (entry.plan?.stagingRegionIds || []).map(name),
      units: (entry.plan?.assignments || []).map(a => ({ name: a.unitName, from: name(a.fromRegionId), to: name(a.stagingRegionId), alreadyThere: a.alreadyThere })),
      blocker: !entry.targetId
        ? `«${entry.name}» non è uno Stato riconosciuto sulla mappa.`
        : entry.plan?.blockers.includes('no_border')
          ? `Nessun confine terrestre con ${entry.enemyName}: la guerra sarà dichiarata, ma non si apre un fronte.`
          : entry.plan?.blockers.length
            ? 'Nessun reparto operativo libero e raggiungibile dal confine.'
            : null,
    }));
  }

  /**
   * Guerra offensiva — un atto firmato che dichiara guerra a uno Stato nominato
   * è una decisione sovrana: il motore la applica senza dipendere dal racconto.
   *  - relazione ostile nei due sensi (persistita), una sola volta;
   *  - i reparti veri del giocatore marciano (percorso amico, costo e tempi del
   *    trasferimento esistente) verso la provincia di confine più vicina e
   *    ricevono l'ordine «attacco»: il fronte nasce dal contatto reale e la
   *    battaglia/conquista restano del motore dei fronti;
   *  - ogni impedimento diventa una nota italiana del turno, mai silenzio.
   */
  private executeWarOrders(actions: PendingAction[], outcomes: ActionOutcome[]): void {
    const player = this.playerPolityId;
    const me = this.publicPolityName(player);
    for (const action of actions) {
      const entries = this.warPlansFor(action.text);
      if (!entries.length) continue;
      // La dichiarazione è un atto sovrano firmato: il racconto può descriverne
      // le difficoltà, ma non può annullarla. Lo dice la nota, non il silenzio.
      const matching = outcomes.filter(outcome => outcome.actionId ? outcome.actionId === action.id : outcome.action === action.text);
      if (matching.some(outcome => outcome.status === 'rejected')) {
        this.pendingNationalNotes.push('⚠️ La cronaca giudica difficile l’atto di guerra, ma la dichiarazione firmata è un atto sovrano: il motore la applica.');
      }
      for (const entry of entries) {
        const target = entry.targetId;
        if (!target || !entry.plan) {
          if (/guerra/i.test(action.text)) this.pendingNationalNotes.push(`🚫 Atto di guerra non eseguito — «${entry.name}» non è uno Stato riconosciuto sulla mappa: indica il nome dello Stato nemico.`);
          continue;
        }
        const enemy = entry.enemyName || target;
        if (!entry.alreadyHostile) {
          this.diplomacy.matrix().set(player, target, 'hostile');
          this.diplomacy.matrix().set(target, player, 'hostile');
          try {
            relationshipRepository.upsertForGame(this.id, [
              { from: player, to: target, newRelationship: 'hostile', reason: 'Dichiarazione di guerra firmata' },
              { from: target, to: player, newRelationship: 'hostile', reason: 'Dichiarazione di guerra firmata' },
            ]);
          } catch (error) {
            console.warn('[GameSession] Stato di guerra non salvato:', error);
          }
          this.pendingNationalNotes.push(`⚔️ ${me} dichiara guerra a ${enemy}: da ora i due Stati sono nemici.`);
        }
        const plan = entry.plan;
        if (plan.blockers.includes('no_border')) {
          this.pendingNationalNotes.push(`🚫 Nessuna offensiva terrestre contro ${enemy}: ${me} non ha un confine terrestre con ${enemy}, quindi non si apre un fronte. La guerra resta dichiarata.`);
          continue;
        }
        if (plan.blockers.length) {
          this.pendingNationalNotes.push(`🚫 Nessun reparto disponibile per l'offensiva contro ${enemy}: servono reparti operativi non impegnati su altri fronti e raggiungibili dal confine.`);
          continue;
        }
        const ordered = new Set<string>();
        for (const assignment of plan.assignments) {
          const staging = this.regions.get(assignment.stagingRegionId)?.name || assignment.stagingRegionId;
          if (assignment.alreadyThere) {
            ordered.add(assignment.unitId);
            this.pendingNationalNotes.push(`⚔️ «${assignment.unitName}» è già sul confine (${staging}): ordine d'attacco contro ${enemy}.`);
            continue;
          }
          try {
            const impact = this.military.unitAction({ action: 'transfer', unitId: assignment.unitId, regionId: assignment.stagingRegionId }) as { blocked?: boolean; blockedReason?: string | null; note?: string };
            if (impact?.blocked) {
              this.pendingNationalNotes.push(`🚫 «${assignment.unitName}» non parte verso ${staging}: ${impact.blockedReason || 'trasferimento non possibile'}.`);
              continue;
            }
            ordered.add(assignment.unitId);
            this.pendingNationalNotes.push(`⚔️ ${impact?.note || `«${assignment.unitName}» marcia verso ${staging}.`} All'arrivo attaccherà ${enemy}.`);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.pendingNationalNotes.push(`🚫 «${assignment.unitName}» non parte verso ${staging}: ${message}.`);
          }
        }
        if (ordered.size) {
          const store = this.operationalStoreFor();
          store.saveUnits(store.snapshot().units.map(unit => (ordered.has(String(unit.id))
            ? { ...unit, order: 'attack' as const, updatedDate: this.currentDate } : unit)));
        }
      }
    }
  }

  /**
   * Ordini con esito pienamente accettato. Un ID è autorevole; il testo legacy
   * è ammesso solo senza ID e solo per un ordine unico in coda. Esiti
   * contrastanti non eseguono nulla.
   */
  private acceptedActionIds(actions: PendingAction[], outcomes: ActionOutcome[]): Set<string> {
    return new Set(actions.filter(action => {
      const matching = outcomes.filter(outcome => outcome.actionId
        ? outcome.actionId === action.id
        : outcome.action === action.text && actions.filter(other => other.text === action.text).length === 1);
      return matching.length > 0 && matching.every(outcome => outcome.status === 'accepted');
    }).map(action => action.id));
  }

  /**
   * ARMY-MOVE: motivazioni esplicite per gli ordini di movimento accettati che
   * non hanno spostato nulla. Riusa la stessa analisi del parser deterministico
   * e la posizione reale delle unità: nessun blocco resta silenzioso.
   */
  private movementNotices(
    actions: PendingAction[],
    outcomes: ActionOutcome[],
    intents: MovementIntent[] = this.captureMovementIntents(actions),
  ): string[] {
    if (this.isStrictGame()) return [];
    const regions = [...this.regions.values()];
    // Un atto di guerra ha le proprie note (dichiarazione, marcia, blocchi):
    // il parser dei movimenti non deve contraddirle con «destinazione assente».
    const warActs = new Set(actions.filter(action => extractWarTargets(action.text).length > 0).map(action => action.id));
    const acceptedIds = new Set([...this.acceptedActionIds(actions, outcomes)].filter(id => !warActs.has(id)));
    const persistent = intents.filter(intent => intent.persistent && acceptedIds.has(intent.actionId));
    const units = persistent.length ? this.operationalStoreFor().persistedUnits() : [];
    const notes = persistent.map(intent => {
      const current = units.find(unit => unit.id === intent.unitId);
      const target = this.regions.get(intent.targetId)?.name || intent.targetId;
      return current?.movement?.targetRegionId === intent.targetId
        ? `«${intent.unitName}» in trasferimento verso ${target}.`
        : `Trasferimento non avviato: «${intent.unitName}» verso ${target}.`;
    });
    return notes.concat(buildMovementNotices({
      accepted: actions.filter(action => acceptedIds.has(action.id) && !persistent.some(i => i.actionId === action.id)).map(action => ({ actionId: action.id, text: action.text })),
      analyses: actions.map(action => ({
        actionId: action.id,
        block: analyzeMovementOrder(action.text, regions, this.playerPolityId, action.id).block,
      })),
      intents,
      regions,
    }));
  }

  /**
   * Process NPC turns for all NPC countries
   */
  /** Turni NPC (implementazione in NpcTurnService). */
  private async processNPCTurns(limit = GameSession.TURN_NPC_LIMIT, days = 30): Promise<string[]> {
    return this.npcTurns.processNPCTurns(limit, days);
  }

  /** Eventi casuali (implementazione in NpcTurnService). */
  private applyRandomEvents(): string[] {
    return this.npcTurns.applyRandomEvents();
  }

  /**
   * WORLD-ALIVE P3: conflitti deterministici del mondo fra politie NPC.
   * Riusa `NpcTurnService` (politiche e `transferRegion`), senza LLM: il tick
   * live non attende e le conquiste finiscono su mappa, timeline e dispacci.
   *
   * MILITARY-UNITS PR2: prima i **fronti** (stesso `FrontEngine` per tutte le
   * parti, un periodo di 7 giorni nel percorso live). Quando esiste stato
   * militare persistente la conquista la decide il fronte: il tick legacy non
   * apre un secondo sistema di conquista (resta il fallback per i mondi senza
   * reparti persistenti).
   */
  private applyWorldConflicts(): string[] {
    const frontEvents = this.advanceFronts(GameSession.LIVE_TICK_DAYS);
    return [...frontEvents, ...this.npcTurns.processWorldConflictTick(GameSession.LIVE_TICK_DAYS)];
  }

  /** Fronti: un periodo di guerra (implementazione nel servizio). */
  private advanceFronts(days: number, date?: string, options?: {
    supply?: Record<string, MaterialFulfillment>;
    legacyOrdersByFront?: Record<string, Record<string, UnitOrder>>;
  }): string[] {
    try {
      return this.warFronts.advanceFronts(days, date, options).events;
    } catch (error) {
      console.warn('[GameSession] Tick dei fronti non applicato:', error);
      return [];
    }
  }

  /**
   * Sync all region changes to database.
   * Uses batch update for performance (single transaction for all regions).
   *
   * Persists population/gdp/militaryPower (every turn) and owner/color
   * (rarely changes, but NPC conquests in processNPCTurns and LLM-driven
   * mapChanges in applyWorldChanges both mutate them in memory, so we
   * write them too to keep the DB consistent with the in-memory state
   * across restarts).
   */
  /**
   * Scrittura delle regioni nel DB. Il corpo è sincrono: può essere invocata
   * dentro la transazione canonica (F02 passo 2) senza aprire finestre di
   * asincronia. I call site con `await` restano validi.
   */
  syncRegionsToDB(): void {
    // Ogni mutazione delle regioni passa di qui per essere persistita: la
    // revisione avanza perché la cache dei conti base non serva mai la
    // fotografia precedente alle letture successive.
    this.regionsRevision++;
    const updates = Array.from(this.regions.values()).map(region => ({
      id: region.id,
      population: region.population,
      gdp: region.gdp,
      militaryPower: region.militaryPower,
      owner: region.owner,
      color: region.color,
      status: region.status,
      occupation: region.occupation ?? null,
      // Этап 4: маркеры на карте (столицы/батальоны) — передаём всегда,
      // иначе updateRegionsBatch их не сохранял и объекты терялись при рестарте
      objects: region.objects || [],
    }));
    gameRepository.upsertGameRegions(this.id, updates);
  }

  // =========================================================================
  // P1 Task C2b — esecuzione canonica dell'atto tipizzato del Tesoro
  // =========================================================================

  /**
   * Gli atti del Tesoro **del lotto** in chiusura, in sola lettura: quali si
   * possono eseguire a questa data e quali vanno rimandati perché la firma non
   * ha ancora trascorso un giorno di gioco. La regola vive in un solo posto
   * (`partitionTreasuryActs`); i due percorsi di chiusura la riusano.
   */
  private treasuryActBatch(
    actionIds: readonly string[],
    endDate: string,
  ): { closableActionIds: string[]; retainedActionIds: string[] } {
    return partitionTreasuryActs(
      listPendingTreasuryActs({
        gameId: this.id,
        branchId: gameRepository.getHeadBranch(this.id),
        polityId: this.playerPolityId,
      }),
      actionIds,
      endDate,
    );
  }

  /**
   * Chiude gli atti tipizzati del lotto **dentro** la transazione canonica del
   * completamento. Va chiamata prima della pulizia della coda (l'ordine reale è
   * ancora `pending`/`processing`) e prima dello snapshot durevole.
   *
   * La cache della scorta adotta l'ultima riga restituita da `settle` appena
   * scritta: il resto della transazione (cassa ordinaria, snapshot) vede già la
   * cassa dell'atto. Un errore successivo è responsabilità del chiamante, che
   * invalida la cache (`invalidatePlayerStockCache`): la RAM non può conservare
   * un pagamento che il DB ha annullato.
   */
  private closeTreasuryActsForBatch(
    actionIds: readonly string[],
    endDate: string,
    turn: number,
  ): TreasuryActCloseOutcome {
    const outcome = closeTreasuryActs({
      gameId: this.id,
      branchId: gameRepository.getHeadBranch(this.id),
      polityId: this.playerPolityId,
      actionIds,
      endDate,
      turn,
    });
    const lastStock = outcome.closed.length
      ? outcome.closed[outcome.closed.length - 1].stock
      : null;
    if (lastStock) this.nationState.adoptResourceStock(this.playerPolityId, lastStock);
    return outcome;
  }

  /**
   * Rollback della sola copia RAM della scorta: la transazione ha annullato le
   * scritture, quindi la cache viene scartata e la lettura successiva torna
   * all'authority DB (mai a un sentinella né a un pagamento non persistito).
   */
  private invalidatePlayerStockCache(): void {
    this.nationState.invalidateResourceStock(this.playerPolityId);
  }

  /** Snapshot serializzabile di un checkpoint coerente del ramo corrente. */
  private captureCheckpointData(): SaveData {
    const branchId = gameRepository.getHeadBranch(this.id) || gameRepository.ensureMainBranch(this.id);
    const strict = this.isStrictGame();
    // §9.3: con un run in pausa la coda contiene anche ordini già emessi;
    // senza pausa «processing» non esiste mai qui (save è 409 durante il run).
    const pendingActions = this.orders.queue()
      .filter(action => action.status === 'pending' || action.status === 'processing');
    // P1 Task C2a: cassa e atti tipizzati del giocatore. Solo lettura dal
    // repository (nessuna semina, nessuna riparazione); in strict la fonte
    // non esiste e il campo resta assente. Un campo che il ripristino
    // rifiuterebbe non viene scritto affatto: il salvataggio appena creato
    // resta ripristinabile anche con una riga sporca (percorso legacy).
    const legacyTreasury = strict
      ? undefined
      : captureLegacyTreasurySnapshot(this.id, branchId, this.playerPolityId, pendingActions);
    // P3-B2a: la chat è già la fotografia del checkpoint e il giornale P3 è
    // letto dalla primitiva esportata da B1. Nessuna scrittura: se una riga non
    // sarebbe ripristinabile, il campo resta assente (percorso legacy).
    const chats = chatRepository.snapshotGameChats(this.id);
    const councilProposals = captureCouncilProposalSnapshot(this.id, branchId);
    const transitConsultation = strict
      ? undefined
      : captureTransitConsultationSnapshot(this.id, branchId, {
        gameId: this.id,
        playerPolityId: this.playerPolityId,
        chats,
        turn: this.currentTurn,
        date: this.currentDate,
      });
    return {
      currentTurn: this.currentTurn,
      currentDate: this.currentDate,
      players: this.players,
      regions: Array.from(this.regions.entries()),
      relationships: this.diplomacy.toJSON(),
      actions: this.actions,
      results: this.results,
      consolidatedHistory: this.consolidatedHistory,
      consolidatedUpTo: this.consolidatedUpTo,
      difficulty: this.difficulty,
      pendingActions,
      pausedSimulationId: this.pausedRun?.runId,
      chats,
      ongoingProcesses: gameRepository.snapshotOngoingProcesses(this.id),
      ...(councilProposals.rows.length ? { councilProposals } : {}),
      economicState: captureEconomicSnapshot(this.id, branchId),
      ...(legacyTreasury ? { legacyTreasury } : {}),
      ...(transitConsultation ? { transitConsultation } : {}),
      // CRISIS-RESIDUAL P0.2: la crisi entra nel checkpoint come tutto il resto
      // dello stato del ramo. `null` significa «nessuna crisi registrata a
      // questo punto», ed è un fatto da ripristinare, non un dato mancante.
      crisis: this.crisisSnapshot(),
      // MILITARY/WARFRONT INTEGRITY P0-1: gli oggetti persistenti (reparti,
      // fronti, impianti, navi, flotte, cantieri, equipaggi) sono stato del
      // ramo esattamente come le regioni. Snapshot completo e ordinato
      // (`kind`, `objectId`): l'hash semantico resta stabile e un rewind non
      // lascia in vita unità o fronti del futuro.
      operationalState: operationalObjectRepository.snapshot(this.id),
      // P5: uomini assegnati e deposito sono due lati della stessa
      // conservazione; checkpoint/rewind devono riportarli indietro insieme.
      arsenalState: arsenalRepository.snapshot(this.id),
      countryInitialProfiles: countryInitialProfiles.snapshot(this.id),
    };
  }

  /**
   * Save full session state to saves table
   */
  save(name: string): { saveId: string; currentTurn: number; currentDate: string } {
    return this.persistence.save(name);
  }

  /**
   * Salvataggio automatico del punto stabile corrente. È un effetto separato
   * dall'avanzamento: un suo errore non annulla il turno già committato, ma
   * non può restare silenzioso (log con build + evento SSE per la UI).
   */
  autoSave(): { saveId: string; currentTurn: number; currentDate: string } {
    return this.persistence.autoSave();
  }

  /** Autosave dopo un avanzamento concluso; una pausa non è un punto stabile. */
  private autoSaveAfterAdvance<T>(result: T): T {
    if (!result) return result;
    if (typeof result === 'object' && (result as { paused?: boolean }).paused) return result;
    // Una pausa non è un punto stabile: nessun autosave e nessuna proposta
    // ancorata a un checkpoint che il giocatore non ha ancora pubblicato.
    this.refreshCouncilAtStablePoint();
    try {
      this.persistence.autoSave();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const build = backendBuildId();
      console.error(`[GameSession] Autosave failed build=${build}:`, error);
      try {
        this.broadcast('autosave_failed', { message, build });
      } catch (broadcastError) {
        console.error('[GameSession] Autosave failure broadcast failed:', broadcastError);
      }
      if (typeof result === 'object') (result as { autosaveError?: string }).autosaveError = message;
    }
    return result;
  }

  /**
   * F04 §9.4.1: hash semantico dello stato corrente della sessione, calcolato
   * con la stessa funzione del salvataggio. Il DoD del restore (C12) lo
   * confronta con l’hash del checkpoint scelto, esclusi i metadati del ramo.
   */
  semanticHash(): string {
    return this.persistence.semanticHash();
  }

  /**
   * Load session from save data (implementazione in GamePersistenceService).
   * F04 §9.4.1: con l'hash atteso lo snapshot è validato prima di mutare la
   * sessione; un hash incompatibile rifiuta il restore.
   */
  loadFromSave(
    saveData: SaveData,
    expectedHash?: string | null,
    options?: { newBranch?: { originCheckpointId?: string | null; name?: string } },
  ): { branchId: string | null } {
    return this.persistence.loadFromSave(saveData, expectedHash, options);
  }

  /** Cattura dello stato per lo staging di rollback del restore. */
  private captureApplyState(): PersistenceApplyState {
    return {
      ...this.state.captureCore(),
      relationships: this.diplomacy.toJSON(),
      pendingActions: this.orders.snapshot(),
    };
  }

  /** Scrive in RAM lo stato calcolato dal restore (forward o rollback). */
  private applyPersistenceState(state: PersistenceApplyState): void {
    this.state.applyCore(state);
    this.initialAccountsCache = undefined;
    this.initialProfileCache = undefined;
    // applyCore non copre l'identità del giocatore: senza questo un restore su
    // una sessione ricostruita resterebbe sul fallback «player» e ogni read
    // model (snapshot verificato, dossier) perderebbe la nazione.
    const primary = state.players?.[0];
    if (primary?.polityId) this.playerPolityId = primary.polityId;
    this.diplomacy.replaceFromJSON(state.relationships);
    this.orders.replaceQueue(state.pendingActions);
    // MILITARY/WARFRONT INTEGRITY P0-1: la cache dello stato operativo è del
    // **futuro** che stiamo abbandonando. Si scarta sia nel forward sia nel
    // rollback (la transazione canonica ha già ripristinato/annullato il DB):
    // la prima lettura successiva ricarica dal database.
    this.operationalStore?.invalidate();
    this.military?.invalidateArsenalCache();
  }

  /** Fase di commit del restore: aliquota ed esito (come il restore originale). */
  private prepareRestoreState(): void {
    this.taxRatePct = gameRepository.getTaxRatePct(this.id);
    this.restoreEnding();
  }

  /**
   * Effetti collaterali del restore riuscito: la crisi torna al punto del
   * checkpoint (sul ramo appena creato, se il restore ne apre uno) e le sfide
   * di pace vengono riallineate al nuovo presente.
   */
  private afterRestoreState(restored?: { crisis?: CrisisSnapshot | null }): void {
    this.initialAccountsCache = undefined;
    this.initialProfileCache = undefined;
    this.restoreCrisisState(restored?.crisis);
    this.ensurePeacetimePressures();
    // MILITARY/WARFRONT INTEGRITY P0-1: dopo il commit del restore (o del
    // rollback) la cache operativa si scarta un'ultima volta — nessun percorso
    // intermedio dentro la transazione può aver lasciato in RAM lo stato del
    // ramo abbandonato.
    this.operationalStore?.invalidate();
    this.military?.invalidateArsenalCache();
  }

  // Этап 2: Rewind-снапшоты, Intervene, консолидация истории
  // =========================================================================

  /**
   * Снапшот перед ходом — основа rewind. Хранится в saves под служебным
   * именем '__rewind__'; держим только один (последний) снапшот на игру.
   */
  private saveRewindSnapshot(): void {
    this.persistence.saveRewindSnapshot();
  }

  /**
   * Откат на ход назад: восстанавливает снапшот, снятый перед последним ходом,
   * и вычищает «будущие» записи действий/результатов из БД.
   * Возвращает новое состояние или null, если откатываться некуда.
   */
  rewind(): { turn: number; date: string } | null {
    const snapshot = this.persistence.latestRewindSnapshot();
    if (!snapshot) return null;
    const { id: snapshotId, saveData, hash } = snapshot;

    // Le sfide nate nei turni annullati non appartengono più alla storia.
    gameRepository.deletePressuresAfterTurn(this.id, (Number(saveData.currentTurn) || 0) - 1);
    // Il passato riscritto non deve lasciare memoria politica di decisioni mai
    // avvenute. Il taglio è sul turno ripristinato (non su quello precedente,
    // come per le pressioni che si rigenerano): una decisione presa durante il
    // turno a cui si torna appartiene ancora allo stato restaurato.
    this.nationState.pruneFactionMemoryAfterTurn(Number(saveData.currentTurn) || 0);
    // Anche l'agenda torna alla versione precedente: la strategia riscritta
    // non resta appesa al futuro che è stato annullato.
    this.npcAgenda.pruneAfterTurn(Number(saveData.currentTurn) || 0);
    this.commitments.pruneAfterTurn(Number(saveData.currentTurn) || 0);
    this.npcAgendaKey = null;
    // Un turno annullato cancella il collasso e riporta la crisi al punto del
    // checkpoint: la rete di sicurezza qui sotto copre i salvataggi precedenti
    // alla crisi per ramo e gli snapshot che non contengono lo stato di crisi;
    // un rewind moderno ripristina subito dopo lo stato esatto (`afterRestore`).
    gameRepository.resetCrisisState(this.id);
    this.loadFromSave(saveData, hash);
    this.status = 'playing';
    gameRepository.setStatus(this.id, 'playing');
    this.ending = null;
    // Elimina sia la cronaca dei turni scartati, sia il ledger dei relativi
    // checkpoint. Non basta cancellare turn_results: simulation_events e
    // outbox possono mantenere notizie del futuro già annullato.
    gameRepository.deleteAfterTurn(this.id, this.currentTurn - 1);
    gameRepository.discardSimulationFuture(this.id, this.currentTurn, this.currentDate);
    // Снапшот потреблён — повторный rewind подряд невозможен
    this.persistence.consumeRewindSnapshot(snapshotId);

    this.broadcast('turn_complete', {
      turn: this.currentTurn,
      narration: '⏪ Ritorno al turno precedente',
      // Il rewind è una notifica di sistema, NON una notizia storica.
      // Il client deve ricaricare la cronaca canonica, mai appendere la
      // precedente anteprima dello stream come se fosse un evento confermato.
      events: [],
      eventDetails: [],
      resetTimeline: true,
      newTurn: this.currentTurn,
      newDate: this.currentDate,
      rewound: true,
    });

    console.log('[GameSession] Rewound to turn:', this.currentTurn, 'date:', this.currentDate);
    return { turn: this.currentTurn, date: this.currentDate };
  }

  /** Есть ли куда откатиться (для UI-кнопки). */
  canRewind(): boolean {
    return this.persistence.canRewind();
  }

  /**
   * Intervene: arresta lo stream logico dopo l'evento corrente; gli oggetti
   * successivi eventualmente già in transito non vengono applicati.
   */
  requestIntervene(simulationId?: string): { accepted: boolean; simulationId?: string } {
    if (!this.coordinator.isProcessing || !this.coordinator.activeSimulationRunId) return { accepted: false };
    if (simulationId && simulationId !== this.coordinator.activeSimulationRunId) return { accepted: false };
    this.interveneRequested = true;
    this.coordinator.abortActive();
    console.log('[GameSession] Intervene requested for run:', this.coordinator.activeSimulationRunId);
    return { accepted: true, simulationId: this.coordinator.activeSimulationRunId };
  }

  // =========================================================================
  // §9.3 — Playback «un evento alla volta» per i salti fissi
  // =========================================================================

  /**
   * Il salto fisso con due o più eventi proposti entra in playback scaglionato:
   * il primo evento diventa il primo checkpoint per-evento e il run resta
   * «awaiting_next». Ogni «Continua» autorizza il checkpoint seguente, fino
   * all'avanzamento deterministico alla destinazione; «Intervieni qui»
   * chiude il salto al checkpoint mostrato.
   */
  /** Avvia il playback scaglionato (implementazione in PlaybackService). */
  private async _startPausedPlaybackUnlocked(opts: {
    simulationRunId: string;
    actions: PendingAction[];
    promptResult: any;
    proposedEvents: SimulationEvent[];
    periodStart: string;
    horizonDate: string;
  }): Promise<PendingAction[] | PausedBatchResult | CompletedBatchResult> {
    return this.playback.startPausedPlaybackUnlocked(opts);
  }

  /** «Continua»: autorizza il checkpoint per-evento successivo del run sospeso. */
  async continueSimulation(runId: string): Promise<PausedBatchResult | CompletedBatchResult> {
    const result = await this.withLock(async () => {
      // PLAYBACK-INTERMEDIATE-OVER: difesa server-side. Il run viene chiuso nel
      // momento stesso in cui il checkpoint produce il game over, quindi qui non
      // si dovrebbe mai arrivare a partita finita; se succede (client rimasto
      // indietro, restore, corsa), l'errore di game over è
      // il contratto esistente: nessun evento nuovo viene applicato.
      this.assertPlayable();
      if (!this.pausedRun || this.pausedRun.runId !== runId) {
        throw new Error('Il run indicato non è in pausa per questa partita');
      }
      const state = this.pausedRun;
      // Una proposta stantia (per esempio dopo un restore) non retrodata il mondo.
      let event = state.remainingEvents.shift();
      while (event && !dateInPeriod(event.date, this.currentDate, state.destination)) {
        console.warn('[GameSession] §9.3: proposta fuori periodo scartata:', event.date);
        event = state.remainingEvents.shift();
      }
      if (event) return this.playback.commitPausedStepUnlocked(state, event);
      // Nessuna proposta residua: «Continua» autorizza l'avanzamento a
      // destinazione — o la chiusura onesta se il budget non ha coperto il
      // periodo richiesto (§7.2/T36).
      return this.playback.completePausedRunUnlocked(state, state.incomplete ? 'paused_budget' : 'completed');
    });
    if (result === null) throw new SimulationInProgressError();
    return this.autoSaveAfterAdvance(result);
  }

  /** §9.3 «Intervieni qui»: chiude il salto al checkpoint mostrato. */
  async tryIntervenePausedRun(
    simulationId?: string,
    eventId?: string,
    revision?: number,
  ): Promise<CompletedBatchResult | null> {
    const state = this.pausedRun;
    if (!state) return null;
    if (simulationId && simulationId !== state.runId) return null;
    // G22: un controllo arriva solo al checkpoint che il lettore sta davvero
    // mostrando. Una richiesta stale non può chiudere un evento successivo.
    if ((eventId && eventId !== state.currentEventId)
      || (revision != null && revision !== state.revision)) {
      throw new SimulationStaleCheckpointError(state.runId, eventId, revision);
    }
    const result = await this.withLock(async () => {
      if (this.pausedRun !== state) return undefined; // già chiuso da una richiesta concorrente
      return this.playback.completePausedRunUnlocked(state, 'intervened');
    });
    if (result === undefined) return null;
    if (result === null) throw new SimulationInProgressError();
    return this.autoSaveAfterAdvance(result);
  }

  /** Stato del playback sospeso, per API e riconciliazione del client. */
  getPausedRunInfo(): {
    simulationId: string; remaining: number; destination: string;
    date: string; turn: number; incomplete: boolean;
    eventId?: string; checkpointId?: string; revision?: number;
  } | null {
    if (!this.pausedRun) return null;
    return {
      simulationId: this.pausedRun.runId,
      remaining: this.pausedRun.remainingEvents.length,
      destination: this.pausedRun.destination,
      date: this.currentDate,
      turn: this.currentTurn,
      incomplete: this.pausedRun.incomplete,
      eventId: this.pausedRun.currentEventId,
      checkpointId: this.pausedRun.checkpointId,
      revision: this.pausedRun.revision,
    };
  }

  /** Ricostruisce il playback sospeso di un salvataggio/checkpoint. */
  private _revivePausedRun(pausedSimulationId?: string): PausedRunState | null {
    return this.persistence.revivePausedRun(pausedSimulationId);
  }

  private _revivePausedRunFromRow(row: any): PausedRunState | null {
    return this.persistence.revivePausedRunFromRow(row);
  }

  /** Codec dello stato di un run in pausa (implementazione in GamePersistenceService). */
  private _revivePausedRunState(raw: any): PausedRunState | null {
    return this.persistence.revivePausedRunState(raw);
  }

  /** Consolidamento della cronaca (implementazione in HistoryService). */
  private async maybeConsolidate(): Promise<void> {
    return this.history.maybeConsolidate();
  }

  /**
   * Get all relationships for the frontend UI
   */
  getRelationships(): Record<string, Record<string, string>> {
    return this.diplomacy.getRelationships();
  }

  /**
   * Nomi pubblici delle polity citate dalle relazioni.
   *
   * La relazione è per **codice** (`ITA`), e il codice non è un nome: senza
   * questa mappa il client lo risolveva con il nome della provincia capitale, e
   * «ITA» diventava «Aosta». La fonte è la stessa di tutto il resto del motore
   * (`publicPolityName`): registro dei paesi, nomi italiani curati e nomi dei
   * preset storici. `neutral` non è una polity e resta escluso.
   */
  getRelationshipNames(): Record<string, string> {
    const relationships = this.diplomacy.getRelationships();
    const codes = new Set<string>();
    for (const [from, row] of Object.entries(relationships)) {
      if (from !== 'neutral') codes.add(from);
      for (const to of Object.keys(row || {})) {
        if (to !== 'neutral') codes.add(to);
      }
    }
    const names: Record<string, string> = {};
    for (const code of codes) names[code] = this.publicPolityName(code);
    return names;
  }

  /** Dossier aggregati aggiornati dalla fonte di verità provinciale. */
  getNationalAccounts() {
    return this.sessionAccounts();
  }

  /** Polity del paese giocatore (es. `ITA`). */
  getPlayerPolityId(): string {
    return this.playerPolityId;
  }

  /**
   * Le anime del governo e il dettaglio del bilancio del paese giocatore.
   * Tutto è derivato dal conto nazionale già overlayato dai modificatori:
   * nessuna cifra nuova, solo lettura leggibile delle stesse fonti.
   */
  getGovernment() {
    return governmentSnapshot(this.sessionAccounts()[this.playerPolityId], this.nationState.governmentMemory());
  }

  /**
   * Rivede l'agenda strategica delle polity del teatro (GAMEPLAY-LONG).
   * Memoizzata per turno e data: una revisione per avanzamento, non per prompt,
   * così la strategia resta stabile e non costa chiamate LLM.
   */
  private npcAgendaKey: string | null = null;
  private refreshNpcAgenda(): void {
    if (this.isStrictGame()) return;
    const key = `${this.currentTurn}:${this.currentDate}`;
    if (this.npcAgendaKey === key) return;
    this.npcAgendaKey = key;
    this.seedPresetStorylines();
    const contexts = this.worldIntel.npcAgendaContexts(this.sessionAccounts());
    const targets = Object.entries(contexts).map(([polityId, entry]) => ({
      polityId, profile: entry.profile, context: entry.context,
    }));
    const result = this.npcAgenda.refresh(targets);
    for (const objective of result.opened) {
      console.log(`[GameSession] Agenda strategica: ${objective.polityId} apre «${objective.description}» (priorità ${objective.priority}/3).`);
    }
    for (const objective of result.closed) {
      console.log(`[GameSession] Agenda strategica: ${objective.polityId} chiude «${objective.description}» (${objective.status}).`);
    }
  }

  /**
   * H04 — Semina i filoni del preset come obiettivi del mondo per questa
   * partita. Indipendente dalla nazione scelta: i filoni ci sono comunque, per
   * ogni polity protagonista presente nel mondo. Idempotente per
   * `(polity, storylineId)`. Il preset si legge dal `template_id` del mondo; se
   * è assente (mondi legacy) o non ha filoni, non succede nulla.
   */
  private seedPresetStorylines(): void {
    try {
      const file = this.presetStorylineFile();
      if (!file) return;
      const presentPolities = [...new Set([...this.regions.values()].map(region => region.owner))]
        .filter((owner): owner is string => !!owner && owner !== 'neutral');
      const seeds = buildStorylineSeeds({
        file,
        date: this.currentDate,
        presentPolities,
      });
      const result = this.npcAgenda.seedStorylines(seeds);
      for (const objective of result.opened) {
        console.log(`[GameSession] Filone del mondo: ${objective.polityId} segue «${objective.description}» (priorità ${objective.priority}/3).`);
      }
      for (const objective of result.closed) {
        console.log(`[GameSession] Filone del mondo: ${objective.polityId} chiude «${objective.description}» (${objective.status}).`);
      }
    } catch (error) {
      console.warn('[GameSession] Semina dei filoni non riuscita:', error);
    }
  }

  /**
   * Registro strutturato degli impegni: ciò che la partita ha firmato e che la
   * cronaca consolidata non deve far dimenticare (GAMEPLAY-LONG).
   */
  getCommitments(): {
    commitments: Commitment[];
    attention: Commitment[];
  } {
    if (this.isStrictGame()) return { commitments: [], attention: [] };
    const all = this.commitments.all();
    return {
      commitments: all,
      attention: commitmentsWorthAttention(all, { today: this.currentDate }),
    };
  }

  /**
   * Registra nel registro gli impegni nati nel turno: ultimatum aperti in chat
   * (tipo strutturato nel payload) e proposte validate del modello. Il motore
   * resta l'autorità sullo stato: qui si applicano, non si inventano.
   */
  private recordCommitments(input: {
    date?: string;
    startChat?: readonly { participants?: string[]; polityName?: string; kind?: string; topic?: string; eventHeadline?: string }[];
    proposals?: unknown;
    updates?: unknown;
    sourceEventIdByHeadline?: Map<string, string>;
  }): CommitmentResult {
    if (this.isStrictGame()) return { commitments: [], created: [], updated: [], written: 0 };
    const date = input.date || this.currentDate;
    const proposals = [
      ...this.commitments.fromChatStarts(input.startChat ?? [], {
        date,
        issuer: this.playerPolityId,
        sourceEventIdByHeadline: input.sourceEventIdByHeadline,
      }),
      ...this.commitments.parseModelProposals(input.proposals, input.updates, this.playerPolityId),
    ];
    if (proposals.length === 0) {
      // Anche senza nuove proposte le scadenze scorrono: un ultimatum non resta
      // aperto in eterno solo perché nessuno ha parlato.
      const result = this.commitments.apply([], date);
      return result;
    }
    return this.commitments.apply(proposals, date);
  }

  /**
   * Agenda strategica delle potenze del teatro: che cosa stanno inseguendo,
   * da quando, con quanta urgenza e a che punto sono. Read model per il
   * dossier del giocatore (e per capire «perché è successo?»).
   */
  getStrategicAgenda(): {
    powers: {
      polityId: string; name: string;
      objectives: { id: string; description: string; type: string; priority: number; progress: number; since: string; reviewDate: string; reason: string }[];
    }[];
  } {
    if (this.isStrictGame()) return { powers: [] };
    const byPolity = this.npcAgenda.agendaFor();
    const powers = Object.entries(byPolity)
      .map(([polityId, objectives]) => ({
        polityId,
        name: this.publicPolityName(polityId),
        objectives: objectives.map(objective => ({
          id: objective.id,
          description: objective.description,
          type: objective.type,
          priority: objective.priority,
          progress: Math.round(objective.progress),
          since: objective.createdDate,
          reviewDate: objective.reviewDate,
          reason: objective.reason,
        })),
      }))
      .filter(power => power.objectives.length > 0)
      .sort((a, b) => a.name.localeCompare(b.name));
    return { powers };
  }

  /** Chiave del turno corrente per la cache delle voci del consiglio. */
  private governmentVoiceKey(): string {
    return `${this.currentTurn}:${this.currentDate}`;
  }

  /**
   * Voci delle anime del governo, generate dall'LLM per il turno corrente.
   * La snapshot è quella del motore: il modello non inventa fazioni né
   * richieste. Se l'LLM non risponde, la UI mostra la richiesta deterministica.
   */
  async getGovernmentVoices(): Promise<{ council: string; voices: Record<string, string>; generated: boolean }> {
    if (this.hasActiveRun()) throw new SimulationInProgressError();
    const snapshot = this.getGovernment();
    const key = this.governmentVoiceKey();
    if (this.governmentVoices && this.governmentVoices.key === key) {
      return { ...this.governmentVoices.data, generated: true };
    }
    const gameData = this.buildGameData();
    const parsed = await this.gameController.getGovernmentVoiceWithPrompts(gameData, snapshot);
    if (!parsed) return { council: '', voices: {}, generated: false };
    this.governmentVoices = { key, data: parsed };
    return { ...parsed, generated: true };
  }

  /**
   * Progetti in corso con avanzamento **sempre** leggibile. Le righe create
   * prima del calcolo dell'avanzamento hanno `progress` nullo: qui la
   * percentuale viene ricalcolata dalle date (stessa formula del tick), così
   * l'interfaccia non mostra mai un progetto senza stato di avanzamento.
   */
  getOngoingProcesses() {
    return this.timeline.getOngoingProcesses(this.currentDate);
  }

  /** Rinfresca l'avanzamento dei progetti a una data (idempotente). */
  refreshProjectProgress(asOfDate: string = this.currentDate): string[] {
    return this.advanceProjects(0, asOfDate);
  }

  /** Progetti chiusi di recente, letti dal motore (read model del Dossier). */
  getCompletedProcesses(limit = 20) {
    return this.timeline.getCompletedProcesses(limit);
  }

  /**
   * Costo deterministico di un ordine in testo libero, dal conto nazionale.
   * È la stessa stima che l'interfaccia mostra prima di registrare l'ordine.
   */
  estimateOrderCost(text: string): OrderCostEstimate {
    return this.orders.estimateOrderCost(text);
  }

  /** Addebita alla tesoreria gli ordini eseguiti (implementazione in OrderExecutionService). */
  private settleOrderCosts(
    actionOutcomes: Array<{ actionId?: string; action?: string; status?: string }> | undefined,
    batchActionIds: string[],
    texts: Map<string, string>,
  ): { lines: string[]; unfunded: Array<{ actionId: string; action: string; reason: string }> } {
    return this.orders.settleOrderCosts(actionOutcomes, batchActionIds, texts);
  }

  /** Vincoli di cassa/credito consegnati al narratore (implementazione nel servizio). */
  private orderFundingNotes(actions: PendingAction[]): string | null {
    return this.orders.orderFundingNotes(actions);
  }

  /** Rende definitivo uno snapshot caricato: prima questa operazione mutava
   * solo la RAM, quindi al refresh data, turno e dispacci tornavano allo stato
   * precedente registrato nel database. */
  async persistLoadedState(): Promise<void> {
    await this.syncRegionsToDB();
    gameRepository.replaceHistory(this.id, this.actions, this.results);
    const relationshipRows = Object.entries(this.diplomacy.toJSON()).flatMap(([from, targets]) =>
      Object.entries(targets as Record<string, RelationshipType>).map(([to, type]) => ({ from, to, type }))
    );
    relationshipRepository.replaceForGame(this.id, relationshipRows);
    gameRepository.updateTurnAndDate(this.id, this.currentTurn, this.currentDate);
  }

  /**
   * Get advisor response using prompt system
   */
  async getAdvisor(message: string, history: any[] = []): Promise<string> {
    // F04 passo 3: politica esplicita durante un run — 409, non un consiglio
    // calcolato su un contesto già congelato. L'advisor non persiste nulla:
    // la risposta resta per costruzione una bozza.
    if (this.hasActiveRun()) throw new SimulationInProgressError();
    return this.getAdvisorUnchecked(message, history);
  }

  private get historicalStartDate(): string {
    // A save can be applied to a fresh session before bootstrap's metadata cache.
    return this.worldStartDate || worldRepository.findById(this.worldId)?.start_date || '';
  }

  /**
   * Data Mondo della fotografia iniziale: quella già memorizzata nella sessione
   * (nessuna query) e, solo se manca — GET a freddo prima dell'idratazione —
   * la riga del mondo in **sola lettura**, accettata solo se è una data di
   * calendario valida. Non idrata né ripara il salvataggio: una lettura non
   * deve scrivere.
   */
  private get openingStartDate(): string {
    if (this.worldStartDate) return this.worldStartDate;
    const stored = worldRepository.findById(this.worldId)?.start_date;
    return typeof stored === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(stored) ? stored : '';
  }

  private cachedHistoricalBaseline(polityId: string): PolityHistoricalBaseline | null {
    return gameRepository.getPolityHistoricalBaseline(this.id, polityId, this.historicalStartDate);
  }

  private advisorResult(query = '', focusIssue?: unknown, focusSituation?: unknown, mode: 'briefing' | 'conversation' = 'conversation'): RealityAdvisorResult {
    const own = this.cachedHistoricalBaseline(this.playerPolityId);
    // Il focus è risolto DOPO il contesto strategico: serve la cronaca completa
    // (finestra + veto risoluzioni) per non riattivare una crisi già chiusa.
    const result = buildRealityAdvisorContext(this.getVerifiedWorldSnapshot(), undefined, own?.historicalBackground, undefined, mode);
    // H05 — la situazione della nazione entra come seconda fonte (già generata in
    // apertura; qui è sola lettura, nessuna chiamata al provider).
    const nationSituation = this.cachedNationSituation(this.playerPolityId);
    if (nationSituation) result.advisorContext.nationSituation = nationSituation.situation;
    const related = this.mentionedNpcPolityIds([query]).slice(0, 3).flatMap(id => {
      const baseline = this.cachedHistoricalBaseline(id); return baseline ? [baseline] : [];
    });
    result.advisorContext.temporalScope = { initialDate: this.historicalStartDate || null, currentDate: this.currentDate };
    result.advisorContext.polityHistoricalBaselines = [...(own ? [own] : []), ...related];
    // H06 — la situazione (e la direzione) delle altre nazioni nominate: stessa
    // lettura delle baseline NPC, sola lettura.
    const relatedSituations = this.mentionedNpcPolityIds([query]).slice(0, 3)
      .flatMap(id => { const record = this.cachedNationSituation(id); return record ? [record] : []; });
    if (relatedSituations.length) result.advisorContext.polityNationSituations = relatedSituations;
    result.advisorContext.presetContext = { name: (this.worldName ?? '').slice(0, 200), startDate: this.historicalStartDate, premise: (this.worldBasePrompt ?? '').slice(0, 2500) };
    // C9 — Il Consigliere può dire quali sezioni del profilo iniziale non sono
    // una stima del modello. Sola lettura del profilo persistito.
    result.advisorContext.countryProfileProvenance = describeCountryProfileProvenance(this.getCountryInitialProfile());
    result.advisorContext = withAdvisorStrategicContext(result.advisorContext, this.historicalStartDate, this.results, query);
    if (focusIssue !== undefined) result.advisorContext.focusIssue = resolveCouncilIssue(result.advisorContext.verifiedWorldSnapshot, focusIssue, undefined, result.advisorContext);
    if (focusSituation !== undefined) result.advisorContext.focusSituation = resolveFocusSituation(result.advisorContext.verifiedWorldSnapshot, focusSituation, result.advisorContext);
    return result;
  }

  /** Read-only server context for revalidating political proposals in Council. */
  getAdvisorEvidenceContext(): RealityAdvisorContext { return this.advisorContext(); }

  private advisorContext(query = '', focusIssue?: unknown, focusSituation?: unknown, mode: 'briefing' | 'conversation' = 'conversation'): RealityAdvisorContext { return this.advisorResult(query, focusIssue, focusSituation, mode).advisorContext; }

  /** One immutable background per polity/divergence, not one per player or branch. */
  async getPolityHistoricalBaseline(polityId: string, signal?: AbortSignal): Promise<PolityHistoricalBaseline | null> {
    const cached = this.cachedHistoricalBaseline(polityId);
    if (cached) return cached;
    if (!this.historicalStartDate || polityId === 'neutral' || ![...this.regions.values()].some(region => region.owner === polityId)) return null;
    const key = `${polityId}|${this.historicalStartDate}`;
    const pending = this.historicalBaselineRequests.get(key);
    if (pending && (!pending.settled || pending.turn === this.currentTurn)) return awaitHistoricalBaseline(pending.promise, signal);
    if (signal?.aborted) return null;
    const request = {
      worldName: this.state.worldName, polityId,
      countryName: this.polityNaming()?.canonicalName(polityId) ?? (countryRepository.findByCode(polityId)?.name || this.publicPolityName(polityId)),
      startDate: this.historicalStartDate, premise: this.state.worldBasePrompt,
    };
    const promise = (async (): Promise<PolityHistoricalBaseline | null> => {
      // Shared generation owns its timeout, never a particular caller's abort.
      const controller = new AbortController();
      const background = await awaitHistoricalBaseline(generateHistoricalBaseline(request, async (system, prompt) => {
        const response = await this.llm.generate('advisor', system, prompt, { temperature: 0.3, maxTokens: 2_000, signal: controller.signal });
        return String(response.content ?? '');
      }), undefined, undefined, () => controller.abort());
      if (!background) return null;
      try {
        gameRepository.storePolityHistoricalBaseline(this.id, { polityId, countryName: request.countryName,
          startDate: request.startDate, historicalBackground: background, version: 2, generatedAt: new Date().toISOString() });
        return this.cachedHistoricalBaseline(polityId);
      } catch { return null; } // No ephemeral "canonical" history if persistence fails.
    })();
    const entry = { turn: this.currentTurn, settled: false, promise };
    this.historicalBaselineRequests.set(key, entry);
    void promise.then(() => { entry.settled = true; }, () => { entry.settled = true; });
    return awaitHistoricalBaseline(promise, signal);
  }

  /** Compatibility for the player's existing opening path; storage is per polity. */
  async getHistoricalBaseline(signal?: AbortSignal): Promise<string | null> {
    return (await this.getPolityHistoricalBaseline(this.playerPolityId, signal))?.historicalBackground ?? null;
  }

  // ── H05 — Situazione iniziale della nazione (presente + direzione) ─────────
  //
  // Seconda fonte del contesto del mondo: copre **ogni** nazione, anche quella
  // che il preset non nomina. Modello della baseline storica (per polity, non per
  // giocatore), ma al **presente** e **subordinata ai filoni del preset**.

  private cachedNationSituation(polityId: string): NationSituationRecord | null {
    return gameRepository.getNationSituation(this.id, polityId, this.historicalStartDate);
  }

  /** H07 — i filoni attivi del preset che toccano la nazione del giocatore. */
  private playerStorylines(): Storyline[] {
    return this.activeStorylines().filter(s => s.parties.includes(this.playerPolityId));
  }

  /**
   * H11 — I filoni del mondo che toccano il giocatore, per il Dossier. Significato
   * del preset, non un fatto: nessuna cifra. Sola lettura, nessuna chiamata LLM.
   */
  getPlayerStorylines(): Array<{ id: string; title: string; domain: string; parties: string[]; state: string; pressure: number; summary: string; trajectory?: string }> {
    return this.playerStorylines().map(storyline => ({
      id: storyline.id, title: storyline.title, domain: storyline.domain,
      parties: [...storyline.parties], state: storyline.state, pressure: storyline.pressure,
      summary: storyline.summary, ...(storyline.trajectory ? { trajectory: storyline.trajectory } : {}),
    }));
  }

  /** H09 — tutti i filoni attivi del preset (tutte le parti): respiro del mondo. */
  private activeWorldStorylines(): Storyline[] {
    return this.activeStorylines();
  }

  /** I filoni del preset, filtrati alla data corrente (`active_from`/`until`). */
  private activeStorylines(): Storyline[] {
    try {
      const all = this.presetStorylineFile()?.storylines ?? [];
      if (!all.length || !this.currentDate) return all;
      return all.filter(s =>
        (!s.active_from || this.currentDate >= s.active_from)
        && (!s.active_until || this.currentDate <= s.active_until));
    } catch { return []; }
  }

  /** I filoni del preset che toccano questa polity: vincolano la generazione. */
  private storylinesForPolity(polityId: string): Storyline[] {
    try {
      return (this.presetStorylineFile()?.storylines ?? []).filter(s => s.parties.includes(polityId));
    } catch { return []; }
  }

  /**
   * I filoni del preset del mondo: il file su disco non cambia a runtime, quindi
   * si legge **una volta** per processo. La chiave è il solo `template_id`
   * (`getTemplateId`): mai `findById`, che includerebbe anche le migliaia di
   * geometrie del mondo e — essendo better-sqlite3 sincrono — bloccherebbe
   * l’event loop a ogni richiesta (la causa dei 524 dal tunnel).
   */
  private presetStorylineFile(): StorylinesFile | undefined {
    try {
      const templateId = worldRepository.getTemplateId(this.worldId);
      if (!templateId) return undefined;
      if (this.storylineFileCache.has(templateId)) return this.storylineFileCache.get(templateId);
      const file = boundScenarioPreset(resolveWorldPackage(this.worldId))?.storylines;
      this.storylineFileCache.set(templateId, file);
      return file;
    } catch { return undefined; }
  }

  private readonly storylineFileCache = new Map<string, StorylinesFile | undefined>();

  /**
   * Genera (una volta) la situazione della nazione. Immutabile per
   * `(game, polity, startDate)`; fail-closed — se il provider non risponde o il
   * testo è troppo generico, resta `null` e il Consulente usa la sola baseline.
   */
  async getPolityNationSituation(polityId: string, signal?: AbortSignal): Promise<NationSituationRecord | null> {
    const cached = this.cachedNationSituation(polityId);
    if (cached) return cached;
    if (!this.historicalStartDate || polityId === 'neutral' || ![...this.regions.values()].some(region => region.owner === polityId)) return null;
    const key = `${polityId}|${this.historicalStartDate}`;
    const pending = this.nationSituationRequests.get(key);
    if (pending && (!pending.settled || pending.turn === this.currentTurn)) return awaitHistoricalBaseline(pending.promise, signal);
    if (signal?.aborted) return null;
    const request = {
      worldName: this.state.worldName, polityId,
      countryName: this.polityNaming()?.canonicalName(polityId) ?? (countryRepository.findByCode(polityId)?.name || this.publicPolityName(polityId)),
      startDate: this.historicalStartDate, premise: this.state.worldBasePrompt,
      storylines: this.storylinesForPolity(polityId),
    };
    const promise = (async (): Promise<NationSituationRecord | null> => {
      const controller = new AbortController();
      const situation = await awaitHistoricalBaseline(generateNationSituation(request, async (system, prompt) => {
        const response = await this.llm.generate('advisor', system, prompt, { temperature: 0.3, maxTokens: 2_000, signal: controller.signal });
        return String(response.content ?? '');
      }), undefined, undefined, () => controller.abort());
      if (!situation) return null;
      try {
        gameRepository.storeNationSituation(this.id, {
          polityId, countryName: request.countryName, startDate: request.startDate,
          situation, generatedAt: new Date().toISOString(), version: 1,
        });
        return this.cachedNationSituation(polityId);
      } catch { return null; }
    })();
    const entry = { turn: this.currentTurn, settled: false, promise };
    this.nationSituationRequests.set(key, entry);
    void promise.then(() => { entry.settled = true; }, () => { entry.settled = true; });
    return awaitHistoricalBaseline(promise, signal);
  }

  /**
   * Read-only view of already-persisted history. Conversational paths (minister,
   * council, diplomacy reply, advisor turn) must never trigger a provider call:
   * generation belongs to the opening and to strategic turn decisions.
   */
  persistedPolityHistoricalBaselines(polityIds: readonly string[]): PolityHistoricalBaseline[] {
    const owners = new Set([...this.regions.values()].map(region => region.owner));
    const ids = [...new Set([this.playerPolityId, ...polityIds])]
      .filter(id => id !== 'neutral' && (id === this.playerPolityId || owners.has(id))).slice(0, 5);
    return ids.flatMap(id => { const baseline = this.cachedHistoricalBaseline(id); return baseline ? [baseline] : []; });
  }

  /** Bounded lazy loading for actors relevant to a question, event or strategic decision. */
  async preparePolityHistoricalBaselines(polityIds: readonly string[], signal?: AbortSignal): Promise<PolityHistoricalBaseline[]> {
    if (signal?.aborted) return [];
    const owners = new Set([...this.regions.values()].map(region => region.owner));
    const ids = [...new Set([this.playerPolityId, ...polityIds])]
      .filter(id => id !== 'neutral' && (id === this.playerPolityId || owners.has(id))).slice(0, 5);
    // Optional strategic history never holds play for more than two seconds.
    // Shared requests can finish in the background, warming the immutable cache.
    await awaitHistoricalBaseline(Promise.all(ids.map(id => this.getPolityHistoricalBaseline(id))), signal, 2_000);
    if (signal?.aborted) return [];
    return ids.flatMap(id => { const baseline = this.cachedHistoricalBaseline(id); return baseline ? [baseline] : []; });
  }

  // ── H06 — Situazione (e traiettoria) delle ALTRE nazioni ───────────────────
  //
  // Gli NPC del teatro ricevono la loro situazione come il giocatore: stessa
  // macchina di H05, per politia, non per giocatore. Così il mondo ha una
  // **direzione** dichiarata anche per chi non è giocato — ed è una tendenza,
  // mai una profezia (H-I12).

  /** Situazioni già persistite delle polity indicate (sola lettura). */
  persistedPolityNationSituations(polityIds: readonly string[]): NationSituationRecord[] {
    const owners = new Set([...this.regions.values()].map(region => region.owner));
    const ids = [...new Set([this.playerPolityId, ...polityIds])]
      .filter(id => id !== 'neutral' && (id === this.playerPolityId || owners.has(id))).slice(0, 5);
    if (!this.historicalStartDate || !ids.length) return [];
    try { return gameRepository.getNationSituations(this.id, ids, this.historicalStartDate); }
    catch { return []; }
  }

  /** Genera (bounded) la situazione delle polity indicate, per il teatro NPC. */
  async preparePolityNationSituations(polityIds: readonly string[], signal?: AbortSignal): Promise<NationSituationRecord[]> {
    if (signal?.aborted) return [];
    const owners = new Set([...this.regions.values()].map(region => region.owner));
    const ids = [...new Set([this.playerPolityId, ...polityIds])]
      .filter(id => id !== 'neutral' && (id === this.playerPolityId || owners.has(id))).slice(0, 5);
    await awaitHistoricalBaseline(Promise.all(ids.map(id => this.getPolityNationSituation(id))), signal, 2_000);
    if (signal?.aborted) return [];
    return this.persistedPolityNationSituations(ids);
  }

  /** Read-only context; deterministic prose is recovery, not the primary opening. */
  getRealityAdvisorContext(): RealityAdvisorResult {
    if (this.hasActiveRun()) throw new SimulationInProgressError();
    // Anche il recupero via /advisor/context deve dichiarare le proposte mancanti.
    return this.advisorResult('', undefined, undefined, 'briefing');
  }

  /**
   * WS-CONSULENTE-PAX §5.4 — la memoria del briefing sul ramo corrente:
   * il turno **precedente** (continuità dei filoni) e quello **già presentato**
   * in questo turno («altre proposte»). Una lettura che fallisce non deve mai
   * impedire un briefing: si torna `null` come se la memoria non ci fosse.
   *
   * Solo `/advisor/opening` e `/advisor/reality` leggono e scrivono questa
   * memoria e applicano la rilettura deterministica (`advisorBriefingResponse`).
   * `getAdvisorUnchecked` e `getAdvisorStream` restano senza memoria: sono il
   * commento proattivo e il trasporto in streaming, non un nuovo briefing.
   */
  private advisorBriefingMemory(): { previous: PaxBriefingMemory | null; current: PaxBriefingMemory | null } {
    try {
      const branchId = gameRepository.getHeadBranch(this.id) || gameRepository.ensureMainBranch(this.id);
      return {
        previous: gameRepository.getPreviousAdvisorBriefing(this.id, branchId, this.currentTurn),
        current: gameRepository.getAdvisorBriefing(this.id, branchId, this.currentTurn),
      };
    } catch (error) {
      console.warn('[GameSession] Memoria del briefing non disponibile:', error);
      return { previous: null, current: null };
    }
  }

  /**
   * WS-CONSULENTE-PAX §5.5 — interpretazione del testo di un briefing `pax`.
   *
   * Le schede narrative sono l'unica fonte (D6): niente fusione delle
   * situazioni deterministiche dei segnali. Se il modello non ne ha prodotta
   * nessuna si rilegge lo stesso testo con la lista del motore (Ruling A),
   * senza copertura del briefing legacy, e la memoria del turno **non** si
   * salva: quel briefing non è un briefing `pax`. Dopo un briefing riuscito la
   * memoria si scrive sul ramo, in merge quando la richiesta è «altre
   * proposte» (§8bis D3).
   *
   * Il tetto di otto questioni vale per la chat: qui si passa il cap del
   * briefing (`MAX_BRIEFING_COUNCIL_ISSUES`), altrimenti la nona scheda e oltre
   * perderebbe la sua proposta di Consiglio.
   */
  private advisorBriefingResponse(
    context: RealityAdvisorContext, text: string, message: string, origin: 'advisor' | 'president',
  ): AdvisorResponse {
    const snapshot = context.verifiedWorldSnapshot;
    const additional = isAdvisorAdditionalProposalsRequest(message);
    const parsed = parseAdvisorResponse(snapshot, text, origin, { includeDeterministicSituations: false, maxIssues: MAX_BRIEFING_COUNCIL_ISSUES, strategicContext: context });
    if (!parsed.situations.some(situation => situation.basis === 'story')) {
      if (additional) return parsed;
      const fallback = parseAdvisorResponse(snapshot, text, origin, { includeDeterministicSituations: true, maxIssues: MAX_BRIEFING_COUNCIL_ISSUES, strategicContext: context });
      return { reply: fallback.reply, situations: fallback.situations, issues: fallback.issues };
    }
    try {
      const branchId = gameRepository.getHeadBranch(this.id) || gameRepository.ensureMainBranch(this.id);
      const memory = paxBriefingMemory(snapshot, parsed);
      const current = additional ? gameRepository.getAdvisorBriefing(this.id, branchId, this.currentTurn) : null;
      gameRepository.storeAdvisorBriefing(this.id, branchId, additional ? mergePaxBriefingMemory(current, memory) : memory);
    } catch (error) {
      // La memoria è continuità, non verità di gioco: un errore non invalida il briefing già generato.
      console.warn('[GameSession] Memoria del briefing non salvata:', error);
    }
    return parsed;
  }

  /**
   * Prima apertura del Governo: generazione LLM vera (storico + presente +
   * direzioni). Il briefing deterministico resta solo come fallback quando il
   * provider non è disponibile o la generazione fallisce.
   */
  async getAdvisorOpening(signal?: AbortSignal): Promise<RealityAdvisorResult & { fallback: boolean }> {
    if (this.hasActiveRun()) throw new SimulationInProgressError();
    const fence = this.fenceContext();
    await this.getHistoricalBaseline(signal);
    // H05 — alla prima apertura si genera anche la situazione della nazione
    // (presente + direzione), con lo stesso budget e lo stesso fence della
    // baseline: è la seconda fonte del contesto.
    await this.getPolityNationSituation(this.playerPolityId, signal);
    this.assertFenceValid(fence);
    const context = this.advisorContext('', undefined, undefined, 'briefing');
    const gameData = this.buildGameData();
    gameData.advisorContext = context;
    // La memoria del briefing si legge solo qui e in `getRealityAdvisor`:
    // `getAdvisorUnchecked`/`getAdvisorStream` non leggono né scrivono la memoria.
    if (advisorBriefingEngine() === 'pax') gameData.advisorBriefingMemory = this.advisorBriefingMemory();
    let text: string | null = null;
    const openingMessage = advisorOpeningRequest(context.verifiedWorldSnapshot, this.historicalStartDate);
    try {
      text = await this.gameController.getAdvisorWithPrompts(gameData, openingMessage, [], signal);
    } catch {
      text = null;
    }
    this.assertFenceValid(fence);
    if (text === null || !text.trim()) return { ...this.advisorResult('', undefined, undefined, 'briefing'), fallback: true };
    const result = advisorBriefingEngine() === 'pax'
      ? this.advisorBriefingResponse(context, text, openingMessage, 'advisor')
      : parseAdvisorResponse(context.verifiedWorldSnapshot, text, 'advisor', { includeDeterministicSituations: true, strategicContext: context });
    return { ...result, advisorContext: context, fallback: false };
  }

  /** Client context supplies only a discussion focus; every fact is rebuilt from the server snapshot. */
  async getRealityAdvisor(message: string, history: any[] = [], focusIssue?: unknown, focusSituation?: unknown, signal?: AbortSignal): Promise<RealityAdvisorResult> {
    if (this.hasActiveRun()) throw new SimulationInProgressError();
    const fence = this.fenceContext();
    const mode = isAdvisorBriefingRequest(message) ? 'briefing' : 'conversation';
    // A national refresh overrides a stale client focus; targeted follow-ups keep it.
    if (mode === 'briefing') { focusIssue = undefined; focusSituation = undefined; }
    // Reject untrusted facts and impossible requests before spending on history.
    const initial = this.advisorResult(message, focusIssue, focusSituation, mode);
    const correction = verifiedRequestCorrection(initial.advisorContext.verifiedWorldSnapshot, message);
    // WS-CONSULENTE-SITUAZIONI — una correzione non ripubblica la lista nazionale.
    if (correction) return { ...initial, reply: correction, situations: [] };
    this.assertFenceValid(fence);
    const context = initial;
    const gameData = this.buildGameData();
    gameData.advisorContext = context.advisorContext;
    // Solo `/advisor/opening` e `/advisor/reality` (questo percorso) leggono e
    // scrivono la memoria del briefing e applicano la rilettura deterministica:
    // `getAdvisorUnchecked` e `getAdvisorStream` restano fuori di proposito.
    if (mode === 'briefing' && advisorBriefingEngine() === 'pax') gameData.advisorBriefingMemory = this.advisorBriefingMemory();
    let text: string;
    try {
      text = await this.gameController.getAdvisorWithPrompts(gameData, message, history, signal);
    } catch (error) {
      this.assertFenceValid(fence);
      if (mode !== 'briefing' || signal?.aborted) throw error;
      return context; // Safe deterministic recovery, no extra completion.
    }
    this.assertFenceValid(fence);
    const result = mode === 'briefing' && advisorBriefingEngine() === 'pax'
      ? this.advisorBriefingResponse(context.advisorContext, text, message, 'president')
      : parseAdvisorResponse(context.advisorContext.verifiedWorldSnapshot, text, 'president', {
        includeDeterministicSituations: mode === 'briefing' && !isAdvisorAdditionalProposalsRequest(message), strategicContext: context.advisorContext,
      });
    // PromptEngine already performs the single proposal repair (chat + stream).
    // Revalidate the final transport here, without spending another completion.
    return { ...result, advisorContext: context.advisorContext };
  }

  /**
   * Consiglio senza guardia di run: riservato al commento proattivo del run
   * appena chiuso (stesso ramo, stessa revisione commessa — nessun write-back,
   * solo broadcast).
   */
  private async getAdvisorUnchecked(message: string, history: any[], signal?: AbortSignal,
    ministerMemoryRequest?: { scope: MinisterMemoryScope; query: string; verifiedState?: string }, ministerSeat?: CabinetSeat): Promise<string> {
    const correction = verifiedRequestCorrection(this.getVerifiedWorldSnapshot(), message);
    if (correction) return correction;
    const baselines = this.persistedPolityHistoricalBaselines(this.mentionedNpcPolityIds([message]));
    const gameData = this.buildGameData();
    gameData.polityHistoricalBaselines = baselines;
    gameData.advisorContext = this.advisorContext(message);
    if (ministerSeat) gameData.ministerDialogueSeat = ministerSeat;
    if (ministerMemoryRequest) gameData.ministerMemoryRequest = ministerMemoryRequest;
    const text = await this.gameController.getAdvisorWithPrompts(gameData, message, history, signal);
    // Il percorso ministro interpreta il testo con `parseAdvisorResponse` (blocchi
    // inclusi). Il testo PUBBLICO (proattivo/semplice) non deve mai contenere
    // blocchi fenced: si pubblica solo la prosa.
    if (ministerSeat) return text;
    return advisorReplyWithProposals(parseAdvisorResponse(this.getVerifiedWorldSnapshot(), text, 'advisor', { includeDeterministicSituations: false, ...(isAdvisorBriefingRequest(message) ? { maxIssues: MAX_BRIEFING_COUNCIL_ISSUES } : {}), strategicContext: gameData.advisorContext }));
  }

  /** Apertura automatica: solo letture, stesso provider, nessun percorso di decisione/memoria. */
  async getMinisterOpening(seat: string, signal?: AbortSignal, situation?: SituationBrief) {
    if (this.hasActiveRun()) throw new SimulationInProgressError();
    const fence = this.fenceContext();
    const cabinet = readCabinetSession({
      gameId: this.id, branchId: fence.branchId, playerPolityId: this.playerPolityId,
      government: this.getGovernment(), account: this.getNationalAccounts()[this.playerPolityId],
      snapshot: this.getVerifiedWorldSnapshot(),
    });
    // WS-GOV-ADVISOR-HUB P9 — Una sedia senza questioni resta CONSULTABILE: la
    // sua apertura è un saluto, non un errore. Solo una sedia inesistente rifiuta.
    if (!CABINET_SEATS.includes(seat as CabinetSeat)) {
      throw new Error(`minister_unavailable: nessuna sedia "${seat}" in questa seduta`);
    }
    const address = cabinet.addresses.find(candidate => candidate.seat === seat)
      ?? { seat: seat as CabinetSeat, label: SEAT_LABEL[seat as CabinetSeat], reads: '', items: [], opening: '' };
    const topic = JSON.stringify(situation ?? {});
    const baselines = this.persistedPolityHistoricalBaselines(this.mentionedNpcPolityIds([topic]));
    this.assertFenceValid(fence);
    const gameData = this.buildGameData();
    gameData.polityHistoricalBaselines = baselines;
    const vars = new PromptBuilder(gameData).buildVariables();
    const world = buildMinisterWorldContext({ vars, worldName: vars.WORLD_NAME, seat, signedActs: renderSignedActs(this.getVerifiedWorldSnapshot()), concerns: renderRealityConcerns(this.getVerifiedWorldSnapshot()), historicalBaseline: renderPolityHistoricalBaselines(gameData.polityHistoricalBaselines, seat), historicalSheet: gameData.historicalSheet });
    let memory = '';
    if (getJevConfig().enabled) {
      const { buildMinisterContext } = await import('./core/government/jev/jev-memory.service');
      const { sections } = buildMinisterContext({
        scope: this.ministerMemoryScopeFor(seat), query: address.items.map(item => item.need).join(' '),
        asOf: { gameDate: this.getCurrentDate(), turn: this.getCurrentTurn() },
      });
      memory = [sections.strategicMemory, sections.relevantPast, sections.unresolved].filter(Boolean).join('\n\n');
    } else {
      memory = memorySection(this.ministerMemoryFor(seat));
    }
    const brief = buildMinisterOpeningBrief(address.seat, world, address.items, memory, situation);
    const result = await renderMinisterOpening(brief, async (prompt, openingSignal) => {
      const response = await this.llm.generate('advisor', 'Parli personalmente come il ministro indicato. Solo narrativa, nessuna direttiva.', prompt,
        { temperature: 0.5, signal: openingSignal });
      return String(response.content ?? '');
    }, signal);
    // Una risposta arrivata dopo cambio di ramo/turno non deve aprire la nuova seduta.
    this.assertFenceValid(fence);
    return { ...result, reply: this.guardVerifiedProse(result.reply), seat, narrativeOnly: true as const, persistMemory: false as const, allowDirectives: false as const };
  }


  /** Prosa del modello filtrata dal contesto verificato: niente asset, forze o
   * cambiamenti non registrati pubblicati come fatti. Blocco mirato, non un
   * controllo universale di veridicità. */
  private guardVerifiedProse(text: string): string {
    return guardRealityAdvisorOutput(this.advisorContext(), text);
  }

  /** Dialogo col Presidente: briefing della sedia e provider del Consulente. */
  async getMinisterReply(
    seat: string,
    message: string,
    history: any[] = [],
    signal?: AbortSignal,
  ): Promise<{ reply: string; seat: string; issues: CouncilIssue[]; forceOrder?: ForceOrderPreview }> {
    if (this.hasActiveRun()) throw new SimulationInProgressError();
    // P0 Consigliere di guerra — ordini e domande sulle forze passano dal
    // motore: nessun atto narrativo, nessun numero inventato, nessuna proposta
    // in Tavola quando il Presidente ha solo chiesto «quanti uomini ho».
    if (seat === 'guerra') {
      if (isForceStateQuestion(message)) {
        return { reply: this.ministerForceStateReply(), issues: [], seat };
      }
      const intent = parseForceIntent(message);
      if (intent) {
        const preview = this.military.previewForceIntent(intent, { focusUnitId: this.ministerForceFocus.get(seat) || null });
        if (preview.focusUnitId) this.ministerForceFocus.set(seat, preview.focusUnitId);
        return { reply: this.renderForceOrderReply(preview), issues: [], seat, forceOrder: preview };
      }
      // Sembra un ordine sui reparti ma non è risolvibile: il ministro lo dice
      // e chiede i nomi esatti. Nessun atto in prosa che la cronaca narrerebbe
      // come eseguito.
      if (looksLikeForceOrder(message)) {
        const units = (this.military.getArsenal().unitDetails || []) as Array<{ name: string; personnel: number }>;
        const list = units.slice(0, 16).map(unit => `• ${unit.name} — ${Math.round(unit.personnel).toLocaleString('it-IT')} uomini`).join('\n');
        return {
          reply: `Non riesco a tradurre l’ordine in un’operazione del motore Forze: mi servono i nomi esatti dei reparti.\n\nReparti esistenti:\n${list || '• nessun reparto'}\n\nEsempi: «Fondi 1ª e 2ª Brigata corazzata», «Fondi la 3ª Brigata nella 1ª Brigata», «Concentra tutte le forze terrestri in una divisione». Nessun atto è stato preparato.`,
          issues: [], seat,
        };
      }
      // Domanda o discussione libera: il ministro parla, ma i numeri delle forze
      // li legge dal motore. Niente «riserve a zero» con 161.000 riservisti.
      message = `${message}\n\n[Fatti Forze verificati dal motore — usa solo questi numeri sulle forze] ${this.forceFactsLine()}`;
    }
    const fence = this.fenceContext();
    const cabinet = readCabinetSession({
      gameId: this.id,
      branchId: fence.branchId,
      playerPolityId: this.playerPolityId,
      government: this.getGovernment(),
      account: this.getNationalAccounts()[this.playerPolityId],
      snapshot: this.getVerifiedWorldSnapshot(),
    });
    const address = this.consultableMinisterAddress(cabinet, seat);
    const selective = getJevConfig().enabled;
    if (selective) {
      // WS-JEV-W4 — Lo stato verificato va al context builder come sezione a sé:
      // la domanda resta l'unico messaggio del giocatore, e la cronologia non
      // viene più duplicata nel suffisso.
      const { question, request } = this.ministerSelectiveFrom(address, message);
      const text = await this.getAdvisorUnchecked(question, history, signal, request, address.seat);
      this.assertFenceValid(fence);
      const parsed = parseAdvisorResponse(this.getVerifiedWorldSnapshot(), this.guardVerifiedProse(this.publicMinisterText(text, seat)), 'minister', { includeDeterministicSituations: false });
      return { reply: parsed.reply, issues: parsed.issues, seat };
    }
    const question = this.ministerPromptFor(address, message, true);
    const text = await this.getAdvisorUnchecked(question, history, signal, undefined, address.seat);
    this.assertFenceValid(fence);
    const parsed = parseAdvisorResponse(this.getVerifiedWorldSnapshot(), this.guardVerifiedProse(this.publicMinisterText(text, seat)), 'minister', { includeDeterministicSituations: false });
    return { reply: parsed.reply, issues: parsed.issues, seat };
  }

  /**
   * Risposta deterministica alla domanda di stato: uomini (terra, marina, aria),
   * riserva, massimo richiamabile, tetto, deposito e posizioni. Nessuna proposta
   * in Tavola: il Presidente ha chiesto, non ordinato.
   */
  private ministerForceStateReply(): string {
    const arsenal = this.military.getArsenal();
    const manpower = arsenal.manpower as unknown as {
      activePersonnel: number; reservePersonnel: number; availableReserve: number;
      totalMilitaryPool: number; mobilizationCap: number; mobilizationHeadroom: number;
      formations: number; menPerFormation: number;
    };
    const personnel = arsenal.personnel as unknown as { land: number; navy: number; air: number };
    const units = (arsenal.unitDetails || []) as Array<{ id: string; name: string; personnel: number; regionName?: string | null; status?: string; order?: string }>;
    const names = new Map((arsenal.catalog || []).map((item: { id: string; name: string }) => [item.id, item.name]));
    const fmt = (value: number) => Math.round(value).toLocaleString('it-IT');
    const totalUnderArms = Math.round(personnel.land + personnel.navy + personnel.air);
    const depot = Object.entries(arsenal.stockpile || {})
      .map(([id, quantity]) => ({ label: names.get(id) || id, quantity: Math.round(Number(quantity) || 0) }))
      .filter(item => item.quantity > 0)
      .sort((a, b) => b.quantity - a.quantity);
    const assigned = Object.entries(arsenal.assigned || {})
      .map(([id, quantity]) => ({ label: names.get(id) || id, quantity: Math.round(Number(quantity) || 0) }))
      .filter(item => item.quantity > 0)
      .sort((a, b) => b.quantity - a.quantity);
    const land = units.filter(unit => !/marina|navale|flotta/i.test(unit.name));
    const navy = units.filter(unit => /marina|navale|flotta/i.test(unit.name));
    const positions = units.slice(0, 24).map(unit =>
      `«${unit.name}» — ${fmt(unit.personnel)} uomini — ${unit.regionName || 'provincia non registrata'}${unit.status === 'destroyed' ? ' (distrutto)' : ''}`);
    return [
      `Uomini sotto le armi: ${fmt(totalUnderArms)} (terra ${fmt(personnel.land)}, marina ${fmt(personnel.navy)}, aria ${fmt(personnel.air)}).`,
      `Riserva addestrata disponibile: ${fmt(manpower.availableReserve)}; massimo richiamabile (bacino): ${fmt(manpower.totalMilitaryPool)}; tetto di richiamo simultaneo: ${fmt(manpower.mobilizationCap)} (ancora ${fmt(manpower.mobilizationHeadroom)}).`,
      `Reparti: ${units.length} (terra ${land.length}, marina ${navy.length}); organico d’epoca ${fmt(manpower.menPerFormation)} uomini per formazione.`,
      depot.length > 0
        ? `Deposito: ${depot.map(item => `${fmt(item.quantity)} × ${item.label}`).join(', ')}.`
        : 'Deposito: nessun pezzo in magazzino.',
      assigned.length > 0
        ? `Assegnato ai reparti: ${assigned.map(item => `${fmt(item.quantity)} × ${item.label}`).join(', ')}.`
        : 'Assegnato ai reparti: nessun pezzo registrato.',
      positions.length > 0 ? `Posizioni:\n${positions.join('\n')}` : 'Posizioni: nessun reparto registrato.',
      ...this.recentForceReceiptsLines(),
      'Se vuoi un ordine, dimmi cosa creare, fondere, spostare o richiamare: il motore lo valida su riserva, deposito e province prima di applicarlo.',
    ].join('\n\n');
  }

  /** Ultimi ordini di forza dal registro: eseguiti con costo, respinti con causa. */
  private recentForceReceiptsLines(): string[] {
    let receipts: ForceReceipt[] = [];
    try { receipts = forceReceiptRepository.list(this.id, 5); } catch { return []; }
    if (receipts.length === 0) return [];
    const label: Record<ForceReceipt['status'], string> = { eseguito: '✓ eseguito', in_corso: '⏳ in corso', parziale: '⚠️ parziale', respinto: '⛔ respinto' };
    return [`Ultimi ordini (registro):\n${receipts.map(receipt => `• ${receipt.gameDate} — ${receipt.title}: ${label[receipt.status]}. ${receipt.summary}${receipt.costMld > 0 ? ` Costo ${receipt.costMld.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} mld.` : ''}`).join('\n')}`];
  }

  /** Una riga di fatti Forze letti dal motore, per la prosa del ministro. */
  private forceFactsLine(): string {
    try {
      const arsenal = this.military.getArsenal();
      const manpower = arsenal.manpower as unknown as { availableReserve: number; reservePersonnel: number; mobilizedPersonnel: number; mobilizationHeadroom: number; totalMilitaryPool: number };
      const personnel = arsenal.personnel as unknown as { land: number; navy: number; air: number } | undefined;
      const fmt = (value: number) => Math.round(Number(value) || 0).toLocaleString('it-IT');
      const underArms = personnel ? personnel.land + personnel.navy + personnel.air : 0;
      const units = (arsenal.unitDetails || []).length;
      return `uomini in armi ${fmt(underArms)}; riserva addestrata ${fmt(manpower.reservePersonnel)} (disponibile ${fmt(manpower.availableReserve)}); richiamati in servizio ${fmt(manpower.mobilizedPersonnel)}; ancora richiamabili ${fmt(manpower.mobilizationHeadroom)}; bacino ${fmt(manpower.totalMilitaryPool)}; reparti ${fmt(units)}.`;
    } catch {
      return 'non disponibili: non citare numeri sulle forze.';
    }
  }

  /** Risposta dell'ordine: sintesi del piano e blocco esplicito, mai silenzioso. */
  private renderForceOrderReply(preview: ForceOrderPreview): string {
    const fmt = (value: number) => Math.round(value).toLocaleString('it-IT');
    const fmtRow = (row: ForceOrderPreview['rows'][number], value: number) => row.unit === 'mld'
      ? value.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
      : fmt(value);
    const lines: string[] = [preview.summary];
    if (preview.blockers.length > 0) {
      lines.push(`Non posso eseguirlo così:\n${preview.blockers.map(item => `• ${item}`).join('\n')}`);
      if (preview.suggested && preview.suggested.length > 0) {
        lines.push('Posso applicare la correzione ai limiti reali: controlla l’anteprima e conferma.');
      }
    } else {
      lines.push('Anteprima PRIMA → DOPO:\n' + preview.rows
        .map(row => `• ${row.label}: ${fmtRow(row, row.before)} → ${fmtRow(row, row.after)}${row.unit === 'mld' ? ' mld' : ''}`)
        .join('\n'));
      const cost = Number(preview.costMld ?? 0);
      const timing = this.forceTimingLabel(preview);
      lines.push(`Costo: ${cost > 0 ? `${cost.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} mld` : '0'} · ${timing[0].toUpperCase()}${timing.slice(1)}.`);
      if (preview.notes.filter(Boolean).length > 0) lines.push(preview.notes.filter(Boolean).join('\n'));
    }
    const executable = preview.operations.length > 0 ? preview.operations : (preview.suggested ?? []);
    const text = this.military.forceOperationsText(executable);
    if (text) {
      lines.push(`Ordine da firmare: «${text}»`);
      const decision = {
        op: 'update-proposal',
        objective: `Ordine di forza: ${preview.title}`,
        // Senza punto finale: la bozza dell'atto ne aggiunge uno («…immediato)..»).
        changes: [{ label: 'Ordine di forza', value: text.replace(/[.]+$/, ''), kind: 'other', source: 'minister', status: 'proposed' }],
      };
      lines.push('```decision\n' + JSON.stringify(decision) + '\n```');
    }
    if (preview.blockers.length === 0) lines.push('Nessuna modifica è ancora avvenuta: firma l’ordine e avanza il tempo per applicarlo.');
    return lines.join('\n\n');
  }

  /** P1 — Richiamo dal bacino: anteprima (dry) ed esecuzione, stessa funzione della chat. */
  previewForceRecall(men: number): ForceOrderPreview {
    return this.military.previewForceIntent({ kind: 'recall', men });
  }

  recallForceReserves(men: number) {
    const outcome = this.military.recallReserves(men);
    if (outcome.applied && !outcome.blocked) {
      const cost = (outcome.rows as ForceOrderRow[]).find(row => row.label === 'Costo del richiamo')?.after ?? 0;
      this.recordForceReceipt({
        source: 'forze', status: 'eseguito', title: 'Richiamo dal bacino', summary: outcome.note,
        rows: outcome.rows as ForceOrderRow[], costMld: cost, timing: 'effetto immediato',
      });
    }
    return outcome;
  }

  /** Esegue le operazioni confermate dalla chat: stessa transazione del motore. */
  executeForceOperations(operations: ForceOperation[], source: ForceReceiptSource = 'chat') {
    const result = this.military.executeForceOperations(operations);
    if (result.applied && result.focusUnitId) {
      this.ministerForceFocus.set('guerra', result.focusUnitId);
    }
    if (result.applied || result.blocked) {
      const cost = this.forceCostOf(result.rows);
      this.recordForceReceipt({
        source,
        status: result.blocked ? (result.receipts.length > 0 ? 'parziale' : 'respinto') : 'eseguito',
        title: this.forceReceiptTitle(operations),
        summary: result.blocked
          ? `${result.blockedReason || 'Operazione interrotta.'}${result.receipts.length > 0 ? ` Già applicato: ${result.receipts.join(' ')}` : ''}`
          : result.receipts.filter(Boolean).join(' '),
        rows: result.rows, costMld: cost, timing: this.forceTimingOf(operations, result.rows),
      });
    }
    return result;
  }

  /** Data in italiano: «2000-01-01» → «1 gennaio 2000». */
  private italianDate(iso: string): string {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    if (!match) return String(iso || '');
    const months = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
    const month = months[Number(match[2]) - 1] || match[2];
    return `${Number(match[3])} ${month} ${match[1]}`;
  }

  /** Costo addebitato letto dalle righe del motore: richiamo + cassa spesa (marce). */
  private forceCostOf(rows: ForceOrderRow[]): number {
    const recall = rows.filter(row => row.label === 'Costo del richiamo').reduce((sum, row) => sum + row.after, 0);
    const cash = rows.filter(row => row.label === 'Cassa').reduce((sum, row) => sum + Math.max(0, row.before - row.after), 0);
    return Math.round((recall + cash) * 1000) / 1000;
  }

  /** Registro degli ordini di forza: ricevute persistenti, più recenti prima. */
  forceReceipts(limit = 50): ForceReceipt[] {
    return forceReceiptRepository.list(this.id, limit);
  }

  private forceReceiptTitle(operations: ForceOperation[]): string {
    const labels: Record<string, string> = {
      create: 'Nuova divisione', merge: 'Fusione di reparti', mergeMany: 'Fusione di reparti', split: 'Divisione di un reparto',
      dissolve: 'Scioglimento', rename: 'Rinomina', reallocate: 'Riassegnazione', establishment: 'Organico autorizzato', move: 'Movimento',
      reinforce: 'Rinforzo', reequip: 'Riequipaggiamento', produce: 'Produzione', recall: 'Richiamo dal bacino',
    };
    const unique = [...new Set(operations.map(operation => labels[operation.op] || 'Ordine di forza'))];
    return unique.join(' · ') || 'Ordine di forza';
  }

  /** Durata reale dell'operazione, detta in chiaro. */
  private forceTimingOf(operations: ForceOperation[], rows: ForceOrderRow[] = []): string {
    const march = rows.find(row => row.label === 'Durata stimata');
    if (operations.some(operation => operation.op === 'move')) {
      return march ? `partenza immediata, arrivo in ${Math.round(march.after)} giorni` : 'partenza immediata, arrivo a marcia compiuta';
    }
    if (operations.some(operation => operation.op === 'produce' && operation.mode === 'build')) {
      return 'dal prossimo ciclo mensile, fino alla consegna';
    }
    return 'effetto immediato';
  }

  private forceTimingLabel(preview: ForceOrderPreview): string {
    if (preview.kind === 'move') return preview.timeDays ? `partenza immediata, arrivo in ${preview.timeDays} giorni` : 'partenza immediata';
    if (preview.kind === 'produce' && preview.timeDays === null) return 'dal prossimo ciclo mensile, fino alla consegna';
    return 'effetto immediato all’esecuzione dell’atto';
  }

  /**
   * Ricevuta persistente + cronaca. La cronaca (turno successivo) riporta solo
   * operazioni avvenute; un ordine respinto resta nel registro e il motivo
   * arriva al Presidente, ma non diventa notizia.
   */
  private recordForceReceipt(input: {
    source: ForceReceiptSource; status: ForceReceiptStatus; title: string; summary: string;
    rows: ForceOrderRow[]; costMld: number; timing: string;
  }): ForceReceipt | null {
    try {
      return forceReceiptRepository.add(this.id, {
        gameDate: this.state.currentDate,
        turn: this.state.currentTurn,
        source: input.source,
        status: input.status,
        title: input.title,
        summary: input.summary,
        rows: input.rows.map(row => ({ label: row.label, before: row.before, after: row.after, unit: row.unit })),
        costMld: Math.round((Number(input.costMld) || 0) * 1000) / 1000,
        timing: input.timing,
      });
    } catch (error) {
      console.warn('[GameSession] Ricevuta dell’ordine di forza non registrata:', error);
      return null;
    }
  }

  /**
   * Voci di cronaca delle operazioni Forze avvenute e non ancora riportate.
   * Si chiama DENTRO la transazione che persiste il turno: se il turno fallisce
   * il rollback riporta le ricevute a «non ancora in cronaca» e nessuna voce
   * va persa né viene scritta due volte.
   */
  claimForceChronicle(turn: number): Array<{ id: string; date: string; headline: string; detail: string }> {
    let receipts: ForceReceipt[] = [];
    try {
      receipts = forceReceiptRepository.unchronicled(this.id);
    } catch (error) {
      console.warn('[GameSession] Cronaca delle forze non disponibile:', error);
      return [];
    }
    if (receipts.length === 0) return [];
    forceReceiptRepository.markChronicled(this.id, receipts.map(receipt => receipt.id), turn);
    return receipts.map(receipt => forceChronicleEvent(receipt));
  }

  /**
   * P0.1b — L'involucro tecnico del provider non è un intervento: si decodifica
   * QUI, prima di `parseAdvisorResponse`, così le direttive validate dentro il
   * `message` (proposta compresa) non vengono lette come JSON spezzato.
   */
  private publicMinisterText(text: string, seat: string): string {
    const publicText = governmentReplyText(text);
    if (publicText === null) throw new MinisterReplyUnusableError(seat);
    return publicText;
  }

  /**
   * WS-MINISTER-UX-05 — La memoria della sedia, con il mandato derivato
   * SERVER-SIDE dal governo in carica (mai dal label del client). Con memoria
   * vuota l'elenco è vuoto e il briefing resta identico a prima.
   */
  private consultableMinisterAddress(cabinet: CabinetSession, seat: string): CabinetAddress {
    if (!CABINET_SEATS.includes(seat as CabinetSeat)) throw new Error(`minister_unavailable: nessuna sedia "${seat}" in questa seduta`);
    const known = seat as CabinetSeat;
    return cabinet.addresses.find(address => address.seat === known)
      ?? { seat: known, label: SEAT_LABEL[known], reads: SEAT_READS[known], items: [], opening: '' };
  }

  private ministerMemoryScopeFor(seat: string): MinisterMemoryScope {
    const fence = this.fenceContext();
    const mandate = mandateFor(seat as any, this.getGovernment(), this.getPlayer()?.polityId ?? null);
    const scope: MinisterMemoryScope = {
      gameId: this.id,
      branchId: fence.branchId,
      seat: seat as MinisterMemoryScope['seat'],
      mandate,
    };
    return scope;
  }

  private ministerMemoryFor(seat: string): MinisterMemory {
    const scope = this.ministerMemoryScopeFor(seat);
    // `listMemory` torna le righe; `briefingFor`/`memorySection` vogliono la
    // memoria **con** il suo scope. Senza questo incarto `memory.records` è
    // `undefined` e la composizione del prompt del ministro va in TypeError.
    return { scope, records: ministerMemoryRepository.listMemory(scope) };
  }

  /**
   * Il testo che il modello vede quando si parla con un ministro: il briefing
   * della sua sedia, poi la domanda. In un punto solo, perché lo usano la
   * richiesta normale e quella in streaming — due copie divergerebbero.
   */
  private ministerPromptFor(address: any, message: string, includeLegacyMemory = true): string {
    const memory = includeLegacyMemory ? this.ministerMemoryFor(address.seat) : undefined;
    const briefing = briefingFor(address, { voices: [], headline: '', canonicalMutation: false }, memory);
    // Il briefing precede la domanda: il modello parla DELLA sua sedia, non in
    // generale. E la domanda vuota diventa l'apertura del ministro, così la chat
    // si apre su un fatto.
    const question = message.trim() || openingMessage(briefing, address.items);
    return `${briefing.context}\n\n---\n\n${question}`;
  }

  /** W4 — la parte selettiva: solo la domanda, con lo stato verificato a parte. */
  private ministerSelectiveFrom(address: any, message: string)
    : { question: string; request: { scope: MinisterMemoryScope; query: string; verifiedState: string } } {
    const briefing = briefingFor(address, { voices: [], headline: '', canonicalMutation: false }, undefined);
    const question = message.trim() || openingMessage(briefing, address.items);
    return {
      question,
      request: { scope: this.ministerMemoryScopeFor(address.seat), query: message, verifiedState: briefing.context },
    };
  }

  private ministerSelectiveFor(seat: string, message: string): { question: string; scope: MinisterMemoryScope; verifiedState: string } {
    const fence = this.fenceContext();
    const cabinet = readCabinetSession({
      gameId: this.id,
      branchId: fence.branchId,
      playerPolityId: this.playerPolityId,
      government: this.getGovernment(),
      account: this.getNationalAccounts()[this.playerPolityId],
      snapshot: this.getVerifiedWorldSnapshot(),
    });
    const address = this.consultableMinisterAddress(cabinet, seat);
    const { question, request } = this.ministerSelectiveFrom(address, message);
    return { question, scope: request.scope, verifiedState: request.verifiedState };
  }

  /** Il briefing di una sedia, a partire dal suo nome. Per lo streaming. */
  private ministerPrompt(seat: string, message: string, includeLegacyMemory = true): string {
    const fence = this.fenceContext();
    const cabinet = readCabinetSession({
      gameId: this.id,
      branchId: fence.branchId,
      playerPolityId: this.playerPolityId,
      government: this.getGovernment(),
      account: this.getNationalAccounts()[this.playerPolityId],
      snapshot: this.getVerifiedWorldSnapshot(),
    });
    const address = this.consultableMinisterAddress(cabinet, seat);
    return this.ministerPromptFor(address, message, includeLegacyMemory);
  }

  /**
   * Streaming-вариант советника (Этап 3): токены приходят в onToken
   * (число символов накопленного ответа), возвращается полный текст.
   */
  /**
   * P02-bis — Parlare con un ministro, in streaming.
   *
   * Stesso percorso del Consulente (`getAdvisorStreamWithPrompts`), ma il
   * contesto è la sedia: il testo che il modello vede è il briefing della
   * competenza, come nella versione non in streaming. La chat del Governo deve
   * avere la stessa esperienza di quella del Consulente — la richiesta
   * dell'autore: «io la vorrei come quella del consulente».
   */
  async getMinisterStream(
    seat: string,
    message: string,
    history: any[] = [],
    onToken: (chars: number) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    if (this.hasActiveRun()) throw new SimulationInProgressError();
    const correction = verifiedRequestCorrection(this.getVerifiedWorldSnapshot(), message);
    if (correction) return correction;
    const baselines = this.persistedPolityHistoricalBaselines(this.mentionedNpcPolityIds([message]));
    const gameData = this.buildGameData();
    gameData.polityHistoricalBaselines = baselines;
    gameData.advisorContext = this.advisorContext(message);
    if (CABINET_SEATS.includes(seat as CabinetSeat)) gameData.ministerDialogueSeat = seat;
    if (getJevConfig().enabled) {
      const { question, scope, verifiedState } = this.ministerSelectiveFor(seat, message);
      gameData.ministerMemoryRequest = { scope, query: message, verifiedState };
      return this.guardVerifiedProse(await this.gameController.getAdvisorStreamWithPrompts(gameData, question, history, onToken, signal));
    }
    const prompt = this.ministerPrompt(seat, message, true);
    return this.guardVerifiedProse(await this.gameController.getAdvisorStreamWithPrompts(gameData, prompt, history, onToken, signal));
  }

  async getAdvisorStream(message: string, history: any[] = [], onToken: (chars: number) => void): Promise<string> {
    // F04 passo 3: stessa politica del non-streaming (409 durante un run).
    if (this.hasActiveRun()) throw new SimulationInProgressError();
    const correction = verifiedRequestCorrection(this.getVerifiedWorldSnapshot(), message);
    if (correction) return correction;
    const gameData = this.buildGameData();
    gameData.polityHistoricalBaselines = this.persistedPolityHistoricalBaselines(this.mentionedNpcPolityIds([message]));
    gameData.advisorContext = this.advisorContext(message);
    const text = await this.gameController.getAdvisorStreamWithPrompts(gameData, message, history, onToken);
    // Public text has no fenced blocks, but concrete proposals remain visible.
    // Un briefing pax può superare le otto questioni della chat: il cap sale.
    return advisorReplyWithProposals(parseAdvisorResponse(this.getVerifiedWorldSnapshot(), text, 'advisor', { includeDeterministicSituations: false, ...(isAdvisorBriefingRequest(message) ? { maxIssues: MAX_BRIEFING_COUNCIL_ISSUES } : {}), strategicContext: gameData.advisorContext }));
  }

  // =========================================================================
  // F04 passo 3 — fencing ramo/revisione per chat e advisor
  // =========================================================================

  /** Cattura ramo/revisione all'inizio di una richiesta conversazionale. */
  fenceContext(): { branchId: string | null; revision: number } {
    return { branchId: gameRepository.getHeadBranch(this.id), revision: gameRepository.getWorldRevision(this.id) };
  }

  /** Verifica la validità del fence PRIMA di qualsiasi write-back. */
  private assertFenceValid(fence: { branchId: string | null; revision: number }): void {
    if (this.hasActiveRun()) throw new SimulationInProgressError();
    const current = this.fenceContext();
    if (current.branchId !== fence.branchId || current.revision !== fence.revision) {
      throw new ContextChangedError(fence.branchId, fence.revision);
    }
  }

  // =========================================================================
  // Pending Actions Queue (Phase 2)
  // =========================================================================

  /** Registra le righe outbox nella transazione canonica (implementazione in OutboxService). */
  private enqueueOutboxRows(
    runId: string,
    checkpointId: string,
    revision: number,
    turn: number,
    rows: Array<{ id: string; date: string; headline: string; detail?: string; source: string; sourceActionIds?: string[]; regionIds?: string[] }>,
  ): void {
    this.outbox.enqueueOutboxRows(runId, checkpointId, revision, turn, rows);
  }

  /** Pubblica gli eventi outbox già committati (implementazione in OutboxService). */
  publishPendingOutbox(limit = 200): number {
    return this.outbox.publishPendingOutbox(limit);
  }

  /** Add action to pending queue (implementazione in OrderExecutionService). */
  queueAction(text: string, workOrder?: import('./game/OrderExecutionService').PendingWorkOrder): PendingAction {
    return this.orders.enqueue(text, workOrder);
  }

  /** G24 — anteprima riformulata di un ordine (implementazione nel servizio). */
  async enhanceAction(text: string): Promise<{ original: string; enhanced: string }> {
    return this.orders.enhanceAction(text);
  }

  /** G4-B — verifica fattibilità da testo libero (sola lettura). */
  async checkFeasibility(text: string): Promise<OrderAssessment> {
    return this.orders.checkFeasibility(text);
  }

  /** G4-B/G4-D — assessment + stima costi in un solo percorso LLM. */
  async checkFeasibilityWithCosts(text: string): Promise<{
    assessment: OrderAssessment; costs: CostEstimate;
    workDeclaration?: import('./game/OrderExecutionService').WorkDeclaration;
  }> {
    return this.orders.checkFeasibilityWithCosts(text);
  }

  /** Get all pending actions */
  getPendingActions(): PendingAction[] {
    return this.orders.getPendingActions();
  }

  getQueueVersion(): number {
    return this.orders.getQueueVersion();
  }

  /** Risoluzione canonica degli esiti LLM per actionId (implementazione nel servizio). */
  private outcomesByActionId(
    actions: PendingAction[],
    outcomes: ActionOutcome[] | undefined,
    convertedActions: ConvertedAction[] | undefined,
  ): Map<string, ActionOutcome> {
    return this.orders.outcomesByActionId(actions, outcomes, convertedActions);
  }

  /** Rimuove dalla coda un ordine non ancora avviato. */
  removePendingAction(actionId: string): boolean {
    return this.orders.removePendingAction(actionId);
  }

  /** Modifica il testo di un ordine ancora in coda (implementazione nel servizio). */
  updatePendingAction(actionId: string, newText: string): PendingAction | null {
    return this.orders.updatePendingAction(actionId, newText);
  }

  /** Clear completed actions from queue */
  clearCompletedActions(): void {
    this.orders.clearCompletedActions();
  }

  /**
   * Process a single queued action. This remains for compatibility with the
   * legacy endpoint; every normal time jump must use the batch method below.
   */
  async processNextAction(jumpDays: number = 30): Promise<PendingAction | null> {
    const result = await this.withLock(async () => {
      this.assertPlayable();
      if (this.pausedRun) throw new SimulationPausedError(this.pausedRun.runId);
      const action = this.orders.queue().find(item => item.status === 'pending');
      if (!action) return [];
      return this._processActionBatchUnlocked(jumpDays, [action]);
    });
    if (result === null) throw new SimulationInProgressError();
    if (!Array.isArray(result)) return null; // §9.3: il run è in pausa su un checkpoint per-evento
    this.autoSaveAfterAdvance(result);
    return result[0] || null;
  }

  /** Simula il salto per tutti gli ordini in coda (implementazione in TurnPipelineService). */
  async processAllPendingActions(
    jumpDays: number = 30,
    idempotencyKey?: string,
  ): Promise<PendingAction[] | PausedBatchResult | CompletedBatchResult> {
    const result = await this.turnPipeline.processAllPendingActions(jumpDays, idempotencyKey);
    return this.autoSaveAfterAdvance(result);
  }

  /** Simula un salto senza nuovi ordini (implementazione in TurnPipelineService). */
  async processWorldAdvance(
    jumpDays: number = 30,
    idempotencyKey?: string,
  ): Promise<TurnResultRecord | PausedBatchResult | CompletedBatchResult | null> {
    const result = await this.turnPipeline.processWorldAdvance(jumpDays, idempotencyKey);
    return this.autoSaveAfterAdvance(result);
  }

  /**
   * Simulate one time interval for all selected orders. A batch deliberately
   * has one date range, one LLM simulation and one turn: processing N queued
   * orders must never advance the clock N times.
   *
   * This private method assumes that the caller owns `withLock`.
   */
  /**
   * P0 Consigliere di guerra — un atto firmato che ordina uomini, reparti o
   * pezzi non è prosa: si applica **qui**, prima del run narrativo, con le
   * stesse operazioni della UI «Organizza forze». Gli atti così eseguiti non
   * ricevono il costo generico (47,42 mld / 120 giorni): il motore sa quanto
   * costa e quanto muove, e ogni blocco resta scritto in italiano.
   */
  private applySignedForceOrders(actions: PendingAction[]): { remaining: PendingAction[]; notes: string[] } {
    const remaining: PendingAction[] = [];
    const notes: string[] = [];
    const operative = (sentence: string) => /\d/.test(sentence) || /[«»]/.test(sentence)
      || /\b(divisione|divisioni|brigata|brigate|reggimento|unità|formazione|reparto|reparti|armata|forze)\b/i.test(sentence);
    const fmtRow = (row: ForceOrderRow, value: number) => row.unit === 'mld'
      ? value.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
      : Math.round(value).toLocaleString('it-IT');
    for (const action of actions) {
      const sentences = forceActSentences(action.text);
      const parsed = sentences.map(sentence => ({ sentence, intent: parseForceIntent(sentence) }));
      const orders = parsed.filter(item => item.intent && item.intent.kind !== 'state' && operative(item.sentence));
      const unresolved = parsed.filter(item => !orders.includes(item) && looksLikeForceOrder(item.sentence));
      // Un atto che parla di reparti non arriva MAI al run narrativo: se il
      // motore non lo sa eseguire, si respinge con la causa. Lasciarlo al
      // narratore è il modo in cui la cronaca raccontava una divisione che in
      // Forze non esisteva (e pagava una stima generica).
      if (orders.length === 0 && unresolved.length === 0) {
        if (isMilitaryOrderText(action.text)) {
          this.orders.removePendingAction(action.id);
          const reason = `è un ordine sulle forze, ma il motore non sa tradurlo in un’operazione sui reparti. Indica i nomi esatti (es. «Fondi 1ª e 2ª Brigata corazzata»).`;
          notes.push(`⛔ Ordine non eseguito — «${action.text}»: ${reason}`);
          this.recordForceReceipt({
            source: 'atto', status: 'respinto', title: 'Ordine di forza respinto',
            summary: reason, rows: [], costMld: 0, timing: 'nessun effetto',
          });
          this.broadcast('action_voided', {
            turn: this.state.currentTurn,
            action: this.publicText(action.text),
            reason,
            polityName: this.publicPolityName(this.playerPolityId),
          });
          continue;
        }
        remaining.push(action);
        continue;
      }
      // Da qui l'atto è un ordine di forza: o lo esegue il motore, o è respinto.
      // Non entra mai nel run narrativo, quindi niente costo generico e niente
      // cronaca di un'operazione che non è avvenuta.
      this.orders.removePendingAction(action.id);
      const reject = (reason: string) => {
        notes.push(`⛔ Ordine non eseguito — «${action.text}»: ${reason}`);
        this.recordForceReceipt({ source: 'atto', status: 'respinto', title: 'Ordine di forza respinto', summary: reason, rows: [], costMld: 0, timing: 'nessun effetto' });
        this.broadcast('action_voided', {
          turn: this.state.currentTurn,
          action: this.publicText(action.text),
          reason,
          polityName: this.publicPolityName(this.playerPolityId),
        });
      };
      if (unresolved.length > 0) {
        reject(`il motore non sa eseguire «${unresolved.map(item => item.sentence).join(' ')}». Riformula con i nomi esatti dei reparti (es. «Fondi 1ª e 2ª Brigata corazzata»).`);
        continue;
      }
      const rows: ForceOrderRow[] = [];
      const receipts: string[] = [];
      const operations: ForceOperation[] = [];
      let failure: string | null = null;
      for (const { intent } of orders) {
        try {
          const preview = this.military.previewForceIntent(intent as ForceIntent, { focusUnitId: this.ministerForceFocus.get('guerra') || null });
          if (preview.operations.length === 0) { failure = preview.blockers.join(' ') || 'nessuna operazione applicabile.'; break; }
          const result = this.military.executeForceOperations(preview.operations);
          rows.push(...result.rows);
          receipts.push(...result.receipts.filter(Boolean));
          operations.push(...preview.operations);
          if (result.focusUnitId) this.ministerForceFocus.set('guerra', result.focusUnitId);
          if (result.blocked) { failure = result.blockedReason || 'operazione interrotta.'; break; }
        } catch (error) {
          // Un errore del motore non fa sparire l'atto in silenzio: resta la
          // ricevuta con la causa e quanto era già stato applicato.
          failure = `errore del motore Forze: ${error instanceof Error ? error.message : String(error)}`;
          break;
        }
      }
      if (failure && receipts.length === 0) { reject(failure); continue; }
      // La ricevuta è il diff letto dal motore, non la promessa dell'anteprima.
      const diff = rows.filter(row => row.before !== row.after).slice(0, 6)
        .map(row => `${row.label} ${fmtRow(row, row.before)} → ${fmtRow(row, row.after)}`)
        .join(' · ');
      const cost = this.forceCostOf(rows);
      this.recordForceReceipt({
        source: 'atto', status: failure ? 'parziale' : 'eseguito', title: this.forceReceiptTitle(operations),
        summary: failure ? `${receipts.join(' ')} Interrotto: ${failure}` : receipts.join(' '),
        rows, costMld: cost, timing: this.forceTimingOf(operations, rows),
      });
      notes.push(failure
        ? `⚠️ Ordine parzialmente eseguito — «${action.text}»: ${failure} Già applicato: ${receipts.join(' ')}${diff ? ` Verifica: ${diff}.` : ''}`
        : `⚑ Ordine eseguito — ${receipts.join(' ')}${diff ? ` Verifica: ${diff}.` : ''}`);
    }
    // Respinti e parziali restano nel riepilogo del turno (righe contabili, non
    // notizie): il Presidente legge la causa, la cronaca non narra l'operazione.
    // Gli eseguiti arrivano in cronaca dalla ricevuta, una volta sola.
    const unresolvedNotes = notes.filter(note => !note.startsWith('⚑'));
    if (unresolvedNotes.length > 0) this.pendingNationalNotes.push(...unresolvedNotes);
    return { remaining, notes };
  }

  /**
   * Anteprima dell'atto firmabile che contiene ordini di forza: costo, durata e
   * blocchi calcolati dal motore. È ciò che la Tavola mostra al posto della
   * stima generica. `null` = l'atto non è un ordine di forza.
   */
  previewForceAct(text: string): (ForceOrderPreview & { timing: string }) | null {
    const sentences = forceActSentences(text);
    const operative = (sentence: string) => /\d/.test(sentence) || /[«»]/.test(sentence)
      || /\b(divisione|divisioni|brigata|brigate|reggimento|unità|formazione|reparto|reparti|armata|forze)\b/i.test(sentence);
    const parsed = sentences.map(sentence => ({ sentence, intent: parseForceIntent(sentence) }));
    const orders = parsed.filter(item => item.intent && item.intent.kind !== 'state' && operative(item.sentence));
    const unresolved = parsed.filter(item => !orders.includes(item) && looksLikeForceOrder(item.sentence));
    if (orders.length === 0 && unresolved.length === 0) return null;
    const previews = orders.map(item => this.military.previewForceIntent(item.intent as ForceIntent, { focusUnitId: this.ministerForceFocus.get('guerra') || null }));
    const first = previews[0];
    const blockers = [
      ...previews.flatMap(preview => preview.blockers),
      ...unresolved.map(item => `Il motore non sa eseguire «${item.sentence}»: indica i nomi esatti dei reparti.`),
    ];
    const timeValues = previews.map(preview => preview.timeDays);
    const combined: ForceOrderPreview = {
      kind: first?.kind ?? 'merge',
      title: previews.map(preview => preview.title).join(' · ') || 'Ordine di forza',
      summary: previews.map(preview => preview.summary).join(' ') || blockers.join(' '),
      operations: previews.flatMap(preview => preview.operations),
      rows: previews.flatMap(preview => preview.rows),
      blockers,
      notes: previews.flatMap(preview => preview.notes).filter(Boolean),
      suggested: null,
      costMld: Math.round(previews.reduce((sum, preview) => sum + (preview.costMld ?? 0), 0) * 1000) / 1000,
      timeDays: timeValues.some(value => value === null) ? null : Math.max(0, ...timeValues.map(value => value ?? 0)),
    };
    const timing = previews.length > 0
      ? [...new Set(previews.map(preview => this.forceTimingLabel(preview)))].join('; ')
      : 'nessun effetto';
    return { ...combined, timing };
  }

  /** Lotto di ordini: orchestrazione (implementazione in TurnPipelineService). */
  private async _processActionBatchUnlocked(
    jumpDays: number,
    actions: PendingAction[],
    idempotencyKey?: string,
  ): Promise<PendingAction[] | PausedBatchResult | CompletedBatchResult> {
    return this.turnPipeline.processActionBatchUnlocked(jumpDays, actions, idempotencyKey);
  }

  async advanceDate(jumpDays: number = 30): Promise<{ newDate: string; newTurn: number }> {
    if (this.isStrictGame()) throw new Error('strict_legacy_path_forbidden: advanceDate');
    this.assertPlayable();
    // §9.3: un run in pausa possiede il turno: nemmeno il percorso legacy
    // può far avanzare il mondo dietro la finestra di lettura del giocatore.
    if (this.pausedRun) throw new SimulationPausedError(this.pausedRun.runId);
    // Validate BEFORE any mutation: an invalid horizon used to increment the
    // turn and then throw on an Invalid Date.
    const days = explicitDays(jumpDays);
    const periodStart = this.currentDate;
    const elapsedTurn = this.currentTurn;
    const newDate = addDays(periodStart, days);
    // Anche un salto di tempo puro è reversibile: se il collasso scatta qui,
    // il giocatore può tornare al turno precedente.
    this.saveRewindSnapshot();

    const tick = WorldStateEngine.advance(this.regions.values(), days, this.worldStateOptions());
    // Anche il salto di tempo applica i modificatori nazionali e il magazzino,
    // poi registra il punto storico: senza di esso il Dossier non potrebbe
    // mostrare come cresce o cala la tesoreria durante un salto.
    const tickAccounts = applyModifiersToAccounts(tick.accounts, polityId => this.modifiersFor(polityId));
    const resourceLines = this.advanceResources(days, tickAccounts, newDate);
    // Anche il salto puro pubblica il bilancio ordinario canonico (stessa
    // espressione del tick materiale), non il solo saldo primario del motore.
    const bulletinAccount = tickAccounts[this.playerPolityId]
      ? this.nationState.ordinaryBudgetAccount(tickAccounts[this.playerPolityId], this.playerPolityId, {
        stock: this.resourceStock(this.playerPolityId),
      })
      : undefined;
    const bulletin = WorldStateEngine.playerBulletin(bulletinAccount);
    this.currentTurn++;
    this.currentDate = newDate;
    this.refreshPeacetimePressures();
    // Un salto di tempo è comunque tempo che passa: la crisi avanza. I giorni
    // del periodo sono quelli realmente simulati (`days`), non il numero di
    // turni: al primo avanzamento di una partita è l'unica misura disponibile.
    this.evaluateCrisis(true, days);
    this.recordAccountSnapshot(newDate, tickAccounts);

    const id = shortId();
    // §5.11: la contabilità ordinaria non è una svolta della cronaca. Un salto a
    // tempo puro non produce dispacci contabili — sarebbe «avanzamento tecnico»,
    // che la SPEC vieta — ma non perde nulla: il bollettino e le righe materiali
    // restano nel riepilogo del turno, dove il Dossier li legge.
    const ledgerLines = [...(bulletin ? [`📊 ${bulletin}`] : []), ...resourceLines];
    const composed = composeDispatchLines([], ledgerLines);
    const result: TurnResultRecord = {
      id,
      turn: elapsedTurn,
      date: this.currentDate,
      narration: `Dal ${periodStart} al ${this.currentDate} non sono state impartite nuove direttive.`,
      countryResponse: '',
      events: composed.events,
      timelineEvents: composed.dispatches.map((dispatch, index) => ({
        id: `${id}-d${index}`,
        date: this.currentDate,
        headline: dispatch.title,
        detail: dispatch.body,
        source: 'world' as const,
      })),
    };
    this.results.push(result);
    gameRepository.addTurnResult({ ...result, gameId: this.id });
    gameRepository.updateTurnAndDate(this.id, this.currentTurn, this.currentDate);
    // The skip is only complete once its economic effects are on disk.
    await this.syncRegionsToDB();

    const changedRegions = tick.changedRegions.map(regionId => {
      const region = this.regions.get(regionId);
      if (!region) return null;
      return { id: region.id, owner: region.owner, color: region.color,
        population: region.population, gdp: region.gdp, militaryPower: region.militaryPower };
    }).filter(Boolean);
    this.broadcast('world_event', {
      narration: result.narration,
      events: result.events,
      eventDetails: result.timelineEvents,
      newTurn: this.currentTurn,
      newDate: this.currentDate,
      changedRegions,
    });

    console.log('[GameSession] Advanced date:', periodStart, '->', this.currentDate);
    return { newDate: this.currentDate, newTurn: this.currentTurn };
  }
}
