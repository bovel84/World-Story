/**
 * World Story — GameDataService
 * =============================
 * Assemblaggio del read model `GameData` passato al motore di prompt e
 * all'LLM, estratto da `game-session.ts` (Fase 1). È pura lettura: non muta
 * lo stato di sessione, riceve tutto tramite `GameDataContext`.
 */

import { gameRepository } from '../repositories';
import { governmentSnapshot } from '../core/simulation/GovernmentFactions';
import type { GovernmentSnapshot } from '../core/simulation/GovernmentFactions';
import { getJevConfig } from '../core/government/jev/jev.config';
import { getFactionMemory } from '../core/government/jev/jev-memory.service';
import { projectProgress } from '../core/simulation/MilitaryProduction';
import { arsenalCombatFactor, arsenalQualityIndex, arsenalStrength, naturalResourcesFor } from '../core/simulation/MilitaryIndustry';
import { effectiveEndowment, summarizeLedger } from '../core/simulation/ResourceMarket';
import { annualDebtServiceMld, creditHeadroom, creditLimit, debtOf, effectiveMaterialNeeds, netDebtOf, storageCapacity, type MaterialNeeds, type ResourceStock } from '../core/simulation/MaterialEconomy';
import { averageMaturityYears } from '../core/simulation/SovereignDebt';
import { buildReactionContext, renderReactionContext, type CurrentReactionAction, type ReactionContext } from '../core/simulation/ReactionContext';
import { polityNameAliases } from '../utils/country-facts';
import { countryRepository } from '../repositories/country.repository';
import type { NationalAccount } from '../core/simulation/WorldStateEngine';
import type { ResourceLedger } from '../core/simulation/ResourceMarket';
import type { RegionState } from '../game-session';
import { playerMilitaryPosture, renderMilitaryPosture } from './MilitaryPosture';
import { playerCentricRelationships } from './reactionInputs';
import { buildWorldReactionCauses } from './worldReactionCauses';
import type { NpcObjective } from '../core/simulation/NpcAgenda';

export interface GameDataContext {
  gameId: string;
  players(): any[];
  regions(): Map<string, RegionState>;
  playerPolityId(): string;
  currentDate(): string;
  currentTurn(): number;
  difficulty(): any;
  consolidatedHistory(): string;
  keepRawTail(): number;
  worldName(): string;
  worldBasePrompt(): string;
  worldStartDate(): string;
  worldSimulationRules(): string | undefined;
  isStrictGame(): boolean;
  publicPolityName(polityId: string): string;
  sessionAccounts(): Record<string, NationalAccount>;
  arsenalUnits(polityId: string): Record<string, number>;
  peekArsenal(polityId: string): Record<string, number> | undefined;
  resourceStock(polityId: string): ResourceStock;
  resourceLedger(polityId: string): ResourceLedger;
  /**
   * Fabbisogno militare **strutturale** dei reparti già persistiti, in sola
   * lettura. Stessa grandezza del tick e dei segnali (C6): il prompt del
   * Consigliere non può dimensionare le scorte su un conto legacy. `null`
   * quando la polity non ha reparti persistiti: resta il percorso di sempre.
   */
  persistedMilitaryNeedsForPolity?(polityId: string): MaterialNeeds | null;
  /**
   * Fabbisogno militare **del periodo** (con il coefficiente d'ordine) dei
   * reparti già persistiti, in sola lettura. Misura la copertura reale delle
   * scorte: è la stessa cifra che il tick sottrae e che i segnali confrontano
   * con lo stock. `null` senza reparti persistiti: resta il percorso legacy.
   */
  persistedPeriodMilitaryNeedsForPolity?(polityId: string): MaterialNeeds | null;
  modifiersFor(polityId: string): any;
  productionOrders(): any[];
  governmentVoices(): { key: string; data: any } | null;
  governmentVoiceKey(): string;
  peekCrisis(): any;
  ending(): any;
  pendingFundingNotes(): string | null;
  buildNpcStrategicDossiers(focusTexts: string[], accounts: Record<string, NationalAccount>): string;
  /** GAMEPLAY-LONG: impegni in vigore, pronti per il prompt. */
  activeCommitments?(): string;
  activeNpcObjectives?(): readonly NpcObjective[];
  /** H09 — i filoni attivi del preset, per il respiro del mondo. */
  activeStorylinesForWorld?(): { id: string; title: string; summary: string; parties: readonly string[]; trajectory?: string }[];
  relationships(): unknown;
  chatTranscripts(): unknown;
  actions(): any[];
  results(): any[];
}

