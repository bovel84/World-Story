/**
 * World Story — Games: state routes (Fase 5)
 * =========================================
 * Stato nazionale, risorse, arsenale, fisco, pressioni e crisi.
 */
import { Router } from 'express';
import { shortId } from '../../utils/short-id';
import { gameRepository, worldRepository } from '../../repositories';
import { countryRepository } from '../../repositories/country.repository';
import { getSessionRegistry } from '../../session-registry';
import { readGovernmentAgenda, readCabinetSession } from '../../game/GovernmentReadings';
import { nationalQuestions, nationalSituationLines } from '../../core/government/RealitySignals';
import { describeCountryProfileProvenance } from '../../core/simulation/CountryInitialProfile';
import { buildOpeningContext, buildDeterministicOpeningResponse } from '../../core/government/OpeningNarrative';
import { renderOpeningNarrative } from '../../core/government/OpeningNarrativeRenderer';
import { SimulationInProgressError, SimulationPausedError, SimulationStaleCheckpointError, GameOverError, type TurnResultRecord, type PausedBatchResult } from '../../game-session';
import { IdempotencyConflictError, simulationJobService } from '../../jobs/SimulationJobService';
import { addDays, jumpHorizon, resolveStoredGameDate } from '../../core/simulation/calendar';
import { addSSEClient, removeSSEClient, broadcastToGame, hasClients } from '../../sse';
import { LLMError } from '../../llm';
import path from 'path';
import { loadSimulationCatalog } from '../../scenario/loader';
import { listPlayablePresets, loadPreset } from '../../utils/preset-loader';
import { boundScenarioPreset, resolveWorldPackage } from '../../scenario/package-binding';
import { resolveLegacyPresetName, worldDisplayName } from '../../utils/world-name';
import { polityDisplayNameIt } from '../../utils/country-facts';
import { resolveWorldNaming, worldPolityDisplayName, NotPlayablePolityError } from '../../scenario/world-naming';

import { loadWorldMapAssets } from '../../game/WorldMapAssets';
import type { SimulationCatalog } from '../../scenario/types';
import { normalizeOrderIntent } from '../../core/feasibility/intent';
import { FeasibilityService } from '../../core/feasibility/FeasibilityService';
import { AssessmentStore } from '../../core/feasibility/AssessmentStore';
import { createCashflow, FinanceError } from '../../services/FinanceService';
import { createReservation, InsufficientAvailabilityError, ReservationError } from '../../services/ReservationService';
import { ledgerUnitId, bootstrapCatalogEconomy } from '../../services/StrictEffectProducerService';
import { executeMandateEconomy } from '../../services/MandateEconomyService';
import { createMandateRecord, getMandateRemaining, MandateConflictError } from '../../services/MandateService';
import { MandateError } from '../../core/mandates/MandateEngine';
import { MandateDecisionError, acknowledgeMandateDecision, cancelMandateAndResolveDecisions, listOpenMandateDecisions } from '../../services/MandateDecisionService';
import { parseInteger } from '../../domain/quantities';
import {
  TRADE_ERROR_CODES, PROCURE_ERROR_CODES, DEBT_ERROR_CODES, FORMATION_ERROR_CODES, UNIT_ERROR_CODES,
  respondDomainError, respondRouteError, normalizeAdvisorHistory,
  bindStrictEconomy, respondEconomyError, respondMandateError,
  respondLegacyFeasibility, respondTimeSkipResult, respondJobFailure,
  assessmentStore,
} from './helpers';
import { validateBody } from '../validation';
import { createGameSchema } from './schemas';
import { CountryInitialProfileError } from '../../core/simulation/CountryInitialProfile';
// Il titolo è quello della revisione del mondo: una revisione è immutabile,
// quindi si memorizza per revisione (o per preset legacy non versionato).
const presetTitleByRevision = new Map<string, string | null>();
function presetTitle(worldId: string, templateId: string): string | null {
  try {
    const bound = resolveWorldPackage(worldId);
    const key = bound?.revisionId ?? `legacy:${templateId}`;
    if (!presetTitleByRevision.has(key)) {
      presetTitleByRevision.set(key, (bound ? boundScenarioPreset(bound) : loadPreset(templateId))?.name ?? null);
    }
    return presetTitleByRevision.get(key) ?? null;
  } catch {
    return null;
  }
}

