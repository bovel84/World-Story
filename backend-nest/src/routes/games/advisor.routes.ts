/**
 * World Story — Games: advisor routes (Fase 5)
 * =========================================
 * Azione, eventi, consulente (anche in streaming), suggerimenti, relazioni e timeline.
 */
import { Router } from 'express';
import { shortId } from '../../utils/short-id';
import { gameRepository, ministerMemoryRepository } from '../../repositories';
import { countryRepository } from '../../repositories/country.repository';
import { CABINET_SEATS, type CabinetSeat } from '../../core/government/Cabinet';
import { mandateFor, normalizeMinisterMemory } from '../../core/government/MinisterMemory';
import { parseSituationBrief } from '../../core/government/MinisterOpening';
import { isForceStateQuestion, looksLikeForceOrder, parseForceIntent, type ForceOperation } from '../../core/simulation/ForceCommands';
import { ingestJevMemory, ministerExchangeInput, playerDecisionInput } from '../../core/government/jev/jev-memory.service';
import { getSessionRegistry } from '../../session-registry';
import { SimulationInProgressError, SimulationPausedError, SimulationStaleCheckpointError, GameOverError, type TurnResultRecord, type PausedBatchResult } from '../../game-session';
import { IdempotencyConflictError, simulationJobService } from '../../jobs/SimulationJobService';
import { addDays, jumpHorizon } from '../../core/simulation/calendar';
import { addSSEClient, removeSSEClient, broadcastToGame, hasClients } from '../../sse';
import { LLMError, LLMContractError } from '../../llm';
import path from 'path';
import { loadSimulationCatalog } from '../../scenario/loader';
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
  TRADE_ERROR_CODES, PROCURE_ERROR_CODES, DEBT_ERROR_CODES,
  respondDomainError, respondRouteError, normalizeAdvisorHistory,
  bindStrictEconomy, respondEconomyError, respondMandateError,
  respondLegacyFeasibility, respondTimeSkipResult, respondJobFailure,
  assessmentStore,
} from './helpers';
import { validateBody } from '../validation';
import { CouncilMinisterUnavailableError, InvalidMinisterCouncilError, withMinisterDialogueRequest } from '../../core/government/MinisterDialogue';
import { actionTextSchema, advisorSchema, realityAdvisorSchema, ministerOpeningSchema, meetingRenderSchema } from './schemas';
import { InvalidAdvisorSituationError } from '../../core/government/AdvisorSituations';
import { councilIssueSituation, InvalidCouncilIssueError, parseCouncilIssues, resolveCouncilIssue, serializeCouncilIssues } from '../../core/government/CouncilIssue';
import {
  composeMeetingNarrativeMessage, normalizeMinisterMeetingBrief, stripNarrativeDirectives,
} from '../../core/government/MeetingNarrative';
import { governmentReplyText, MinisterReplyUnusableError } from '../../core/government/MinisterReplyText';
import { isCouncilProposalRequest, stripCouncilProposalSpeech } from '../../core/government/CouncilRequestedProposal';

/**
 * WS-MINISTER-UX-05 — Persiste la memoria che il client invia con la richiesta,
 * PRIMA che il server componga il prompt: così la risposta vede i ricordi.
 *
 * Il **mandato** è derivato server-side dal governo in carica: il client non
 * decide l'identità. Una sedia sconosciuta o un payload invalido non scrivono
 * nulla (la rotta risponderà comunque con l'errore della sedia).
 */
function persistMinisterMemory(session: any, gameId: string, seat: string, raw: unknown): void {
  if (!CABINET_SEATS.includes(seat as CabinetSeat)) return;
  const records = normalizeMinisterMemory(raw);
  if (records.length === 0) return;
  try {
    const branchId = session.fenceContext().branchId;
    const mandate = mandateFor(seat as CabinetSeat, session.getGovernment(), session.getPlayer()?.polityId ?? null);
    ministerMemoryRepository.upsertRecords({ gameId, branchId, seat: seat as CabinetSeat, mandate }, records);
  } catch (error) {
    // La memoria non deve mai far fallire una risposta: si registra e si prosegue.
    console.warn('[MinisterMemory] scrittura non riuscita:', error);
  }
}

