/**
 * World Story — Chats Routes
 * =======================
 * Chat diplomatiche del giocatore con le politie (stile Pax Historia).
 *  - GET  /:id/chats                     — elenco chat
 *  - POST /:id/chats                     — crea chat (polityNames[] anche gruppi)
 *  - GET  /:id/chats/:chatId/messages    — messaggi (+ segna letti)
 *  - POST /:id/chats/:chatId/messages    — invia messaggio (risposta LLM)
 *  - POST /:id/chats/:chatId/auto        — «Lascia che parlino»: le nazioni
 *                                          proseguono tra loro
 * Montato sotto lo stesso prefisso /api/games di gamesRouter.
 */

import { Router } from 'express';
import { getSessionRegistry } from '../session-registry';
import { LLMError, LLMContractError } from '../llm';
import { ContextChangedError, SimulationInProgressError } from '../game-session';
import { legacyChatText } from '../prompts/public-chat-text';
import { gameRepository } from '../repositories';
import { chatRepository } from '../repositories/chat.repository';
import {
  chatTransitOfferRepository,
  recomputeTransitOfferReply,
  transitOfferCommitmentProof,
  transitOfferCommitmentProofs,
} from '../repositories/chat-transit-offer.repository';
import {
  TransitOfferConflictError,
  type TransitOffer,
  type TransitOfferEngineDecision,
  type TransitOfferErrorCode,
  type TransitOfferScope,
  type TransitOfferStatus,
} from '../core/chat/TransitOffers';
import type { TransitDuration } from '../core/simulation/TransitConsultation';
import type { Commitment } from '../core/simulation/Commitments';
import { canonicalParticipantKey } from '../core/chat/threads';
import type { GameSession } from '../game-session';

export const chatsRouter = Router();

/**
 * Gestore errori unificato (stesso pattern di games.routes):
 * LLMError → 424, run attivo / contesto cambiato → 409, "not found" → 404,
 * tutto il resto → 500.
 */
function respondRouteError(res: any, e: any, fallback: string): void {
  if (e instanceof LLMError) {
    // I Quick Tunnel sostituiscono i 502 JSON con una pagina HTML generica.
    // 424 conserva il dettaglio del provider per la UI.
    res.status(424).json({ error: `LLM (${e.provider}): ${e.message}` });
  } else if (e instanceof LLMContractError) {
    res.status(424).json({ error: e.message, code: 'llm_contract_error', mechanic: e.mechanic });
  } else if (e instanceof SimulationInProgressError) {
    // F04 passo 3: politica esplicita durante un run — 409.
    res.status(409).json({ error: e.message, code: 'simulation_in_progress' });
  } else if (e instanceof ContextChangedError) {
    // F04 passo 3: risposta tardiva — la replica non è stata scritta sul
    // ramo nuovo; il client la mostra come bozza locale se vuole.
    res.status(409).json({ error: e.message, code: 'context_changed' });
  } else if (typeof e?.message === 'string' && e.message.includes('not found')) {
    res.status(404).json({ error: e.message });
  } else if (typeof e?.message === 'string' && e.message.includes('Polity not found')) {
    res.status(404).json({ error: e.message });
  } else {
    console.error('[Chats] Error:', e);
    res.status(500).json({ error: fallback });
  }
}

/** Avviso neutro per una riga legacy illeggibile: nessun dettaglio tecnico. */
const MALFORMED_POLITY_NOTICE = 'Nota della delegazione non leggibile. Chiedete di ripetere la posizione.';

/**
 * P0.1a — Testo pubblico di una riga salvata. Solo le repliche delle nazioni
 * passano dal confine: una nota del giocatore è testo suo e resta alla
 * lettera (nessun filtro cieco, nessuna riscrittura del DB).
 */
function publicMessageContent(role: string | undefined, content: unknown): string {
  const raw = typeof content === 'string' ? content : String(content ?? '');
  if (role === 'player' || role === 'system') return raw;
  // Una riga già salvata usa la politica legacy: una battuta breve e pulita
  // senza punto finale resta leggibile, mentre involucri, array e JSON
  // tecnici non diventano mai dialogo.
  return legacyChatText(raw) ?? MALFORMED_POLITY_NOTICE;
}

