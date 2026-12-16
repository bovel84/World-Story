/**
 * World Story — Session Registry
 * ============================
 * Manages all active GameSession instances.
 * Provides session lookup, creation, loading from DB.
 */

import { shortId } from './utils/short-id';
import { enrichGeographicObjects } from './utils/cities';
import { LLMRouter } from './llm';
import { GameSession, SaveData } from './game-session';
import { gameRepository, worldRepository } from './repositories';
import { countryRepository } from './repositories/country.repository';
import { polityDisplayNameIt } from './utils/country-facts';
import db from './database';
import path from 'path';
import { loadSimulationCatalog } from './scenario/loader';
import { scenarioDirectoryForWorld } from './scenario/package-binding';
import { semanticStateHash } from './domain/semantic-hash';
import { CountryInitialProfileError } from './core/simulation/CountryInitialProfile';
import { countryInitialProfiles } from './repositories/country-initial-profile.repository';
import { resolveWorldNaming, NotPlayablePolityError } from './scenario/world-naming';
import { BootstrapBusyError, BootstrapQueue, BOOTSTRAP_MAX_WAIT_MS, BOOTSTRAP_SYNC_INIT_FLOOR_MS } from './game/BootstrapQueue';
import { backendBuildId } from './health/build-info';

/** Stato runtime del bootstrap del Dossier nazionale: nessuna migrazione DB. */
export type GameBootstrapStatus =
  | { status: 'initializing' }
  | { status: 'ready' }
  | { status: 'failed'; error: string };

/** Un bootstrap `initializing` senza job in memoria appartiene a un processo
 *  morto: dopo il riavvio non è un gioco da caricare, è un fallimento onesto
 *  (C3). La partita resta nella riga, così l'utente può ricrearla. */
const BOOTSTRAP_INTERRUPTED = 'Inizializzazione del profilo nazionale interrotta da un riavvio del server: la partita non è giocabile. Riprova a crearla.';

/** Il profilo LLM non crea la partita e non la distrugge: l'errore è reso
 *  leggibile e gli si toglie la vecchia coda «Partita non creata», ora falsa. */
function bootstrapFailureMessage(error: unknown): string {
  if (error instanceof BootstrapBusyError) return error.message;
  if (error instanceof CountryInitialProfileError) {
    return error.message.replace(/\s*Partita non creata\.\s*$/i, '');
  }
  return 'Inizializzazione del profilo nazionale non riuscita.';
}

/** Un bootstrap fallito **prima** del fix dello stato persistito (C3) non ha né
 *  una colonna `bootstrap_status` né il profilo del giocatore: senza questa
 *  diagnosi tornava `ready` e si giocava con i dati deterministici di default
 *  (misura 2026-12-08: USA, 1914 e 1939 falliti, riavvio, partita di nuovo
 *  giocabile). La diagnosi non tocca i giochi che hanno un profilo del
 *  giocatore (bootstrap riuscito) né quelli `strict` (i cui inventari sono
 *  autorati: il profilo LLM non è previsto per costruzione).
 *
 *  Il criterio è stretto di proposito (review finale, fix mirato 1): serve
 *  **almeno un profilo di un'altra polity** e **nessuno per quella del
 *  giocatore**. Le 184 partite del DB vivo senza nessuna riga di profilo (78
 *  oltre il turn 1, la più avanzata al turn 2299) sono state create prima che
 *  `game_country_initial_profiles` esistesse: lì il profilo non era atteso e la
 *  partita si carica come prima. Le 31 che hanno fino a 223 profili altrui e
 *  nessuno del giocatore, tutte al turn 1, sono i bootstrap morti a metà. */
const LEGACY_FAILED_BOOTSTRAP =
  'La partita è stata creata prima che lo stato del bootstrap fosse registrato e il profilo nazionale del paese non è mai stato salvato: non è giocabile. Riprova a crearla.';

function legacyBootstrapFailedBeforeFix(gameId: string): boolean {
  if (gameRepository.getEconomyMode(gameId) === 'strict') return false;
  const polityId = gameRepository.getPlayers(gameId)[0]?.polityId;
  // Senza polity giocabile il profilo non è previsto: nessuna diagnosi.
  if (!polityId) return false;
  // Nessun profilo scritto: la partita è anteriore alla tabella, non un
  // bootstrap morto. Il profilo deterministico resta il suo e si carica.
  if (!countryInitialProfiles.hasAny(gameId)) return false;
  return countryInitialProfiles.get(gameId, polityId) === null;
}