/**
 * WS-JEV-W2 — Registra lo scambio presidente↔ministro come memoria narrativa
 * della sedia/mandato. Best-effort: non lancia mai e non cambia la risposta.
 */
function persistJevConversation(session: any, gameId: string, seat: string, message: string, reply: string): void {
  if (typeof reply !== 'string' || !reply.trim() || !CABINET_SEATS.includes(seat as CabinetSeat)) return;
  try {
    const branchId = session.fenceContext().branchId;
    const mandate = mandateFor(seat as CabinetSeat, session.getGovernment(), session.getPlayer()?.polityId ?? null);
    ingestJevMemory(ministerExchangeInput({
      gameId, branchId, seat: seat as CabinetSeat, mandate,
      gameDate: session.getCurrentDate(), turn: session.getCurrentTurn(),
      question: message, reply,
    }));
  } catch (error) {
    console.warn('[JEV] conversazione ministro non registrata:', error);
  }
}

/** Resolve discussion facts BEFORE they enter the async minister prompt scope. */
function verifiedMinisterSource(session: any, body: any) {
  if (body?.sourceIssue === undefined && body?.council?.sourceIssue === undefined) return undefined;
  return { snapshot: session.getVerifiedWorldSnapshot(), sourceIssue: body?.sourceIssue, strategicContext: session.getAdvisorEvidenceContext?.() };
}

export function registerAdvisorRoutes(router: Router): void {
router.post('/:id/action', async (req, res) => {
  if (!validateBody(res, actionTextSchema, req.body)) return;
  console.log('[API] POST /api/games/:id/action called');
  const text = req.body.text;
  const gameId = req.params.id;

  try {
    const session = getSessionRegistry().getSessionOrThrow(gameId);
    if (typeof text !== 'string' || !text.trim()) {
      res.status(400).json({ error: 'Il testo dell’ordine è obbligatorio' });
      return;
    }
    // Registrare un ordine non autorizza il passaggio del tempo. Tutti i
    // comandi, inclusi quelli arrivati in rapida successione, restano nella
    // coda finché il giocatore non sceglie esplicitamente un time-skip.
    const action = session.queueAction(text.trim());
    // WS-JEV-W2 — SIDECAR: la decisione del giocatore entra nella memoria
    // narrativa. Best-effort: non lancia mai e non cambia il contratto.
    try {
      ingestJevMemory(playerDecisionInput({
        gameId,
        branchId: session.fenceContext().branchId,
        gameDate: session.getCurrentDate(),
        turn: session.getCurrentTurn(),
        actionId: action.id,
        text: action.text,
      }));
    } catch (error) {
      console.warn('[JEV] decisione del giocatore non registrata:', error);
    }
    res.status(201).json({ action });
  } catch (e: any) {
    console.error('[POST /api/games/:id/action] Error:', e);
    respondRouteError(res, e, 'Failed to process turn');
  }
});

// G24 — «Migliora formulazione»: anteprima riformulata di un ordine libero.
// Non accoda, non simula e non fa passare tempo: l'accettazione resta un
// click esplicito del giocatore sul testo proposto.
router.post('/:id/actions/enhance', async (req, res) => {
  const gameId = req.params.id;
  if (!validateBody(res, actionTextSchema, req.body)) return;
  const text = req.body?.text;
  try {
    const session = getSessionRegistry().getSessionOrThrow(gameId);
    if (typeof text !== 'string' || !text.trim()) {
      res.status(400).json({ error: 'Il testo dell’ordine è obbligatorio' });
      return;
    }
    const result = await session.enhanceAction(text);
    res.json(result);
  } catch (e: any) {
    console.error('[ENHANCE] Error:', e);
    respondRouteError(res, e, 'Failed to enhance action');
  }
});

// SSE endpoint for real-time game updates
router.get('/:id/events', (req, res) => {
  const gameId = req.params.id;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();

  res.write(`event: connected\ndata: {"gameId":"${gameId}"}\n\n`);

  const clientId = shortId();
  addSSEClient(gameId, { id: clientId, response: res });

  try {
    const session = getSessionRegistry().getSessionOrThrow(gameId);
    session.setSSEBroadcaster((type, data) => {
      if (!hasClients(gameId)) return false;
      broadcastToGame(gameId, type, data);
      return true;
    });
    // F02 passo 3: un client che si (ri)connette riceve subito gli eventi
    // committati mentre era assente: il pubblicatore è ripetibile e gli ID
    // stabili permettono la deduplica lato client.
    session.publishPendingOutbox();
    // L'SSE trasporta aggiornamenti, ma non avvia alcun avanzamento del tempo.
    // Il calendario si muove solo con un comando esplicito del giocatore.
  } catch (e) {
    console.warn('[SSE] Game session not found:', gameId);
  }

  const pingInterval = setInterval(() => {
    res.write(`event: ping\ndata: ${Date.now()}\n\n`);
  }, 30000);

  req.on('close', () => {
    clearInterval(pingInterval);
    removeSSEClient(gameId, clientId);
    // Non c'è nessun tick automatico da lasciare in esecuzione.
  });
});

// Il calendario è esclusivamente manuale. Conserviamo la route soltanto per
// rendere esplicita l'incompatibilità ai client vecchi, senza riattivare timer.
router.post('/:id/live-sim', (_req, res) => {
  res.status(410).json({
    error: 'La simulazione live è stata rimossa: usa il salto temporale manuale.',
    code: 'manual_time_only',
  });
});

router.get('/:id/advisor/context', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    res.json(session.getRealityAdvisorContext());
  } catch (error) { respondRouteError(res, error, 'Failed to read advisor context'); }
});