export function chatPayload(chat: any) {
  return {
    id: chat.id,
    polityId: chat.polityId,
    polityName: chat.polityName,
    polityColor: chat.polityColor,
    participants: chat.participants,
    subject: chat.subject ?? null,
    archived: !!chat.archived,
    archivedAt: chat.archivedAt ?? null,
    createdAt: chat.createdAt,
    lastMessageAt: chat.lastMessageAt,
    lastMessageGameDate: chat.lastMessageGameDate ?? null,
    lastMessage: chat.lastMessage == null
      ? null
      : publicMessageContent(chat.lastMessageRole ?? undefined, chat.lastMessage),
    lastMessageRole: chat.lastMessageRole ?? null,
    unread: Number(chat.unread) || 0,
  };
}

/**
 * Messaggio per il client. `seq` è la sequenza di inserimento del server (rowid
 * della riga): il client la usa come tie-breaker stabile per ordinare i messaggi
 * che condividono la stessa data del mondo, senza affidarsi all'ordine di
 * arrivo (fetch, invio locale, SSE possono arrivare in ordine diverso).
 */
export function messagePayload(m: any) {
  const seq = Number(m?.seq);
  return {
    id: m.id,
    role: m.role,
    content: publicMessageContent(m?.role, m?.content),
    turn: m.turn,
    senderName: m.senderName,
    gameDate: m.gameDate,
    createdAt: m.createdAt,
    seq: Number.isFinite(seq) ? seq : null,
  };
}

// ── P3-B2b: consultazione sui transiti commerciali ────────────────────────
//
// Una scheda strutturata dentro la chat bilaterale. Il client trasporta solo
// durata, token, id/versione e i termini scelti; partita, ramo, chat, giocatore,
// controparte, turno, data e revisione sono sempre derivati dal server. Il GET è
// caldo e in sola lettura; i comandi non muovono personaggi, mondo, merci o
// conti: registrano solo termini, consenso e la prova d'impegno del registro.

export interface TransitConsultationAnchor {
  readonly branchId: string;
  readonly turn: number;
  readonly date: string;
  readonly worldRevision: number;
}

export type TransitConsultationReadState =
  | 'offered'
  | 'countered'
  | 'refused'
  | 'stale'
  | 'confirmed'
  | 'rejected';

export interface TransitConsultationCommitmentView {
  readonly id: string;
  /** Scadenza canonica della clausola: l'unico criterio di «scaduta». */
  readonly deadline: string;
  readonly status: 'in vigore' | 'scaduta';
  readonly materialEffect: false;
}

export interface TransitConsultationReplyView {
  readonly decision: TransitOfferEngineDecision;
  readonly requestedDays: TransitDuration;
  readonly supportedDays: TransitDuration | null;
  readonly reason: string;
}

export interface TransitConsultationOfferView {
  readonly id: string;
  readonly state: TransitConsultationReadState;
  readonly stateLabel: string;
  readonly status: TransitOfferStatus;
  readonly version: number;
  /**
   * Token d'idempotenza della proposta, per confermare/rifiutare dopo una
   * riapertura del client. È il token originale della richiesta, non un
   * segreto e non un permesso: lo scope è già stato derivato dal server e il
   * token resta `null` per un'offerta non decidibile (decisa, scaduta o in un
   * contesto dove le scritture sono fermate).
   */
  readonly decisionToken: string | null;
  readonly requestedDays: TransitDuration;
  readonly supportedDays: TransitDuration | null;
  readonly selectedDays: TransitDuration | null;
  readonly engineDecision: TransitOfferEngineDecision;
  readonly anchor: TransitConsultationAnchor;
  /** L'ancora dell'offerta non è più quella corrente: la bozza è «scaduta». */
  readonly stale: boolean;
  /** Replica ricalcolata dal contesto salvato; `null` se non è più coerente. */
  readonly reply: TransitConsultationReplyView | null;
  readonly commitmentId: string | null;
  /** Prova reale del registro; `unknown` = confermata ma prova assente. */
  readonly commitment: TransitConsultationCommitmentView | 'unknown' | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly decidedAt: string | null;
}