// I mondi legacy possono non avere `template_id`. Non si indovina dal nome:
// si consulta il catalogo built-in e si accetta solo una corrispondenza unica
// al nome generato (preset + suffisso data). Senza prova unica si restituisce
// null e `worldDisplayName` lascia intatto il nome persistito.
let catalogPresetNames: string[] | null = null;
function legacyPresetTitle(name: string): string | null {
  if (!catalogPresetNames) {
    catalogPresetNames = listPlayablePresets().map(preset => preset.name).filter(Boolean);
  }
  return resolveLegacyPresetName(name, catalogPresetNames);
}


export function registerStateRoutes(router: Router): void {
router.post('/', async (req, res) => {
  if (!validateBody(res, createGameSchema, req.body)) return;
  const worldId = req.body.worldId || req.body.world_id;
  const playerName = req.body.playerName || req.body.player_name;
  const playerRegionId = req.body.playerRegionId || req.body.player_region_id;

  try {
    const { playerId, gameId, region } = getSessionRegistry().createSession(
      worldId,
      playerName || '',
      playerRegionId,
      req.body.playerColor || req.body.player_color || '#FF0000',
      req.body.difficulty,
      true, // Server-owned: at most one bootstrap estimate, never a Government read.
    );
    // ASYNC BOOTSTRAP — non si attende il Dossier LLM: la partita esiste già,
    // il client fa polling su /bootstrap-status. Regione e politia arrivano dal
    // world, quindi sono note anche se il bootstrap è ancora in coda (C8).
    res.json({
      game_id: gameId,
      player_id: playerId,
      player_polity_id: region.polityId,
      region: { id: region.id, name: region.name },
      bootstrap_status: 'initializing',
    });
  } catch (e: any) {
    if (e instanceof CountryInitialProfileError) {
      res.status(503).json({ error: e.message });
    } else if (e instanceof NotPlayablePolityError) {
      // B2 — scelta diretta di un territorio presente ma non giocabile alla
      // data del mondo proiettato: rifiuto prima di qualunque job o modello.
      res.status(400).json({ error: e.message, code: e.code, as_of: e.asOf, polity_id: e.polityId });
    } else if (e.message === 'World not found') {
      res.status(404).json({ error: 'World not found' });
    } else if (e.message === 'Region not found') {
      res.status(404).json({ error: 'Region not found' });
    } else {
      console.error('[POST /api/games] Error:', e);
      res.status(500).json({ error: 'Failed to create game' });
    }
  }
});

/**
 * BOOTSTRAP-STATUS — stato runtime del Dossier iniziale. `ready` per le partite
 * senza stima (legacy/salvataggi) o con bootstrap concluso; `failed` porta un
 * errore già sanitizzato, senza stack/prompt/body del provider.
 */
router.get('/:id/bootstrap-status', (req, res) => {
  const status = getSessionRegistry().getBootstrapStatus(req.params.id);
  if (status) {
    res.json(status);
    return;
  }
  if (gameRepository.findById(req.params.id)) {
    res.json({ status: 'ready' });
    return;
  }
  res.status(404).json({ error: 'Game not found' });
});

router.get('/:id', (req, res) => {
  // Un Dossier ancora in preparazione o fallito non è un gioco caricabile:
  // niente fallback legacy su una sessione incompleta.
  const bootstrap = getSessionRegistry().getBootstrapStatus(req.params.id);
  if (bootstrap?.status === 'initializing') {
    res.status(425).json({ error: 'Game initialization in progress', bootstrap_status: 'initializing' });
    return;
  }
  if (bootstrap?.status === 'failed') {
    res.status(409).json({ error: bootstrap.error, bootstrap_status: 'failed' });
    return;
  }

  // Leggere o riaprire una partita non deve mai far scorrere il calendario.
  const game = gameRepository.findById(req.params.id);
  if (!game) {
    res.status(404).json({ error: 'Game not found' });
    return;
  }

  const dynamicRegions = new Map(gameRepository.getGameRegions(game.id).map(region => [region.id, region]));
  const gameRegions = game.world.regions.map((region: any) => ({
    ...region,
    ...(dynamicRegions.get(region.id) || {}),
    initialOwner: region.owner,
  }));
  const ownerRegionCounts = new Map<string, number>();
  const ownerRegionNames = new Map<string, string[]>();
  for (const region of gameRegions) {
    ownerRegionCounts.set(region.owner, (ownerRegionCounts.get(region.owner) || 0) + 1);
    const names = ownerRegionNames.get(region.owner);
    if (names) names.push(region.name);
    else ownerRegionNames.set(region.owner, [region.name]);
  }

  // §9.3: il client riconcilia anche il playback scaglionato dopo refresh o
  // riconnessione — non soltanto via SSE.
  let pausedSimulation: any = null;
  try {
    const session = getSessionRegistry().getSession(game.id);
    pausedSimulation = session?.getPausedRunInfo?.() || null;
  } catch { /* sessione non in memoria: nessun playback attivo */ }

  // B2 — la lettura pubblica usa la stessa identità del motore: preset, data
  // e testimonianza d'apertura del mondo. Una volta per richiesta (lettura
  // world-scoped): le etichette successive sono pure. Sui mondi senza prova
  // `naming` è `null` e il DTO resta identico a prima.
  const opening = worldRepository.openingIdentity(game.world.id);
  const naming = resolveWorldNaming({
    templateId: opening.templateId,
    startDate: game.world.start_date,
    witness: opening.witness,
    packageDirectory: opening.packageDirectory,
  });
  const templateId = opening.templateId;
  const presetName = templateId ? presetTitle(game.world.id, templateId) : legacyPresetTitle(game.world.name);
  const displayName = worldDisplayName(game.world.name, presetName);
  // Mappa opzionale codice → nome autorevole per il client (contratto C):
  // nomi proiettati del registro e nomi reali delle autorità dinamiche. Si
  // pubblica solo quando il mondo ha una provenienza verificata; i salvataggi
  // vecchi non ricevono un campo nuovo. Calcolata UNA volta per owner: la
  // mappa serve sia a `polityNames` sia a `regions[].polityName`.
  const polityNameByOwner = new Map<string, string>();
  if (naming) {
    for (const [owner, names] of ownerRegionNames) {
      polityNameByOwner.set(owner, worldPolityDisplayName({
        polityId: owner,
        naming,
        registeredName: countryRepository.findByCode(owner)?.name,
        regionNames: names,
      }));
    }
  }
  const polityNames: Record<string, string> | undefined = naming
    ? Object.fromEntries(polityNameByOwner)
    : undefined;

  res.json({
    id: game.id,
    currentTurn: game.current_turn,
    // C11 — il sentinella 1951 non è una data di gioco: mai mostrarlo al client.
    currentDate: resolveStoredGameDate(game.current_date, game.world?.start_date, game.current_turn),
    maxTurns: game.max_turns,
    status: game.status,
    queueVersion: Number(game.queue_version || 0),
    // F06 µ2: ramo e revisione canonica per la riconciliazione del client.
    headBranchId: (game as any).head_branch_id ?? null,
    worldRevision: Number((game as any).world_revision || 0),
    pausedSimulation,
    world: {
      id: game.world.id,
      name: game.world.name,
      // Task D — l'etichetta non include la data di generazione dei salvataggi
      // legacy; `name` resta l'identità persistita del salvataggio.
      displayName,
      // Contratto canonico: i campi del preset persistito attraversano la GET
      // con il camelCase del frontend, così il fallback locale non nasce vuoto.
      basePrompt: game.world.base_prompt ?? null,
      simulationRules: game.world.simulation_rules ?? null,
      description: game.world.description ?? null,
      startDate: game.world.start_date ?? null,
      // Contratto C (opzionale): il client può scegliere il nome per owner
      // corrente, comprese le autorità dinamiche realmente esistenti.
      ...(polityNames ? { polityNames } : {}),
      regions: gameRegions.map((r: any) => ({
        id: r.id,
        name: r.name,
        color: r.color,
        owner: r.owner,
        population: r.population,
        gdp: r.gdp,
        militaryPower: r.militaryPower,
        geojson: r.geojson,
        occupation: r.occupation ? {
          ...r.occupation,
          // Same naming source as the ruler; never the province's own name.
          sovereignName: polityNameByOwner.get(r.occupation.sovereignId)
            ?? countryRepository.findByCode(r.occupation.sovereignId)?.name
            ?? polityDisplayNameIt(r.occupation.sovereignId),
        } : null,
        flag: (r.occupation?.sovereignId ?? r.owner) === r.initialOwner ? r.flag : (r.occupation?.sovereignId ?? r.owner),
        // Nei mondi provinciali r.name è la provincia: usa il nome nazionale.
        // Su un mondo con provenienza storica verificata vince il nome
        // autorevole dell'owner corrente (canonico o dinamico reale), così il
        // campo per-regione coincide con `polityNames` e con la sessione.
        // Nei mondi legacy conserva le etichette già registrate; usa la
        // traduzione solo dove altrimenti sarebbe visibile il codice grezzo.
        polityName: naming
          ? (polityNameByOwner.get(r.owner) ?? r.name)
          : ((ownerRegionCounts.get(r.owner) || 0) > 1
            ? (countryRepository.findByCode(r.owner)?.name || polityDisplayNameIt(r.owner))
            : r.name),
        // Маркеры карты (столица/города/постройки): без них после перезагрузки
        // или возобновления сохранения города на карте не отрисовываются
        objects: r.objects ?? [],
        borders: r.borders ?? [],
        status: r.status ?? 'active',
        metadata: r.metadata ?? {},
      })),
    },
    players: game.players.map((p: any) => ({
      id: p.id,
      regionId: p.regionId,
      polityId: p.polityId,
    })),
  });
});

// Dati nazionali aggregati: la UI e i prompt leggono la stessa fonte
// provinciale, invece di stimare PIL/bilancio nel browser.
router.get('/:id/ongoing-processes', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    // L'avanzamento arriva sempre valorizzato: la sessione lo ricalcola dalle
    // date per i progetti creati prima che il motore lo persistesse.
    res.json({ processes: session.getOngoingProcesses(), completed: session.getCompletedProcesses() });
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to get ongoing processes');
  }
});

