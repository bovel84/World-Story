/**
 * World Story — Prompt Builder
 * =========================
 * Сервис для построения переменных промптов
 */

import { PromptVariables, SimulationResult, SimulationEvent, ConvertedAction, AdvisorMessage, ActionOutcome, difficultyPromptBlock, normalizeDifficulty } from './prompts';
import {
  buildSimulationPrompt,
  buildConstrainedSimulationPrompt,
  buildAutoJumpInstruction,
  buildCausalityGuard,
  buildSimulationNarrativeContract,
  buildIncrementalOutputInstruction,
  extractCompleteJsonObjects,
  parseIncrementalSimulationRecord,
  parseIncrementalSimulationResponse,
  parseSimulationResponse,
  buildWorldPulsePrompt,
  parseWorldPulseResponse,
  validateWorldPulse,
  selectWorldPulseCandidates,
  buildWorldPulseContext,
  worldPulseChronicleFromVars,
  WORLD_PULSE_SYSTEM,
  WORLD_PULSE_MAX_CANDIDATES,
  type WorldPulseCandidate,
  type WorldPulseSelectionInput,
  type WorldPulseStoryline,
  type WorldPulseValidation,
} from './prompts/simulation';
import { buildVerifiedWorldSnapshot, type VerifiedWorldGameData, type VerifiedWorldSnapshot } from './core/government/VerifiedWorldSnapshot';
import { renderRealityConcerns } from './core/government/RealitySignals';
import { HISTORICAL_BASELINE_RULE, renderPolityHistoricalBaselines, type PolityHistoricalBaseline } from './core/government/HistoricalBaseline';
import type { NationSituationRecord } from './core/government/NationSituation';
import { buildRealityAdvisorContext, buildRealityAdvisorPrompt, guardRealityAdvisorOutput, renderSignedActs, verifiedRequestCorrection, withAdvisorStrategicContext, withAdvisorRequestMode, isAdvisorAdditionalProposalsRequest, ADVISOR_FACT_POLICY, VERIFIED_FACT_POLICY, type RealityAdvisorContext } from './core/government/RealityAdvisor';
import { compileNarrativeSituation, renderNarrativeContext, narrativeRoleForSeat } from './core/government/NarrativeContextCompiler';
import { COUNCIL_ISSUE_PROTOCOL, MAX_BRIEFING_COUNCIL_ISSUES, parseCouncilIssues, serializeCouncilIssues } from './core/government/CouncilIssue';
import { parseAdvisorResponse, serializeAdvisorResponse, type AdvisorResponse } from './core/government/AdvisorSituations';
import { advisorBriefingEngine, buildPaxBriefingPrompt, parsePaxBriefing, PaxBriefingParseError, PAX_BRIEFING_SYSTEM, type PaxBriefingMemory } from './core/government/PaxBriefing';
import { ADVISOR_BRIEFING_REPAIR_SYSTEM, developAdvisorBriefing, repairAdvisorBriefing } from './core/government/AdvisorBriefingRepair';
import { buildConverterPrompt, parseConverterResponse, buildBatchConverterPrompt, parseBatchConverterResponse } from './prompts/converter';
import { buildNarrationPrompt, parseNarrationResponse } from './prompts/narration';
import { buildNarrativeMemory } from './prompts/narrative-memory';
import type { MinisterMemoryScope } from './core/government/MinisterMemory';
import { getJevConfig } from './core/government/jev/jev.config';
import { repairReactionDecisions, validateReactionDecisions, describeReactionShape, completeEventReactions, completeEventReactionsList, type ReactionDecisionIssue, type ReactionEventLike } from './core/simulation/ReactionDecisions';
import type { ReactionContext, WorldReactionCause } from './core/simulation/ReactionContext';
import { compactReactionContext } from './prompts/simulation/orchestration';
import { stripDerivedInfrastructureFacts } from './scenario/historical-sheet';
import { buildNationalDecisionContext, buildActionElaborationGuard, buildMinisterWorldContext, renderWorldIdentity, renderNationalContext, renderMinisterWorldContext } from './prompts/national-context';
import { SEAT_LABEL, CABINET_SEATS, type CabinetSeat } from './core/government/Cabinet';
import { ministerDossierFrom } from './core/government/MinisterChat';
import { buildMinisterDialogueBrief, composeMinisterDialoguePrompt, currentMinisterDialogueRequest, dialogueHistory, dialogueResponseIsNatural, fallbackMinisterDialogue, validateCouncilResponse, councilDialogueLogLine, CouncilMinisterUnavailableError, type MinisterDialogueBrief } from './core/government/MinisterDialogue';
import { governmentReplyText, MinisterReplyUnusableError } from './core/government/MinisterReplyText';
import {
  buildGovernmentStateBlock,
  buildGovernmentVoicePrompt,
  parseGovernmentVoices,
  type GovernmentVoices,
} from './prompts/government';
import type { GovernmentSnapshot } from './core/simulation/GovernmentFactions';
import { addDays, formatItalianDate } from './core/simulation/calendar';
import { autoJumpEventBudget, fixedJumpEventBudget } from './core/simulation/EventBudget';
import { equipmentById } from './core/simulation/MilitaryIndustry';
import { getPromptOverride, renderPromptTemplate, PromptOverrides } from './prompts/override';
import { LLMError, LLMContractError, LLMRouter } from './llm';
import { isSmallModel, narrativeBudgetsFor, type NarrativeBudgets } from './llm/modelTier';
import { buildNarrativeInitiative, buildNarrativeSituationSources, buildWorldChronicleGuide, buildWorldNarrativeContext } from './prompts/simulation/initiative';
import { DEFAULT_NARRATIVE_FLAGS, type NarrativeFlags } from './llm/narrativeFlags';

interface GameData {
  /** Server-built request-local read model, never accepted from the HTTP client. */
  advisorContext?: RealityAdvisorContext;
  /**
   * WS-CONSULENTE-PAX §5.4 — memoria compatta del briefing: quello del turno
   * precedente (continuità dei filoni) e quello già presentato in questo turno
   * («altre proposte»). Arriva dal ramo, mai dal client.
   */
  advisorBriefingMemory?: { previous: PaxBriefingMemory | null; current: PaxBriefingMemory | null };
  polityHistoricalBaselines?: PolityHistoricalBaseline[];
  /** Scheda storica autorata dello scenario (base di verità sui registri). */
  historicalSheet?: string;
  ministerDialogueSeat?: CabinetSeat;
  /** Request-local, server-derived identity; never serialized into deterministic world state. */
  ministerMemoryRequest?: { scope: MinisterMemoryScope; query: string; verifiedState?: string };
  id: string;
  currentDate: string;
  currentTurn: number;
  /** Сложность игры (Этап 2) */
  difficulty?: string;
  /** Консолидированная история ранних раундов (Этап 2) */
  consolidatedHistory?: string;
  /** Сколько последних раундов держать сырыми при консолидации */
  consolidationTail?: number;
  /** Этап 3: предформатированные транскрипты дипломатических чатов */
  chatTranscripts?: string;
  /** Этап 5: кастомные правила симуляции мира (rules.md пресет-пакета) */
  simulationRules?: string;
  /** In strict gli errori di protocollo restano fail-closed, senza adapter. */
  strictMode?: boolean;
  /** Переопределённые промпты мира (секция "prompts" пресета; объект или JSON-строка) */
  prompts?: PromptOverrides | string | null;
  world: {
    name: string;
    basePrompt: string;
    startDate: string;
    regions: any; // può essere Map o oggetto
    /** Переопределённые промпты мира (приоритет над дефолтными builders) */
    prompts?: PromptOverrides | string | null;
  };
  players: PlayerData[];
  /** Politia del giocatore (polityId) — для пометки в описании карты */
  playerPolityId?: string;
  /** Nomi leggibili delle politie (necessari quando le regioni sono province). */
  playerPolityName?: string;
  polityNames?: Record<string, string>;
  /** Relazioni persistenti tra politie, indicizzate per polityId. */
  relationships?: Record<string, Record<string, string>>;
  /** Dossier NPC: identità stabile, priorità dinamiche e memoria canonica. */
  npcStrategicProfiles?: string;
  /** GAMEPLAY-LONG: registro strutturato degli impegni in vigore. */
  activeCommitments?: string;
  /**
   * H09 — Filoni **attivi** del preset: fanno entrare in scena i loro
   * protagonisti nel respiro del mondo. Significato del preset, non fatti.
   */
  storylines?: WorldPulseStoryline[];
  worldCauses?: WorldReactionCause[];
  /** H06 — situazioni (e direzione) delle altre nazioni del teatro. */
  polityNationSituations?: NationSituationRecord[];
  /** Processi in corso (esiti partial) che la simulazione deve portare avanti. */
  ongoingProcesses?: Array<{
    id: string;
    sourceActionId: string;
    title: string;
    summary: string;
    startedDate: string;
    expectedDate?: string | null;
    /** Percentuale di completamento calcolata dal motore (0-99). */
    progress?: number;
    progressNote?: string;
  }>;
  /** Conti nazionali calcolati dal motore, non stimati dall'LLM. */
  worldState?: { accounts?: Record<string, {
    provinces: number;
    population: number;
    gdp: number;
    militaryPower: number;
    factories: number;
    ports: number;
    universities: number;
    forces?: number;
    mobilized?: number;
    monthlyRevenue: number;
    monthlyExpenses: number;
    monthlyBalance: number;
    annualGrowthRate: number;
    stability: number;
    defenceBurdenPct?: number;
    debtBurdenPct?: number;
    debtRatioPct?: number;
    warEffort?: number;
    socialTension?: number;
    nominalGdpUsdBillions: number;
    gdpPerCapitaUsd: number;
    government: string;
    /** Potenza effettiva e fattore arsenale calcolati dal motore. */
    effectiveMilitaryPower?: number;
    arsenalCombatFactor?: number;
  }>;
    /** Potenza militare effettiva (arsenale incluso), calcolata dal motore. */
    military?: { combatFactor?: number; baseMilitaryPower?: number; effectiveMilitaryPower?: number };
    /** Arsenale e risorse naturali della nazione giocatore. */
    arsenal?: { units?: Record<string, number>; strength?: number; qualityIndex?: number; naturalResources?: Record<string, number> };
    /** Magazzino materiale e riserve naturali dinamiche. */
    resources?: {
      stock?: { money?: number; food?: number; clothing?: number; weapons?: number; fuel?: number; research?: number; technologies?: string[] };
      natural?: Array<{ kind: string; label: string; endowment: number; reserve: number; maxReserve: number; stockpile: number; depletionPct: number; depleted: boolean }>;
      debt?: number;
      creditLimit?: number;
      creditHeadroom?: number;
      /** Interessi passivi annui e scadenza media del portafoglio (mld, anni). */
      annualInterest?: number;
      averageMaturityYears?: number;
      /** Capacità di stoccaggio e fabbisogno mensile del magazzino materiale. */
      capacity?: { food?: number; clothing?: number; weapons?: number; fuel?: number };
      needs?: { food?: number; clothing?: number; weapons?: number; fuel?: number };
    };
    /** Ordini di produzione militare in corso con percentuale di completamento. */
    production?: Array<{ id: string; name: string; quantity: number; progress: number; note?: string }>;
    /** Modificatori nazionali attivi (stabilità, tensione, entrate, crescita). */
    modifiers?: { stability?: number; socialTension?: number; warEffort?: number; revenueMultiplier?: number; growthModifier?: number };
    /** Anime del governo calcolate dal motore: chi preme dentro la nazione. */
    government?: GovernmentSnapshot;
    /** Voci del consiglio generate dall'LLM (facoltative, per-turno). */
    governmentVoices?: GovernmentVoices;
    /** WS-JEV-W6 — memoria narrativa delle fazioni, già composta per il briefing. */
    factionMemory?: Record<string, string>;
    /** Sfide di pace attive: interne ed esterne, generate dal motore. */
    pressures?: Array<{
      id: string;
      kind: 'internal' | 'external';
      title: string;
      detail: string;
      severity: number;
      source: string;
      options: Array<{ id: string; label: string; detail: string }>;
    }>;
    /** Crisi nazionale: quanto la nazione è vicina al collasso. */
    crisis?: {
      level: 'calm' | 'watch' | 'critical';
      headline: string;
      summary: string;
      risks: Array<{
        dimension: 'revolt' | 'insolvency' | 'invasion';
        level: 'calm' | 'watch' | 'critical';
        score: number;
        title: string;
        drivers: string[];
        streak: number;
      }>;
    };
    /** Epilogo: presente solo quando la partita è finita. */
    ending?: { kind: 'revolution' | 'default' | 'invasion'; title: string; summary: string };
    /** Ordini che la tesoreria non può coprire: vincoli già decisi dal motore. */
    orderFunding?: string;
  };
  actions: ActionData[];
  results: TurnResultData[];
  /** Contesto di reazione già filtrato dal motore (attori, vincoli, opzioni). */
  reactionContext?: string;
  /**
   * Stesso contesto in forma strutturata: serve al validator deterministico
   * delle reactions (`actorId`/`optionId`) e non è mai serializzato nel prompt.
   */
  reactionContextData?: ReactionContext;
}

/** Нормализовать prompts-запись: объект или JSON-строка → чистый словарь. */
function normalizePrompts(raw: unknown): PromptOverrides | undefined {
  if (!raw) return undefined;
  let obj = raw;
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj);
    } catch {
      return undefined;
    }
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return undefined;
  const out: PromptOverrides = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (typeof value === 'string' && value.trim()) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Переопределённые промпты мира (пресетная секция "prompts").
 *
 * Приоритет: GameData.world.prompts → GameData.prompts → ленивый lookup в БД
 * (games → worlds.prompts). Lookup нужен, потому что GameSession не знает о
 * колонке prompts; любая ошибка (нет игры, нет БД, битый JSON) молча
 * откатывает на дефолтные промпты.
 */
export async function resolveWorldPrompts(game: GameData): Promise<PromptOverrides | undefined> {
  const direct = normalizePrompts(game.world?.prompts) ?? normalizePrompts(game.prompts);
  if (direct) return direct;

  try {
    // Ленивый dynamic import: repositories тянут database (better-sqlite3) —
    // не хотим открывать БД при импорте prompt-builder в средах без неё.
    const { gameRepository } = await import('./repositories');
    const row = gameRepository.findById(game.id);
    return normalizePrompts(row?.world?.prompts);
  } catch {
    return undefined;
  }
}