export interface TransitConsultationReadResponse {
  readonly chat: {
    readonly id: string;
    readonly counterpartyPolityId: string;
    readonly counterpartyName: string;
  };
  readonly playerPolityId: string;
  readonly anchor: TransitConsultationAnchor;
  readonly canWrite: boolean;
  readonly writeBlockedReason: 'chat_archived' | 'strict_world' | 'game_finished'
    | 'simulation_in_progress' | null;
  readonly latest: TransitConsultationOfferView | null;
  readonly history: readonly TransitConsultationOfferView[];
  readonly historyLimit: number;
  readonly materialEffect: false;
}

const TRANSIT_STATE_LABEL: Record<TransitConsultationReadState, string> = {
  offered: 'offerta',
  countered: 'controfferta',
  refused: 'rifiutata',
  stale: 'scaduta',
  confirmed: 'confermata',
  rejected: 'chiusa',
};

const TRANSIT_OFFER_ERRORS: Readonly<Record<TransitOfferErrorCode, { status: number; message: string }>> = {
  invalid_scope: { status: 409, message: 'La consultazione non appartiene a questa partita o a questa chat.' },
  invalid_token: { status: 400, message: 'Dati della consultazione non validi: serve un token stabile.' },
  invalid_payload: { status: 400, message: 'La durata deve essere esattamente 30, 60 o 90 giorni.' },
  invalid_id: { status: 400, message: 'Offerta non riconosciuta.' },
  invalid_version: { status: 400, message: 'Versione dell’offerta non valida.' },
  not_found: { status: 404, message: 'Offerta non trovata.' },
  stale_version: { status: 409, message: 'L’offerta è cambiata: ricarica e riprova.' },
  stale_anchor: { status: 409, message: 'La richiesta si riferisce a un turno o a una revisione superati: ricarica la consultazione.' },
  invalid_transition: { status: 409, message: 'La controparte non ha sostenuto termini confermabili.' },
  token_reuse: { status: 409, message: 'Il token è già stato usato per un’altra richiesta.' },
  invalid_terms: { status: 400, message: 'I termini scelti non sono quelli sostenuti dalla controparte.' },
  active_agreement_exists: { status: 409, message: 'Esiste già un’intesa attiva con questa nazione.' },
  already_decided: { status: 409, message: 'L’offerta è già stata decisa.' },
  strict_world: { status: 409, message: 'La consultazione sui transiti è disponibile solo nelle partite legacy.' },
  game_finished: { status: 409, message: 'La partita è conclusa: la consultazione non accetta nuovi comandi.' },
  commitment_failed: { status: 409, message: 'L’impegno non è stato registrato: riprova senza modificare l’offerta.' },
  corrupt_record: { status: 500, message: 'La consultazione non è leggibile.' },
};

function respondTransitOfferError(res: any, error: unknown): boolean {
  if (!(error instanceof TransitOfferConflictError)) return false;
  const shape = TRANSIT_OFFER_ERRORS[error.code]
    ?? { status: 409, message: 'La consultazione non è disponibile.' };
  res.status(shape.status).json({ error: shape.message, code: error.code });
  return true;
}

function respondInvalidConsultation(res: any, message: string): void {
  res.status(400).json({ error: message, code: 'invalid_request' });
}

function transitAnchorOf(session: GameSession, gameId: string): TransitConsultationAnchor {
  return {
    branchId: gameRepository.getHeadBranch(gameId) || 'main',
    turn: session.getCurrentTurn(),
    date: session.getCurrentDate(),
    worldRevision: gameRepository.getWorldRevision(gameId),
  };
}