router.post('/:id/advisor/opening', async (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    res.json(await session.getAdvisorOpening());
  } catch (error) { respondRouteError(res, error, 'Failed to open advisor'); }
});

router.post('/:id/advisor/reality', async (req, res) => {
  const body = validateBody(res, realityAdvisorSchema, req.body);
  if (!body) return;
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    res.json(await session.getRealityAdvisor(body.message ?? '', normalizeAdvisorHistory(body.history), body.advisorContext?.focusIssue, body.focusSituation));
  } catch (error) {
    if (error instanceof InvalidCouncilIssueError) res.status(400).json({ error: error.message, code: 'invalid_council_issue' });
    else if (error instanceof InvalidAdvisorSituationError) res.status(400).json({ error: error.message, code: 'invalid_advisor_situation' });
    else respondRouteError(res, error, 'Failed to get verified advisor reply');
  }
});

router.get('/:id/advisor', async (req, res) => {
  const { playerId, message } = req.query;
  const gameId = req.params.id;

  try {
    const session = getSessionRegistry().getSessionOrThrow(gameId);
    const advice = await session.getAdvisor(message as string || '', []);
    res.json({ tips: [advice] });
  } catch (e: any) {
    console.error('[Advisor] Error:', e);
    // F04 passo 3: durante un run l'advisor risponde 409 (politica esplicita);
    // LLMError → 424, gioco sconosciuto → 404, resto → 500.
    respondRouteError(res, e, 'Failed to get advisor reply');
  }
});

// Этап 3: живой Советник — многоходовой диалог (message + history в теле)
router.post('/:id/advisor', async (req, res) => {
  const gameId = req.params.id;
  if (!validateBody(res, advisorSchema, req.body)) return;
  const message = typeof req.body?.message === 'string' ? req.body.message : '';
  const history = normalizeAdvisorHistory(req.body?.history);

  try {
    const session = getSessionRegistry().getSessionOrThrow(gameId);
    const reply = await session.getAdvisor(message, history);
    res.json({ reply });
  } catch (e: any) {
    console.error('[Advisor POST] Error:', e);
    respondRouteError(res, e, 'Failed to get advisor reply');
  }
});