interface RegionData {
  id: string;
  name: string;
  color: string;
  owner: string;
  population?: number;
  gdp?: number;
  militaryPower?: number;
  borders?: string[];
  objects?: any[];
}

interface PlayerData {
  id: string;
  name: string;
  regionId: string;
  polityId?: string;
}

// Хелпер для работы с regions (può essere Map o oggettoом)
function getRegion(regions: any, regionId: string): RegionData | undefined {
  if (typeof regions.get === 'function') {
    return regions.get(regionId);
  }
  return regions[regionId];
}

function getAllRegions(regions: any): RegionData[] {
  if (typeof regions.values === 'function') {
    return Array.from(regions.values());
  }
  return Object.values(regions);
}

function clipConstrained(value: unknown, maxChars: number): string {
  const text = String(value || '').trim();
  return text.length <= maxChars ? text : `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

interface ActionData {
  id: string;
  playerId: string;
  turn: number;
  text: string;
  createdAt: string;
}

interface TurnResultData {
  id: string;
  turn: number;
  narration: string;
  events?: string[];
  /** Data di gioco raggiunta alla fine del periodo. */
  date?: string;
  /** Eventi strutturati con dettaglio completo (headline + descrizione). */
  timelineEvents?: {
    id: string;
    date: string;
    headline: string;
    detail: string;
    source?: string;
  }[];
}

/**
 * WS-GOV-MINISTER-WORLD-CONTEXT — la sedia del ministro per il blocco mondo.
 *
 * Con JEV attivo arriva dal cursore (`ministerMemoryRequest`); con JEV spento il
 * percorso normale non lo espone, ma il messaggio è il briefing della sedia e
 * comincia sempre con `Sei il <titolo> del governo.`: da lì si risale alla sedia
 * senza toccare `game-session.ts` (congelato) e senza un secondo parametro.
 */
function ministerSeatFor(game: GameData, message: string, jevActive: boolean): CabinetSeat | undefined {
  if (jevActive) return game.ministerMemoryRequest?.scope.seat;
  const match = /^Sei il (.+?) del governo\./.exec(message.trim());
  if (!match) return undefined;
  return CABINET_SEATS.find(seat => SEAT_LABEL[seat] === match[1]);
}

/**
 * WS-GOV-MINISTER-WORLD-CONTEXT — la richiesta è ministeriale/di riunione?
 *
 * Con JEV attivo lo dice il cursore (`ministerMemoryRequest`); con JEV spento lo
 * dice il briefing della sedia, che precede sempre la domanda e comincia con
 * `Sei il <titolo> del governo.`. Il Primo Consigliere normale **non** è
 * ministeriale: il suo prompt resta invariato.
 */
function isMinisterRequest(game: GameData, message: string): boolean {
  if (game.ministerMemoryRequest) return true;
  const text = message.trimStart();
  // Sedia (chat ministro, JEV off) oppure voce della riunione read-only.
  return /^Sei il .+? del governo\./.test(text) || text.startsWith('RIUNIONE DI GOVERNO');
}

/**
 * Il blocco mondo/paese da anteporre al dialogo. `null` quando:
 *  - la richiesta è del Consigliere normale (nessun blocco ministeriale);
 *  - il contesto JEV lo porta già (evita la duplicazione, §9).
 *
 * `seat` può essere indefinita (riunione read-only con brief sintetico): in tal
 * caso il blocco arriva senza `[ENFASI DELLA TUA COMPETENZA]`, ma il mondo c'è.
 */
/**
 * WS-GOV-TURN-AWARENESS — Gli atti firmati correnti, dalla proiezione server-side
 * del VerifiedWorldSnapshot. `undefined` quando non ce ne sono (nessun rumore).
 */
function signedActsFor(game: GameData): string | undefined {
  const snapshot = game.advisorContext?.verifiedWorldSnapshot;
  return snapshot ? renderSignedActs(snapshot) : undefined;
}

/** I segnali verificati del momento per i ministri (nessuna quest, nessuna opzione). */
function concernsFor(game: GameData): string | undefined {
  const snapshot = game.advisorContext?.verifiedWorldSnapshot;
  return snapshot ? renderRealityConcerns(snapshot) : undefined;
}

function ministerWorldBlockFor(vars: PromptVariables, game: GameData, message: string, jevActive: boolean): string | null {
  if (jevActive) return null;
  if (!isMinisterRequest(game, message)) return null;
  const seat = ministerSeatFor(game, message, false);
  return renderMinisterWorldContext(
    buildMinisterWorldContext({ vars, worldName: vars.WORLD_NAME, seat, signedActs: signedActsFor(game), concerns: concernsFor(game), historicalBaseline: renderPolityHistoricalBaselines(game.polityHistoricalBaselines ?? [], message), historicalSheet: game.historicalSheet }),
    seat,
  );
}

/** Ultimo confine comune di chat/stream: nessuna modifica a GameSession o al retrieval JEV. */
async function prepareMinisterDialogue(builder: PromptBuilder, game: GameData, message: string, history: AdvisorMessage[], vars: PromptVariables)
  : Promise<{ brief: MinisterDialogueBrief; prompt: string } | null> {
  const selective = getJevConfig().enabled && Boolean(game.ministerMemoryRequest);
  // Un marker scritto dall’utente del Consigliere non certifica un dossier.
  const seat = ministerSeatFor(game, message, selective);
  if (!seat || (!selective && !currentMinisterDialogueRequest(game.id, seat) && game.ministerDialogueSeat !== seat)) return null;
  const separator = '\n\n---\n\n';
  const divider = message.indexOf(separator);
  const dossierText = selective ? game.ministerMemoryRequest!.verifiedState ?? '' : divider >= 0 ? message.slice(0, divider) : message;
  const dossier = ministerDossierFrom(dossierText);
  if (!dossier || dossier.seat !== seat) return null;
  const question = selective ? game.ministerMemoryRequest!.query || message : divider >= 0 ? message.slice(divider + separator.length) : message;
  if (question.startsWith('RIUNIONE DI GOVERNO')) return null;
  const request = currentMinisterDialogueRequest(game.id, dossier.seat);
  const recentHistory = dialogueHistory(history);
  const worldContext = buildMinisterWorldContext({ vars, worldName: vars.WORLD_NAME, seat: dossier.seat, signedActs: signedActsFor(game), concerns: concernsFor(game), historicalBaseline: renderPolityHistoricalBaselines(game.polityHistoricalBaselines ?? [], question), historicalSheet: game.historicalSheet });
  const memory = /\[MEMORY\]\n([\s\S]*?)(?=\n\[DIALOGUE STYLE\])/.exec(dossierText)?.[1];
  const verified = realityContextFor(game);
  // WS-GOV-NARRATIVE-CONTEXT-COMPILER — anche il Consiglio legacy riceve la
  // situazione narrativa: lente della sedia, traiettoria reale, tensione.
  const narrativeContext = renderNarrativeContext(compileNarrativeSituation({
    snapshot: verified.verifiedWorldSnapshot, role: narrativeRoleForSeat(dossier.seat) ?? 'consulente',
    query: question, historicalBaseline: verified.historicalBaseline ?? null, strategicHistory: verified.strategicHistory,
    startDate: game.world.startDate ?? null, conversation: recentHistory, currentDecision: request?.currentDecision,
  }));
  const brief = buildMinisterDialogueBrief({ seat: dossier.seat, worldContext, currentIssues: dossier.issues,
    presidentMessage: question, recentHistory, currentDecision: request?.currentDecision, memory: memory ? { context: memory } : undefined,
    narrativeContext });
  const selectiveContext = selective ? await builder.buildMinisterContextSection(recentHistory, vars) : '';
  const base = selectiveContext || dossierText;
  const dialoguePrompt = composeMinisterDialoguePrompt(brief, { base, hasHistory: base.includes('[RECENT CONVERSATION]'), hasWorld: Boolean(selectiveContext) });
  const override = getPromptOverride(await resolveWorldPrompts(game), 'advisor');
  // Conserva gli override autorizzati, senza duplicare premessa/regole del mondo o reintrodurre il dossier generico.
  let preset = override ? renderPromptTemplate(override, vars) : '';
  for (const value of [vars.WORLD_BEFORE_ROUND_ONE_TEXT, vars.HISTORICAL_PRESET_SIMULATION_RULES]) {
    if (value?.trim()) preset = preset.split(value).join('(vedi WORLD)');
  }
  const ministerPrompt = preset ? `[REGISTRO DEL PRESET — lo stile e le regole ministeriali seguenti prevalgono]\n${preset}\n\n${dialoguePrompt}` : dialoguePrompt;
  // The dossier already owns world/memory/history. Add only the canonical fact
  // registry for issue proposals, never a second dump of raw turn narration.
  const prompt = `${ministerPrompt}\n\n[VERIFIED WORLD SNAPSHOT — server-side fact registry]\n${JSON.stringify({ facts: stripDerivedInfrastructureFacts(verified.verifiedWorldSnapshot.facts as Record<string, any>), unavailable: verified.verifiedWorldSnapshot.unavailable })}\n\n${COUNCIL_ISSUE_PROTOCOL}`;
  return { brief, prompt };
}

/**
 * Una sola generazione; mai una seconda riscrittura LLM.
 *
 * P0 — Per il **Consiglio** un guasto o un rifiuto di stile produce un errore
 * tipizzato (`CouncilMinisterUnavailableError`), non una frase narrativa: un
 * errore tecnico non deve diventare una posizione politica del ministro.
 * Per la vecchia chat 1:1 resta il fallback deterministico esistente.
 */
async function ministerDialogueResponse(brief: MinisterDialogueBrief, generate: () => Promise<string>, signal?: AbortSignal, snapshot?: VerifiedWorldSnapshot): Promise<string> {
  signal?.throwIfAborted();
  let response: string;
  try {
    response = await generate();
    signal?.throwIfAborted();
    // P0.1b — l'involucro si decodifica QUI, prima di ogni parsing verificato:
    // altrimenti `parseCouncilIssues` legge la scheda con gli escape JSON, la
    // scarta e la toglie dall'involucro: una proposta valida andrebbe persa.
    // Una risposta vuota resta al validator esistente (`empty`, non `unusable`).
    if (response.trim()) {
      const publicText = governmentReplyText(response);
      if (publicText === null) throw new MinisterReplyUnusableError(brief.seat);
      response = publicText;
    }
    if (snapshot) response = serializeCouncilIssues(parseCouncilIssues(snapshot, response, 'minister'));
    signal?.throwIfAborted();
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Error && error.name === 'AbortError') throw error;
    // Una risposta illeggibile resta un errore tipizzato: la rotta risponde 502
    // e non scrive prosa/JEV. Non è un guasto del provider da mascherare.
    if (error instanceof MinisterReplyUnusableError) throw error;
    if (brief.council) {
      const line = councilDialogueLogLine(brief, 'provider_error', undefined, 0, 0);
      if (line) console.log(line);
      throw new CouncilMinisterUnavailableError('provider_error', brief.seat, { cause: error });
    }
    return fallbackMinisterDialogue(brief);
  }
  if (brief.council) {
    const validation = validateCouncilResponse(response, brief);
    const line = councilDialogueLogLine(brief, validation.ok ? 'accepted' : 'rejected', validation.ok ? undefined : validation.reason, validation.words, response.length);
    if (line) console.log(line);
    if (validation.ok) return response.trim();
    throw new CouncilMinisterUnavailableError(validation.reason, brief.seat);
  }
  if (dialogueResponseIsNatural(response, brief)) return response.trim();
  return fallbackMinisterDialogue(brief);
}

/** Direct PromptEngine callers get a canonical read model too; sessions supply the richer registered inventories. */
function realityContextFor(game: GameData): RealityAdvisorContext {
  if (game.advisorContext) return game.advisorContext;
  const regions = game.world.regions instanceof Map ? Object.fromEntries(game.world.regions) : game.world.regions;
  const player = game.players[0];
  const polityId = game.playerPolityId ?? player?.polityId ?? regions?.[player?.regionId ?? '']?.owner ?? '';
  return buildRealityAdvisorContext(buildVerifiedWorldSnapshot({ gameData: {
    ...game, playerPolityId: polityId, world: { regions },
  } as unknown as VerifiedWorldGameData })).advisorContext;
}

/** Compatibility for server-supplied legacy minister contexts lacking a structured dossier.
 * This is narrative continuity only; it cannot replace the verified snapshot policy. */
async function advisorPresetStyle(builder: PromptBuilder, game: GameData, message: string, history: AdvisorMessage[], vars: PromptVariables): Promise<{ style: string; history: AdvisorMessage[] }> {
  const override = getPromptOverride(await resolveWorldPrompts(game), 'advisor');
  const preset = override ? renderPromptTemplate(override, vars) : '';
  const jevContext = getJevConfig().enabled && game.ministerMemoryRequest ? await builder.buildMinisterContextSection(history, vars) : '';
  const world = ministerWorldBlockFor(vars, game, message, Boolean(jevContext));
  return { style: [preset, jevContext, world].filter(Boolean).join('\n\n'), history: jevContext ? [] : history };
}

function advisorRequestContext(game: GameData, message: string): RealityAdvisorContext {
  const context = withAdvisorStrategicContext(realityContextFor(game), game.world.startDate, game.results ?? [], message);
  // Do not rely on an advisor prompt override: every request needs the actual
  // server-authored world premise, including games with custom/alternate history.
  context.presetContext = {
    name: (game.world.name ?? '').slice(0, 200), startDate: game.world.startDate ?? '',
    premise: (game.world.basePrompt ?? '').slice(0, 2500),
  };
  return game.ministerDialogueSeat || game.ministerMemoryRequest ? context : withAdvisorRequestMode(context, message);
}

async function validatedAdvisorText(context: RealityAdvisorContext, text: string,
  complete?: (prompt: string) => Promise<string>, message = '',
): Promise<string> {
  // WS-CONSULENTE-SITUAZIONI — Situazioni e proposte restano separate end-to-end.
  const parsed = parseAdvisorResponse(context.verifiedWorldSnapshot, text, 'president', {
    strategicContext: context,
    // Il passaggio intermedio non deve troncare a otto le proposte del briefing.
    maxIssues: context.mode === 'briefing' ? MAX_BRIEFING_COUNCIL_ISSUES : undefined,
    includeDeterministicSituations: context.mode === 'briefing' && !isAdvisorAdditionalProposalsRequest(message),
  });
  const reply = guardRealityAdvisorOutput(context, parsed.reply);
  if (reply !== parsed.reply) return serializeAdvisorResponse({ reply, situations: [], issues: [] });
  // Shared by normal and streaming requests: one repair at most, never another
  // repair downstream in GameSession. Minister/Council responses bypass it.
  const result = complete ? (await repairAdvisorBriefing(context.verifiedWorldSnapshot, parsed, {
    complete, context, message,
  })).response : parsed;
  return serializeAdvisorResponse(result);
}

export class PromptBuilder {
  private game: GameData;
  private language: string = 'italian';

  constructor(game: GameData) {
    this.game = game;
  }

  /**
   * WS-JEV-W4 — Il blocco di contesto a sezioni del ministro, composto dal
   * context builder JEV e **innestato** nel builder esistente. Sostituisce il
   * dump della cronologia: gli scambi recenti entrano qui, entro il budget, e
   * non vengono più ripetuti come `[Cronaca della conversazione]`.
   */
  async buildMinisterContextSection(history: { role: 'user' | 'assistant'; content: string }[] = [], vars: PromptVariables = this.buildVariables()): Promise<string> {
    const request = this.game.ministerMemoryRequest;
    const config = getJevConfig();
    if (!config.enabled || !request) return '';
    // Keep pure/legacy prompt construction independent of DB initialization.
    const { buildMinisterContext } = await import('./core/government/jev/jev-memory.service');
    if (request.scope.gameId !== this.game.id) throw new Error('Minister memory game mismatch');
    // WS-GOV-MINISTER-WORLD-CONTEXT: lo stesso mondo per ogni ministro, in
    // sezioni immutabili. Il `verifiedState` resta separato (e ultimo).
    const seat = request.scope.seat;
    const world = buildMinisterWorldContext({ vars, worldName: vars.WORLD_NAME, seat, signedActs: signedActsFor(this.game), concerns: concernsFor(this.game), historicalBaseline: renderPolityHistoricalBaselines(this.game.polityHistoricalBaselines ?? [], request.query), historicalSheet: this.game.historicalSheet });
    return buildMinisterContext({
      scope: request.scope,
      query: request.query,
      verifiedState: request.verifiedState,
      worldContext: renderWorldIdentity(world),
      nationalContext: renderNationalContext(world, seat),
      recentConversation: history,
      asOf: { gameDate: this.game.currentDate, turn: this.game.currentTurn },
      budget: config.contextBudget,
    }).text;
  }

  // Построить полный набор переменных
  buildVariables(opts: { memoryBudgets?: NarrativeBudgets } = {}): PromptVariables {
    const player = this.game.players[0];
    const playerRegion = getRegion(this.game.world.regions, player.regionId);
    const playerPolityId = this.game.playerPolityId || player.polityId || playerRegion?.owner;
    const ownedRegions = getAllRegions(this.game.world.regions)
      .filter(region => region.owner === playerPolityId);
    const playerPolityName = this.game.playerPolityName
      || (ownedRegions.length === 1 ? ownedRegions[0].name : undefined)
      || playerPolityId
      || playerRegion?.name
      || player.name;

    return {
      STARTING_ROUND_DATE: this.game.world.startDate || '1951-01-01',
      ORIGIN_ROUND_DATE: this.game.currentDate,
      TARGET_ROUND_DATE: this.calculateTargetDate(this.game.currentDate, 30),
      ORIGIN_ROUND_GRAMMATICAL_DATE: this.toGrammaticalDate(this.game.currentDate),
      TARGET_ROUND_GRAMMATICAL_DATE: this.toGrammaticalDate(this.calculateTargetDate(this.game.currentDate, 30)),
      CURRENT_ROUND_NUMBER: this.game.currentTurn,

      WORLD_BEFORE_ROUND_ONE_TEXT: this.game.world.basePrompt || 'Storia alternativa',
      WORLD_NAME: this.game.world.name || 'Storia alternativa',
      // Этап 5: правила симуляции пресета переопределяют дефолт
      HISTORICAL_PRESET_SIMULATION_RULES: this.game.simulationRules ?? 'Gli eventi si sviluppano in modo logico. Considera l\'economia e la potenza militare.',
      DIFFICULTY_DESCRIPTION_JUMP_FORWARD: difficultyPromptBlock(normalizeDifficulty(this.game.difficulty)),

      PLAYER_POLITY: playerPolityName,
      PLAYER_POLITY_REGIONS: this.buildPlayerRegions(player.regionId, playerPolityId),
      PLAYER_POLITY_BATTALION_SUMMARIES: this.buildPlayerBattalions(player.regionId, playerPolityId),

      PLAYER_ACTIONS_THIS_ROUND: this.buildCurrentActions(),
      PLAYER_EVERY_ACTION_NOT_PREVIOUS: this.buildAllPastActions(),

      GRAND_MAP_DESCRIPTION: this.buildMapDescription(),
      GRAND_MAP_DESCRIPTION_NO_CITY: this.buildMapDescriptionNoCity(),
      STRATEGIC_STATE: this.buildStrategicState(playerPolityId),
      NPC_STRATEGIC_PROFILES: this.game.npcStrategicProfiles || 'Nessun dossier NPC specifico disponibile.',
      ACTIVE_COMMITMENTS: this.game.activeCommitments || '(Nessun impegno in vigore registrato.)',
      ONGOING_PROCESSES: this.buildOngoingProcesses(),
      GOVERNMENT_STATE: this.buildGovernmentState(),
      PEACETIME_PRESSURES: this.buildPeacetimePressures(),
      NATION_CRISIS: this.buildNationCrisis(),
      ORDER_FUNDING: this.game.worldState?.orderFunding || '',
      REACTION_CONTEXT: this.game.reactionContext || '',

      ALL_EVENTS_WITH_CONSOLIDATION: this.buildEventHistory(opts.memoryBudgets),
      CHATS_NON_CONSOLIDATED_ROUNDS: this.game.chatTranscripts ?? '',
      NON_CONSOLIDATED_ROUNDS_WITH_DATES: '',

      LANGUAGE: this.language,
      isBeta: true,
    };
  }

  // Построить переменные с конкретным действием для конвертера
  buildVariablesForAction(actionText: string): PromptVariables {
    return {
      ...this.buildVariables(),
      DESCRIPTION_ACTION_TEXT: actionText,
    };
  }

  /**
   * Отображаемое имя политии для LLM: имя «главного» региона (для шаблонов
   * это название страны). Раньше LLM видел внутренние id ('ai-USA'), а не
   * имена — и не мог осмысленно адресовать политии в mapChanges.
   */
  private polityDisplayName(owner: string, regionList: RegionData[]): string {
    return this.game.polityNames?.[owner]
      || (regionList.length === 1 ? regionList[0]?.name : undefined)
      || owner;
  }

  private polityHeader(owner: string, regionList: RegionData[]): string {
    const displayName = this.polityDisplayName(owner, regionList);
    const playerMark = owner === this.game.playerPolityId ? ' (GIOCATORE)' : '';
    // Показываем и имя, и id-алиас: LLM адресует политию по имени,
    // движок резолвит и то, и другое (см. utils/name-resolver).
    return `Politia "${displayName}" [${owner}]${playerMark} (colore ${regionList[0].color}):`;
  }

  /** Oggetti operativi/cantieri già esistenti: servono al modello per poterli
   * completare, muovere o rimuovere per nome senza crearne duplicati. */
  private strategicObjectSummaries(regionList: RegionData[], limit = 14): string[] {
    return regionList.flatMap(region => (region.objects || [])
      .filter((object: any) => object?.type && object.type !== 'city' && object.type !== 'capital')
      .map((object: any) => ({ region, object })))
      // Keep unfinished work visible even when the country owns many facilities.
      .sort((a, b) => Number(b.object.type === 'construction_site' || b.object.type === 'mobilization')
        - Number(a.object.type === 'construction_site' || a.object.type === 'mobilization'))
      .slice(0, limit)
      .map(({ region, object }: any) => {
        const meta = object.metadata || {};
        const status = meta.status ? `, ${meta.status}` : '';
        const planned = meta.plannedType ? `→${meta.plannedType}` : '';
        const report = object.type === 'construction_site' ? [
          meta.phase && `fase: ${meta.phase}`,
          meta.startedDate && `avviato: ${meta.startedDate}`,
          meta.expectedDate && `previsione, non certezza: ${meta.expectedDate}`,
          meta.blocker && `impedimento: ${this.compact(meta.blocker, 180)}`,
          meta.nextStep && `prossimo passo: ${this.compact(meta.nextStep, 180)}`,
        ].filter(Boolean).join('; ') : '';
        return `${object.name || 'oggetto senza nome'} [id:${object.id}; ${object.type}${planned}${status}] in ${region.name}${report ? ` — ${report}` : ''}`;
      });
  }

  /** Limite esplicito: la memoria operativa deve essere leggibile dal modello,
   * non una trascrizione completa del database geografico. */
  private compact(text: string, maxChars: number): string {
    const normalized = String(text || '').replace(/\s+/g, ' ').trim();
    return normalized.length <= maxChars ? normalized : `${normalized.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
  }

  /** Mappa nazionale compatta per mondi provinciali: conserva identità delle
   * politie e dimensione, mentre province/frontiere rilevanti restano nello
   * stato strategico. Questo evita decine di migliaia di token inutili. */
  private buildCompactProvincialMap(regions: RegionData[]): string {
    const polities = this.groupRegionsByOwner(regions);
    const accountByPolity = this.game.worldState?.accounts || {};
    const entries = [...polities.entries()]
      .filter(([owner]) => owner !== 'neutral')
      .sort(([a, left], [b, right]) => {
        if (a === this.game.playerPolityId) return -1;
        if (b === this.game.playerPolityId) return 1;
        return (accountByPolity[right[0]?.owner]?.gdp || 0) - (accountByPolity[left[0]?.owner]?.gdp || 0)
          || this.polityDisplayName(a, left).localeCompare(this.polityDisplayName(b, right));
      });
    const listed = entries.slice(0, 72).map(([owner, regionList]) => {
      const account = accountByPolity[owner];
      const playerMark = owner === this.game.playerPolityId ? ' GIOCATORE' : '';
      return `- ${this.polityDisplayName(owner, regionList)} [${owner}]${playerMark}: ${regionList.length} province; popolazione ${Math.round(account?.population || regionList.reduce((n, r) => n + (Number(r.population) || 0), 0)).toLocaleString('it-IT')}.`;
    });
    const omitted = entries.length - listed.length;
    return [
      `Mappa provinciale compressa: ${regions.length} province in ${entries.length} politie.`,
      'Le frontiere e le province che il giocatore può influenzare sono elencate nello Stato strategico; non inventare province non nominate lì o nell’ordine.',
      ...listed,
      omitted > 0 ? `Altre ${omitted} politie presenti ma non rilevanti per il teatro attuale.` : '',
    ].filter(Boolean).join('\n');
  }

  // Описание карты (полное)
  private buildMapDescription(): string {
    const regions = getAllRegions(this.game.world.regions);
    if (regions.length > 350) return this.buildCompactProvincialMap(regions);
    const polities = this.groupRegionsByOwner(regions);

    let description = '';

    for (const [owner, regionList] of polities) {
      if (owner === 'neutral') continue;

      const capitals = regionList.filter(r => r.objects?.some((o: any) => o.type === 'capital'));
      const capitalsStr = capitals.length > 0
        ? capitals.map(r => `${r.name} (capitale)`).join(', ')
        : '';

      description += `${this.polityHeader(owner, regionList)}\n`;
      if (capitalsStr) description += `- ${capitalsStr}\n`;
      description += `- Regioni: ${regionList.map(r => r.name).join(', ')}\n`;
      description += `\n`;
    }

    // Нейтральные регионы
    const neutral = regions.filter(r => r.owner === 'neutral');
    if (neutral.length > 0) {
      description += `Regioni neutrali:\n`;
      description += `- ${neutral.map(r => r.name).join(', ')}\n`;
    }

    return description;
  }

  // Описание карты без городов
  private buildMapDescriptionNoCity(): string {
    const regions = getAllRegions(this.game.world.regions);
    if (regions.length > 350) return this.buildCompactProvincialMap(regions);
    const polities = this.groupRegionsByOwner(regions);

    let description = '';

    for (const [owner, regionList] of polities) {
      if (owner === 'neutral') {
        description += `Regioni neutrali:\n`;
        description += regionList.map(r => r.name).join(', ');
        description += '\n\n';
        continue;
      }

      description += `${this.polityHeader(owner, regionList)}\n`;
      description += regionList.map(r => r.name).join(', ');
      const strategicObjects = this.strategicObjectSummaries(regionList);
      if (strategicObjects.length) description += `\n- Oggetti territoriali: ${strategicObjects.join('; ')}`;
      description += '\n\n';
    }

    return description;
  }

  /**
   * Fotografia di stato per il simulatore. Manteniamo il blocco conciso e
   * verificabile: il modello deve poter fondare le reazioni sui confini, sulle
   * risorse e sui rapporti reali, senza inventare minacce o alleanze.
   */
  /** Elenco leggibile dei processi in corso per il prompt di simulazione. */
  private buildOngoingProcesses(): string {
    const processes = this.game.ongoingProcesses || [];
    if (!processes.length) return '';
    return [...processes].sort((a, b) => (a.expectedDate || '9999').localeCompare(b.expectedDate || '9999')).map(process => {
      const overdue = process.expectedDate && process.expectedDate <= this.game.currentDate;
      const due = process.expectedDate
        ? ` — completamento previsto: ${process.expectedDate}${overdue ? ' (scadenza raggiunta: verificare esito o impedimento, non completare automaticamente)' : ''}`
        : ' — completamento previsto: data non determinata';
      const progress = Number.isFinite(process.progress) ? ` Avanzamento ${process.progress}%.` : '';
      const note = process.progressNote ? ` Nota di rischio: ${process.progressNote}.` : '';
      return `- [projectId:${process.id}; sourceActionId:${process.sourceActionId}] ${process.title}${due}.${progress}${note} Stato: ${process.summary} (avviato: ${process.startedDate})`;
    }).join('\n');
  }

  private buildGovernmentState(): string {
    return buildGovernmentStateBlock(
      this.game.worldState?.government,
      this.game.worldState?.governmentVoices,
      this.game.worldState?.factionMemory,
    );
  }

  /** Sfide di pace aperte: il narratore le conosce, il giocatore le decide. */
  private buildPeacetimePressures(): string {
    const pressures = this.game.worldState?.pressures;
    if (!pressures || pressures.length === 0) return '';
    return pressures.map(pressure => {
      const options = pressure.options && pressure.options.length > 0
        ? ` Opzioni: ${pressure.options.map(option => `${option.label} → ${option.detail}`).join(' | ')}`
        : '';
      const kind = pressure.kind === 'internal' ? 'interna' : 'esterna';
      return `- [${kind}, gravità ${pressure.severity}/3] ${pressure.title} — ${pressure.detail} (chi preme: ${pressure.source}).${options}`;
    }).join('\n');
  }

  /** Crisi: il narratore sa quanto la nazione è vicina al collasso. */
  private buildNationCrisis(): string {
    const crisis = this.game.worldState?.crisis;
    const ending = this.game.worldState?.ending;
    if (ending) {
      return `LA PARTITA È FINITA — ${ending.title}. ${ending.summary} Non raccontare più un governo che agisce: la nazione è caduta.`;
    }
    if (!crisis) return '';
    const risks = crisis.risks
      .map(risk => `- ${risk.title}: ${risk.level} (${risk.score}/100, ${risk.streak} turni di criticità su 3). Fattori: ${risk.drivers.join(', ')}.`)
      .join('\n');
    const warning = crisis.level === 'critical'
      ? 'ATTENZIONE: la nazione è a un passo dal collasso. Non promettere successi che i numeri non sostengono: descrivi la crisi, non nasconderla.'
      : crisis.level === 'watch'
        ? 'La situazione è tesa: gli errori si pagano e il tempo stringe.'
        : 'La nazione regge: nessuna delle tre strade del collasso è vicina.';
    return `${crisis.headline}. ${crisis.summary}\n${warning}\n${risks}`;
  }

  private buildStrategicState(playerPolityId?: string): string {
    const regions = getAllRegions(this.game.world.regions);
    if (!playerPolityId) return 'Stato strategico non disponibile.';

    const owned = regions.filter(region => region.owner === playerPolityId);
    if (owned.length === 0) return 'La politia del giocatore non controlla regioni.';

    const byId = new Map(regions.map(region => [region.id, region]));
    const neighbours = new Map<string, RegionData[]>();
    for (const region of regions) {
      if (region.owner === playerPolityId || region.owner === 'neutral') continue;
      const touchesPlayer = (region.borders || []).some(id => byId.get(id)?.owner === playerPolityId)
        || owned.some(playerRegion => (playerRegion.borders || []).includes(region.id));
      if (!touchesPlayer) continue;
      const list = neighbours.get(region.owner) || [];
      list.push(region);
      neighbours.set(region.owner, list);
    }

    const sum = (items: RegionData[], field: 'population' | 'gdp' | 'militaryPower') =>
      items.reduce((total, region) => total + (Number(region[field]) || 0), 0);
    const fmt = (value: number) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: 1 }).format(value);
    const playerName = this.polityDisplayName(playerPolityId, owned);
    const playerAccount = this.game.worldState?.accounts?.[playerPolityId];
    const lines = [
      `Politia del giocatore: ${playerName} [${playerPolityId}].`,
      `Risorse attuali: popolazione ${fmt(sum(owned, 'population'))}; PIL ${fmt(sum(owned, 'gdp'))}; potenza militare ${fmt(sum(owned, 'militaryPower'))}.`,
      `Territori controllati: ${owned.length <= 42 ? owned.map(region => region.name).join(', ') : `${owned.slice(0, 42).map(region => region.name).join(', ')}, più altre ${owned.length - 42} province`}.`,
    ];
    if (playerAccount) {
      lines.push(`Dossier nazionale calcolato dal motore: governo ${playerAccount.government}; popolazione ${fmt(playerAccount.population)}; PIL nominale stimato ${fmt(playerAccount.nominalGdpUsdBillions)} miliardi USD; PIL pro capite circa ${fmt(playerAccount.gdpPerCapitaUsd)} USD; entrate mensili ${fmt(playerAccount.monthlyRevenue)}; uscite mensili ${fmt(playerAccount.monthlyExpenses)}; saldo ${fmt(playerAccount.monthlyBalance)}; crescita annua ${(playerAccount.annualGrowthRate * 100).toFixed(1)}%; stabilità ${playerAccount.stability}/100; spesa militare ${playerAccount.defenceBurdenPct}% del PIL; debito pubblico ${fmt(playerAccount.debtRatioPct ?? playerAccount.debtBurdenPct ?? 0)}% del PIL; formazioni richiamate ${playerAccount.mobilized} (non è la riserva addestrata); sforzo bellico ${playerAccount.warEffort}/100; tensione sociale ${playerAccount.socialTension}/100; infrastrutture: ${playerAccount.factories} fabbriche, ${playerAccount.ports} porti, ${playerAccount.universities} università.`);
      const military = this.game.worldState?.military;
      if (military && Number.isFinite(Number(military.effectiveMilitaryPower))) {
        lines.push(`Forze armate effettive: potenza militare ${fmt(Number(military.effectiveMilitaryPower))} (base ${fmt(Number(military.baseMilitaryPower || 0))} × fattore arsenale ${military.combatFactor}); qualità media delle armi ${this.game.worldState?.arsenal?.qualityIndex ?? 0}/100. I combattimenti devono usare la potenza effettiva, non quella nominale.`);
      }
      const stock = this.game.worldState?.resources?.stock;
      if (stock) {
        const techs = stock.technologies?.length ? stock.technologies.join(', ') : 'nessuna';
        const capacity = this.game.worldState?.resources?.capacity;
        const needs = this.game.worldState?.resources?.needs;
        const coverage = (value: number, need?: number) => (need && need > 0 ? ` (${Math.round(value / need * 10) / 10} mesi di copertura)` : '');
        lines.push(`Magazzino materiale: denaro ${fmt(Number(stock.money || 0))} mld; cibo ${fmt(Number(stock.food || 0))}${coverage(Number(stock.food || 0), needs?.food)}; vestiario ${fmt(Number(stock.clothing || 0))}${coverage(Number(stock.clothing || 0), needs?.clothing)}; armamenti ${fmt(Number(stock.weapons || 0))}${coverage(Number(stock.weapons || 0), needs?.weapons)}; carburante ${fmt(Number(stock.fuel || 0))}${coverage(Number(stock.fuel || 0), needs?.fuel)}; ricerca ${fmt(Number(stock.research || 0))}; tecnologie: ${techs}.`);
        if (capacity) {
          lines.push(`Capacità di stoccaggio (tetto reale delle scorte): cibo ${fmt(Number(capacity.food || 0))}, vestiario ${fmt(Number(capacity.clothing || 0))}, armamenti ${fmt(Number(capacity.weapons || 0))}, carburante ${fmt(Number(capacity.fuel || 0))}. Le scorte non possono superare il tetto: il surplus si perde. Una nazione povera ha magazzini piccoli e resta in carenza se la produzione non copre il fabbisogno.`);
        }
        const debt = Number(this.game.worldState?.resources?.debt || 0);
        const headroom = Number(this.game.worldState?.resources?.creditHeadroom || 0);
        const limit = Number(this.game.worldState?.resources?.creditLimit || 0);
        const interest = Number(this.game.worldState?.resources?.annualInterest || 0);
        const maturity = Number(this.game.worldState?.resources?.averageMaturityYears || 0);
        lines.push(debt > 0
          ? `Debito pubblico ${fmt(debt)} mld su un tetto di ${fmt(limit)} mld (credito residuo ${fmt(headroom)} mld); interessi passivi ${fmt(interest)} mld/anno, scadenza media ${fmt(maturity)} anni: alla maturità i titoli si rifinanziano al tasso di mercato. Gli interessi pesano sul saldo e ogni nuova spesa può andare a debito solo entro il tetto; un debito alto alza la tensione sociale.`
          : `Nessun debito pubblico. Credito disponibile ${fmt(headroom)} mld (tetto ${fmt(limit)} mld): una spesa può andare a debito entro il tetto, con interessi e scadenza.`);
      }
      const production = this.game.worldState?.production;
      if (production && production.length > 0) {
        lines.push(`Produzione militare in corso: ${production.map(order => `${order.name} ×${order.quantity} al ${order.progress}%${order.note ? ` (${order.note})` : ''}`).join('; ')}. Non dichiarare consegnato ciò che non ha raggiunto il 100%.`);
      }
      const modifiers = this.game.worldState?.modifiers;
      if (modifiers && (modifiers.stability || modifiers.socialTension || modifiers.warEffort
        || (modifiers.revenueMultiplier && modifiers.revenueMultiplier !== 1) || modifiers.growthModifier)) {
        const parts = [
          modifiers.stability ? `stabilità ${modifiers.stability > 0 ? '+' : ''}${modifiers.stability}` : '',
          modifiers.socialTension ? `tensione sociale ${modifiers.socialTension > 0 ? '+' : ''}${modifiers.socialTension}` : '',
          modifiers.warEffort ? `sforzo bellico ${modifiers.warEffort > 0 ? '+' : ''}${modifiers.warEffort}` : '',
          modifiers.revenueMultiplier && modifiers.revenueMultiplier !== 1 ? `entrate ×${modifiers.revenueMultiplier}` : '',
          modifiers.growthModifier ? `crescita ${modifiers.growthModifier > 0 ? '+' : ''}${(modifiers.growthModifier * 100).toFixed(1)}%` : '',
        ].filter(Boolean);
        lines.push(`Modificatori nazionali attivi (da tue decisioni precedenti, decadono nel tempo): ${parts.join('; ')}.`);
      }
      const natural = this.game.worldState?.resources?.natural;
      if (natural && natural.length > 0) {
        lines.push(`Risorse naturali (giacimento 0-5 / riserva / magazzino): ${natural.map(n => `${n.label} ${n.endowment}/5, riserva ${n.reserve}/${n.maxReserve}${n.depleted ? ' ESAURITA' : ` (${n.depletionPct}% consumata)`}${n.stockpile > 0 ? `, magazzino ${n.stockpile}` : ''}`).join('; ')}. L'estrazione consuma la riserva; le risorse si possono vendere o comprare sul mercato.`);
      }
      const arsenalUnits = this.game.worldState?.arsenal?.units;
      if (arsenalUnits && Object.keys(arsenalUnits).length > 0) {
        // Nomi estesi e ruolo, non identificatori: il modello deve sapere *che
        // cosa* la nazione schiera, non solo quante unità possiede.
        const described = Object.entries(arsenalUnits)
          .map(([id, qty]) => {
            const equipment = equipmentById(id);
            return equipment ? `${qty} × ${equipment.name} (${equipment.role})` : `${qty} × ${id}`;
          })
          .join('; ');
        lines.push(`Arsenale in servizio: ${described}. Cita questi mezzi con il loro nome reale e il loro ruolo, senza inventarne altri.`);
      }
    }
    const playerObjects = this.strategicObjectSummaries(owned, 20);
    lines.push(playerObjects.length
      ? `Oggetti territoriali e formazioni del giocatore: ${playerObjects.join('; ')}.`
      : 'Oggetti territoriali e formazioni del giocatore: nessuno registrato.');

    if (neighbours.size === 0) {
      lines.push('Confini terrestri con altre politie: nessuno registrato sulla mappa.');
    } else {
      lines.push('Frontiere e rapporti attuali:');
      for (const [owner, borderRegions] of neighbours) {
        const allOwned = regions.filter(region => region.owner === owner);
        const relation = this.game.relationships?.[playerPolityId]?.[owner]
          || this.game.relationships?.[owner]?.[playerPolityId]
          || 'neutral';
        const account = this.game.worldState?.accounts?.[owner];
        const economy = account
          ? `; PIL ${fmt(account.gdp)}, saldo mensile ${fmt(account.monthlyBalance)}, stabilità ${account.stability}/100, formazioni richiamate ${account.mobilized}, sforzo bellico ${account.warEffort}/100, tensione sociale ${account.socialTension}/100`
          : '';
        const objects = this.strategicObjectSummaries(allOwned, 8);
        const effectivePower = Number(account?.effectiveMilitaryPower);
        const powerLabel = Number.isFinite(effectivePower) && effectivePower > 0
          ? `${fmt(effectivePower)} effettiva (nominale ${fmt(sum(allOwned, 'militaryPower'))})`
          : `stimata ${fmt(sum(allOwned, 'militaryPower'))}`;
        lines.push(`- ${this.polityDisplayName(owner, allOwned)} [${owner}]: rapporto ${relation}; confina tramite ${borderRegions.map(region => region.name).join(', ')}; potenza militare ${powerLabel}${economy}.${objects.length ? ` Oggetti osservabili: ${objects.join('; ')}.` : ''}`);
      }
    }

    lines.push('Questi dati sono vincolanti: non attribuire risorse, frontiere, alleanze, mobilitazioni o minacce non presenti nella cronaca o in questo stato.');
    return lines.join('\n');
  }

  // Territori e risorse del giocatore: tutte le regioni della politia, non
  // soltanto quella scelta all'avvio (che nei preset provinciali è una provincia).
  private buildPlayerRegions(playerRegionId: string, playerPolityId?: string): string {
    const allRegions = getAllRegions(this.game.world.regions);
    const fallback = getRegion(this.game.world.regions, playerRegionId);
    const owned = playerPolityId
      ? allRegions.filter(region => region.owner === playerPolityId)
      : (fallback ? [fallback] : []);
    if (owned.length === 0) return 'Nessuna regione';

    const sum = (key: 'population' | 'gdp' | 'militaryPower') =>
      owned.reduce((total, region) => total + (Number(region[key]) || 0), 0);
    const fmt = (value: number) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: 1 }).format(value);

    const regionNames = owned.length <= 42
      ? owned.map(region => region.name).join(', ')
      : `${owned.slice(0, 42).map(region => region.name).join(', ')}, più altre ${owned.length - 42} province`;
    return `Regioni controllate: ${regionNames}. `
      + `Risorse aggregate: popolazione ${fmt(sum('population'))}; PIL ${fmt(sum('gdp'))}; potenza militare ${fmt(sum('militaryPower'))}.`;
  }

  // Formazioni del giocatore, raggruppate per regione per evitare che il
  // generatore proponga movimenti di unità inesistenti o nel posto sbagliato.
  // Il nome della variabile resta legacy, ma include armate/flotte/missili e
  // mobilitazioni non ancora operative.
  private buildPlayerBattalions(playerRegionId: string, playerPolityId?: string): string {
    const allRegions = getAllRegions(this.game.world.regions);
    const fallback = getRegion(this.game.world.regions, playerRegionId);
    const owned = playerPolityId
      ? allRegions.filter(region => region.owner === playerPolityId)
      : (fallback ? [fallback] : []);

    const operationalTypes = new Set(['battalion', 'army', 'fleet', 'missile']);
    const placements = owned.flatMap(region => {
      const operational = (region.objects || []).filter((object: any) => operationalTypes.has(object.type));
      const mobilizations = (region.objects || []).filter((object: any) => object.type === 'mobilization');
      if (!operational.length && !mobilizations.length) return [];
      const names = [...operational, ...mobilizations].map((object: any) => {
        const name = object.name || 'unità senza nome';
        const planned = object.type === 'mobilization' && object.metadata?.plannedType
          ? `→${object.metadata.plannedType}`
          : '';
        return `${name} [${object.type}${planned}]`;
      });
      const mobilizationLabel = mobilizations.length ? `; ${mobilizations.length} mobilitazioni in corso` : '';
      return [`${operational.length} unità in ${region.name}${mobilizationLabel}: ${names.join(', ')}`];
    });

    return placements.length > 0 ? placements.join('; ') : 'Nessuna unità o mobilitazione militare registrata sulla mappa';
  }

  // Действия за текущий раунд
  private buildCurrentActions(): string {
    const currentActions = this.game.actions.filter(a => a.turn === this.game.currentTurn);
    if (currentActions.length === 0) return '';

    return currentActions.map(a => `- ${a.text}`).join('\n');
  }

  // Все прошлые действия
  private buildAllPastActions(): string {
    // La cronaca consolidata conserva gli effetti remoti. Qui servono soltanto
    // gli ultimi ordini irrisolti, così non replichiamo l'intera partita.
    const pastActions = this.game.actions
      .filter(a => a.turn < this.game.currentTurn)
      .slice(-6);
    if (pastActions.length === 0) return 'Nessuna azione passata rilevante';
    return pastActions
      .map(action => `T${action.turn}: ${this.compact(action.text, 220)}`)
      .join('\n');
  }

  // Separate budgets for recent facts and long-term memory; the latest
  // committed event remains available even in the constrained-model path.
  // Il budget (quando `narrative.tieredMemory` è acceso) dipende dalla fascia
  // del modello: i modelli forti ricevono più cronaca e più memoria canonica.
  private buildEventHistory(budgets?: NarrativeBudgets): string {
    return buildNarrativeMemory(this.game.results, this.game.consolidatedHistory, budgets);
  }

  // Группировка регионов по владельцам
  private groupRegionsByOwner(regions: RegionData[]): Map<string, RegionData[]> {
    const polities = new Map<string, RegionData[]>();

    for (const region of regions) {
      const owner = region.owner || 'neutral';
      if (!polities.has(owner)) {
        polities.set(owner, []);
      }
      polities.get(owner)!.push(region);
    }

    return polities;
  }

  // Расчёт целевой даты (UTC — локальная арифметика ломалась на DST)
  private calculateTargetDate(startDate: string, days: number): string {
    return addDays(startDate, days);
  }

  // Дата в грамматическом формате
  private toGrammaticalDate(dateStr: string): string {
    return formatItalianDate(dateStr);
  }
}