interface TransitConsultationContext {
  readonly scope: TransitOfferScope;
  readonly anchor: TransitConsultationAnchor;
  readonly chat: { id: string; counterpartyPolityId: string; counterpartyName: string };
  readonly playerPolityId: string;
  /** La chat è archiviata: storia leggibile, nessuna scrittura. */
  readonly archived: boolean;
}

type TransitConsultationContextResult =
  | { readonly ok: true; readonly context: TransitConsultationContext }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string };

/**
 * Scope reale: chat bilaterale del gioco, giocatore e controparte dalle righe
 * del database, ancora dalla sessione calda. Il corpo della richiesta non può
 * indicare attori, parti o risultati. Una chat archiviata è ammessa solo in
 * lettura (`forWrite: false`): la sua storia confermata resta consultabile.
 */
function deriveTransitConsultationContext(
  session: GameSession,
  gameId: string,
  chatId: string,
  options: { forWrite?: boolean } = {},
): TransitConsultationContextResult {
  const chat = chatRepository.getChatById(chatId);
  if (!chat || chat.gameId !== gameId) {
    return { ok: false, status: 404, code: 'not_found', error: 'Discussione non trovata.' };
  }
  if (chat.archived && options.forWrite) {
    return {
      ok: false, status: 409, code: 'chat_archived',
      error: 'La discussione è chiusa: la consultazione non è più disponibile.',
    };
  }
  const playerPolityId = gameRepository.getPlayers(gameId)[0]?.polityId;
  if (!playerPolityId) {
    return {
      ok: false, status: 409, code: 'invalid_scope',
      error: 'Il giocatore di questa partita non è leggibile.',
    };
  }

  const participants = chat.participants;
  const ids = participants.map(item => item.id);
  const playerEntry = participants.find(item => item.role === 'player' && item.id === playerPolityId);
  const polityEntries = participants.filter(item => item.role === 'polity' && item.id !== playerPolityId);
  if (participants.length !== 2 || new Set(ids).size !== 2
    || chat.participantKey !== canonicalParticipantKey(ids)
    || !playerEntry || polityEntries.length !== 1) {
    return {
      ok: false, status: 409, code: 'chat_not_bilateral',
      error: 'La consultazione richiede una chat bilaterale tra il giocatore e una nazione.',
    };
  }
  const counterparty = polityEntries[0];
  const anchor = transitAnchorOf(session, gameId);
  return {
    ok: true,
    context: {
      anchor,
      archived: !!chat.archived,
      playerPolityId,
      chat: { id: chat.id, counterpartyPolityId: counterparty.id, counterpartyName: counterparty.name },
      scope: {
        gameId,
        branchId: anchor.branchId,
        chatId: chat.id,
        playerPolityId,
        counterpartyPolityId: counterparty.id,
        turn: anchor.turn,
        date: anchor.date,
        worldRevision: anchor.worldRevision,
      },
    },
  };
}

function consultationWriteBlock(
  session: GameSession,
  gameId: string,
  options: { archived?: boolean } = {},
): {
  code: 'chat_archived' | 'strict_world' | 'game_finished' | 'simulation_in_progress';
  error: string;
} | null {
  // La chat archiviata è la ragione più vicina al contesto: nessuna scrittura
  // finché non viene riaperta, indipendentemente dal resto del mondo.
  if (options.archived) {
    return {
      code: 'chat_archived',
      error: 'La discussione è chiusa: la consultazione non è più disponibile.',
    };
  }
  if (gameRepository.getEconomyMode(gameId) === 'strict') {
    return {
      code: 'strict_world',
      error: TRANSIT_OFFER_ERRORS.strict_world.message,
    };
  }
  if (gameRepository.getStatus(gameId) === 'finished') {
    return { code: 'game_finished', error: TRANSIT_OFFER_ERRORS.game_finished.message };
  }
  // `hasActiveRun()` copre sia il run che sta girando sia il playback in pausa:
  // entrambi possiedono il checkpoint e non accettano comandi.
  if (session.hasActiveRun()) {
    return {
      code: 'simulation_in_progress',
      error: 'Una simulazione è in corso o in pausa: la consultazione attende la fine del turno.',
    };
  }
  return null;
}