/**
 * Stato di sessione di una regione: geometria, adiacenza e stato statico dal
 * world, stato dinamico dalla copia isolata della partita.
 *
 * L'adiacenza (`borders`) deve essere trasferita: senza di essa ogni lettura
 * «chi confina con me» (contesto di reazione, vicini ostili, piazzamenti di
 * frontiera) degrada a un elenco arbitrario di politie lontane. La mappa
 * equivalente di `SessionBootstrapService` la includeva già: questa copia
 * duplicata l'aveva silenziosamente dimenticata.
 */
function regionStatesFromDb(worldId: string, gameId: string): [string, any][] {
  const dynamicRegions = new Map(gameRepository.getGameRegions(gameId).map(region => [region.id, region]));
  const dbRegions = worldRepository.getRegions(worldId);
  return dbRegions.map(r => {
    const state: any = dynamicRegions.get(r.id);
    return [r.id, {
      id: r.id,
      name: r.name,
      color: state?.color || r.color,
      owner: state?.owner || r.owner,
      population: state?.population ?? r.population,
      gdp: state?.gdp ?? r.gdp,
      militaryPower: state?.militaryPower ?? r.militaryPower,
      objects: state?.objects || r.objects || [],
      svgPath: r.svgPath,
      borders: r.borders || [],
      status: state?.status || r.status || 'active',
      ...(state?.occupation ? { occupation: state.occupation } : {}),
      coastal: r.coastal,
    }];
  });
}

class SessionRegistry {
  private sessions: Map<string, GameSession> = new Map();
  /** Sessioni il cui bootstrap del Dossier è inizializzato in background. */
  private bootstrapSessions: Map<string, GameSession> = new Map();
  private bootstrapStates: Map<string, GameBootstrapStatus> = new Map();
  /** C8 — limite process-wide ai bootstrap concorrenti: il provider è uno.
   *  Iniettabile nei test per osservare la coda con finestre ridotte. */
  private readonly bootstrapQueue: BootstrapQueue;
  private provider: LLMRouter;

  constructor(provider: LLMRouter, bootstrapQueue: BootstrapQueue = new BootstrapQueue()) {
    this.provider = provider;
    this.bootstrapQueue = bootstrapQueue;
  }