/**
 * WS-JEV-W6 — Memoria narrativa delle fazioni, pronta per il briefing.
 * Best-effort: con il flag spento non tocca il repository e il briefing resta
 * identico. L'unica scrittura è il `touch` di accesso su `jev_memory`; nessun
 * valore deterministico entra o esce da qui.
 */
function buildFactionNarrativeMemory(ctx: GameDataContext, government: GovernmentSnapshot): Record<string, string> {
  // Best-effort: anche un flag malformato o un errore DB non devono far
  // fallire il read model. Il tetto vale sull'**intero** blocco, non per
  // fazione, così il briefing non cresce di N volte `maxFactionContextTokens`.
  try {
    const config = getJevConfig();
    if (!config.enabled) return {};
    const branchId = gameRepository.getHeadBranch(ctx.gameId);
    const map: Record<string, string> = {};
    let remaining = config.maxFactionContextTokens;
    for (const faction of government.factions) {
      if (remaining <= 0) break;
      try {
        // `touch: false`: il read model è ampio e non deve scrivere sulla sola
        // costruzione del briefing; il `touch` resta per i retrieval mirati.
        const memory = getFactionMemory({ gameId: ctx.gameId, branchId, factionId: faction.id, maxTokens: remaining, touch: false });
        if (memory.lines.length) {
          const value = memory.lines.join(' · ');
          map[faction.id] = value;
          remaining -= Buffer.byteLength(value, 'utf8');
        }
      } catch (error) {
        console.warn('[JEV] memoria narrativa della fazione non disponibile:', error);
      }
    }
    return map;
  } catch (error) {
    console.warn('[JEV] memoria narrativa delle fazioni non disponibile:', error);
    return {};
  }
}

export class GameDataService {
  constructor(private readonly ctx: GameDataContext) {}