// Класс для работы с LLM через промпты
export class PromptEngine {
  private llm: LLMRouter;

  constructor(llm: LLMRouter) {
    this.llm = llm;
  }

  /**
   * I modelli veloci, gratuiti e piccoli ricevono un protocollo più corto: meno
   * istruzioni duplicate e più budget utile per il JSON.
   *
   * La decisione vive in `llm/modelTier.ts`, dove è **pura e testabile**. Qui
   * resta solo la lettura del nome dal router. La regex precedente riconosceva
   * soltanto `:free` e pretendeva un separatore prima della cifra: così il
   * modello predefinito del progetto (`glm-5.3-flash`) e i modelli locali da 2-3
   * miliardi finivano nel percorso lungo, e il protocollo compatto non si
   * attivava quasi mai.
   */
  private isConstrainedModel(mechanic: 'jump' | 'converter' | 'suggestions' = 'jump'): boolean {
    return isSmallModel(this.modelFor(mechanic));
  }

  /** Modello configurato per una meccanica (`''` se il router non lo espone). */
  private modelFor(mechanic: 'jump' | 'converter' | 'suggestions' | 'npc' = 'jump'): string {
    const describe = (this.llm as any)?.describe;
    if (typeof describe !== 'function') return '';
    return String(describe.call(this.llm)?.[mechanic]?.model || '');
  }