  /**
   * Create a new game session
   */
  createSession(worldId: string, playerName: string, playerRegionId: string, playerColor: string = '#FF0000', difficulty?: string, estimateInitialProfile = false): {
    session: GameSession;
    playerId: string;
    gameId: string;
    ready: Promise<string>;
    /** Regione scelta e politia proprietaria, lette dal world: disponibili
     *  anche mentre il bootstrap è ancora in coda. */
    region: { id: string; name: string; polityId: string };
  } {
    const gameId = shortId();
    // R2 — La finestra del client parte da QUI (l'istante del POST): attesa in
    // coda e budget del profilo condividono la stessa scadenza. Prima si
    // fissava dopo la lettura sincrona del mondo, che in concorrenza ha
    // bloccato 25-48 s e ha spinto una creazione a 164 s.
    const requestStartedAt = Date.now();

    // R2 — Il POST non idrata il mondo intero: bastano la riga del mondo e la
    // regione scelta. Le regioni si caricano una volta sola nel bootstrap, con
    // il tempo già contato dalla finestra.
    const world = worldRepository.findMeta(worldId);
    if (!world) {
      throw new Error('World not found');
    }
    const region = worldRepository.findRegion(worldId, playerRegionId);
    if (!region) {
      throw new Error('Region not found');
    }

    // M06 µ1: flag derivato SOLO dal world binding/catalogo server-side.
    const templateId = (world as { template_id?: unknown }).template_id;
    const catalog = typeof templateId === 'string'
      ? loadSimulationCatalog(scenarioDirectoryForWorld(worldId)).catalog
      : null;
    const economyMode = catalog?.manifest.mode === 'strict' ? 'strict' as const : 'legacy' as const;
    const economyModelVersion = catalog ? `${catalog.manifest.id}@${catalog.manifest.version}` : null;

    // B2 — La creazione diretta della partita è già una scelta di nazione: su un
    // mondo nato con la proiezione storica una polity non giocabile (Timor Est
    // sotto UNTAET) va rifiutata QUI, prima di qualunque job o chiamata al
    // modello. La provenienza è quella esplicita del mondo, non il nome.
    const opening = worldRepository.openingIdentity(worldId);
    const naming = resolveWorldNaming({
      templateId: typeof templateId === 'string' ? templateId : null,
      startDate: world.start_date,
      witness: opening.witness,
      packageDirectory: opening.packageDirectory,
    });
    if (naming && !naming.isPlayable(region.owner)) {
      throw new NotPlayablePolityError(region.owner, naming.asOf);
    }

    // Create game in database
    gameRepository.create({
      id: gameId,
      worldId,
      currentTurn: 1,
      maxTurns: 100,
      status: 'playing',
      difficulty,
      economyMode,
      economyModelVersion,
    });
    // La data di inizio è un fatto del mondo e si persiste subito (C11): anche
    // se il bootstrap non parte (coda piena) o fallisce, la riga non resta al
    // sentinella 1951. `initialize` la riscrive, è idempotente.
    if (world.start_date) gameRepository.updateTurnAndDate(gameId, 1, world.start_date);

    // Il soggetto pubblico è sempre la nazione controllata. Il nome profilo
    // ricevuto dal client non deve riapparire in chat o nella cronaca. Su un
    // mondo proiettato vince il nome canonico del registro (provenienza
    // verificata); sui mondi legacy resta la regola storica, identica a prima.
    const canonicalNationalName = naming?.canonicalName(region.owner) ?? null;
    const nationalName = canonicalNationalName || polityDisplayNameIt(
      region.owner,
      countryRepository.findByCode(region.owner)?.name || region.name || region.owner,
    );
    const playerId = shortId();
    gameRepository.addPlayer({
      id: playerId,
      gameId,
      name: nationalName,
      regionId: playerRegionId,
      color: playerColor,
      polityId: region.owner,
    });

    // Stato del bootstrap PERSISTITO da subito (C3): era solo in memoria, quindi
    // dopo un riavvio una partita con il profilo fallito tornava `ready` e
    // diventava giocabile con i dati deterministici di default.
    gameRepository.setBootstrapState(gameId, estimateInitialProfile ? 'initializing' : 'ready');

    // Create session
    const session = new GameSession(gameId, worldId, this.provider);

    // C8/R2 — L'istante di creazione (POST) ancora sia l'attesa in coda sia il
    // budget del profilo: la singola creazione non può superare la finestra
    // del client, nemmeno quando l'inizializzazione del mondo è lenta.
    const profileDeadlineAt = requestStartedAt + BOOTSTRAP_MAX_WAIT_MS;
    // R2 — Pavimento di init sincrono (idratazione + passata deterministica).
    // Si applica solo a una finestra reale: una coda ridotta per test o
    // diagnostica non deve diventare «troppo corta» per definizione.
    const syncInitFloorMs = this.bootstrapQueue.windowMs >= BOOTSTRAP_SYNC_INIT_FLOOR_MS ? BOOTSTRAP_SYNC_INIT_FLOOR_MS : 0;
    const initialize = () => session.initialize(
      playerRegionId, nationalName, playerColor, difficulty, estimateInitialProfile, { profileDeadlineAt, syncInitFloorMs },
    );
    // La partita esiste già prima del primo avanzamento: senza questo salvataggio
    // la creazione non lasciava alcuna traccia in «Continua partita». Un errore
    // qui non annulla la creazione (la sessione è viva) ma non è silenzioso.
    const persistInitialAutosave = () => {
      try {
        session.refreshCouncilAtStablePoint();
        session.autoSave();
      } catch (error) {
        console.error(`[SessionRegistry] Autosave iniziale fallito build=${backendBuildId()} per ${gameId}:`, error);
      }
    };
    let ready: Promise<string>;
    if (estimateInitialProfile) {
      // ASYNC BOOTSTRAP — la sessione resta viva mentre il Dossier LLM lavora.
      // POST /games non attende: la partita esiste già e non viene cancellata
      // se la stima del profilo fallisce. La coda limita i bootstrap
      // concorrenti e rifiuta subito chi non può partire in tempo.
      this.bootstrapSessions.set(gameId, session);
      this.bootstrapStates.set(gameId, { status: 'initializing' });
      ready = this.bootstrapQueue.run(initialize, requestStartedAt, syncInitFloorMs).then(player => {
        this.bootstrapStates.set(gameId, { status: 'ready' });
        gameRepository.setBootstrapState(gameId, 'ready');
        this.bootstrapSessions.delete(gameId);
        this.sessions.set(gameId, session);
        persistInitialAutosave();
        return player;
      }, (error: unknown) => {
        const message = bootstrapFailureMessage(error);
        this.bootstrapStates.set(gameId, { status: 'failed', error: message });
        gameRepository.setBootstrapState(gameId, 'failed', message);
        // Anche un rifiuto della coda (nessun lavoro eseguito) libera la mappa:
        // la riga resta, la sessione incompleta no.
        this.bootstrapSessions.delete(gameId);
        throw error;
      });
      // Nessun lettore HTTP attende `ready`: evita un unhandled rejection.
      ready.catch(() => {});
    } else {
      ready = initialize().then(player => {
        persistInitialAutosave();
        return player;
      });
      this.sessions.set(gameId, session);
    }

    console.log('[SessionRegistry] Created session:', gameId);
    // Regione e politia sono note dal world, non dallo stato della sessione: un
    // bootstrap in coda non ha ancora caricato regioni e giocatore (C8).
    return { session, playerId, gameId, ready, region: { id: region.id, name: region.name, polityId: region.owner } };
  }