  build(focusTexts: string[] = [], currentActions: CurrentReactionAction[] = []): any {
    const player = this.ctx.players()[0];

    // Convert regions Map to object for compatibility
    const regionsObj: Record<string, RegionState> = {};
    const regionsByPolity = new Map<string, RegionState[]>();
    for (const [id, region] of this.ctx.regions()) {
      regionsObj[id] = region;
      if (!regionsByPolity.has(region.owner)) regionsByPolity.set(region.owner, []);
      regionsByPolity.get(region.owner)!.push(region);
    }
    const polityNames: Record<string, string> = {};
    const polityAliases: Record<string, string[]> = {};
    for (const [owner] of regionsByPolity) {
      polityNames[owner] = this.ctx.publicPolityName(owner);
      // Codice stato, nome del registro e nome italiano — la stessa lista usata
      // dal resolver: un ordine può nominare la controparte in modi diversi dal
      // nome della regione e il contratto fail-closed deve poterla elencare.
      polityAliases[owner] = polityNameAliases(owner, countryRepository.findByCode(owner)?.name);
    }
    const accounts = this.ctx.sessionAccounts();
    // Arsenale della nazione giocatore: pesa sulla potenza militare effettiva.
    const playerArsenalUnits = this.ctx.arsenalUnits(this.ctx.playerPolityId());
    const playerArsenalFactor = arsenalCombatFactor(playerArsenalUnits,
      Number(accounts[this.ctx.playerPolityId()]?.forces || 0) + Number(accounts[this.ctx.playerPolityId()]?.mobilized || 0));
    // Potenza effettiva per tutte le politie con arsenale già noto (il
    // giocatore e ogni nazione NPC i cui armamenti sono stati seminati).
    const effectiveAccounts: typeof accounts = {};
    for (const [id, account] of Object.entries(accounts)) {
      const units = id === this.ctx.playerPolityId() ? playerArsenalUnits : this.ctx.peekArsenal(id);
      if (!units) { effectiveAccounts[id] = account; continue; }
      const factor = arsenalCombatFactor(units,
        Number(account.forces || 0) + Number(account.mobilized || 0));
      effectiveAccounts[id] = {
        ...account,
        arsenalStrength: arsenalStrength(units),
        arsenalCombatFactor: factor,
        effectiveMilitaryPower: Math.round(Number(account.militaryPower || 0) * factor * 10) / 10,
      } as NationalAccount;
    }

    // Righe DB riusate sia dal contesto di reazione sia dal read model.
    const pressureRows = gameRepository.listPressures(this.ctx.gameId, 'active');
    const processRows = gameRepository.getOngoingProcesses(this.ctx.gameId);
    const playerStock = this.ctx.resourceStock(this.ctx.playerPolityId());
    const playerAccountForContext = accounts[this.ctx.playerPolityId()];
    const storylines = this.ctx.activeStorylinesForWorld?.() ?? [];
    const worldCauses = buildWorldReactionCauses({ date: this.ctx.currentDate(),
      turn: this.ctx.currentTurn(), objectives: this.ctx.activeNpcObjectives?.(),
      playerPolityId: this.ctx.playerPolityId(), results: this.ctx.results(), storylines });

    // Contesto di reazione: chi è coinvolto e quali opzioni sono ammesse. È
    // calcolato una volta sola perché serve sia al prompt (testo) sia al
    // validator deterministico delle reactions (forma strutturata).
    //
    // I rapporti passati qui sono SOLO quelli che riguardano il giocatore: la
    // matrice completa faceva entrare fra gli attori qualunque politia con un
    // rapporto registrato altrove, riempiendo il tetto di 8 con nazioni lontane
    // al posto dei vicini reali (che il motore ricava dall'adiacenza).
    const playerRelationships = playerCentricRelationships(
      this.ctx.relationships() as Record<string, Record<string, string>> | undefined,
      this.ctx.playerPolityId(),
    );
    const reactionContextData: ReactionContext = buildReactionContext({
      playerPolityId: this.ctx.playerPolityId(),
      playerPolityName: polityNames[this.ctx.playerPolityId()],
      focusTexts,
      currentActions,
      worldCauses,
      polityNames,
      polityAliases,
      regions: regionsObj,
      relationships: playerRelationships,
      accounts: effectiveAccounts,
      resources: {
        debt: debtOf(playerStock),
        creditLimit: creditLimit(playerAccountForContext),
        creditHeadroom: creditHeadroom(playerStock, playerAccountForContext),
        stock: playerStock as unknown as Record<string, number>,
      },
      // MG06 — Le risorse PROPRIE di ogni polity, non solo del giocatore.
      // `resources` è la proiezione del giocatore: usarla per le opzioni di una
      // controparte attribuiva a quella nazione il margine di chi subisce la
      // reazione. Qui il motore dichiara ciò che sa di ciascuna: chi non ha i
      // numeri resta senza voce, e il contesto lo dice invece di dedurli.
      polityResources: Object.fromEntries(
        Object.keys(effectiveAccounts)
          .filter(polityId => polityId !== this.ctx.playerPolityId())
          .map(polityId => {
            const account = effectiveAccounts[polityId];
            const stock = this.ctx.resourceStock(polityId);
            return [polityId, stock && account
              ? { creditHeadroom: creditHeadroom(stock, account) }
              : {}];
          }),
      ),
      government: {
        factions: governmentSnapshot(playerAccountForContext).factions.map(faction => ({
          id: faction.id, name: faction.name, pressure: faction.pressure, stance: faction.stance,
        })),
      },
      pressures: pressureRows.map(record => ({ id: record.id, kind: record.kind, title: record.title, detail: record.detail })),
      ongoingProcesses: processRows.map((process: any) => ({ id: process.id, title: process.title, sourceActionId: process.source_action_id })),
      crisis: { level: this.ctx.peekCrisis().level, headline: this.ctx.peekCrisis().headline },
    });

    // WS-JEV-W6 — La fotografia del governo e la sua memoria narrativa,
    // calcolate una volta per il briefing. I numeri restano del motore.
    const government = governmentSnapshot(accounts[this.ctx.playerPolityId()]);
    const factionMemory = buildFactionNarrativeMemory(this.ctx, government);

    return {
      id: this.ctx.gameId,
      currentDate: this.ctx.currentDate(),
      currentTurn: this.ctx.currentTurn(),
      difficulty: this.ctx.difficulty(),
      consolidatedHistory: this.ctx.consolidatedHistory(),
      consolidationTail: this.ctx.keepRawTail(),
      // Stato materiale del mondo: è ricostruito dal motore deterministico
      // dalla mappa e quindi non può contraddire la memoria narrativa.
      worldState: {
        accounts: effectiveAccounts,
        resources: (() => {
          const stock = this.ctx.resourceStock(this.ctx.playerPolityId());
          const account = accounts[this.ctx.playerPolityId()];
          // C6 — Una sola contabilità: il fabbisogno (e con esso il tetto del
          // magazzino) è quello dei reparti persistiti, la stessa grandezza che
          // il tick consuma e che i segnali confrontano con le scorte. Il conto
          // legacy (`forces`) resta solo per le polity senza reparti.
          // Round 2 — La **copertura** usa il fabbisogno del periodo (ordine
          // incluso), quello che il tick sottrae davvero; il **tetto** resta
          // sulla base strutturale di pace: la guerra consuma di più, non
          // costruisce depositi nuovi.
          const structural = this.ctx.persistedMilitaryNeedsForPolity?.(this.ctx.playerPolityId()) ?? undefined;
          const period = this.ctx.persistedPeriodMilitaryNeedsForPolity?.(this.ctx.playerPolityId()) ?? structural;
          const needs = effectiveMaterialNeeds(account, null, period);
          return {
            stock,
            account,
            natural: summarizeLedger(this.ctx.resourceLedger(this.ctx.playerPolityId()), account),
            debt: Math.round(debtOf(stock) * 100) / 100,
            /** Lordo = titoli + scoperto; netto = lordo − cassa positiva. */
            debtGross: Math.round(debtOf(stock) * 100) / 100,
            debtNet: Math.round(netDebtOf(stock) * 100) / 100,
            /** Bilancio ordinario canonico del conto in lettura. */
            budget: account?.ordinaryBudget ?? null,
            annualInterest: Math.round(annualDebtServiceMld(stock) * 100) / 100,
            averageMaturityYears: averageMaturityYears(stock.debts, this.ctx.currentDate()),
            creditLimit: creditLimit(account),
            creditHeadroom: Math.round(creditHeadroom(stock, account) * 100) / 100,
            capacity: storageCapacity(account, effectiveMaterialNeeds(account, null, structural)),
            needs,
          };
        })(),
        // Ordini di produzione in corso con percentuale di completamento.
        production: this.ctx.productionOrders()
          .filter(order => order.status === 'in_progress')
          .map(order => ({ id: order.id, name: order.name, quantity: order.quantity, progress: Math.round(order.progress), note: order.note })),
        // Modificatori nazionali attivi (proposti dal modello, poi decadono).
        modifiers: this.ctx.modifiersFor(this.ctx.playerPolityId()),
        // Arsenale e risorse naturali: tratti materiali della nazione, non
        // inventati dal modello. Il catalogo completo resta nelle API.
        arsenal: {
          units: playerArsenalUnits,
          strength: arsenalStrength(playerArsenalUnits),
          qualityIndex: arsenalQualityIndex(playerArsenalUnits),
          naturalResources: effectiveEndowment(this.ctx.resourceLedger(this.ctx.playerPolityId()), naturalResourcesFor(this.ctx.playerPolityId())),
        },
        // Potenza militare effettiva: è il numero su cui si risolvono i
        // combattimenti narrati (potenza mappa × qualità/copertura dell'arsenale).
        military: {
          combatFactor: playerArsenalFactor,
          baseMilitaryPower: Math.round(Number(accounts[this.ctx.playerPolityId()]?.militaryPower || 0)),
          effectiveMilitaryPower: Math.round(Number(accounts[this.ctx.playerPolityId()]?.militaryPower || 0) * playerArsenalFactor * 10) / 10,
        },
        // Anime del governo: chi preme dentro la nazione. Il motore le calcola
        // dalle stesse cifre del dossier; le voci LLM, se generate, restano
        // valide solo per il turno corrente e non attraversano il salto.
        government,
        factionMemory,
        governmentVoices: this.ctx.governmentVoices()?.key === this.ctx.governmentVoiceKey()
          ? this.ctx.governmentVoices()?.data
          : undefined,
        // Sfide del momento: generate dal motore, scelte dal giocatore. Il
        // narratore le riceve come fatti aperti, non come invenzioni.
        pressures: pressureRows.map(record => ({
          id: record.id,
          kind: record.kind,
          title: record.title,
          detail: record.detail,
          severity: record.severity,
          source: record.source,
          options: record.options.map(option => ({ id: option.id, label: option.label, detail: option.detail })),
        })),
        // Crisi: il narratore deve sapere quanto la nazione è vicina al
        // collasso, per non raccontare un successo che la realtà smentisce.
        crisis: (() => {
          const state = this.ctx.peekCrisis();
          return {
            level: state.level,
            headline: state.headline,
            summary: state.summary,
            risks: state.risks.map((risk: any) => ({
              dimension: risk.dimension,
              level: risk.level,
              score: risk.score,
              title: risk.title,
              drivers: risk.drivers,
              // GAMEPLAY-LONG: giorni di criticità accumulati (non più turni).
              days: state.criticalDays[risk.dimension],
            })),
          };
        })(),
        ending: this.ctx.ending()
          ? { kind: this.ctx.ending().kind, title: this.ctx.ending().title, summary: this.ctx.ending().summary }
          : undefined,
        // Ordini senza copertura: il narratore sa già che non possono riuscire.
        orderFunding: this.ctx.pendingFundingNotes() ?? undefined,
      },
      world: {
        name: this.ctx.worldName(),
        basePrompt: this.ctx.worldBasePrompt(),
        startDate: this.ctx.worldStartDate() || this.ctx.currentDate(),
        regions: regionsObj,
      },
      // Этап 5: правила симуляции мира → HISTORICAL_PRESET_SIMULATION_RULES
      simulationRules: this.ctx.worldSimulationRules() ?? undefined,
      // Gli adapter permissivi per modelli free restano disattivati nelle
      // partite strict, che devono fallire chiuse su ogni protocollo invalido.
      strictMode: this.ctx.isStrictGame(),
      players: this.ctx.players().map(p => ({
        id: p.id,
        name: p.polityId === this.ctx.playerPolityId() ? this.ctx.publicPolityName(this.ctx.playerPolityId()) : p.name,
        regionId: p.regionId,
        polityId: p.polityId,
      })),
      playerPolityId: this.ctx.playerPolityId(),
      playerPolityName: polityNames[this.ctx.playerPolityId()],
      polityNames,
      // Stato diplomatico persistente: il prompt usa questi rapporti per
      // motivare le reazioni delle altre politie, non per inventarle.
      relationships: this.ctx.relationships(),
      // Identità stabile + priorità dinamiche + memoria per le politie davvero
      // rilevanti al teatro corrente. È la stessa fonte usata dalle chat.
      npcStrategicProfiles: this.ctx.buildNpcStrategicDossiers([
        ...focusTexts,
        ...reactionContextData.actors.filter(actor => !actor.id.includes(':')).map(actor => actor.name),
      ], accounts),
      // H09 — i filoni attivi del preset: fanno entrare in scena i protagonisti
      // nel respiro del mondo. Significato del preset, mai un fatto del motore.
      storylines,
      worldCauses,
      // Il registro degli impegni è strutturato e dura più della cronaca: il
      // narratore lo riceve come vincolo, non come ricordo approssimativo.
      activeCommitments: this.ctx.activeCommitments?.() ?? '',
      // Il motore decide chi è coinvolto e quali opzioni sono materialmente
      // possibili: il prompt riceve un contesto già filtrato e limitato.
      // `currentActions` è il lotto del turno corrente (con ID canonico): lo
      // storico azioni non entra mai nel trigger.
      reactionContext: [
        renderReactionContext(reactionContextData),
        // Una mossa militare materiale esiste sulla mappa ma non è un ordine
        // testuale: senza questa riga il contesto mostrerebbe attori e opzioni
        // militari senza che nulla di materiale li motivi. Il blocco resta
        // fuori dalla forma strutturata: il contratto actorId/optionId e il
        // validator non cambiano.
        renderMilitaryPosture(
          playerMilitaryPosture(Object.values(regionsObj), this.ctx.playerPolityId()),
          polityNames[this.ctx.playerPolityId()],
        ),
      ].filter(Boolean).join('\n'),
      // Stesso contesto in forma strutturata: serve al validator deterministico
      // delle reactions (actorId/optionId) nel percorso di simulazione.
      reactionContextData,
      // I progetti attivi sono contesto canonico anche senza nuovi ordini.
      // LLM riceve ID e date, non deve riconoscerli per titolo.
      ongoingProcesses: processRows.map((process: any) => ({
        id: process.id,
        sourceActionId: process.source_action_id,
        title: process.title,
        summary: process.summary,
        startedDate: process.started_date,
        expectedDate: process.expected_date || undefined,
        // Percentuale di completamento calcolata dal motore, non dal modello.
        progress: Number(process.progress) >= 0 && process.progress !== null
          ? Number(process.progress)
          : projectProgress(process.started_date, process.expected_date, this.ctx.currentDate()),
        progressNote: process.progress_note || undefined,
      })),
      actions: this.ctx.actions(),
      results: this.ctx.results(),
      // Le trattative diplomatiche entrano nella simulazione (i patti contano)
      chatTranscripts: this.ctx.chatTranscripts(),
    };
  }
}