router.get('/:id/national-state', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const initialProfile = session.getCountryInitialProfile();
    res.json({
      accounts: session.getNationalAccounts(),
      history: session.getNationalHistory(),
      // Dossier Nazionale — la fotografia **verificata** del giorno di partenza:
      // la riga di `national_account_history` scritta dal bootstrap (turno 1),
      // risolta sulla linea antenata del ramo. Sola lettura: `null` per un
      // salvataggio legacy, che resta sul profilo stimato senza fingere un
      // confronto e senza catturare retroattivamente il turno 2.
      openingSnapshot: session.getOpeningSnapshot(),
      resources: session.getResources(),
      // Dossier Nazionale — la baseline del Turno 0 (CountryInitialProfile).
      // Sola lettura: serve al dossier per il confronto «attuale vs inizio».
      initialProfile,
      // C9 — Quali sezioni del profilo iniziale sono un fallback deterministico
      // (e quali campi sono stati riparati). `null` quando è tutto stimato.
      initialProfileProvenance: describeCountryProfileProvenance(initialProfile),
      // Anime del governo + dettaglio del bilancio: il Dossier Nazione legge
      // voci e pressioni calcolate dal motore, mai stimate nel browser.
      government: session.getGovernment(),
      // Politica fiscale scelta dal giocatore (aliquota, limiti, effetti).
      fiscalPolicy: session.getFiscalPolicy(),
      // Crisi nazionale: rischi di collasso ed eventuale epilogo.
      crisis: session.getCrisis(),
      // GAMEPLAY-LONG: obiettivi persistenti delle potenze del teatro.
      strategicAgenda: session.getStrategicAgenda(),
      // Registro strutturato degli impegni: ciò che la partita ha firmato.
      commitments: session.getCommitments(),
      // H11 — i filoni del mondo che toccano questa nazione (standard dei filoni).
      storylines: session.getPlayerStorylines(),
    });
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to get national state');
  }
});