// Этап 3: стриминг ответа Советника (text/plain; токены пишем по мере поступления)
/**
 * P02-bis — Parlare con un ministro.
 *
 * Stesso meccanismo del Consulente (messaggio + history), ma il contesto è la
 * **sedia** del ministro: porta i bisogni della sua competenza, con le cifre del
 * motore e la loro provenienza. `seat` è una delle cinque sedie del gabinetto.
 *
 * Non impegna nulla: la risposta è una proposta, e l'ordine nasce dal giocatore.
 */
router.post('/:id/government/minister/:seat', async (req, res) => {
  const gameId = req.params.id;
  const seat = req.params.seat;
  if (!validateBody(res, advisorSchema, req.body)) return;
  const message = typeof req.body?.message === 'string' ? req.body.message : '';
  const history = normalizeAdvisorHistory(req.body?.history);
  const controller = new AbortController();
  const onAborted = () => controller.abort();
  const onClose = () => { if (!res.writableFinished) controller.abort(); };
  req.once('aborted', onAborted);
  res.once('close', onClose);
  if (req.aborted || res.destroyed) controller.abort();
  try {
    if (controller.signal.aborted) return;
    const session = getSessionRegistry().getSessionOrThrow(gameId);
    const knownSeat = seat as CabinetSeat;
    const request = CABINET_SEATS.includes(knownSeat) && isCouncilProposalRequest(message)
      ? session.prepareCouncilProposalRequest(knownSeat) : null;
    const reply = await withMinisterDialogueRequest(gameId, seat, req.body?.currentDecision, () => {
      persistMinisterMemory(session, gameId, seat, req.body?.memory);
      return session.getMinisterReply(seat, message + (request?.prompt ?? ''), history, controller.signal);
    }, req.body?.council, verifiedMinisterSource(session, req.body));
    const publicReply = governmentReplyText(reply.reply);
    if (publicReply === null) throw new MinisterReplyUnusableError(seat);
    if (controller.signal.aborted || res.destroyed) return;
    const result = request ? session.recordCouncilProposalSpeech(knownSeat, request, publicReply, controller.signal, reply.forceOrder)
      : { reply: stripCouncilProposalSpeech(publicReply) };
    persistJevConversation(session, gameId, seat, message, result.reply);
    res.json({ ...reply, ...result });
  } catch (e: any) {
    if (!controller.signal.aborted && !res.destroyed) {
      if (e instanceof InvalidCouncilIssueError) res.status(400).json({ error: e.message, code: 'invalid_council_issue' });
      else if (e instanceof InvalidMinisterCouncilError) res.status(400).json({ error: e.message, code: 'invalid_council' });
      else if (e instanceof CouncilMinisterUnavailableError) res.status(502).json({ error: 'minister_unavailable', reason: e.reason, seat: e.seat });
      else if (e instanceof MinisterReplyUnusableError) res.status(502).json({ error: 'minister_unavailable', reason: 'unusable_reply', seat: e.seat });
      else respondRouteError(res, e, 'Failed to get minister reply');
    }
  } finally {
    req.removeListener('aborted', onAborted);
    res.removeListener('close', onClose);
  }
});

/**
 * P0 Consigliere di guerra — conferma dell'ordine mostrato in chat.
 * Il body porta **solo** le operazioni già risolte e validate dal motore; il
 * testo del Presidente non viene rieseguito e il modello non decide i numeri.
 */
router.post('/:id/government/minister/:seat/force-order', async (req, res) => {
  const gameId = req.params.id;
  const seat = req.params.seat;
  if (seat !== 'guerra') {
    res.status(400).json({ error: 'not_a_war_minister', code: 'invalid_seat' });
    return;
  }
  const operations = req.body?.operations;
  if (!Array.isArray(operations) || operations.length === 0 || operations.length > 12) {
    res.status(400).json({ error: 'Nessuna operazione confermata.', code: 'invalid_operations' });
    return;
  }
  try {
    const session = getSessionRegistry().getSessionOrThrow(gameId);
    const result = session.executeForceOperations(operations as ForceOperation[]);
    if (result.blocked) {
      res.status(409).json({ error: result.blockedReason || 'Operazione non applicata.', code: 'force_order_blocked', ...result });
      return;
    }
    res.json(result);
  } catch (e) {
    respondRouteError(res, e, 'Failed to execute force order');
  }
});