interface ExpectedTransitAnchor {
  readonly branchId: string;
  readonly turn: number;
  readonly worldRevision: number;
}

function readExpectedTransitAnchor(raw: unknown): ExpectedTransitAnchor | null | 'invalid' {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return 'invalid';
  const anchor = raw as Record<string, unknown>;
  if (typeof anchor.branchId !== 'string' || anchor.branchId.trim().length === 0
    || typeof anchor.turn !== 'number' || !Number.isInteger(anchor.turn) || anchor.turn < 1
    || typeof anchor.worldRevision !== 'number' || !Number.isInteger(anchor.worldRevision)
    || anchor.worldRevision < 0) {
    return 'invalid';
  }
  return {
    branchId: anchor.branchId,
    turn: anchor.turn,
    worldRevision: anchor.worldRevision,
  };
}

function expectedTransitAnchorMismatch(
  expected: ExpectedTransitAnchor,
  anchor: TransitConsultationAnchor,
): boolean {
  return expected.branchId !== anchor.branchId
    || expected.turn !== anchor.turn
    || expected.worldRevision !== anchor.worldRevision;
}

function offerAnchorIsStale(offer: TransitOffer, anchor: TransitConsultationAnchor): boolean {
  return offer.scope.branchId !== anchor.branchId
    || offer.scope.turn !== anchor.turn
    || offer.scope.date !== anchor.date
    || offer.scope.worldRevision !== anchor.worldRevision;
}

function offerState(
  offer: TransitOffer,
  stale: boolean,
): TransitConsultationReadState {
  if (offer.status === 'confirmed') return 'confirmed';
  if (offer.status === 'rejected') return 'rejected';
  if (stale) return 'stale';
  if (offer.engineDecision === 'countered') return 'countered';
  if (offer.engineDecision === 'refused') return 'refused';
  return 'offered';
}

/**
 * Proiezione di lettura. La replica si ricalcola dal contesto salvato e la
 * prova si rilegge dal registro: nessuno stato d'impegno viene dedotto da un
 * campo generico del giornale. Il token di decisione compare solo su
 * un'offerta ancora decidibile in uno scope scrivibile.
 */
function transitOfferView(
  offer: TransitOffer,
  anchor: TransitConsultationAnchor,
  options: { canDecide: boolean; proof?: Commitment | null },
): TransitConsultationOfferView {
  const stale = offerAnchorIsStale(offer, anchor);
  const state = offerState(offer, stale);
  const reply = recomputeTransitOfferReply(offer);
  const decisionToken = options.canDecide && offer.status === 'proposed' && !stale
    ? offer.token
    : null;

  let commitment: TransitConsultationCommitmentView | 'unknown' | null = null;
  if (offer.status === 'confirmed') {
    // In una proiezione di lotto la prova arriva già verificata dalla mappa
    // condivisa (`transitOfferCommitmentProofs`); un comando singolo la
    // rilegge dal registro. In entrambi i casi la corrispondenza è la stessa.
    const proof = options.proof !== undefined
      ? options.proof
      : transitOfferCommitmentProof(offer);
    if (!proof || !proof.deadline) {
      commitment = 'unknown';
    } else {
      commitment = {
        id: proof.id,
        deadline: proof.deadline,
        status: proof.deadline <= anchor.date ? 'scaduta' : 'in vigore',
        materialEffect: false,
      };
    }
  }

  return {
    id: offer.id,
    state,
    stateLabel: TRANSIT_STATE_LABEL[state],
    status: offer.status,
    version: offer.version,
    decisionToken,
    requestedDays: offer.requestedDays,
    supportedDays: offer.supportedDays,
    selectedDays: offer.selectedDays,
    engineDecision: offer.engineDecision,
    anchor: {
      branchId: offer.scope.branchId,
      turn: offer.scope.turn,
      date: offer.scope.date,
      worldRevision: offer.scope.worldRevision,
    },
    stale,
    reply: reply ? {
      decision: reply.decision,
      requestedDays: reply.requestedTerms.durationDays,
      supportedDays: reply.supportedTerms?.durationDays ?? null,
      reason: reply.reason,
    } : null,
    commitmentId: offer.commitmentId,
    commitment,
    createdAt: offer.createdAt,
    updatedAt: offer.updatedAt,
    decidedAt: offer.decidedAt,
  };
}