// Anime del governo: voci generate dall'LLM sulle fazioni calcolate dal motore.
// On-demand (come il consigliere) e valide per il turno corrente.
router.get('/:id/government/voices', async (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const voices = await session.getGovernmentVoices();
    res.json(voices);
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to get government voices');
  }
});

/**
 * MG05 — L'agenda del Governo: dai fatti dello stato alle scelte.
 *
 * Sola lettura, e ogni cifra porta la sua provenienza. Le voci nascono dai
 * deficit misurati sui cantieri, dal debito, dalle fazioni che pesano, e dalle
 * opere del catalogo con ciò che manca per costruirle. Il Governo **propone**:
 * nessuna di queste voci impegna nulla, e la bozza che nasce da una voce passa
 * per il preflight e per la coda come qualunque ordine.
 */
router.get('/:id/government/agenda', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const fence = session.fenceContext();
    const agenda = readGovernmentAgenda({
      gameId: req.params.id,
      branchId: fence.branchId,
      playerPolityId: session.getPlayer()?.polityId ?? '',
      government: session.getGovernment(),
      account: session.getNationalAccounts()[session.getPlayerPolityId()],
      snapshot: session.getVerifiedWorldSnapshot(),
    });
    res.json(agenda);
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to read government agenda');
  }
});