  /** Flag narrativi: spenti di default, mai un'eccezione se il router è uno stub. */
  private narrativeFlags(): NarrativeFlags {
    const flags = (this.llm as any)?.narrative as NarrativeFlags | undefined;
    return flags ? { ...DEFAULT_NARRATIVE_FLAGS, ...flags } : DEFAULT_NARRATIVE_FLAGS;
  }

  /**
   * Selezione deterministica dei candidati del world pulse a partire dai fatti
   * canonici del gioco. Nessuna scelta geografica: senza causa → nessun
   * candidato → nessuna chiamata.
   */
  private worldPulseSelectionInput(game: GameData, result?: SimulationResult): WorldPulseSelectionInput {
    const polities = new Map<string, string>();
    for (const [id, name] of Object.entries(game.polityNames || {})) polities.set(id, name);
    try {
      for (const region of getAllRegions(game.world.regions)) {
        if (region?.owner && !polities.has(region.owner)) polities.set(region.owner, region.owner);
      }
    } catch { /* mappe legacy: si resta ai polityNames */ }

    // Relazioni **effettive**: matrice corrente + cambi del turno appena chiuso.
    const nameToId = new Map<string, string>();
    for (const [id, name] of polities) nameToId.set(String(name).toLowerCase(), id);
    const relationships: WorldPulseSelectionInput['relationships'] = [];
    for (const [from, targets] of Object.entries(game.relationships || {})) {
      for (const [to, relation] of Object.entries(targets || {})) {
        relationships.push({ from, to, relation: String(relation) });
      }
    }
    for (const change of result?.relationshipChanges || []) {
      const fromId = nameToId.get(String(change.from).toLowerCase()) || String(change.from);
      const toId = nameToId.get(String(change.to).toLowerCase()) || String(change.to);
      for (let index = relationships.length - 1; index >= 0; index -= 1) {
        const rel = relationships[index];
        if ((rel.from === fromId && rel.to === toId) || (rel.from === toId && rel.to === fromId)) relationships.splice(index, 1);
      }
      relationships.push({ from: fromId, to: toId, relation: String(change.relationship) });
    }

    // Gli eventi del turno diventano trigger/contesto per il pulse successivo.
    const recentEvents: WorldPulseSelectionInput['recentEvents'] = [];
    for (const event of result?.events || []) {
      recentEvents.push({ date: event.date, headline: event.headline, detail: event.description });
    }
    for (const turn of [...(game.results || [])].slice(-5).reverse()) {
      for (const event of turn.timelineEvents || []) {
        recentEvents.push({ date: event.date, headline: event.headline, detail: event.detail });
      }
    }

    const playerPolityId = game.playerPolityId
      || game.players?.[0]?.polityId
      || '';
    return {
      playerPolityId,
      polities: [...polities.entries()].map(([id, name]) => ({ id, name })),
      relationships,
      commitments: game.activeCommitments || '',
      recentEvents: recentEvents.slice(0, 200),
      npcDossiers: game.npcStrategicProfiles || '',
      originDate: game.currentDate,
      targetDate: result?.targetDate || undefined,
      // H09 — i filoni del preset: fanno entrare in scena i loro protagonisti.
      storylines: game.storylines,
    };
  }