/** Saluto automatico read-only: brief server-side, il body non fornisce fatti o memoria. */
router.post('/:id/government/minister/:seat/opening', async (req, res) => {
  if (!validateBody(res, ministerOpeningSchema, req.body)) return;
  const seat = req.params.seat;
  if (!CABINET_SEATS.includes(seat as CabinetSeat)) {
    res.status(400).json({ error: `sedia non valida: ${seat}` });
    return;
  }
  const controller = new AbortController();
  const onAborted = () => controller.abort();
  const onClose = () => { if (!res.writableFinished) controller.abort(); };
  req.once('aborted', onAborted);
  res.once('close', onClose);
  if (req.aborted || res.destroyed) controller.abort();
  try {
    if (controller.signal.aborted) return;
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const situation = req.body?.sourceIssue !== undefined
      ? councilIssueSituation(resolveCouncilIssue(session.getVerifiedWorldSnapshot(), req.body.sourceIssue, undefined, session.getAdvisorEvidenceContext?.()))
      : parseSituationBrief(req.body?.situation);
    const reply = await session.getMinisterOpening(seat, controller.signal, situation);
    const publicReply = governmentReplyText(reply.reply);
    if (publicReply === null) throw new MinisterReplyUnusableError(seat);
    if (!controller.signal.aborted && !res.destroyed) res.json({ ...reply, reply: publicReply });
  } catch (error) {
    if (!controller.signal.aborted && !res.destroyed) {
      if (error instanceof InvalidCouncilIssueError) res.status(400).json({ error: error.message, code: 'invalid_council_issue' });
      else if (error instanceof MinisterReplyUnusableError) res.status(502).json({ error: 'minister_unavailable', reason: 'unusable_reply', seat: error.seat });
      else respondRouteError(res, error, 'Failed to render minister opening');
    }
  } finally {
    req.removeListener('aborted', onAborted);
    res.removeListener('close', onClose);
  }
});

/** Voce read-only della riunione: stessa persona, nessuna memoria/JEV o direttiva. */
router.post('/:id/government/minister/:seat/render', async (req, res) => {
  const gameId = req.params.id;
  const seat = req.params.seat;
  if (!validateBody(res, meetingRenderSchema, req.body)) return;
  if (!CABINET_SEATS.includes(seat as CabinetSeat)) {
    res.status(400).json({ error: `sedia non valida: ${seat}` });
    return;
  }
  const brief = normalizeMinisterMeetingBrief(req.body?.brief);
  if (!brief || brief.seat !== seat) {
    res.status(400).json({ error: 'brief non valido o non coerente con la sedia' });
    return;
  }
  const controller = new AbortController();
  const onAborted = () => controller.abort();
  const onClose = () => { if (!res.writableFinished) controller.abort(); };
  req.once('aborted', onAborted);
  res.once('close', onClose);
  if (req.aborted || res.destroyed) controller.abort();
  try {
    if (controller.signal.aborted) return;
    const session = getSessionRegistry().getSessionOrThrow(gameId);
    // Nessuna persistenza: `persistMinisterMemory`/`persistJevConversation` NON
    // vengono chiamate. La voce della riunione non lascia traccia nella memoria.
    const message = composeMeetingNarrativeMessage(brief);
    const reply = await session.getMinisterReply(seat, message, [], controller.signal);
    const publicReply = governmentReplyText(reply.reply);
    if (publicReply === null) throw new MinisterReplyUnusableError(seat);
    if (!controller.signal.aborted && !res.destroyed) {
      res.json({ reply: stripNarrativeDirectives(publicReply), seat, narrativeOnly: true });
    }
  } catch (e: any) {
    if (!controller.signal.aborted && !res.destroyed) {
      if (e instanceof MinisterReplyUnusableError) res.status(502).json({ error: 'minister_unavailable', reason: 'unusable_reply', seat: e.seat });
      else respondRouteError(res, e, 'Failed to render meeting narrative');
    }
  } finally {
    req.removeListener('aborted', onAborted);
    res.removeListener('close', onClose);
  }
});

