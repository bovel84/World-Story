/**
 * World Story — GamePersistenceService
 * ====================================
 * Persistenza di basso livello di una partita, estratta da `game-session.ts`
 * (Fase 1, punto 3).
 *
 * Contiene:
 *  - i **salvataggi** nella tabella `saves` (snapshot manuali e lo snapshot
 *    `__rewind__`) e il relativo hash semantico;
 *  - la **lettura/consumo** dello snapshot di rewind (l'orchestrazione del
 *    rewind resta in `GameSession`, perché applica stato e broadcast);
 *  - il **codec del playback in pausa** (`PausedRunState`): validazione e
 *    normalizzazione dello stato serializzato in `simulation_runs`.
 *
 * Il servizio NON possiede lo stato di gioco: lo riceve tramite
 * `ctx.captureState()` (snapshot) e ne conosce solo l'ID partita.
 */

import db, { withCanonicalTransaction } from '../database';
import { shortId } from '../utils/short-id';
import { semanticStateHash } from '../domain/semantic-hash';
import { gameRepository, chatRepository, operationalObjectRepository, arsenalRepository } from '../repositories';
import { invalidateStrictEffectStaging, restoreEconomicSnapshot, validateEconomicSnapshot } from '../repositories/economy-snapshot.repository';
import {
  abandonPendingTreasuryEffects,
  filterRestorablePendingActions,
  planLegacyTreasuryRestore,
  readPersistedPlayerStock,
  restoreLegacyTreasurySnapshot,
  type LegacyTreasuryRestorePlan,
} from '../repositories/legacy-treasury-snapshot.repository';
import {
  planTransitConsultationRestore,
  restoreTransitConsultationSnapshot,
  type TransitConsultationRestorePlan,
} from '../repositories/transit-consultation-snapshot.repository';
import { normalizeDifficulty, type Difficulty } from '../prompts/difficulty';
import type { ResourceStock } from '../core/simulation/MaterialEconomy';
import type { StrictEffect } from '../core/simulation/EffectValidator';
import type { RelationshipMap } from '../core/RelationshipMatrix';
import type { PendingAction } from './OrderExecutionService';
import type { TurnResultRecord } from './TimelineService';
import type { SaveData, PausedRunState, PlayerInfo, RegionState, ActionRecord } from '../game-session';
import { countryInitialProfiles } from '../repositories/country-initial-profile.repository';
import { councilProposalRepository } from '../repositories/council-proposal.repository';
import { countryProfileRegions, validateCountryInitialProfile } from '../core/simulation/CountryInitialProfile';
import { openingMacroPolicy, openingPolicyForScenario } from '../core/simulation/OpeningMacroPolicy';
import { openingIdentityWitness } from '../scenario/world-naming';
import { worldRepository } from '../repositories/world.repository';
import type { CrisisSnapshot } from '../repositories';
import { AUTOSAVE_SAVE_NAME } from './SaveReservations';

/**
 * Stato applicabile di una sessione: le 13 grandezze che il restore tocca in
 * RAM. Il servizio lo calcola e lo consegna a `GameSession` tramite
 * `applyState`; la cattura per il rollback usa lo stesso tipo.
 */
export interface PersistenceApplyState {
  currentTurn: number;
  currentDate: string;
  players: PlayerInfo[];
  /** `undefined` = non toccare le regioni correnti. */
  regions?: Map<string, RegionState>;
  relationships: RelationshipMap | undefined;
  actions: ActionRecord[];
  results: TurnResultRecord[];
  consolidatedHistory: string;
  consolidatedUpTo: number;
  difficulty: Difficulty;
  interveneRequested: boolean;
  pendingActions: PendingAction[];
  pausedRun: PausedRunState | null;
}

export interface PersistenceContext {
  readonly gameId: string;
  /** Snapshot serializzabile dello stato corrente della sessione. */
  captureState(): SaveData;
  /** Turno corrente: fallback nel codec dei run in pausa. */
  currentTurn(): number;
  /** Polity primaria del giocatore: unica scorta coperta da C2a. */
  playerPolityId?(): string | null;
  /** Scarta la cache della scorta dopo commit o rollback di un restore. */
  invalidateStockCache?(): void;
  /** Riallinea la cache alla riga autoritativa (lettura pura, nessun upsert). */
  adoptStockCache?(polityId: string, stock: ResourceStock): void;