  /**
   * Stato del bootstrap del Dossier nazionale (null per partite senza stima).
   *
   * La memoria basta finché il processo è vivo; dopo un riavvio lo stato si
   * legge dalla riga `games`. Un `initializing` persistito senza job in memoria
   * è un bootstrap interrotto: `failed`, mai `ready` (C3).
   */
  getBootstrapStatus(gameId: string): GameBootstrapStatus | null {
    const live = this.bootstrapStates.get(gameId);
    if (live) return live;
    const persisted = gameRepository.getBootstrapState(gameId);
    if (!persisted) return null;
    if (persisted.status === 'ready') return { status: 'ready' };
    if (persisted.status === 'failed') {
      return { status: 'failed', error: persisted.error || 'Inizializzazione del profilo nazionale non riuscita.' };
    }
    if (persisted.status === 'initializing') return { status: 'failed', error: BOOTSTRAP_INTERRUPTED };
    // `status` nullo: partita creata prima della colonna (C3). Se ha chiesto il
    // profilo e non l'ha mai ottenuto, è un fallimento non registrato, non una
    // partita pronta (review finale, item 3).
    if (legacyBootstrapFailedBeforeFix(gameId)) return { status: 'failed', error: LEGACY_FAILED_BOOTSTRAP };
    return null;
  }

  /**
   * Get existing session from memory or load from DB
   */
  getSession(gameId: string): GameSession | null {
    // Finché il Dossier non è pronto la partita non è caricabile: il client
    // mostra l'attesa o l'errore, mai uno stato interno a metà.
    const bootstrap = this.getBootstrapStatus(gameId);
    if (bootstrap && bootstrap.status !== 'ready') return null;
    // Check memory first
    if (this.sessions.has(gameId)) {
      return this.sessions.get(gameId)!;
    }

    // Try to load from database
    const game = gameRepository.findById(gameId);
    if (!game) {
      return null;
    }

    // Reconstruct session from DB state
    const session = new GameSession(gameId, game.world_id, this.provider);

    // Get player info from DB
    const players = gameRepository.getPlayers(gameId);

    // Geometria dal world, stato dinamico dalla copia isolata della partita.
    const regionStates = regionStatesFromDb(game.world_id, gameId);

    session.reconstructFromDB({
      currentTurn: game.current_turn,
      currentDate: game.current_date || game.world?.start_date || '1951-01-01',
      difficulty: game.difficulty,
      consolidatedHistory: game.consolidated_history,
      consolidatedUpTo: game.consolidated_up_to,
      players: players.map(p => ({
        id: p.id,
        name: p.name,
        regionId: p.regionId,
        color: p.color,
        polityId: p.polityId,
      })),
      regionStates,
    });

    // Cache session
    this.sessions.set(gameId, session);

    console.log('[SessionRegistry] Loaded session from DB:', gameId);
    return session;
  }