/**
 * P02 — La seduta del gabinetto: chi ha qualcosa da dire, e perché.
 *
 * I ministri non aggiungono dati: distribuiscono per competenza le voci
 * dell'agenda, e una sedia senza dati **tace**. Sola lettura.
 */
router.get('/:id/government/cabinet', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const fence = session.fenceContext();
    const cabinet = readCabinetSession({
      gameId: req.params.id,
      branchId: fence.branchId,
      playerPolityId: session.getPlayer()?.polityId ?? '',
      government: session.getGovernment(),
      account: session.getNationalAccounts()[session.getPlayerPolityId()],
      snapshot: session.getVerifiedWorldSnapshot(),
    });
    res.json(cabinet);
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to read cabinet session');
  }
});

/**
 * Task 1 — La memoria del Consiglio: stato compatto, sette schede, atti e
 * eventi canonici. Sola lettura: nessun input del client, nessuna scrittura,
 * nessuna chiamata al provider. Il modello puro è `CouncilMemoryView`.
 *
 * Questa rotta **non ricostruisce** una sessione fredda: `getSessionOrThrow`
 * caricherebbe il gioco dal database e materializzerebbe stato. Una sessione
 * non ancora in memoria è un `409` ritentabile; il client apre la partita con
 * `GET /games/:id`, che è il percorso normale che la riscalda.
 */
router.get('/:id/government/council-memory', (req, res) => {
  const registry = getSessionRegistry();
  const bootstrap = registry.getBootstrapStatus(req.params.id);
  if (bootstrap?.status === 'initializing') {
    res.status(425).json({
      error: 'Inizializzazione della partita in corso',
      bootstrap_status: 'initializing',
    });
    return;
  }
  if (bootstrap?.status === 'failed') {
    res.status(409).json({ error: bootstrap.error, bootstrap_status: 'failed' });
    return;
  }
  // Esistenza della partita senza `findById`: quello idrata le regioni del
  // mondo e la prima lettura può scrivere oggetti geografici. `getBootstrapState`
  // è una lettura della sola riga `games`; `null` = nessuna partita.
  if (!gameRepository.getBootstrapState(req.params.id)) {
    res.status(404).json({ error: 'Partita non trovata' });
    return;
  }
  const session = registry.peekLoaded(req.params.id);
  if (!session) {
    res.status(409).json({
      error: 'Partita non ancora caricata in memoria: aprila prima di leggere il Consiglio',
      code: 'session_cold',
      retryable: true,
    });
    return;
  }
  try {
    res.json(session.getCouncilMemoryView());
  } catch (e: any) {
    // La piccola eccezione italiana riguarda solo questa rotta; per il resto
    // valgono i contratti esistenti.
    respondRouteError(res, e, 'Lettura della memoria del Consiglio non riuscita');
  }
});

/**
 * WS-GAME-OPENING — La narrativa dell'apertura: sola lettura, deterministica.
 *
 * Prologo dal preset (`world.basePrompt`) + le voci delle sedie che il motore
 * dichiara occupate (`readCabinetSession`). Nessuna scrittura JEV/memoria,
 * nessuna azione, nessun evento, nessun cambio al motore. Il fallback
 * deterministico è il percorso stesso: `generated: false`.
 */