function parseTransitHistoryLimit(raw: unknown): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return 20;
  return Math.max(1, Math.min(50, Math.trunc(value)));
}

interface PreparedTransitCommand {
  readonly session: GameSession;
  readonly context: TransitConsultationContext;
}

/**
 * Prelievo comune dei comandi: sessione calda, scope reale, guardie di
 * scrittura e ancora attesa. Un errore è già stato risposto: `null` significa
 * che l'handler deve fermarsi.
 */
function prepareTransitCommand(req: any, res: any): PreparedTransitCommand | null {
  const session = warmTransitConsultationSession(res, req.params.id);
  if (!session) return null;
  const derived = deriveTransitConsultationContext(
    session, req.params.id, req.params.chatId, { forWrite: true },
  );
  if (!derived.ok) {
    res.status(derived.status).json({ error: derived.error, code: derived.code });
    return null;
  }
  const block = consultationWriteBlock(session, req.params.id);
  if (block) {
    res.status(409).json({ error: block.error, code: block.code });
    return null;
  }
  const expected = readExpectedTransitAnchor(req.body?.anchor);
  if (expected === 'invalid') {
    respondInvalidConsultation(res, 'Dati della consultazione non validi.');
    return null;
  }
  if (expected && expectedTransitAnchorMismatch(expected, derived.context.anchor)) {
    res.status(409).json({
      error: TRANSIT_OFFER_ERRORS.stale_anchor.message,
      code: 'stale_anchor',
    });
    return null;
  }
  return { session, context: derived.context };
}

/** Sessione calda: nessuna materializzazione, nessun provider, nessuna chat. */
function warmTransitConsultationSession(res: any, gameId: string): GameSession | null {
  const registry = getSessionRegistry();
  const bootstrap = registry.getBootstrapStatus(gameId);
  if (bootstrap?.status === 'initializing') {
    res.status(425).json({
      error: 'Inizializzazione della partita in corso',
      bootstrap_status: 'initializing',
    });
    return null;
  }
  if (bootstrap?.status === 'failed') {
    res.status(409).json({ error: bootstrap.error, bootstrap_status: 'failed' });
    return null;
  }
  if (!gameRepository.getBootstrapState(gameId)) {
    res.status(404).json({ error: 'Partita non trovata' });
    return null;
  }
  const session = registry.peekLoaded(gameId);
  if (!session) {
    res.status(409).json({
      error: 'Partita non ancora caricata in memoria: aprila prima di usare la consultazione',
      code: 'session_cold',
      retryable: true,
    });
    return null;
  }
  return session;
}


// Elenco chat della partita. Di default solo le discussioni attive; con
// ?includeArchived=1 anche quelle archiviate (la UI le mostra a parte).
chatsRouter.get('/:id/chats', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const includeArchived = req.query.includeArchived === '1' || req.query.includeArchived === 'true';
    res.json({ chats: session.getChats(includeArchived).map(chatPayload) });
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to get chats');
  }
});

// Apre una NUOVA discussione con una o più politie. Ogni discussione è una chat
// distinta: le precedenti con gli stessi interlocutori vanno in archivio.
// `subject` dà un titolo alla discussione; `dedupeKey` rende idempotente un
// riepilogo della stessa riunione.
chatsRouter.post('/:id/chats', (req, res) => {
  const body = req.body || {};
  // Nuovo formato: polityNames[] (gruppo). Retrocompatibilità: polityName singolo.
  const names: string[] = Array.isArray(body.polityNames) && body.polityNames.length > 0
    ? body.polityNames
    : (typeof body.polityName === 'string' ? [body.polityName] : []);

  if (names.length === 0) {
    res.status(400).json({ error: 'polityNames is required (array of polity names)' });
    return;
  }
  const subject = typeof body.subject === 'string' ? body.subject.trim().slice(0, 120) : undefined;
  const dedupeKey = typeof body.dedupeKey === 'string' && body.dedupeKey.trim()
    ? body.dedupeKey.trim().slice(0, 200)
    : undefined;

  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const chat = session.ensureChat(names, { subject, dedupeKey, origin: 'player' });
    res.json({ chat: chatPayload(chat) });
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to create chat');
  }
});