  /**
   * Passaggio separato «world pulse» (flag `narrative.worldPulse`, spento di
   * default). Propone **fino a 3** eventi narrativi di nazioni non giocate che
   * hanno un trigger dinamico, e li valida con la pipeline completa (finestra
   * temporale, `EffectValidator`, narrativa-only, anti-contraddizione, contract
   * delle reactions sul **contesto dei candidati**).
   *
   * Col flag spento non parte nessuna chiamata. Un errore del pulse non tocca
   * il turno principale: il chiamante riceve `null`/`[]`.
   */
  async generateWorldPulse(
    game: GameData,
    opts: { signal?: AbortSignal; result?: SimulationResult; vars?: PromptVariables } = {},
  ): Promise<WorldPulseValidation | null> {
    if (!this.narrativeFlags().worldPulse) return null;
    if (opts.signal?.aborted) return null;

    const builder = new PromptBuilder(game);
    const vars = opts.vars ?? builder.buildVariables();
    const selection = this.worldPulseSelectionInput(game, opts.result);
    const candidates = selectWorldPulseCandidates(selection).slice(0, WORLD_PULSE_MAX_CANDIDATES);
    if (candidates.length === 0) return null;

    const originDate = vars.ORIGIN_ROUND_DATE;
    const targetDate = opts.result?.targetDate || vars.TARGET_ROUND_DATE;
    const divergenceDate = game.world?.startDate || vars.STARTING_ROUND_DATE || originDate;
    const relationshipChanges = (opts.result?.relationshipChanges || []).map(change => ({
      from: change.from, to: change.to, relationship: change.relationship,
    }));
    const context = buildWorldPulseContext(candidates);
    const prompt = buildWorldPulsePrompt({
      originDate,
      targetDate,
      divergenceDate,
      playerPolity: vars.PLAYER_POLITY,
      candidates,
      mainEvents: (opts.result?.events || []).map(event => ({ date: event.date, headline: event.headline, description: event.description })),
      relationshipChanges,
      recentChronicle: worldPulseChronicleFromVars(vars),
    });

    try {
      const response = await this.llm.generate('worldPulse', WORLD_PULSE_SYSTEM, prompt, {
        temperature: 0.4,
        maxTokens: 2_400,
        signal: opts.signal,
      });
      if (opts.signal?.aborted) return null;
      const parsed = parseWorldPulseResponse(response.content);
      return validateWorldPulse(parsed, {
        originDate,
        targetDate,
        context,
        existingEvents: opts.result?.events || [],
        contradictions: {
          relationshipChanges,
          rejectedOutcomes: (opts.result?.actionOutcomes || [])
            .filter(outcome => String(outcome.status) === 'rejected')
            .map(outcome => String(outcome.summary || '')),
          polityNames: game.polityNames || {},
        },
      });
    } catch (error) {
      // OPTIONAL ENRICHMENT: un pulse fallito non è un turno fallito.
      console.warn('[PromptEngine] World pulse non disponibile:', error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  /**
   * Gli esiti con ID inventati non devono far fallire un turno già valido.
   * Rimappiamo solo casi non ambigui (testo esatto o singolo ordine), scartiamo
   * duplicati/extra e preserviamo come unresolved ciò che non è dimostrabile.
   */
  private sanitizeSimulationResult(
    game: GameData,
    result: SimulationResult,
    actions: Array<{ actionId?: string; text: string }>,
    _maxEvents: number,
    autoJump: boolean,
    repair = false,
  ): SimulationResult {
    // Nessun troncamento per quantità: soltanto eventi completati dal modello.
    const boundedEvents = result.events || [];
    // Fuori dai modelli free l'adattatore è disattivato: ID ignoti, progetti
    // invalidi e protocolli sbagliati devono continuare a fallire chiuse
    // (C01/C02) invece di essere ridotti silenziosamente.
    if (!repair || game.strictMode) {
      return {
        ...result,
        events: boundedEvents,
        targetDate: autoJump && boundedEvents.length > 0 ? boundedEvents.at(-1)!.date : result.targetDate,
      };
    }
    const canonicalActions = actions.filter(action => !!action.actionId) as Array<{ actionId: string; text: string }>;
    const knownIds = new Set(canonicalActions.map(action => action.actionId));
    const used = new Set<string>();
    const comparable = (value: string | undefined) => String(value || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('it').replace(/\s+/g, ' ').trim();
    const knownProjects = new Set((game.ongoingProcesses || []).map(project => project.id));
    const inputOutcomes = Array.isArray(result.actionOutcomes) ? result.actionOutcomes : [];
    const actionOutcomes: ActionOutcome[] = [];

    for (const outcome of inputOutcomes) {
      let actionId = outcome.actionId && knownIds.has(outcome.actionId) && !used.has(outcome.actionId)
        ? outcome.actionId
        : undefined;
      if (!actionId && outcome.action) {
        const matches = canonicalActions.filter(action =>
          !used.has(action.actionId) && comparable(action.text) === comparable(outcome.action));
        if (matches.length === 1) actionId = matches[0].actionId;
      }
      if (!actionId && canonicalActions.length === 1 && inputOutcomes.length === 1 && !used.size) {
        actionId = canonicalActions[0].actionId;
      }
      if (!actionId || used.has(actionId)) continue;
      used.add(actionId);
      actionOutcomes.push({
        ...outcome,
        actionId,
        action: outcome.action || canonicalActions.find(action => action.actionId === actionId)?.text || '',
        completesProjectId: outcome.status === 'accepted' && outcome.completesProjectId
          && knownProjects.has(outcome.completesProjectId)
          ? outcome.completesProjectId
          : undefined,
      });
    }

    // Un voided esplicito è sufficiente per ricostruire in sicurezza l'esito
    // rejected quando il modello piccolo ha dimenticato actionOutcomes.
    for (const rejected of result.voided || []) {
      const matches = canonicalActions.filter(action =>
        !used.has(action.actionId) && comparable(action.text) === comparable(rejected.action));
      const source = matches.length === 1
        ? matches[0]
        : canonicalActions.length === 1 && (result.voided || []).length === 1 && !used.size
          ? canonicalActions[0]
          : undefined;
      if (!source || !rejected.reason?.trim()) continue;
      used.add(source.actionId);
      actionOutcomes.push({
        actionId: source.actionId,
        action: source.text,
        status: 'rejected',
        summary: rejected.reason.trim(),
        eventHeadlines: [],
      });
    }

    const events = boundedEvents;
    return {
      ...result,
      events,
      actionOutcomes,
      targetDate: autoJump && events.length > 0 ? events.at(-1)!.date : result.targetDate,
      worldChanges: result.worldChanges && typeof result.worldChanges === 'object'
        ? result.worldChanges
        : { regionOwners: {}, regionColors: {}, newFeatures: [], deletedFeatures: [] },
    };
  }

  /**
   * Unico tentativo di repair del contratto di simulazione.
   * Chiede al modello di *convertire* la risposta già prodotta nello schema
   * canonico, senza rigenerare eventi né aggiungere contenuti. Se anche questo
   * fallisce, il chiamante propaga `LLMContractError`: nessun fallback vuoto.
   */
  private async repairSimulationContract(system: string, previous: string, signal?: AbortSignal): Promise<string> {
    const repairPrompt = [
      'La risposta precedente non rispetta il contratto di output della simulazione.',
      'Converti la risposta precedente nello schema richiesto SENZA inventare, aggiungere o rimuovere eventi, esiti o cause.',
      'Non rigenerare la simulazione: traduci soltanto ciò che è già scritto.',
      'Formato: JSON Lines. Una riga JSON per ogni evento presente:',
      '{"type":"event","headline":"...","date":"AAAA-MM-GG","description":"...","mapChanges":[],"reactions":[]}',
      'e infine UNA riga JSON di chiusura:',
      '{"type":"complete","narration":"...","actionOutcomes":[],"voided":[],"startChat":[],"relationshipChanges":[],"worldChanges":{"regionOwners":{},"regionColors":{}},"targetDate":"AAAA-MM-GG"}',
      'Se non riconosci alcun evento, rispondi soltanto con la riga complete che riporta il testo originale in narration.',
      'Nessun commento, nessun markdown, nessun testo fuori dal JSON.',
      '',
      'RISPOSTA PRECEDENTE:',
      previous.slice(0, 6_000),
    ].join('\n');
    const repaired = await this.llm.generate('jump', system, repairPrompt, {
      temperature: 0.1,
      maxTokens: 4_096,
      jsonMode: false,
      signal,
    });
    return repaired.content;
  }

  async runSimulation(
    game: GameData,
    actions: Array<string | { actionId: string; text: string }>,
    jumpDays: number,
    onProgress?: (charsSoFar: number) => void,
    autoJump?: boolean,
    onEvent?: (event: SimulationEvent, index: number) => void,
    signal?: AbortSignal,
  ): Promise<SimulationResult> {
    const builder = new PromptBuilder(game);

    // Flag narrativi (spenti di default): la texture aggiunge esempi e figure
    // documentate; `tieredMemory` fa dipendere i budget dalla fascia del modello.
    const narrative = this.narrativeFlags();
    const jumpModel = this.modelFor('jump');
    const memoryBudgets = narrative.tieredMemory ? narrativeBudgetsFor(jumpModel) : undefined;

    // Обновляем целевую дату
    const vars = builder.buildVariables({ memoryBudgets });
    vars.TARGET_ROUND_DATE = this.calculateTargetDate(game.currentDate, jumpDays);
    vars.TARGET_ROUND_GRAMMATICAL_DATE = this.toGrammaticalDate(vars.TARGET_ROUND_DATE);
    const normalizedActions: Array<{ actionId?: string; text: string }> = actions.map(action => typeof action === 'string'
      ? { text: action }
      : action);
    // Contesto strutturato del motore: se presente, le reactions dell'LLM sono
    // validate in modo deterministico (actorId/optionId) con UN solo repair di
    // formato. Nei dati legacy senza contesto la validazione non si applica.
    const reactionContext = game.reactionContextData;
    // L'identità entra nel prompt: il testo è descrittivo, non una chiave.
    vars.PLAYER_ACTIONS_THIS_ROUND = normalizedActions
      .map(action => action.actionId ? `[actionId:${action.actionId}] ${action.text}` : action.text)
      .join('\n');

    const promptOverride = getPromptOverride(await resolveWorldPrompts(game), 'simulation');
    // Stima storica mantenuta per le firme dei prompt compatibili: non è un
    // tetto. Il modello termina per cause esaurite o budget tecnico di output.
    const actionsCount = normalizedActions.length;
    const maxEvents = autoJump
      ? autoJumpEventBudget(actionsCount)
      : fixedJumpEventBudget(jumpDays, actionsCount);
    const renderedOverride = promptOverride ? renderPromptTemplate(promptOverride, vars) : undefined;
    const constrained = !game.strictMode && this.isConstrainedModel('jump');
    const compactBudgets = narrative.tieredMemory && constrained ? narrativeBudgetsFor(jumpModel) : undefined;
    if (constrained && reactionContext) {
      vars.COMPACT_REACTION_CONTEXT = compactReactionContext(reactionContext, compactBudgets?.compactReactionChars ?? 2_500);
    }
    const baseSimulationPrompt = constrained
      ? buildConstrainedSimulationPrompt(vars, {
          autoJump,
          eventBudget: maxEvents,
          presetOverride: renderedOverride,
          texture: narrative.texture,
          budgets: compactBudgets,
        })
      : (() => {
          const basePrompt = renderedOverride
            ? renderedOverride
              + buildCausalityGuard(vars)
              + '\n' + buildNarrativeSituationSources(vars)
              + (autoJump ? buildAutoJumpInstruction(vars, maxEvents) : '')
            : buildSimulationPrompt(vars, { autoJump, eventBudget: maxEvents, texture: narrative.texture });
          // I preset possono definire il mondo, non rimuovere causalità,
          // autonomia del giocatore e rigore della cronaca.
          return basePrompt
            + buildSimulationNarrativeContract(vars, Boolean(promptOverride))
            + buildIncrementalOutputInstruction(vars, maxEvents, !!autoJump);
        })();
    const histories = renderPolityHistoricalBaselines(game.polityHistoricalBaselines ?? [], normalizedActions.map(action => action.text).join(' '));
    const worldContext = buildWorldNarrativeContext({ date: game.currentDate, startDate: game.world.startDate, turn: game.currentTurn,
      playerPolityId: game.playerPolityId ?? game.players[0]?.polityId ?? '',
      actorIds: reactionContext?.actors.map(actor => actor.id) ?? [],
      storylines: game.storylines, situations: game.polityNationSituations, causes: game.worldCauses });
    const prompt = baseSimulationPrompt + buildNarrativeInitiative() + buildWorldChronicleGuide() + worldContext + `\n\n[WORLD TEMPORAL BOUNDARY]\nPunto di divergenza: ${game.world.startDate || 'non disponibile: non usare storia reale esterna'}.\n`
      + (histories || `${HISTORICAL_BASELINE_RULE}\nBaseline non disponibile: usa stato corrente e storia della partita, non inventare un passato sostitutivo.`);

    let parsedObjectCount = 0;
    let emittedCount = 0;
    const emitted = new Set<string>();
    // B2: se un evento dello stream non rispetta il contratto delle reactions
    // non viene pubblicato e la pubblicazione LIVE si ferma. Gli eventi
    // successivi escono in ordine a stream concluso (dopo l'unico repair):
    // pubblicarli subito li farebbe arrivare prima dell'evento riparato, e in
    // auto-jump applicherebbe le mappe fuori ordine cronologico.
    let livePublication = true;
    let streamPublicationHalted = false;
    const emitEvent = (event: SimulationEvent) => {
      if (livePublication && streamPublicationHalted) return;
      if (reactionContext && validateReactionDecisions(event.reactions, reactionContext).length > 0) {
        if (livePublication) {
          streamPublicationHalted = true;
          console.warn('[PromptEngine] Reazioni fuori contratto nello stream: pubblicazione live sospesa, in attesa del repair.');
        }
        return;
      }
      const key = JSON.stringify(event);
      if (emitted.has(key)) return;
      emitted.add(key);
      onEvent?.(event, emittedCount++);
    };

    // system — короткая ролевая инструкция, user — большой промпт.
    // Ogni volta che nello stream si chiude un oggetto JSON `event`, lo
    // normalizziamo e lo consegniamo subito alla sessione di gioco.
    const system = constrained
      ? 'Orchestra il mondo del preset: ogni nazione persegue i propri interessi entro capacità e memoria correnti, anche senza ordini. Copia gli actionId. Non agire per il giocatore. Rispondi solo in NDJSON valido: righe event, poi una riga complete.'
      : 'Sei il simulatore di una storia alternativa. Non parafrasare gli ordini: simula decisioni autonome delle controparti rispettando personalità, priorità e memoria fornite. Ogni nazione NPC direttamente coinvolta deve rispondere nel campo reactions; il giocatore non può accettare accordi al suo posto. Usa mapChanges per cantieri, mobilitazioni, unità e opere realmente avviati o completati. Produci JSON Lines valido.';
    const requestOptions = {
      temperature: constrained ? 0.35 : 0.7,
      jsonMode: false,
      // Una singola generazione per turno, con protezione tecnica di output;
      // non esiste più un limite numerico ai dispacci.
      maxTokens: 8_000,
      signal,
    };
    let response = await this.llm.stream(
      'jump',
      system,
      prompt,
      (chars, content) => {
        onProgress?.(chars);
        if (!onEvent || !content || !content.slice(Math.max(0, chars - 256)).includes('}')) return;
        const objects = extractCompleteJsonObjects(content);
        for (const raw of objects.slice(parsedObjectCount)) {
          const record = parseIncrementalSimulationRecord(raw);
          if (record?.type === 'event') {
            // Lo stream e la persistenza devono vedere gli stessi ID: il
            // completamento è applicato qui e sugli eventi finali.
            emitEvent(reactionContext ? completeEventReactions(record.event, reactionContext) : record.event);
          }
        }
        parsedObjectCount = objects.length;
      },
      // NDJSON non è un singolo documento JSON: disattiva response_format.
      requestOptions,
    );

    let content = response.content;
    let rawObjects = extractCompleteJsonObjects(content);
    let result: SimulationResult;
    let repairAttempted = false;
    try {
      result = parseIncrementalSimulationResponse(content);
    } catch (initialError) {
      if (!(initialError instanceof LLMContractError)) throw initialError;
      // Contratto totalmente incompatibile: UN solo repair, che converte la
      // risposta precedente nello schema — mai una nuova simulazione e mai un
      // fallback vuoto che farebbe sembrare riuscito un turno senza eventi.
      repairAttempted = true;
      const repairedContent = await this.repairSimulationContract(system, content, signal);
      try {
        result = parseIncrementalSimulationResponse(repairedContent);
        content = repairedContent;
        rawObjects = extractCompleteJsonObjects(content);
      } catch (repairError) {
        if (repairError instanceof LLMContractError) {
          throw new LLMContractError(
            `repair non riuscito: la risposta resta fuori contratto (${repairError.message})`,
            { mechanic: 'jump', excerpt: repairedContent },
          );
        }
        throw repairError;
      }
    }

    const hasCompletion = rawObjects.some(raw => parseIncrementalSimulationRecord(raw)?.type === 'complete')
      || rawObjects.some(raw => Array.isArray(raw?.events) && typeof raw?.narration === 'string');
    // Se gli eventi sono arrivati ma la chiusura è stata troncata, chiediamo
    // soltanto il piccolo record complete: niente seconda simulazione e niente
    // rischio di applicare due volte la mappa. Saltato se il repair è già
    // avvenuto: un solo tentativo ausiliario per risposta.
    if (!repairAttempted && constrained && result.events.length > 0 && !hasCompletion) {
      const closurePrompt = `Completa un output di simulazione già emesso. NON generare altri eventi.\nOrdini: ${JSON.stringify(normalizedActions)}\nEventi già validi: ${JSON.stringify(result.events.map(event => ({ headline: event.headline, date: event.date, description: event.description })))}\nRispondi SOLO con una riga JSON: {"type":"complete","narration":"sintesi","actionOutcomes":[{"actionId":"ID esatto","status":"accepted|partial|rejected","summary":"esito","eventHeadlines":[]}],"voided":[],"startChat":[],"relationshipChanges":[],"worldChanges":{"regionOwners":{},"regionColors":{}},"targetDate":${autoJump ? JSON.stringify(result.events.at(-1)?.date || vars.TARGET_ROUND_DATE) : JSON.stringify(vars.TARGET_ROUND_DATE)}}`;
      try {
        const closure = await this.llm.generate(
          'jump',
          'Chiudi il protocollo senza aggiungere eventi. Copia gli actionId e rispondi soltanto con JSON valido.',
          closurePrompt,
          { temperature: 0.1, maxTokens: 2_400, jsonMode: false, signal },
        );
        const completion = extractCompleteJsonObjects(closure.content)
          .map(parseIncrementalSimulationRecord)
          .find((record): record is Extract<ReturnType<typeof parseIncrementalSimulationRecord>, { type: 'complete' }> => record?.type === 'complete');
        if (completion) result = { ...completion.result, events: result.events, incomplete: false };
      } catch (error) {
        // Gli eventi completi restano recuperabili come run incompleto; non
        // trasformiamo una chiusura ausiliaria fallita in 502/424 del turno.
        console.warn('[PromptEngine] Chiusura compatta non disponibile:', error);
      }
    }

    result = this.sanitizeSimulationResult(game, result, normalizedActions, maxEvents, !!autoJump, constrained);
    if (reactionContext) {
      // Completamento deterministico PRIMA della validazione: se il modello
      // omette `actorId`/`optionId` ma il contesto del motore li determina in
      // modo univoco, l'evento viene normalizzato qui (e persistito con gli ID),
      // invece di costare un repair o far fallire il turno.
      const completed = completeEventReactionsList(result.events, reactionContext);
      if (completed.completedEvents > 0) {
        result = { ...result, events: completed.events };
      }
    }
    // Contratto delle reactions: se l'output resta fuori contesto, UN SOLO
    // repair di formato (non rigenera la simulazione) e poi errore esplicito.
    if (reactionContext && result.events.length > 0) {
      const outcome = await repairReactionDecisions({
        events: result.events,
        context: reactionContext,
        repair: ({ events, issues, context }) => {
          // Diagnostica: la forma *originale* delle reactions spiega perché il
          // modello non ha rispettato il contratto (es. chiavi rinominate).
          console.warn(
            `[PromptEngine] Repair reactions richiesto: ${issues.map(issue => issue.code).join(', ')}`
            + ` — forma originale: ${describeReactionShape(events)}`,
          );
          return this.repairReactionFormat(system, events, issues, context, signal);
        },
      });
      if (outcome.repaired) {
        // La perdita di un attore fuori contesto è la degradazione ammessa del
        // fail-closed: resta visibile nei log, mai silenziosa.
        const dropped = result.events.reduce((total, event, index) => {
          const before = (event.reactions || []).length;
          const after = (outcome.events[index]?.reactions || []).length;
          if (before > after) console.warn(`[PromptEngine] Reaction fuori contesto omesse dal repair: ${before - after} (evento "${String(event.headline).slice(0, 80)}")`);
          return total + Math.max(0, before - after);
        }, 0);
        if (dropped > 0) console.warn(`[PromptEngine] Repair reactions: ${dropped} reaction omesse in totale.`);
        result = { ...result, events: outcome.events as SimulationEvent[] };
      }
    }
    // Provider senza streaming o modello che usa ancora il vecchio formato:
    // pubblica gli eventi validati appena arriva la risposta completa. La
    // sospensione vale solo per la fase live: qui si riprende in ordine.
    livePublication = false;
    for (const event of result.events) emitEvent(event);
    // WS-NARR-DISPATCH-PAX-QUALITY: world pulse opzionale, calcolato DOPO il
    // risultato principale e restituito in un campo separato. Non entra in
    // `result.events`, quindi non tocca budget, auto-jump, actionOutcomes,
    // voided o targetDate. Col flag spento non parte alcuna chiamata.
    const pulse = await this.generateWorldPulse(game, { signal, result, vars });
    if (pulse && pulse.accepted.length > 0) {
      return { ...result, worldPulseEvents: pulse.accepted };
    }
    return result;
  }

  /**
   * Unico repair di FORMATO per le reactions: corregge solo `actorId`/`optionId`
   * — oppure **omette** una reaction il cui attore non è ammesso dal motore,
   * perché non esiste alcun `actorId` compatibile con cui sostituirla.
   * Gli eventi (headline, date, description, mapChanges) restano quelli già
   * emessi: la simulazione non viene rigenerata né sostituita.
   *
   * Il modello reale non deve più *riscrivere* gli eventi: risponde con una
   * PATCH mirata (indice evento + indice reaction) applicata dal motore. Un
   * modello che prova a ripetere intere descrizioni di tre eventi tende a
   * troncare o a restituirne uno solo — ed è esattamente il fallimento osservato
   * in produzione (`il numero di eventi è cambiato (3 → 1)`). La patch è breve,
   * quindi non si tronca e la cronaca non può essere toccata per costruzione.
   */
  private async repairReactionFormat(
    system: string,
    events: ReactionEventLike[],
    issues: ReactionDecisionIssue[],
    context: ReactionContext,
    signal?: AbortSignal,
  ): Promise<SimulationEvent[]> {
    const allowed = context.actors
      .map(actor => `- ${actor.id} (${actor.name}): ${actor.options.map(option => option.id).join(', ') || '(nessuna opzione)'}`)
      .join('\n');
    // Bersagli della patch: SOLO le reaction segnalate dal motore, indicizzate.
    // L'indice dell'evento non è nel DTO di `issue` (che numera le reaction):
    // la mappa si ricostruisce qui con lo stesso validator deterministico.
    const targets: Array<Record<string, unknown>> = [];
    events.forEach((event, eventIndex) => {
      const eventIssues = validateReactionDecisions(event.reactions, context);
      const flagged = new Set(eventIssues.filter(issue => issue.index >= 0).map(issue => issue.index));
      for (const issue of eventIssues.filter(issue => issue.index < 0)) {
        (event.reactions || []).forEach((_reaction, reactionIndex) => flagged.add(reactionIndex));
        targets.push({ eventIndex, reactionIndex: -1, problemi: [issue.code] });
      }
      for (const reactionIndex of [...flagged].sort((a, b) => a - b)) {
        const reaction = ((event.reactions || [])[reactionIndex] || {}) as { actorId?: string; polityName?: string; response?: string };
        targets.push({
          eventIndex,
          reactionIndex,
          actorId: reaction.actorId,
          polityName: reaction.polityName,
          response: typeof reaction.response === 'string' ? reaction.response.slice(0, 240) : undefined,
          problemi: eventIssues.filter(issue => issue.index === reactionIndex).map(issue => issue.code),
        });
      }
    });
    const prompt = [
      'Correggi SOLO i campi "actorId" e "optionId" delle reactions indicate qui sotto, oppure OMETTI una reaction che non può essere corretta.',
      'NON modificare headline, date, description, mapChanges: gli eventi restano esattamente quelli già emessi.',
      'Attori e opzioni ammessi (copia gli ID esatti, scegli UNA opzione per ogni attore):',
      allowed,
      `Problemi rilevati dal motore: ${issues.map(issue => issue.message).join(' | ')}`,
      'Reactions da correggere (usa eventIndex e reactionIndex ESATTAMENTE come indicati):',
      JSON.stringify(targets),
      'Regole di correzione:',
      '- se la reaction ha un attore ammesso: scegli per lui un solo optionId fra le sue opzioni;',
      '- se la reaction ha un attore NON in elenco: OMETTILA (non rimapparla su un altro attore, non inventare ID);',
      '- non superare il numero massimo di reactions indicato; "reactions": [] è ammesso.',
      'Rispondi SOLO con un oggetto JSON, senza altro testo:',
      '{"fixes":[{"eventIndex":0,"reactionIndex":0,"actorId":"DEU","optionId":"DEU:condition"}],"omit":[{"eventIndex":0,"reactionIndex":1}]}',
      'In "fixes" elenca SOLO le reaction da correggere; in "omit" SOLO quelle da eliminare. Non restituire gli eventi.',
    ].join('\n');
    const repaired = await this.llm.generate('jump', system, prompt, {
      temperature: 0.05,
      maxTokens: 2_048,
      jsonMode: true,
      signal,
    });
    console.warn(
      `[PromptEngine] Repair reactions: risposta del modello (${repaired.content.length} caratteri):`
      + ` ${repaired.content.slice(0, 1_000)}`,
    );

    // 1) Patch compatta: la forma attesa. Il motore la applica agli eventi
    // originali, quindi lunghezza e cronaca restano identiche per costruzione.
    const patched = this.applyReactionRepairPatch(events, repaired.content);
    if (patched) return patched;

    // 2) Compatibilità: alcuni modelli rispondono ancora con gli eventi completi
    // (o col protocollo NDJSON della simulazione). In quel caso si adottano SOLO
    // le reactions, riconciliate per headline: la cronaca restituita dal repair
    // non viene mai applicata e non può rigenerare la simulazione.
    const parseAttempts = [parseSimulationResponse, parseIncrementalSimulationResponse];
    let lastError: unknown;
    for (const parse of parseAttempts) {
      try {
        const repairedEvents = parse(repaired.content).events;
        if (repairedEvents.length > 0) return this.reconcileRepairedReactions(events, repairedEvents);
        lastError = new LLMContractError('repair reactions: nessun evento nella risposta', { mechanic: 'jump' });
      } catch (error) {
        lastError = error;
      }
    }
    console.warn(
      `[PromptEngine] Repair reactions non interpretabile: ${lastError instanceof Error ? lastError.message : String(lastError)}`
      + ` — risposta (${repaired.content.length} caratteri): ${repaired.content.slice(0, 1_000)}`,
    );
    throw new LLMContractError(
      `repair reactions non interpretabile: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
      { mechanic: 'jump', excerpt: repaired.content },
    );
  }

  /**
   * Applica la patch `{fixes, omit}` del repair agli eventi originali.
   * Restituisce `null` quando la risposta non è una patch riconoscibile, così il
   * chiamante può ancora accettare il formato legacy "eventi completi".
   */
  private applyReactionRepairPatch(events: ReactionEventLike[], content: string): SimulationEvent[] | null {
    const candidates: any[] = [];
    const trimmed = content.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    try { candidates.push(JSON.parse(trimmed)); } catch { /* risposta con prosa attorno: sotto */ }
    candidates.push(...extractCompleteJsonObjects(content));

    for (const parsed of candidates) {
      const fixes = Array.isArray(parsed?.fixes) ? parsed.fixes : Array.isArray(parsed) ? parsed : [];
      const omit = Array.isArray(parsed?.omit) ? parsed.omit : [];
      if (fixes.length === 0 && omit.length === 0) continue;

      const patched = events.map(event => ({
        ...event,
        reactions: [...(event.reactions || [])],
      })) as SimulationEvent[];

      for (const fix of fixes) {
        const event = patched[Number(fix?.eventIndex)];
        if (!event || !Array.isArray(event.reactions)) continue;
        const reaction = event.reactions[Number(fix.reactionIndex)];
        if (!reaction) continue;
        event.reactions[Number(fix.reactionIndex)] = {
          ...reaction,
          ...(typeof fix.actorId === 'string' && fix.actorId.trim() ? { actorId: fix.actorId.trim() } : {}),
          ...(typeof fix.optionId === 'string' && fix.optionId.trim() ? { optionId: fix.optionId.trim() } : {}),
        };
      }
      // Le omissioni si applicano in ordine decrescente: uno splice dal basso
      // non deve spostare gli indici delle reaction ancora da eliminare.
      const omitByEvent = new Map<number, number[]>();
      for (const entry of omit) {
        const eventIndex = Number(entry?.eventIndex);
        const reactionIndex = Number(entry?.reactionIndex);
        if (!Number.isInteger(eventIndex) || !Number.isInteger(reactionIndex)) continue;
        omitByEvent.set(eventIndex, [...(omitByEvent.get(eventIndex) || []), reactionIndex]);
      }
      for (const [eventIndex, indexes] of omitByEvent) {
        const event = patched[eventIndex];
        if (!event || !Array.isArray(event.reactions)) continue;
        for (const reactionIndex of [...indexes].sort((a, b) => b - a)) {
          if (reactionIndex >= 0 && reactionIndex < event.reactions.length) event.reactions.splice(reactionIndex, 1);
        }
      }
      return patched;
    }
    return null;
  }

  /**
   * Riconcilia una risposta legacy "eventi completi" adottando SOLO le reactions
   * e mantenendo intatta la cronaca già emessa (headline, date, description,
   * mapChanges non provengono mai dal repair).
   */
  private reconcileRepairedReactions(events: ReactionEventLike[], repairedEvents: SimulationEvent[]): SimulationEvent[] {
    const label = (value: unknown) => String(value || '').trim().toLowerCase();
    return events.map((event, index) => {
      let match = repairedEvents.find(candidate => label(candidate.headline) === label(event.headline));
      if (!match && repairedEvents.length === events.length) match = repairedEvents[index];
      if (!match) return event as SimulationEvent;
      return { ...event, reactions: (match.reactions || []) as SimulationEvent['reactions'] } as SimulationEvent;
    });
  }

  async convertAction(game: GameData, actionText: string, signal?: AbortSignal): Promise<ConvertedAction> {
    const builder = new PromptBuilder(game);
    const vars = builder.buildVariablesForAction(actionText);

    const promptOverride = getPromptOverride(await resolveWorldPrompts(game), 'converter');
    const constrained = this.isConstrainedModel('converter');
    const prompt = constrained
      ? `Riformula UN ordine per la simulazione senza cambiarne l'intenzione. Italiano, massimo 650 caratteri.\nPolitia: ${vars.PLAYER_POLITY}. Data: ${vars.ORIGIN_ROUND_DATE}.\nStato utile: ${clipConstrained(vars.STRATEGIC_STATE, 2_500)}\nMappa utile: ${clipConstrained(vars.GRAND_MAP_DESCRIPTION_NO_CITY, 2_500)}\n${promptOverride ? `Regole preset: ${clipConstrained(renderPromptTemplate(promptOverride, vars), 1_500)}\n` : ''}ORDINE ORIGINALE (non perderlo): ${actionText}\nRispondi SOLO: {"type":"action|chat","text":"ordine preciso","targetPolity":"solo chat","chatMessage":"solo chat"}`
      : promptOverride ? renderPromptTemplate(promptOverride, vars) : buildConverterPrompt(vars);
    // F05 µ2: l'abort del run arresto arriva fino agli adattatori, convertitore compreso.
    const response = await this.llm.generate(
      'converter',
      'Sei l\'analista degli ordini in un gioco strategico globale. Rispondi SOLO con JSON.',
      prompt + buildNationalDecisionContext(vars) + buildActionElaborationGuard(),
      { temperature: constrained ? 0.25 : 0.5, maxTokens: constrained ? 1_200 : undefined, signal }
    );

    return parseConverterResponse(response.content, actionText);
  }

  /**
   * Convert multiple actions in a single LLM call (batch processing)
   * Significantly reduces API calls when processing multiple pending actions
   */
  async convertActionsBatch(
    game: GameData,
    actions: Array<string | { actionId: string; text: string }>,
    signal?: AbortSignal,
  ): Promise<ConvertedAction[]> {
    const normalized: Array<{ actionId?: string; text: string }> = actions.map(action => typeof action === 'string' ? { text: action } : action);
    if (normalized.length === 0) return [];
    if (normalized.length === 1) {
      // Compatibilità single-action: l'ID viene conservato fuori dalla prosa.
      return [{ ...await this.convertAction(game, normalized[0].text, signal), actionId: normalized[0].actionId }];
    }

    // Пресетный шаблон конвертера рассчитан на одно действие: с ним
    // конвертируем последовательно — корректность важнее экономии вызовов.
    if (getPromptOverride(await resolveWorldPrompts(game), 'converter')) {
      const converted: ConvertedAction[] = [];
      for (const action of normalized) {
        converted.push({ ...await this.convertAction(game, action.text, signal), actionId: action.actionId });
      }
      return converted;
    }

    const builder = new PromptBuilder(game);
    const vars = builder.buildVariables();

    const converterInputs = normalized.map((action, index) => ({
      // Le chiamate pubbliche legacy senza ID restano leggibili, ma non
      // attraversano il percorso canonico GameSession → GameController.
      actionId: action.actionId || `legacy-converter-${index + 1}`,
      text: action.text,
    }));
    const constrained = this.isConstrainedModel('converter');
    const prompt = constrained
      ? `Riformula ogni ordine senza cambiarne l'intenzione. Non eliminare record. Copia ogni actionId ESATTAMENTE. Italiano, massimo 650 caratteri per text.\nPolitia: ${vars.PLAYER_POLITY}; data: ${vars.ORIGIN_ROUND_DATE}.\nStato utile: ${clipConstrained(vars.STRATEGIC_STATE, 2_500)}\nINPUT: ${JSON.stringify(converterInputs)}\nRispondi SOLO con un array JSON: [{"actionId":"ID esatto","type":"action|chat","text":"ordine preciso","targetPolity":"solo chat","chatMessage":"solo chat"}]`
      : buildBatchConverterPrompt(vars, converterInputs);
    const response = await this.llm.generate(
      'converter',
      'Sei l\'analista degli ordini in un gioco strategico globale. Rispondi SOLO con JSON.',
      prompt + buildNationalDecisionContext(vars) + buildActionElaborationGuard(),
      { temperature: constrained ? 0.2 : 0.5, maxTokens: constrained ? Math.min(4_000, 700 + normalized.length * 700) : undefined }
    );

    const parsed = parseBatchConverterResponse(response.content);
    const used = new Set<number>();
    // Ogni input sopravvive anche a JSON parziale, record extra o ID copiati
    // male. Accettiamo un record soltanto per ID canonico, indice legacy
    // esplicito o lotto singolo; altrimenti conserviamo l'ordine originale.
    return normalized.map((source, sourceIndex) => {
      let parsedIndex = parsed.findIndex((converted, index) =>
        !used.has(index) && !!source.actionId && converted.actionId === source.actionId);
      if (parsedIndex < 0) {
        parsedIndex = parsed.findIndex((converted, index) =>
          !used.has(index) && converted.legacyIndex === sourceIndex + 1);
      }
      if (parsedIndex < 0 && normalized.length === 1 && parsed.length === 1) parsedIndex = 0;
      if (parsedIndex < 0) {
        return { actionId: source.actionId, type: 'action' as const, text: source.text };
      }
      used.add(parsedIndex);
      const converted = parsed[parsedIndex];
      return {
        ...converted,
        actionId: source.actionId,
        text: converted.text?.trim() ? converted.text : source.text,
      };
    });
  }

  async getAdvisor(game: GameData, message: string, history: AdvisorMessage[] = [], signal?: AbortSignal): Promise<string> {
    const builder = new PromptBuilder(game);
    const vars = builder.buildVariables();
    const dialogue = await prepareMinisterDialogue(builder, game, message, history, vars);
    if (dialogue) {
      return ministerDialogueResponse(dialogue.brief, async () => {
        const response = await this.llm.generate('advisor', 'Sei il ministro indicato e parli personalmente con il Presidente, non un report.', dialogue.prompt, { temperature: 0.7, signal });
        return response.content;
      }, signal, realityContextFor(game).verifiedWorldSnapshot);
    }

    const context = advisorRequestContext(game, message);
    const factPolicy = isMinisterRequest(game, message) ? VERIFIED_FACT_POLICY : ADVISOR_FACT_POLICY;
    const correction = verifiedRequestCorrection(context.verifiedWorldSnapshot, message);
    if (correction) return correction;
    // WS-CONSULENTE-PAX §5.5 — il briefing `pax` è una sola chiamata e precede
    // la pipeline agenda/repair: quella resta raggiungibile solo con `legacy`.
    if (context.mode === 'briefing' && !isMinisterRequest(game, message) && advisorBriefingEngine() === 'pax') {
      return this.paxBriefing(game, context, message, vars, signal);
    }
    const preset = await advisorPresetStyle(builder, game, message, history, vars);
    const prompt = buildRealityAdvisorPrompt(context, message, preset.history, preset.style, getJevConfig().enabled && game.ministerMemoryRequest ? 'minister' : 'advisor', game.ministerDialogueSeat);
    if (context.mode === 'briefing' && !isMinisterRequest(game, message)) {
      const agendaPrompt = buildRealityAdvisorPrompt(context, message, preset.history, preset.style, 'advisor', undefined, 'agenda');
      const discovery = await this.llm.generate('advisor', factPolicy, agendaPrompt, {
        temperature: 0.5, maxTokens: 8000, singleAttempt: true, signal,
      });
      return this.finishAdvisorDiscovery(context, discovery.content, message,
        async () => (await this.llm.generate('advisor', factPolicy, prompt, {
          temperature: 0.5, singleAttempt: true, signal,
        })).content, signal);
    }
    const response = await this.llm.generate('advisor', factPolicy, prompt, { temperature: 0.5, signal });
    return validatedAdvisorText(context, response.content,
      isMinisterRequest(game, message) ? undefined : proposalPrompt => this.repairAdvisorBriefing(proposalPrompt, signal), message);
  }

  /**
   * WS-CONSULENTE-PAX §5.5 — il briefing nazionale in stile Pax Historia.
   *
   * Una sola chiamata (temperatura 0.7, `maxTokens` 8000 per il reasoning) con
   * il prompt di `PaxBriefing.ts`, poi `parsePaxBriefing` e
   * `serializeAdvisorResponse`: il contratto con la sessione non cambia.
   *
   * Fallback (§8bis D5): se il parsing fallisce si fa **un** secondo tentativo
   * dello stesso prompt a 0.4; se fallisce ancora non si fanno altre chiamate e
   * non si inventano schede — torna il brief deterministico del motore, senza
   * ripubblicare le situazioni dei segnali (Ruling A). Un abort non ritenta mai.
   *
   * L'intro passa da `guardRealityAdvisorOutput`; se la guardia riscrive il
   * testo, la versione protetta sostituisce solo la prosa e le schede `story`
   * restano (D1). Nessun `briefingCoverage` e nessun repair: la guardia del
   * briefing legacy scarterebbe ogni scheda non `signal`.
   */
  private async paxBriefing(
    game: GameData, context: RealityAdvisorContext, message: string, vars: PromptVariables,
    signal?: AbortSignal, onToken?: (charsSoFar: number) => void,
  ): Promise<string> {
    const snapshot = context.verifiedWorldSnapshot;
    const additional = isAdvisorAdditionalProposalsRequest(message);
    const prompt = buildPaxBriefingPrompt({
      vars,
      snapshot,
      opening: snapshot.turn !== null && snapshot.turn <= 1 && snapshot.date === context.temporalScope?.initialDate,
      startDate: context.temporalScope?.initialDate ?? game.world.startDate ?? null,
      historicalBaseline: context.historicalBaseline ?? null,
      previous: game.advisorBriefingMemory?.previous ?? null,
      current: game.advisorBriefingMemory?.current ?? null,
      additional,
      countryProfileProvenance: context.countryProfileProvenance ?? null,
    });
    const attempt = async (temperature: number, streaming: boolean): Promise<AdvisorResponse> => {
      const options = { temperature, maxTokens: 8000, singleAttempt: true, signal };
      // Un briefing già lungo si guarda crescere solo sul primo tentativo: il
      // secondo è una correzione, non una seconda pubblicazione di prosa.
      const text = streaming && onToken
        ? (await this.llm.stream('advisor', PAX_BRIEFING_SYSTEM, prompt, progress => {
          if (typeof progress === 'number') onToken(progress);
        }, options)).content
        : (await this.llm.generate('advisor', PAX_BRIEFING_SYSTEM, prompt, options)).content;
      return this.parsePaxAdvisorResponse(context, text);
    };
    const rethrowIfAborted = (error: unknown): void => {
      if (signal?.aborted) throw error;
      if (error instanceof Error && error.name === 'AbortError') throw error;
      if (!(error instanceof PaxBriefingParseError)) throw error;
    };

    try {
      return serializeAdvisorResponse(await attempt(0.7, Boolean(onToken)));
    } catch (error) {
      rethrowIfAborted(error);
    }
    try {
      return serializeAdvisorResponse(await attempt(0.4, false));
    } catch (error) {
      rethrowIfAborted(error);
    }
    return serializeAdvisorResponse({ reply: context.governmentBrief, situations: [], issues: [] });
  }

  /** Blocco `pax_briefing` → `AdvisorResponse`; la guardia tocca solo l'intro. */
  private parsePaxAdvisorResponse(context: RealityAdvisorContext, text: string): AdvisorResponse {
    const parsed = parsePaxBriefing(context.verifiedWorldSnapshot, text);
    const reply = guardRealityAdvisorOutput(context, parsed.reply);
    return reply === parsed.reply ? parsed : { ...parsed, reply };
  }

  /** Phase 1 extracts independently verified situations. Phase 2 elaborates only
   * those situations through the existing canonical CouncilIssue validator.
   * Failed discovery may use one full completion. Valid threads are developed separately. */
  private async finishAdvisorDiscovery(
    context: RealityAdvisorContext, discoveredText: string, message: string,
    legacyCompletion: () => Promise<string>, signal?: AbortSignal,
  ): Promise<string> {
    // The first pass may ignore the agenda-only instruction and produce
    // premature actions. Discard them: only the second, evidence-grounded pass
    // can build council proposals. This also keeps the two phases measurable.
    const agendaText = discoveredText.replace(/```council_issue\b[^]*?(?:```|$)/gi, '');
    const discovered = parseAdvisorResponse(context.verifiedWorldSnapshot, agendaText, 'president', {
      strategicContext: context,
      includeDeterministicSituations: false,
    });
    if (!discovered.situations.length) {
      // A small model may fail to output a usable situation: preserve the old
      // single-completion protocol as a bounded fallback, without another repair.
      const fallback = await legacyCompletion();
      return validatedAdvisorText(context, fallback, undefined, message);
    }
    const reply = guardRealityAdvisorOutput(context, discovered.reply);
    if (reply !== discovered.reply) return serializeAdvisorResponse({ reply, situations: [], issues: [] });
    const agenda = parseAdvisorResponse(context.verifiedWorldSnapshot, agendaText, 'advisor', {
      strategicContext: context, includeDeterministicSituations: !isAdvisorAdditionalProposalsRequest(message),
    });
    return serializeAdvisorResponse(await developAdvisorBriefing(context.verifiedWorldSnapshot, agenda, {
      context, message, signal, complete: prompt => this.repairAdvisorBriefing(prompt, signal),
    }));
  }

  /**
   * One proposal development request (per situation during a national briefing). Canonical
   * validation and merging stay in the shared advisor response pipeline.
   */
  async repairAdvisorBriefing(prompt: string, signal?: AbortSignal): Promise<string> {
    const response = await this.llm.generate('advisor', ADVISOR_BRIEFING_REPAIR_SYSTEM, prompt, {
      temperature: 0.5, maxTokens: 6000, singleAttempt: true, signal,
    });
    return response.content;
  }

  /**
   * Этап 3: стриминговый вариант советника (живой Советник на фронте).
   * Контракт как у getAdvisor, но токены летят в onToken.
   */
  async getAdvisorStream(
    game: GameData,
    message: string,
    history: AdvisorMessage[] = [],
    onToken: (charsSoFar: number) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    const builder = new PromptBuilder(game);
    const vars = builder.buildVariables();
    const dialogue = await prepareMinisterDialogue(builder, game, message, history, vars);
    if (dialogue) {
      // La prosa e le direttive vengono pubblicate insieme dopo il controllo stilistico.
      // L'endpoint resta cancellabile e text/plain; nessuna seconda generazione.
      return ministerDialogueResponse(dialogue.brief, async () => {
        // L'avanzamento resta osservabile (annullamento/consumo SSE): il route
        // ignora i numeri, quindi il testo validato parte comunque una volta sola.
        const response = await this.llm.stream('advisor', 'Sei il ministro indicato e parli personalmente con il Presidente, non un report.', dialogue.prompt, progress => { if (typeof progress === 'number') onToken(progress); }, { temperature: 0.7, signal });
        return response.content;
      }, signal, realityContextFor(game).verifiedWorldSnapshot);
    }
    const context = advisorRequestContext(game, message);
    const factPolicy = isMinisterRequest(game, message) ? VERIFIED_FACT_POLICY : ADVISOR_FACT_POLICY;
    const correction = verifiedRequestCorrection(context.verifiedWorldSnapshot, message);
    if (correction) return correction;
    // Stesso montaggio del percorso non stream: il briefing `pax` non passa
    // dalla fase agenda né dal repair. L'avanzamento resta osservabile.
    if (context.mode === 'briefing' && !isMinisterRequest(game, message) && advisorBriefingEngine() === 'pax') {
      return this.paxBriefing(game, context, message, vars, signal, onToken);
    }
    const preset = await advisorPresetStyle(builder, game, message, history, vars);
    const prompt = buildRealityAdvisorPrompt(context, message, preset.history, preset.style, getJevConfig().enabled && game.ministerMemoryRequest ? 'minister' : 'advisor', game.ministerDialogueSeat);
    // Progress is observable, but unvalidated prose is never published.
    if (context.mode === 'briefing' && !isMinisterRequest(game, message)) {
      const agendaPrompt = buildRealityAdvisorPrompt(context, message, preset.history, preset.style, 'advisor', undefined, 'agenda');
      const discovery = await this.llm.stream('advisor', factPolicy, agendaPrompt, progress => {
        if (typeof progress === 'number') onToken(progress);
      }, { temperature: 0.5, maxTokens: 8000, singleAttempt: true, signal });
      return this.finishAdvisorDiscovery(context, discovery.content, message,
        async () => (await this.llm.generate('advisor', factPolicy, prompt, {
          temperature: 0.5, singleAttempt: true, signal,
        })).content, signal);
    }
    const response = await this.llm.stream('advisor', factPolicy, prompt, progress => {
      if (typeof progress === 'number') onToken(progress);
    }, { temperature: 0.5, signal });
    return validatedAdvisorText(context, response.content,
      isMinisterRequest(game, message) ? undefined : proposalPrompt => this.repairAdvisorBriefing(proposalPrompt, signal), message);
  }


  /**
   * Dà voce alle anime del governo. Il roster e le richieste sono quelli
   * calcolati dal motore: il modello scrive soltanto come le fazioni le
   * esprimono. In caso di risposta inutilizzabile ritorna null e la UI mostra
   * la richiesta deterministica.
   */
  async getGovernmentVoice(game: GameData, snapshot: GovernmentSnapshot): Promise<GovernmentVoices | null> {
    if (!snapshot || snapshot.factions.length === 0) return null;
    const builder = new PromptBuilder(game);
    const vars = builder.buildVariables();
    const prompt = buildGovernmentVoicePrompt(vars, snapshot, game.worldState?.factionMemory);
    const system = 'Sei la voce collettiva del governo in una storia alternativa. Rispondi solo con JSON valido, in italiano.';
    try {
      const response = await this.llm.generate('advisor', system, prompt, { temperature: 0.7, maxTokens: 1_400 });
      return parseGovernmentVoices(response.content, snapshot.factions.map((faction) => faction.id));
    } catch {
      return null;
    }
  }

  async generateNarration(
    facts: string[],
    jumpDays: number,
    currentDate: string,
    playerPolity: string,
    language: string = 'italian'
  ): Promise<string> {
    const targetDate = this.calculateTargetDate(currentDate, jumpDays);

    const prompt = buildNarrationPrompt({
      facts,
      jumpDays,
      currentDate,
      targetDate,
      playerPolity,
      language,
    });

    const response = await this.llm.generate(
      'narration',
      'Sei il cronista di una storia alternativa. Scrivi con stile vivace ma sobrio.',
      prompt,
      { temperature: 0.7 }
    );

    return parseNarrationResponse(response.content);
  }

  private calculateTargetDate(startDate: string, days: number): string {
    return addDays(startDate, days);
  }

  private toGrammaticalDate(dateStr: string): string {
    return formatItalianDate(dateStr);
  }
}