router.get('/:id/opening-narrative', async (req, res) => {
  const controller = new AbortController();
  const onAborted = () => controller.abort();
  const onClose = () => { if (!res.writableFinished) controller.abort(); };
  req.once('aborted', onAborted);
  res.once('close', onClose);
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const fence = session.fenceContext();
    const cabinet = readCabinetSession({
      gameId: req.params.id,
      branchId: fence.branchId,
      playerPolityId: session.getPlayer()?.polityId ?? '',
      government: session.getGovernment(),
      account: session.getNationalAccounts()[session.getPlayerPolityId()],
      snapshot: session.getVerifiedWorldSnapshot(),
    });
    const game = gameRepository.findById(req.params.id) as any;
    const polityId = session.getPlayer()?.polityId ?? '';
    // I1 — l'**unico** OpeningContext backend, dai soli dati esistenti.
    // WS-GOV-PRESET-REALITY-PIPELINE §3 — Il briefing NON è solo il `base_prompt`:
    // la situazione del paese e le questioni vengono dallo STATO CANONICO
    // (stessa fonte dei segnali del Consulente), in testo piano.
    // WS-CONSULENTE-SITUAZIONI — Il numero di questioni è quello reale: nessun taglio a 3.
    const snapshot = session.getVerifiedWorldSnapshot();
    const context = buildOpeningContext({
      worldName: game?.world?.name,
      date: game ? resolveStoredGameDate(game.current_date, game.world?.start_date, game.current_turn) : undefined,
      premise: game?.world?.base_prompt ?? game?.world?.basePrompt,
      rules: game?.world?.simulation_rules ?? game?.world?.simulationRules,
      nationName: polityId,
      polityId,
      addresses: cabinet.addresses,
      verifiedSituation: nationalSituationLines(snapshot),
      questions: nationalQuestions(snapshot),
    });
    // I3 — renderer opzionale: una sola chiamata, con fallback deterministico.
    let response = buildDeterministicOpeningResponse(context);
    try {
      const rendered = await renderOpeningNarrative(context, controller.signal);
      if (rendered) response = rendered;
    } catch { /* fallback deterministico */ }
    if (!controller.signal.aborted && !res.destroyed) res.json(response);
  } catch (e: any) {
    if (!controller.signal.aborted && !res.destroyed) respondRouteError(res, e, 'Failed to read opening narrative');
  } finally {
    req.removeListener('aborted', onAborted);
    res.removeListener('close', onClose);
  }
});

// Magazzino materiale: cibo, vestiario, armamenti, carburante, denaro,
// ricerca e tecnologie sbloccate del paese giocatore.
router.get('/:id/resources', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    res.json(session.getResources());
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to get resources');
  }
});

// Arsenale militare, risorse naturali reali e catalogo con fattibilità.
router.get('/:id/arsenal', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    res.json(session.getArsenal());
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to get arsenal');
  }
});

// Ordini di produzione militare con percentuale di completamento.
router.get('/:id/production', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    res.json(session.getProduction());
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to get production orders');
  }
});

// Costruzione o acquisto di equipaggiamento (usa e getta: nessuna coda).
router.post('/:id/arsenal/:mode(build|buy)', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const equipmentId = String(req.body?.equipmentId || '');
    const quantity = Number(req.body?.quantity ?? 1);
    if (!equipmentId) {
      res.status(400).json({ error: 'equipmentId è obbligatorio' });
      return;
    }
    res.json(session.procureEquipment(req.params.mode as 'build' | 'buy', equipmentId, quantity));
  } catch (e: any) {
    respondDomainError(res, e, PROCURE_ERROR_CODES, 'Failed to procure equipment');
  }
});

// OP-OBJECTS — formazione di reparti: anteprima PRIMA→DOPO e creazione reale.
// L'anteprima non scrive nulla; la creazione paga il materiale, lo toglie dal
// deposito e aggiunge l'armata al mondo (il motore ricalcola forze e spesa).
router.get('/:id/military/formation', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const formations = Number(req.query.formations ?? 1);
    const armyId = req.query.armyId ? String(req.query.armyId) : null;
    const name = req.query.name ? String(req.query.name) : undefined;
    res.json(session.formationPreview({ formations, armyId, name }));
  } catch (e: any) {
    respondDomainError(res, e, FORMATION_ERROR_CODES, 'Failed to preview formation');
  }
});

router.post('/:id/military/formation', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const formations = Number(req.body?.formations ?? 1);
    const armyId = req.body?.armyId ? String(req.body.armyId) : null;
    const name = req.body?.name ? String(req.body.name) : undefined;
    res.json(session.raiseFormation({ formations, armyId, name }));
  } catch (e: any) {
    respondDomainError(res, e, FORMATION_ERROR_CODES, 'Failed to raise formation');
  }
});

// MILITARY-UNITS — i reparti sotto le armate. L'elenco è lo stato persistente
// (una sola fonte di verità); le azioni sono del motore: riserva addestrata,
// deposito, costo di movimento del material flow. `dryRun` è l'anteprima.
router.get('/:id/military/units', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    res.json({ units: session.militaryUnits() });
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to list units');
  }
});