// Archivia una discussione: esce dall'elenco attivo ma resta consultabile.
chatsRouter.post('/:id/chats/:chatId/archive', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    session.archiveChat(req.params.chatId);
    const chat = session.getChats(true).find((item: any) => item.id === req.params.chatId);
    res.json({ chat: chat ? chatPayload(chat) : null });
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to archive chat');
  }
});

// Riapre una discussione archiviata.
chatsRouter.post('/:id/chats/:chatId/unarchive', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    session.unarchiveChat(req.params.chatId);
    const chat = session.getChats(true).find((item: any) => item.id === req.params.chatId);
    res.json({ chat: chat ? chatPayload(chat) : null });
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to unarchive chat');
  }
});

// Messaggi della chat (+ segna letti)
chatsRouter.get('/:id/chats/:chatId/messages', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const messages = session.getChatMessages(req.params.chatId);
    session.markChatRead(req.params.chatId);
    res.json({ messages: messages.map(messagePayload) });
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to get chat messages');
  }
});

// Segna esplicitamente la chat come letta (utile per i messaggi SSE).
chatsRouter.post('/:id/chats/:chatId/read', (req, res) => {
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    session.markChatRead(req.params.chatId);
    res.json({ ok: true });
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to mark chat as read');
  }
});

// Invia un messaggio del giocatore (la replica arriva dall'LLM)
chatsRouter.post('/:id/chats/:chatId/messages', async (req, res) => {
  const { content } = req.body || {};
  if (typeof content !== 'string' || !content.trim()) {
    res.status(400).json({ error: 'content is required' });
    return;
  }

  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const { message, reply, replies, continuationError } = await session.sendChatMessage(req.params.chatId, content);
    res.json({ message: messagePayload(message), reply: messagePayload(reply),
      replies: replies.map(messagePayload), continuationError });
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to send chat message');
  }
});

// «Lascia che parlino»: le nazioni proseguono la trattativa tra loro
chatsRouter.post('/:id/chats/:chatId/auto', async (req, res) => {
  const exchanges = Number(req.body?.exchanges);
  // P0.1a — Ripresa dopo una nota registrata senza replica: si risponde alla
  // delegazione interpellata con il testo esatto dell'ultima nota, senza
  // rispedirla. Senza questa opzione resta la semantica normale di `auto`.
  const replyToLastPlayer = req.body?.replyToLastPlayer === true;
  try {
    const session = getSessionRegistry().getSessionOrThrow(req.params.id);
    const { replies } = await session.continueChat(
      req.params.chatId,
      Number.isFinite(exchanges) ? exchanges : 2,
      { replyToLastPlayer },
    );
    res.json({ replies: replies.map(messagePayload) });
  } catch (e: any) {
    respondRouteError(res, e, 'Failed to continue chat');
  }
});

// ── P3-B2b: rotte della consultazione sui transiti ─────────────────────────