  // ── Restore (loadFromSave): lettura/scrittura dello stato in RAM ──
  isStrictGame(): boolean;
  /** Cattura dello stato per lo staging di rollback. */
  captureApplyState(): PersistenceApplyState;
  /** Scrive lo stato in RAM (forward e rollback). */
  applyState(state: PersistenceApplyState): void;
  /** Ripristina taxRatePct ed ending nella fase di commit (come l'originale). */
  prepareRestore(): void;
  /** Sincronizza le regioni ripristinate sul DB. */
  syncRegionsToDB(): void;
  /**
   * Effetti post-restore riuscito: crisi riportata al punto del checkpoint e
   * sfide di pace riallineate al nuovo presente.
   */
  afterRestore(restored?: { crisis?: CrisisSnapshot | null }): void;
}

export class GamePersistenceService {
  constructor(private readonly ctx: PersistenceContext) {}

  // ── Salvataggi ──────────────────────────────────────────────────────────

  /** Salva lo stato della sessione nella tabella `saves`. */
  save(name?: string): { saveId: string; currentTurn: number; currentDate: string } {
    const saveId = shortId();
    const saveData = this.ctx.captureState();
    this.insertSave(saveId, name || `Game ${new Date().toLocaleDateString()}`, saveData);

    console.log('[GameSession] Saved:', saveId, 'turn:', saveData.currentTurn);
    return { saveId, currentTurn: saveData.currentTurn, currentDate: saveData.currentDate };
  }

  /**
   * Salvataggio automatico: uno solo per partita, sovrascritto a ogni punto
   * stabile (creazione e fine avanzamento). Non è un salvataggio manuale e non
   * deve mai cancellare quelli dell'utente; la riga è protetta come snapshot
   * interno ma la UI la mostra in «Continua partita».
   */
  autoSave(): { saveId: string; currentTurn: number; currentDate: string } {
    const saveId = shortId();
    const saveData = this.ctx.captureState();
    const write = db.transaction(() => {
      db.prepare('DELETE FROM saves WHERE game_id = ? AND name = ?')
        .run(this.ctx.gameId, AUTOSAVE_SAVE_NAME);
      this.insertSave(saveId, AUTOSAVE_SAVE_NAME, saveData);
    });
    write();
    console.log('[GameSession] Autosave:', saveId, 'turn:', saveData.currentTurn);
    return { saveId, currentTurn: saveData.currentTurn, currentDate: saveData.currentDate };
  }