router.post('/:id/military/units/:unitId/:action(reinforce|reequip|transfer|reassign|reconstitute)', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const action = String(req.params.action) as 'reinforce' | 'reequip' | 'transfer' | 'reassign' | 'reconstitute';
    res.json(session.unitAction({
      action,
      unitId: String(req.params.unitId),
      men: req.body?.men === undefined ? undefined : Number(req.body.men),
      equipmentId: req.body?.equipmentId ? String(req.body.equipmentId) : undefined,
      quantity: req.body?.quantity === undefined ? undefined : Number(req.body.quantity),
      regionId: req.body?.regionId ? String(req.body.regionId) : undefined,
      armyId: req.body?.armyId ? String(req.body.armyId) : undefined,
      dryRun: req.body?.dryRun === true,
    }));
  } catch (e: any) {
    respondDomainError(res, e, UNIT_ERROR_CODES, 'Failed to act on unit');
  }
});

// P1 Forze — organizzazione libera: nuova divisione, rinomina, dividi, fondi,
// sciogli, riassegna uomini/armi, organico. `dryRun` è l'anteprima PRIMA→DOPO.
/**
 * P1 — Arruola / Richiama dal bacino: la stessa operazione del consigliere.
 * `dryRun` restituisce costo, tempo, tetto e delta senza scrivere.
 */
/** Registro degli ordini di forza: ricevute persistenti con diff, costo e durata. */
router.get('/:id/military/receipts', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
    res.json({ receipts: session.forceReceipts(limit) });
  } catch (e) {
    respondRouteError(res, e, 'Failed to read force receipts');
  }
});

router.post('/:id/military/recall', (req, res) => {
  try {
    const men = Number(req.body?.men);
    if (!Number.isFinite(men) || men <= 0 || Math.round(men) !== men) {
      res.status(400).json({ error: 'Indica un numero intero di uomini da richiamare.', code: 'invalid_men' });
      return;
    }
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    if (req.body?.dryRun === true) {
      res.json(session.previewForceRecall(men));
      return;
    }
    const result = session.recallForceReserves(men);
    if (result.blocked) {
      res.status(409).json({ error: result.blockedReason || 'Richiamo non applicato.', code: 'recall_blocked', ...result });
      return;
    }
    res.json(result);
  } catch (e) {
    respondRouteError(res, e, 'Failed to recall reserves');
  }
});

router.post('/:id/military/organization', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const body = req.body || {};
    const op = String(body.op || '');
    const allowed = ['create', 'rename', 'split', 'merge', 'mergeMany', 'dissolve', 'reallocate', 'establishment'];
    if (!allowed.includes(op)) {
      res.status(400).json({ error: 'operazione di organizzazione non riconosciuta' });
      return;
    }
    res.json(session.organizeForces({ ...body, op, dryRun: body.dryRun === true } as any));
  } catch (e: any) {
    respondDomainError(res, e, UNIT_ERROR_CODES, 'Failed to organize forces');
  }
});

/**
 * MAP P6 — geografia economica canonica mondiale (read-only).
 *
 * Una sola fotografia per snapshot: giacimenti e impianti di **tutte** le
 * potenze che il catalogo di scenario possiede già, con la sola `regionId`
 * pubblicata dal motore. Nessuna lettura per region (nessun N+1, nessun fetch
 * al click), nessuna scrittura, nessun seed NPC: la GET non materializza stato.
 *
 * Mondi legacy (o catalogo non disponibile) → `{ resources: [], facilities: [],
 * canonical: false }`: meglio nessun dato che geografia inventata.
 */
router.get('/:id/map-assets', (req, res) => {
  try {
    // Binding puro: nessuna idratazione di regioni o sessioni da una GET.
    if (!gameRepository.getWorldBinding(req.params.id)) {
      res.status(404).json({ error: 'Game not found' });
      return;
    }
    res.json(loadWorldMapAssets(req.params.id));
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to read world map assets');
  }
});

// MILITARY-UNITS PR2 — fronti di guerra (strategici). Il fronte deriva le sue
// unità dal `frontId` dei reparti: l'elenco non è una seconda verità.
router.get('/:id/military/fronts', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    res.json({ fronts: session.publicFronts() });
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to list fronts');
  }
});

// Ordine di un reparto sul fronte: `dryRun` è l'anteprima PRIMA → DOPO
// (pressione, perdite attese, consumi di guerra) senza scrivere nulla.
router.post('/:id/military/units/:unitId/order', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    res.json(session.unitOrder({
      unitId: String(req.params.unitId),
      order: String(req.body?.order || '') as 'attack' | 'defend' | 'reserve' | 'withdraw',
      dryRun: req.body?.dryRun === true,
    }));
  } catch (e: any) {
    respondDomainError(res, e, UNIT_ERROR_CODES, 'Failed to set unit order');
  }
});