  /**
   * Load a saved game
   */
  loadSavedGame(saveId: string): GameSession | null {
    // Get save record
    const stmt = db.prepare('SELECT * FROM saves WHERE id = ?');
    const save = stmt.get(saveId) as any;

    if (!save) {
      console.log('[SessionRegistry] Save not found:', saveId);
      return null;
    }

    // Get or create session for this game
    let session = this.getSession(save.game_id);
    if (!session) {
      console.log('[SessionRegistry] Game not found for save:', save.game_id);
      return null;
    }

    // Parse save data
    let saveData: SaveData;
    try {
      saveData = JSON.parse(save.data);
    } catch (e) {
      console.error('[SessionRegistry] Failed to parse save data:', e);
      return null;
    }

    // Verifica il contenuto originale PRIMA di qualsiasi normalizzazione:
    // una migrazione editoriale non può legittimare uno snapshot manomesso.
    // I save precedenti all'introduzione dell'hash hanno il campo vuoto: solo
    // quel formato legacy viene sigillato una volta con l'hash corrente.
    const actualHash = semanticStateHash(saveData);
    const storedHash = typeof save.content_hash === 'string' ? save.content_hash.trim() : '';
    if (storedHash && actualHash !== storedHash) {
      throw new Error('snapshot_hash_mismatch: salvataggio non integro');
    }
    if (!storedHash) {
      db.prepare('UPDATE saves SET content_hash = ? WHERE id = ?').run(actualHash, saveId);
      save.content_hash = actualHash;
    }

    // I salvataggi contengono uno snapshot delle regioni. Senza questa
    // normalizzazione uno snapshot vecchio riscriverebbe città legacy (x/y)
    // o doppioni capitale/città dopo che il registro geografico è stato sanato.
    const world = gameRepository.findById(save.game_id)?.world;
    const geography = new Map<string, any>((world?.regions || []).map((region: any) => [region.id, region]));
    let saveChanged = false;
    if (Array.isArray(saveData.regions)) {
      saveData.regions = saveData.regions.map(([regionId, region]: [string, any]) => {
        const source = geography.get(regionId);
        if (!source?.geojson) return [regionId, region];
        try {
          const parsed = JSON.parse(source.geojson);
          const objects = enrichGeographicObjects(
            region.objects || [],
            parsed?.geometry ?? parsed,
            String(source.flag || source.owner || '').toUpperCase(),
            Boolean(source.metadata?.pax_region_id),
          );
          if (JSON.stringify(objects) !== JSON.stringify(region.objects || [])) saveChanged = true;
          return [regionId, { ...region, objects }];
        } catch {
          return [regionId, region];
        }
      });
    }
    let expectedHash = save.content_hash as string;
    if (saveChanged) {
      expectedHash = semanticStateHash(saveData);
      db.prepare('UPDATE saves SET data = ?, content_hash = ? WHERE id = ?').run(JSON.stringify(saveData), expectedHash, saveId);
    }

    // Load session from save data con lo stesso controllo del checkpoint.
    session.loadFromSave(saveData, expectedHash);

    console.log('[SessionRegistry] Loaded saved game:', saveId, 'turn:', saveData.currentTurn);
    return session;
  }

  /**
   * Sessione già caricata in memoria, senza ricostruzione e senza scritture.
   *
   * Le letture che non devono creare stato (Task 1, memoria del Consiglio)
   * usano questo percorso: una sessione fredda si segnala al client, che apre
   * la partita con `GET /games/:id` (il percorso che la riscalda).
   */
  peekLoaded(gameId: string): GameSession | null {
    return this.sessions.get(gameId) ?? null;
  }

  /**
   * Get session or throw error
   */
  getSessionOrThrow(gameId: string): GameSession {
    const session = this.getSession(gameId);
    if (!session) {
      throw new Error('Game not found: ' + gameId);
    }
    return session;
  }