/**
 * P02-bis — La stessa cosa, in streaming: la chat del Governo deve avere
 * l'esperienza di quella del Consulente. L'autore: «io la vorrei come quella del
 * consulente». Il contesto resta la sedia, preparato dal server.
 */
router.post('/:id/government/minister/:seat/stream', async (req, res) => {
  const gameId = req.params.id;
  const seat = req.params.seat;
  if (!validateBody(res, advisorSchema, req.body)) return;
  const message = typeof req.body?.message === 'string' ? req.body.message : '';
  const history = normalizeAdvisorHistory(req.body?.history);

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Accel-Buffering', 'no');

  const controller = new AbortController();
  const onAborted = () => controller.abort();
  const onClose = () => { if (!res.writableFinished) controller.abort(); };
  req.once('aborted', onAborted);
  res.once('close', onClose);
  if (req.aborted || res.destroyed) controller.abort();
  try {
    if (controller.signal.aborted) return;
    const session = getSessionRegistry().getSessionOrThrow(gameId);
    // Buffer all prose/proposals until the completed speech is validated.
    const onToken = (_chunk: unknown) => {};
    const streamFn = (session as any).getMinisterStream;
    // P0 Consigliere di guerra — una domanda o un ordine sulle forze ha una
    // risposta deterministica del motore: niente stream narrativo che possa
    // contraddire i numeri, niente direttive di spesa generiche.
    const forceTurn = seat === 'guerra' && (isForceStateQuestion(message) || parseForceIntent(message) !== null || looksLikeForceOrder(message));
    const knownSeat = seat as CabinetSeat;
    const request = CABINET_SEATS.includes(knownSeat) && isCouncilProposalRequest(message)
      ? session.prepareCouncilProposalRequest(knownSeat) : null;
    const prompt = message + (request?.prompt ?? '');
    let forceOrder: Awaited<ReturnType<typeof session.getMinisterReply>>['forceOrder'];
    const reply: string = await withMinisterDialogueRequest(gameId, seat, req.body?.currentDecision, async () => {
      persistMinisterMemory(session, gameId, seat, req.body?.memory);
      if (forceTurn) {
        const result = await session.getMinisterReply(seat, message, history, controller.signal);
        forceOrder = result.forceOrder;
        return result.reply;
      }
      return typeof streamFn === 'function'
        ? await streamFn.call(session, seat, prompt, history, onToken, controller.signal)
        : serializeCouncilIssues(await session.getMinisterReply(seat, prompt, history, controller.signal));
    }, req.body?.council, verifiedMinisterSource(session, req.body));
    if (controller.signal.aborted || res.destroyed) return;
    const publicReply = governmentReplyText(reply);
    if (publicReply === null) throw new MinisterReplyUnusableError(seat);
    const validated = /```council_issue\b/i.test(publicReply) ? serializeCouncilIssues(parseCouncilIssues(session.getVerifiedWorldSnapshot(), publicReply, 'minister')) : publicReply;
    const result = request ? session.recordCouncilProposalSpeech(knownSeat, request, validated, controller.signal, forceOrder)
      : { reply: stripCouncilProposalSpeech(validated) };
    if ('proposalId' in result && result.proposalId) res.setHeader('X-World-Story-Proposal-Id', result.proposalId);
    if (result.reply) res.write(result.reply);
    persistJevConversation(session, gameId, seat, message, result.reply);
    res.end();
  } catch (e: any) {
    if (controller.signal.aborted || res.destroyed) return;
    if (e instanceof InvalidCouncilIssueError && !res.headersSent) {
      res.status(400).json({ error: e.message, code: 'invalid_council_issue' });
    } else if (e instanceof InvalidMinisterCouncilError && !res.headersSent) {
      res.status(400).json({ error: e.message, code: 'invalid_council' });
    } else if (e instanceof CouncilMinisterUnavailableError) {
      // Errore operativo esplicito: mai un EOF pulito che certifichi una
      // risposta parziale come intervento concluso.
      if (!res.headersSent) res.status(502).json({ error: 'minister_unavailable', reason: e.reason, seat: e.seat });
      else res.destroy();
    } else if (e instanceof MinisterReplyUnusableError) {
      if (!res.headersSent) res.status(502).json({ error: 'minister_unavailable', reason: 'unusable_reply', seat: e.seat });
      else res.destroy();
    } else {
      console.error('[Minister STREAM] Error:', e);
      // Clean EOF would certify partial decisions as a completed reply.
      // Make the reader reject; the council must not advance on partial text.
      if (res.headersSent) res.destroy();
      else respondRouteError(res, e, 'Failed to stream minister reply');
    }
  } finally {
    req.removeListener('aborted', onAborted);
    res.removeListener('close', onClose);
  }
});

router.post('/:id/advisor/stream', async (req, res) => {
  const gameId = req.params.id;
  if (!validateBody(res, advisorSchema, req.body)) return;
  const message = typeof req.body?.message === 'string' ? req.body.message : '';
  const history = normalizeAdvisorHistory(req.body?.history);

  // Заголовки стрима: setHeader сам по себе ответ НЕ коммитит —
  // до первого res.write ещё можно ответить обычной JSON-ошибкой (404/502).
  // Content-Length не ставим — Node сам включит Transfer-Encoding: chunked.
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  // Не буферизовать ответ на прокси (nginx и подобных)
  res.setHeader('X-Accel-Buffering', 'no');

  try {
    const session = getSessionRegistry().getSessionOrThrow(gameId);

    // Never publish unsafe partial prose; only the guarded complete response.
    const onToken = (_chunk: unknown) => {};

    // GameSession.getAdvisorStream (Этап 3); защитный fallback на
    // нестриминговый ответ — для старых сессий в памяти после хот-релоада.
    const streamFn = (session as any).getAdvisorStream;
    const reply: string = typeof streamFn === 'function'
      ? await streamFn.call(session, message, history, onToken)
      : await session.getAdvisor(message, history);

    if (reply) res.write(reply);
    res.end();
  } catch (e: any) {
    console.error('[Advisor STREAM] Error:', e);
    if (res.headersSent) {
      // An incomplete response must not be certified with a successful EOF.
      res.destroy();
    } else {
      respondRouteError(res, e, 'Failed to stream advisor reply');
    }
  }
});

router.get('/:id/relationships', (req, res) => {
  const gameId = req.params.id;

  try {
    const session = getSessionRegistry().getSessionOrThrow(gameId);
    // Le relazioni sono per codice polity: il client riceve anche i **nomi**
    // pubblici, così non deve indovinarli dal nome della provincia capitale
    // (era il difetto: «ITA» mostrato come «Aosta»).
    res.json({ relationships: session.getRelationships(), names: session.getRelationshipNames() });
  } catch (e) {
    console.error('[Relationships] Error:', e);
    res.status(404).json({ error: 'Game not found' });
  }
});

// Timeline del mondo: cronaca turno per turno (eventi + data di gioco).
// §10.1: `GET /timeline?after=<turno>&limit=<N>` pagina il registro persistente,
// così la cronaca non è limitata agli ultimi N elementi né ai turni in RAM.
router.get('/:id/timeline', (req, res) => {
  const gameId = req.params.id;

  try {
    const session = getSessionRegistry().getSessionOrThrow(gameId);
    const rawAfter = req.query.after;
    const rawLimit = req.query.limit;
    const after = typeof rawAfter === 'string' && rawAfter !== '' ? parseInt(rawAfter, 10) : 0;
    const limit = typeof rawLimit === 'string' && rawLimit !== '' ? parseInt(rawLimit, 10) : 50;
    const page = session.getTimelinePage(Number.isFinite(after) ? after : 0, Number.isFinite(limit) ? limit : 50);
    res.json({
      timeline: page.timeline,
      currentDate: session.getCurrentDate(),
      hasMore: page.hasMore,
      nextAfter: page.nextAfter,
    });
  } catch (e) {
    console.error('[Timeline] Error:', e);
    res.status(404).json({ error: 'Game not found' });
  }
});
}