  private insertSave(id: string, name: string, saveData: SaveData): void {
    db.prepare(`
      INSERT INTO saves (id, game_id, name, current_turn, current_date, data, content_hash, saved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      this.ctx.gameId,
      name,
      saveData.currentTurn,
      saveData.currentDate,
      JSON.stringify(saveData),
      semanticStateHash(saveData),
      new Date().toISOString(),
    );
  }

  /**
   * F04 §9.4.1: hash semantico dello stato corrente, calcolato con la stessa
   * funzione del salvataggio (usato dal DoD del restore C12).
   */
  semanticHash(): string {
    return semanticStateHash(this.ctx.captureState());
  }

  // ── Rewind ──────────────────────────────────────────────────────────────

  /**
   * Snapshot prima del turno — base del rewind. Vive in `saves` sotto il nome
   * riservato `__rewind__`; se ne conserva uno solo (l'ultimo) per partita.
   */
  saveRewindSnapshot(): void {
    const saveData = this.ctx.captureState();
    const id = shortId();
    db.prepare(`
      INSERT INTO saves (id, game_id, name, current_turn, current_date, data, content_hash, saved_at)
      VALUES (?, ?, '__rewind__', ?, ?, ?, ?, ?)
    `).run(
      id,
      this.ctx.gameId,
      saveData.currentTurn,
      saveData.currentDate,
      JSON.stringify(saveData),
      semanticStateHash(saveData),
      new Date().toISOString(),
    );

    // Conserva soltanto l'ultimo snapshot di rewind.
    db.prepare("DELETE FROM saves WHERE game_id = ? AND name = '__rewind__' AND id != ?").run(this.ctx.gameId, id);
  }

  /**
   * Riallinea la cache della scorta all'authority dopo commit/rollback.
   *
   * Invalidare **e basta** lascerebbe la prima lettura fredda: il seed lazy
   * degli oggetti operativi legge le tecnologie dalla scorta e, con la cache
   * vuota, rientrerebbe in `snapshot()` a metà semina (reparti duplicati).
   * Perciò dopo l'invalidazione si adotta la riga **persistita** del repository:
   * nessuna semina, nessun upsert, e da lì le letture sono in cache.
   */
  private refreshStockCacheAfterAuthority(gameId: string, polityId: string | null): void {
    this.ctx.invalidateStockCache?.();
    if (!polityId) return;
    const stock = readPersistedPlayerStock(gameId, polityId);
    if (stock) this.ctx.adoptStockCache?.(polityId, stock);
  }

  /** C'è un rewind disponibile? (per la UI) */
  canRewind(): boolean {
    const row = db.prepare(
      "SELECT 1 FROM saves WHERE game_id = ? AND name = '__rewind__' LIMIT 1"
    ).get(this.ctx.gameId);
    return !!row;
  }

  /** Ultimo snapshot di rewind (`{ id, saveData, hash }`) o `null`. */
  latestRewindSnapshot(): { id: string; saveData: SaveData; hash?: string } | null {
    const row = db.prepare(
      "SELECT * FROM saves WHERE game_id = ? AND name = '__rewind__' ORDER BY saved_at DESC LIMIT 1"
    ).get(this.ctx.gameId) as any;
    if (!row) return null;

    try {
      return { id: row.id, saveData: JSON.parse(row.data) as SaveData, hash: row.content_hash ?? undefined };
    } catch (e) {
      console.error('[GameSession] Rewind: snapshot corrotto:', e);
      return null;
    }
  }

  /** Consuma lo snapshot: un secondo rewind consecutivo non è più possibile. */
  consumeRewindSnapshot(id: string): void {
    db.prepare('DELETE FROM saves WHERE id = ?').run(id);
  }

  // ── Restore (loadFromSave) ──────────────────────────────────────────────

  /**
   * Ripristina la sessione da uno snapshot. F04 §9.4.1: con `expectedHash`
   * lo snapshot è validato PRIMA di mutare la sessione; un hash incompatibile
   * rifiuta il restore. Tutte le collezioni sono ripristinate in UNA
   * transazione canonica; un errore a metà scarta lo staging RAM + DB.
   */
  loadFromSave(
    saveData: SaveData,
    expectedHash?: string | null,
    options?: { newBranch?: { originCheckpointId?: string | null; name?: string } },
  ): { branchId: string | null } {
    const gameId = this.ctx.gameId;
    const strict = this.ctx.isStrictGame();
    const strictBranchId = strict
      ? (gameRepository.getHeadBranch(gameId) || gameRepository.ensureMainBranch(gameId))
      : null;
    if (expectedHash != null && semanticStateHash(saveData) !== expectedHash) {
      if (strictBranchId) invalidateStrictEffectStaging(strictBranchId);
      throw new Error(`snapshot_hash_mismatch: lo snapshot non corrisponde al catalogo (atteso ${expectedHash.slice(0, 12)}…)`);
    }
    if (strict) {
      try {
        if (!validateEconomicSnapshot(saveData.economicState)) {
          invalidateStrictEffectStaging(strictBranchId!);
          throw new Error('strict_economic_snapshot_missing: restore strict richiede stato economico verificabile');
        }
      } catch (error) {
        // `validateEconomicSnapshot` può lanciare per ledger semanticamente
        // invalido; in ogni rifiuto strict lo staging del futuro è scartato.
        invalidateStrictEffectStaging(strictBranchId!);
        if (error instanceof Error && error.message.startsWith('strict_economic_snapshot_')) throw error;
        const detail = error instanceof Error ? error.message : 'snapshot economico invalido';
        throw new Error(`strict_economic_snapshot_invalid: ${detail}`);
      }
    }

    if (saveData.countryInitialProfiles !== undefined) {
      const snapshot = saveData.countryInitialProfiles;
      const game = gameRepository.findById(gameId);
      const world = game ? worldRepository.findById(game.world_id) : null;
      if (!world || snapshot?.version !== 1 || !Array.isArray(snapshot.profiles)) {
        throw new Error('country_initial_profile_snapshot_invalid');
      }
      // La testimonianza persistita, non il preset oggi su disco o il solo
      // ID nel salvataggio, autorizza il profilo calibrato di quel mondo.
      const identity = game && !strict && snapshot.profiles.some(profile => profile?.openingPolicy !== undefined)
        ? worldRepository.openingIdentity(game.world_id) : null;
      const witness = openingIdentityWitness(identity?.witness);
      const openingPolicy = witness && witness.presetId === identity?.templateId && witness.asOf === identity.startDate
        ? openingPolicyForScenario(witness) : undefined;
      const startDate = world.start_date || '1951-01-01';
      const seen = new Set<string>();
      if (snapshot.profiles.some(profile => {
        if (!profile || seen.has(profile.polityId)) return true;
        seen.add(profile.polityId);
        // Vecchi snapshot dello stesso scenario restano senza marcatore.
        const macro = profile.openingPolicy === undefined ? null
          : openingMacroPolicy({ openingPolicy, polityId: profile.polityId, startDate });
        // I limiti di capacità e scorte dipendono dalla popolazione: usa la
        // stessa apertura del bootstrap, non il totale nativo dell'atlante.
        const regions = macro
          ? countryProfileRegions(world.regions, startDate, { [macro.polityId]: macro.population })
          : world.regions;
        return !validateCountryInitialProfile(profile, {
          polityId: profile.polityId, startDate, regions, openingPolicy: macro?.id,
        });
      })) throw new Error('country_initial_profile_snapshot_invalid');
    }

    // P1 Task C2a — cassa e atti del Tesoro: preflight **prima** di ogni
    // mutazione. `undefined` = salvataggio precedente al campo (nessuna fonte,
    // nessuna scrittura). In strict il campo è ignorato per contratto.
    const legacyTreasuryPlan: LegacyTreasuryRestorePlan | null = strict
      ? null
      : planLegacyTreasuryRestore(saveData.legacyTreasury, {
        gameId,
        polityId: saveData.players?.[0]?.polityId ?? this.ctx.playerPolityId?.() ?? null,
        pendingActions: (saveData.pendingActions || [])
          .filter(action => action.status === 'pending' || action.status === 'processing'),
      });

    // P3-B2a — consultazioni sui transiti: preflight **prima** di ogni
    // mutazione. `undefined` = salvataggio precedente al campo: nessuna prova,
    // ma il namespace P3 del ramo abbandonato viene comunque svuotato al
    // ripristino (nessun impegno del motore può venire dal futuro). In strict
    // la fonte non esiste e il campo è ignorato per contratto.
    const transitConsultationPlan: TransitConsultationRestorePlan | null = strict
      ? null
      : planTransitConsultationRestore(saveData.transitConsultation, {
        gameId,
        playerPolityId: saveData.players?.[0]?.polityId ?? this.ctx.playerPolityId?.() ?? null,
        chats: saveData.chats,
        turn: saveData.currentTurn,
        date: saveData.currentDate,
      });

    // Task 2 — il registro delle proposte appartiene al ramo che si lascia. Il
    // ramo sorgente va letto PRIMA della transazione (un restore con ramo nuovo
    // cambia l'head): l'archivio partecipa alla stessa transazione del
    // ripristino, così un errore non lascia proposte archiviate a metà.
    const restoreSourceBranchId = gameRepository.getHeadBranch(gameId);
    // F04 passo 2: staging della RAM — il restore riuscito lo promuove, un
    // errore a metà lo scarta insieme al rollback DB.
    const staging = this.ctx.captureApplyState();
    try {
      // F04 passo 2: tutte le collezioni ripristinate in UNA transazione
      // (coda, ordini processing, relazioni, chat, processi, mondo), e il
      // ramo nuovo con il suo fencing token nella stessa transazione.
      withCanonicalTransaction(() => {
        const next: PersistenceApplyState = {
          currentTurn: saveData.currentTurn,
          currentDate: saveData.currentDate,
          players: saveData.players || [],
          // Restore regions (solo se lo snapshot le contiene)
          regions: saveData.regions ? new Map(saveData.regions) : undefined,
          relationships: saveData.relationships ?? staging.relationships,
          // Этап 2: история, консолидация, сложность (без них rewind терял контекст)
          actions: saveData.actions || [],
          results: saveData.results || [],
          consolidatedHistory: saveData.consolidatedHistory || '',
          consolidatedUpTo: saveData.consolidatedUpTo || 0,
          difficulty: normalizeDifficulty(saveData.difficulty),
          interveneRequested: false,
          // La coda appartiene al ramo salvato: ripristinala invece di perderla.
          // §9.3: gli ordini «processing» del playback sospeso tornano insieme
          // al loro run; il ramo che non li possiede più non li vede affatto.
          // C2a: un ordine tipizzato torna solo con la prova del suo atto
          // pendente nello snapshot; senza, non viene rianimato dal testo.
          pendingActions: filterRestorablePendingActions(
            (saveData.pendingActions || [])
              .filter(action => action.status === 'pending' || action.status === 'processing'),
            legacyTreasuryPlan,
          ),
          // §12/§9.3: il run in pausa del ramo ripristinato continua a esistere.
          pausedRun: this.revivePausedRun(saveData.pausedSimulationId),
        };
        this.ctx.applyState(next);
        this.ctx.prepareRestore();

        // MILITARY/WARFRONT INTEGRITY P0-1: gli oggetti persistenti sono stato
        // del ramo. Semantica **REPLACE ALL FOR GAME**: l'insieme del
        // checkpoint sostituisce quello della partita (un fronte o un reparto
        // creati nel futuro **spariscono**, uno cancellato **ritorna**).
        //
        // Compatibilità: `operationalState === undefined` = salvataggio
        // precedente a questo campo → non si tocca nulla. `{ version: 1,
        // rows: [] }` è invece un fatto e si applica (ramo senza oggetti).
        if (saveData.operationalState) {
          operationalObjectRepository.replaceAll(gameId, saveData.operationalState.rows || []);
        }
        // P5 — arsenali e dotazioni assegnate devono tornare allo stesso
        // checkpoint. `undefined` conserva la compatibilità dei save legacy.
        if (saveData.arsenalState) {
          arsenalRepository.replaceAll(gameId, saveData.arsenalState.rows || []);
        }
        if (saveData.countryInitialProfiles !== undefined) {
          countryInitialProfiles.replaceAll(gameId, saveData.countryInitialProfiles);
        }

        // Ogni altro run sospeso del ramo scartato è invalidato.
        if (!next.pausedRun) gameRepository.interruptPausedRuns(gameId);
        gameRepository.replacePendingActions(gameId, next.pendingActions);
        // Vecchi salvataggi senza chats restano compatibili e non cancellano le
        // conversazioni; i nuovi checkpoint ripristinano invece il ramo esatto.
        if (saveData.chats) chatRepository.replaceGameChats(gameId, saveData.chats);
        if (saveData.ongoingProcesses) gameRepository.replaceOngoingProcesses(gameId, saveData.ongoingProcesses);

        // Update game in DB
        gameRepository.updateTurnAndDate(gameId, next.currentTurn, next.currentDate);
        gameRepository.updateConsolidation(gameId, next.consolidatedHistory, next.consolidatedUpTo);
        gameRepository.replaceHistory(gameId, next.actions, next.results);

        // Sync restored regions to DB
        this.ctx.syncRegionsToDB();

        // F04 passo 4: lo storico del ramo abbandonato resta solo nell’archivio
        // privato. Le righe outbox pendenti appartengono al futuro scartato:
        // vengono archiviate (mai ripubblicate) nella stessa transazione.
        gameRepository.archivePendingOutbox(gameId);

        // Task 2 — Il registro delle proposte è scope di ramo: dopo un
        // ripristino nello stesso ramo l'ID vecchio non è più un bersaglio
        // valido. Le righe restano nel database, archiviate; un nuovo ramo ha
        // un altro `branchId` e nasce vuoto. Nessuna proposta può rivivere né
        // essere firmata dal futuro abbandonato. Se questa scrittura fallisce,
        // l'intera transazione (stato incluso) torna indietro.
        councilProposalRepository.archiveScope(gameId, restoreSourceBranchId);

        // P1 Task C2a — il futuro economico abbandonato non può più eseguire un
        // pagamento: gli atti pendenti del ramo lasciato diventano terminali.
        // Non tocca cassa o materiali, solo lo stato dell'effetto. In strict la
        // fonte non esiste e non viene interrogata.
        if (!strict) abandonPendingTreasuryEffects(gameId, restoreSourceBranchId);

        // F04 passo 2: il restore crea un ramo figlio con origin nel checkpoint
        // ripristinato (fencing token nuovo); il ramo abbandonato resta in
        // archivio (game_branches) e non entra mai nei prompt del ramo nuovo.
        if (options?.newBranch) {
          gameRepository.createBranch({
            id: shortId(),
            gameId,
            name: options.newBranch.name || `restore-${saveData.currentDate}`,
            parentBranchId: gameRepository.getHeadBranch(gameId),
            originCheckpointId: options.newBranch.originCheckpointId ?? null,
          });
        }
        const restoredBranchId = gameRepository.getHeadBranch(gameId) || gameRepository.ensureMainBranch(gameId);
        const economicsRestored = restoreEconomicSnapshot(
          gameId,
          restoredBranchId,
          saveData.economicState,
        );
        if (strict && !economicsRestored) throw new Error('strict_economic_snapshot_missing: restore strict richiede stato economico verificabile');

        // P1 Task C2a — cassa e atti del checkpoint, nello stesso commit del
        // resto del ripristino e **dopo** aver scelto il ramo di destinazione
        // (anche quello appena creato). Un rifiuto qui annulla cassa, ricevute
        // e stato insieme.
        if (legacyTreasuryPlan) {
          restoreLegacyTreasurySnapshot({
            gameId,
            targetBranchId: restoredBranchId,
            sourceBranchId: restoreSourceBranchId,
            snapshot: legacyTreasuryPlan.snapshot,
            turn: next.currentTurn,
            date: next.currentDate,
          });
        }

        // P3-B2a — il giornale delle consultazioni e le prove del motore sono
        // stato del ramo. Il ripristino avviene dopo la sostituzione delle chat
        // e dopo la scelta del ramo di destinazione (anche quello appena
        // creato): solo le righe provate del checkpoint vengono riancorate,
        // quelle del futuro abbandonato non tornano. Gli impegni del modello
        // non vengono letti né riscritti. Un rifiuto qui annulla tutto.
        if (transitConsultationPlan) {
          restoreTransitConsultationSnapshot({
            gameId,
            targetBranchId: restoredBranchId,
            snapshot: transitConsultationPlan.snapshot,
          });
        }
      });
    } catch (e) {
      this.ctx.applyState(staging);
      // Il rollback ha già riportato indietro DB e RAM: la cache della scorta
      // non può continuare a servire il futuro, ma viene riallineata subito
      // alla riga autoritativa (lettura pura) per non lasciare la prima
      // lettura fredda dentro il seed degli oggetti operativi.
      this.refreshStockCacheAfterAuthority(gameId, this.ctx.playerPolityId?.() ?? null);
      if (this.ctx.isStrictGame()) {
        const branchId = gameRepository.getHeadBranch(gameId);
        if (branchId) invalidateStrictEffectStaging(branchId);
      }
      throw e;
    }
    // Dopo il commit la cache della scorta è del futuro abbandonato: si scarta
    // e si riallinea alla riga ripristinata prima di `afterRestore`.
    this.refreshStockCacheAfterAuthority(
      gameId,
      legacyTreasuryPlan?.snapshot.polityId
        ?? saveData.players?.[0]?.polityId
        ?? this.ctx.playerPolityId?.()
        ?? null,
    );
    // Dopo il commit (e dopo l'eventuale apertura del nuovo ramo) la crisi torna
    // esattamente al punto del checkpoint salvato. Un salvataggio precedente a
    // questa versione non contiene lo stato di crisi: per lui non si scrive nulla.
    this.ctx.afterRestore({ crisis: saveData.crisis });
    console.log('[GameSession] Loaded from save, turn:', saveData.currentTurn);
    return { branchId: gameRepository.getHeadBranch(gameId) };
  }

  // ── Codec del playback in pausa ─────────────────────────────────────────
  /** Ricostruisce il run in pausa dalla riga DB `simulation_runs`. */
  revivePausedRun(pausedSimulationId?: string): PausedRunState | null {
    if (!pausedSimulationId) return null;
    const row = db.prepare(
      'SELECT id, status, pending_state FROM simulation_runs WHERE id = ? AND game_id = ?'
    ).get(pausedSimulationId, this.ctx.gameId) as any;
    if (!row || row.status !== 'awaiting_next' || !row.pending_state) return null;
    let parsed: any = null;
    try { parsed = JSON.parse(row.pending_state); } catch { return null; }
    return this.revivePausedRunState(parsed);
  }

  /** Ricostruisce il run in pausa da una riga già letta (`pendingState`). */
  revivePausedRunFromRow(row: any): PausedRunState | null {
    if (!row?.pendingState) return null;
    const raw = typeof row.pendingState === 'string'
      ? (() => { try { return JSON.parse(row.pendingState); } catch { return null; } })()
      : row.pendingState;
    return this.revivePausedRunState(raw);
  }

  /** Codec puro: valida e normalizza lo stato serializzato di un run. */
  revivePausedRunState(raw: any): PausedRunState | null {
    const fallbackTurn = this.ctx.currentTurn();
    try {
      if (!raw || typeof raw.runId !== 'string' || !Array.isArray(raw.remainingEvents)) return null;
      const remainingEvents = raw.remainingEvents.filter((event: any) =>
        event && typeof event.headline === 'string' && typeof event.date === 'string'
        && Array.isArray(event.mapChanges)
      );
      if (typeof raw.periodStart !== 'string' || typeof raw.destination !== 'string') return null;
      return {
        runId: raw.runId,
        periodStart: raw.periodStart,
        destination: raw.destination,
        jumpTurn: Number.isInteger(raw.jumpTurn) ? raw.jumpTurn : fallbackTurn,
        revisionBase: Number.isInteger(raw.revisionBase) ? raw.revisionBase : fallbackTurn + 1,
        remainingEvents,
        batchActionIds: Array.isArray(raw.batchActionIds) ? raw.batchActionIds : [],
        movementIntents: Array.isArray(raw.movementIntents) ? raw.movementIntents : [],
        movementChanges: Array.isArray(raw.movementChanges) ? raw.movementChanges : [],
        headlineToActionIds: raw.headlineToActionIds && typeof raw.headlineToActionIds === 'object' ? raw.headlineToActionIds : {},
        incomplete: raw.incomplete === true,
        changedRegions: Array.isArray(raw.changedRegions) ? raw.changedRegions : [],
        completion: {
          narration: typeof raw.completion?.narration === 'string' ? raw.completion.narration : '',
          convertedActions: Array.isArray(raw.completion?.convertedActions) ? raw.completion.convertedActions : [],
          actionOutcomes: Array.isArray(raw.completion?.actionOutcomes) ? raw.completion.actionOutcomes : [],
          voided: Array.isArray(raw.completion?.voided) ? raw.completion.voided : [],
          worldChanges: raw.completion?.worldChanges,
          relationshipChanges: Array.isArray(raw.completion?.relationshipChanges) ? raw.completion.relationshipChanges : [],
          startChat: Array.isArray(raw.completion?.startChat) ? raw.completion.startChat : [],
          effects: Array.isArray(raw.completion?.effects) ? raw.completion.effects as StrictEffect[] : [],
        },
        appliedCount: Number.isInteger(raw.appliedCount) ? raw.appliedCount : 0,
        currentEventId: typeof raw.currentEventId === 'string' ? raw.currentEventId : undefined,
        checkpointId: typeof raw.checkpointId === 'string' ? raw.checkpointId : undefined,
        revision: Number.isInteger(raw.revision) ? raw.revision : undefined,
      };
    } catch {
      return null;
    }
  }
}