  /**
   * Reload active sessions from DB on server restart.
   *
   * OPZIONALE e **limitato**: le sessioni si caricano già **lazy** alla prima
   * richiesta (`getSession()`), quindi il warm-up eager non è necessario per
   * servire il gioco. Ricostruire centinaia di partite all'avvio saturava
   * l'event loop per minuti (boot da ~7 min, health intermittente).
   *
   *   OPENPAX_WARM_SESSIONS=<n>  → riscalda le n partite più recenti (default 0).
   *
   * Con il default (0) il boot è immediato e ogni partita paga il costo di
   * ricostruzione una sola volta, alla sua prima richiesta.
   */
  async reloadActiveSessions(): Promise<void> {
    const limit = Math.max(0, Math.floor(Number(process.env.OPENPAX_WARM_SESSIONS) || 0));
    if (limit === 0) {
      console.log('[SessionRegistry] Warm-up disabilitato: sessioni caricate lazy alla prima richiesta');
      return;
    }
    const stmt = db.prepare(
      "SELECT * FROM games WHERE status = 'playing' ORDER BY rowid DESC LIMIT ?",
    );
    const activeGames = stmt.all(limit) as any[];
    const total = activeGames.length;

    for (let index = 0; index < total; index += 1) {
      const game = activeGames[index];
      // Un bootstrap fallito o interrotto non si «riscalda» con i default:
      // resterebbe una partita giocabile senza profilo (C3).
      const persisted = gameRepository.getBootstrapState(game.id);
      if (persisted?.status && persisted.status !== 'ready') {
        console.log(`[SessionRegistry] Skip warm-up ${game.id}: bootstrap ${persisted.status}`);
        continue;
      }
      try {
        const session = new GameSession(game.id, game.world_id, this.provider);

        // Get player info from DB
        const players = gameRepository.getPlayers(game.id);

        // Geometria dal world, stato dinamico dalla copia isolata della partita.
        const regionStates = regionStatesFromDb(game.world_id, game.id);

        session.reconstructFromDB({
          currentTurn: game.current_turn,
          // Bug fix: restore the persisted in-game date; game is a raw row
          // here (no world join), so game.world was always undefined and the
          // date snapped back to 1951-01-01 on every server restart.
          currentDate: game.current_date || '1951-01-01',
          difficulty: game.difficulty,
          consolidatedHistory: game.consolidated_history,
          consolidatedUpTo: game.consolidated_up_to,
          players: players.map((p: any) => ({
            id: p.id,
            name: p.name,
            regionId: p.regionId,
            color: p.color,
            polityId: p.polityId,
          })),
          regionStates,
        });

        this.sessions.set(game.id, session);
      } catch (e) {
        console.error('[SessionRegistry] Failed to restore session:', game.id, e);
      }
      // Cede l'event loop a ogni sessione: le rotte restano reattive.
      await new Promise(resolve => setImmediate(resolve));
    }

    console.log(`[SessionRegistry] Warmed ${this.sessions.size} session(s)`);
  }

  /**
   * Remove session from registry
   */
  removeSession(gameId: string): void {
    this.sessions.delete(gameId);
    this.bootstrapSessions.delete(gameId);
    this.bootstrapStates.delete(gameId);
    console.log('[SessionRegistry] Removed session:', gameId);
  }

  /**
   * Get all active session IDs
   */
  getActiveSessionIds(): string[] {
    return Array.from(this.sessions.keys());
  }

  /**
   * Flush all in-memory session state to the database.
   *
   * Called on SIGTERM / SIGINT (and any other clean shutdown) so that
   * NPC mutations, queued actions, and any pending region deltas that
   * haven't yet been persisted are written before the process exits.
   * Without this, pm2 restart / docker stop / kill <pid> loses every
   * state change since the last syncRegionsToDB call inside applyTurn.
   *
   * Safe to call concurrently with normal traffic: each session's
   * syncRegionsToDB runs in its own DB transaction.
   */
  async flushAll(): Promise<void> {
    const ids = this.getActiveSessionIds();
    if (ids.length === 0) return;
    console.log(`[SessionRegistry] Flushing ${ids.length} session(s) to DB...`);
    const results = await Promise.allSettled(
      ids.map(async (id) => {
        const session = this.sessions.get(id);
        if (!session) return;
        try {
          await session.syncRegionsToDB();
        } catch (e) {
          console.error(`[SessionRegistry] Failed to flush session ${id}:`, e);
          throw e;
        }
      }),
    );
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    const failed = results.length - ok;
    console.log(`[SessionRegistry] Flush complete: ${ok} ok, ${failed} failed`);
  }
}

// Singleton instance - will be initialized in index.ts with provider
let registry: SessionRegistry | null = null;

export function initSessionRegistry(provider: LLMRouter, bootstrapQueue?: BootstrapQueue): SessionRegistry {
  registry = new SessionRegistry(provider, bootstrapQueue);
  return registry;
}

export function getSessionRegistry(): SessionRegistry {
  if (!registry) {
    throw new Error('SessionRegistry not initialized');
  }
  return registry;
}

export { SessionRegistry };
