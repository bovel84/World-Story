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