// Compravendita di risorse naturali sul mercato mondiale (denaro ↔ magazzino).
router.post('/:id/resources/trade', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const mode = String(req.body?.mode || '');
    const resourceId = String(req.body?.resourceId || '');
    const quantity = Number(req.body?.quantity ?? 0);
    if (mode !== 'sell' && mode !== 'buy') {
      res.status(400).json({ error: 'mode deve essere "sell" o "buy"' });
      return;
    }
    if (!resourceId) {
      res.status(400).json({ error: 'resourceId è obbligatorio' });
      return;
    }
    res.json(session.tradeResource(mode, resourceId, quantity));
  } catch (e: any) {
    respondDomainError(res, e, TRADE_ERROR_CODES, 'Failed to trade resource');
  }
});

// La nazione fa debito: emette titoli per incassare cassa oggi, con interessi
// e scadenza. Il tetto di credito e il tasso di mercato li fissa il motore.
router.post('/:id/finance/borrow', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const amountMld = Number(req.body?.amountMld ?? 0);
    const termYears = Number(req.body?.termYears ?? 10);
    if (!Number.isFinite(amountMld) || amountMld <= 0) {
      res.status(400).json({ error: 'amountMld deve essere un numero positivo' });
      return;
    }
    res.json(session.borrowSovereignDebt(amountMld, termYears));
  } catch (e: any) {
    respondDomainError(res, e, DEBT_ERROR_CODES, 'Failed to issue sovereign debt');
  }
});

// Politica fiscale: il giocatore sceglie l'aliquota (% del PIL). Il motore
// ricalcola entrate, saldo, stabilità, tensione e crescita di conseguenza.
router.get('/:id/fiscal-policy', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    res.json({ policy: session.getFiscalPolicy() });
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to read fiscal policy');
  }
});

router.put('/:id/fiscal-policy', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const taxRatePct = Number(req.body?.taxRatePct);
    if (!Number.isFinite(taxRatePct)) {
      res.status(400).json({ error: 'taxRatePct deve essere un numero' });
      return;
    }
    const result = session.setFiscalPolicy(taxRatePct);
    res.json({
      policy: result.policy,
      note: result.note,
      account: session.getNationalAccounts()[session.getPlayerPolityId()],
    });
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to set fiscal policy');
  }
});

// Sfide di pace: interne ed esterne, generate dal motore dagli indicatori.
router.get('/:id/pressures', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    res.json(session.getPeacetimePressures());
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to read peacetime pressures');
  }
});

// Il giocatore risponde a una sfida: modificatori, cassa e relazioni. La
// scelta è idempotente (una sfida chiusa non produce un secondo effetto).
router.post('/:id/pressures/:pressureId/resolve', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const raw = req.body?.optionIds ?? req.body?.optionId;
    const optionIds = (Array.isArray(raw) ? raw : raw ? [raw] : []).map((id: unknown) => String(id)).filter(Boolean);
    if (optionIds.length === 0) {
      res.status(400).json({ error: 'optionId è obbligatorio' });
      return;
    }
    const signatureKey = typeof req.body?.signatureKey === 'string' && req.body.signatureKey.trim()
      ? req.body.signatureKey.trim().slice(0, 128)
      : undefined;
    res.json(session.resolvePeacetimePressure(req.params.pressureId, optionIds, signatureKey));
  } catch (e: any) {
    const message = String(e?.message || '');
    if (message.includes('insufficient_funds')) {
      res.status(400).json({ error: 'Cassa insufficiente per questa scelta.' });
      return;
    }
    if (message.includes('pressure_options_incompatible')) {
      res.status(400).json({ error: 'Queste misure si escludono a vicenda.' });
      return;
    }
    if (message.includes('pressure_')) {
      res.status(409).json({ error: 'Questa sfida non è più aperta.' });
      return;
    }
    respondRouteError(res, e, 'Failed to resolve peacetime pressure');
  }
});

// Crisi nazionale: rischi di rivolta, default e invasione, con l'epilogo se
// la partita è già finita. Sola lettura.
router.get('/:id/crisis', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    res.json(session.getCrisis());
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to read national crisis');
  }
});

}