// Lettura calda: ancora server, ultima offerta e storia limitata. Nessuna
// scrittura, nemmeno di lettura della chat (niente `markChatRead`). Una chat
// archiviata resta leggibile (storia confermata compresa) ma `canWrite` è
// falso e nessun token di decisione viene esposto.
chatsRouter.get('/:id/chats/:chatId/consultation', (req, res) => {
  try {
    const session = warmTransitConsultationSession(res, req.params.id);
    if (!session) return;
    const derived = deriveTransitConsultationContext(
      session, req.params.id, req.params.chatId,
    );
    if (!derived.ok) {
      res.status(derived.status).json({ error: derived.error, code: derived.code });
      return;
    }
    const { context } = derived;
    const limit = parseTransitHistoryLimit(req.query.limit);
    const offers = chatTransitOfferRepository.listForChat(context.scope, limit);
    const block = consultationWriteBlock(session, req.params.id, {
      archived: context.archived,
    });
    const canWrite = block === null;
    // Una lettura del registro per LOTTO, non una per offerta confermata: la
    // mappa conserva la corrispondenza esatta con la prova di ogni offerta.
    const proofs = transitOfferCommitmentProofs(offers);
    const views = offers.map(offer => transitOfferView(offer, context.anchor, {
      canDecide: canWrite,
      proof: proofs.get(offer.id) ?? null,
    }));
    const response: TransitConsultationReadResponse = {
      chat: context.chat,
      playerPolityId: context.playerPolityId,
      anchor: context.anchor,
      canWrite,
      writeBlockedReason: block?.code ?? null,
      latest: views[0] ?? null,
      history: views.slice(1),
      historyLimit: limit,
      materialEffect: false,
    };
    res.json(response);
  } catch (e: any) {
    if (respondTransitOfferError(res, e)) return;
    respondRouteError(res, e, 'Consultazione non disponibile');
  }
});

// Propone una consultazione: durata tipizzata + token. Il client non decide
// controparte, relazione, difficoltà o esito; l'ancora attesa opzionale evita
// di creare una bozza da una schermata arretrata.
chatsRouter.post('/:id/chats/:chatId/consultation', (req, res) => {
  try {
    const prepared = prepareTransitCommand(req, res);
    if (!prepared) return;
    const result = chatTransitOfferRepository.propose({
      scope: prepared.context.scope,
      token: req.body?.token,
      requestedDays: req.body?.requestedDays,
    });
    res.json({
      offer: transitOfferView(
        result.offer, transitAnchorOf(prepared.session, req.params.id), { canDecide: true },
      ),
      replayed: result.replayed,
      materialEffect: false,
    });
  } catch (e: any) {
    if (respondTransitOfferError(res, e)) return;
    respondRouteError(res, e, 'Consultazione non disponibile');
  }
});

// Conferma esplicita dell'esatta versione: token + versione + termini scelti.
chatsRouter.post('/:id/chats/:chatId/consultation/:offerId/confirm', (req, res) => {
  try {
    const prepared = prepareTransitCommand(req, res);
    if (!prepared) return;
    const result = chatTransitOfferRepository.confirm({
      scope: prepared.context.scope,
      id: req.params.offerId,
      token: req.body?.token,
      version: req.body?.version,
      selectedDays: req.body?.selectedDays,
    });
    res.json({
      offer: transitOfferView(
        result.offer, transitAnchorOf(prepared.session, req.params.id), { canDecide: true },
      ),
      replayed: result.replayed,
      materialEffect: false,
    });
  } catch (e: any) {
    if (respondTransitOfferError(res, e)) return;
    respondRouteError(res, e, 'Consultazione non disponibile');
  }
});

// Rifiuto esplicito: chiude l'offerta senza impegno, con la stessa disciplina
// di versione e ancora della conferma.
chatsRouter.post('/:id/chats/:chatId/consultation/:offerId/reject', (req, res) => {
  try {
    const prepared = prepareTransitCommand(req, res);
    if (!prepared) return;
    const result = chatTransitOfferRepository.reject({
      scope: prepared.context.scope,
      id: req.params.offerId,
      token: req.body?.token,
      version: req.body?.version,
    });
    res.json({
      offer: transitOfferView(
        result.offer, transitAnchorOf(prepared.session, req.params.id), { canDecide: true },
      ),
      replayed: result.replayed,
      materialEffect: false,
    });
  } catch (e: any) {
    if (respondTransitOfferError(res, e)) return;
    respondRouteError(res, e, 'Consultazione non disponibile');
  }
});

