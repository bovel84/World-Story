/** Only an active *bilateral* thread can be reused from the diplomatic dossier.
 * Group meetings and archived records must never silently absorb a new negotiation.
 * IDs (not country/province names) establish identity; archive stays intact. */
import type { ChatMessageData, ChatSummaryData } from '../../services/api';

export function findActiveBilateralChat(
  chats: readonly ChatSummaryData[], playerPolityId: string, targetPolityId: string,
): ChatSummaryData | undefined {
  if (!targetPolityId || targetPolityId === playerPolityId) return undefined;
  return chats.find(chat => {
    if (chat.archived || !chat.participants || chat.participants.length !== 2) return false;
    const player = chat.participants.find(participant => participant.role === 'player');
    const other = chat.participants.find(participant => participant.role !== 'player');
    return player?.id === playerPolityId && other?.id === targetPolityId;
  });
}

/** Preserve canonical polity identity across the country picker and backend.
 * Display labels may be province names, translated names or duplicates. */
export function pickDiplomaticTargetIds(
  polities: readonly { id: string }[],
  selectedIds: ReadonlySet<string>,
): string[] {
  return polities.filter(polity => selectedIds.has(polity.id)).map(polity => polity.id);
}

/** A failed HTTP response may follow a *persisted* player message because
 * DiplomacyService writes the message before asking the LLM to reply.
 * Distinguish an unanswered note from a note that was never accepted. */
export function isNewDiplomaticMessagePersisted(
  priorMessageIds: ReadonlySet<string>,
  messages: readonly ChatMessageData[],
  content: string,
): boolean {
  return messages.some(message =>
    message.role === 'player'
    && message.content.trim() === content.trim()
    && !!message.id && !priorMessageIds.has(message.id)
  );
}

/** P0.1a — Esito di un invio fallito, senza esporre il corpo del provider.
 *  - `persisted`: la nota del giocatore è già sul server → la ripresa deve
 *    chiedere solo la replica, mai rispedire la nota;
 *  - `draft`: il server non ha accettato la nota → si può ritentare l'invio;
 *  - `unknown`: non è verificabile → prima si riconcilia la cronologia;
 *  - `auto`: il dialogo tra nazioni non è proseguito → si riprova senza note.
 *  I testi sono fissi e italiani: nessun dettaglio tecnico arriva a schermo. */
export type DiplomaticSendFailureKind = 'persisted' | 'draft' | 'unknown' | 'auto';
export type DiplomaticRetryKind = 'continue' | 'resend' | 'reconcile' | 'auto';

export interface DiplomaticSendFailure {
  kind: DiplomaticSendFailureKind;
  notice: string;
  retry: DiplomaticRetryKind;
  retryLabel: string;
}

export function diplomaticSendFailure(kind: DiplomaticSendFailureKind): DiplomaticSendFailure {
  if (kind === 'persisted') {
    return {
      kind,
      retry: 'continue',
      retryLabel: 'Riprova',
      notice: 'La tua nota è stata registrata, ma la controparte non ha risposto. Riprova per chiedere di nuovo la replica, senza inviare un’altra nota.',
    };
  }
  if (kind === 'draft') {
    return {
      kind,
      retry: 'resend',
      retryLabel: 'Riprova',
      notice: 'Messaggio non inviato. Riprova a inviarlo.',
    };
  }
  if (kind === 'auto') {
    return {
      kind,
      retry: 'auto',
      retryLabel: 'Riprova',
      notice: 'Le nazioni non hanno completato il dialogo. Riprova a proseguire la trattativa, senza inviare altre note.',
    };
  }
  return {
    kind,
    retry: 'reconcile',
    retryLabel: 'Riprova',
    notice: 'Esito non verificabile. Controlla la cronologia prima di riprovare, per evitare doppioni.',
  };
}

/** Un invio il cui esito HTTP non è verificabile. Conserva il testo originale e
 * gli ID già noti: la riconciliazione distingue una nota consegnata da una
 * bozza mai accettata, senza rispedire nulla alla cieca. */
export interface PendingUnknownSend {
  chatId: string;
  text: string;
  previousIds: string[];
  /** Partita dell'invio: un esito ignoto non vale per un'altra partita, anche
   *  quando la chat ha lo stesso ID. La generazione dei comandi non fa parte
   *  dell'identità: un nuovo turno non rende certo l'esito. */
  gameId: string;
}

export interface PendingUnknownContext {
  chatId: string;
  gameId: string;
}

/** L'esito ignoto appartiene alla stessa partita e alla stessa chat.
 *  Un nuovo turno o una revisione (commandGeneration) non lo risolve: la nota
 *  può essere già sul server, quindi il thread va interrogato prima di
 *  sbloccare il composer. Usare la generazione come identità consentirebbe di
 *  rispedire la stessa bozza dopo un cambio turno. */
export function isPendingUnknownSameThread(
  pending: PendingUnknownSend,
  context: PendingUnknownContext,
): boolean {
  return pending.chatId === context.chatId
    && pending.gameId === context.gameId;
}

/** Guard della chat attiva, limitata alla partita corrente: un record di
 *  un'altra partita non blocca il composer né viene riconciliato qui. */
export function pendingUnknownFor(
  pendingByChat: Readonly<Record<string, PendingUnknownSend>>,
  chatId: string | null | undefined,
  gameId: string,
): PendingUnknownSend | undefined {
  if (!chatId) return undefined;
  const pending = pendingByChat[chatId];
  return pending && pending.gameId === gameId ? pending : undefined;
}

/** Riconciliazione: la nota è sul server? È arrivata una replica nuova? */
export function reconcileUnknownSend(
  pending: PendingUnknownSend,
  messages: readonly ChatMessageData[],
): { delivered: boolean; replyArrived: boolean } {
  const knownIds = new Set(pending.previousIds);
  return {
    delivered: isNewDiplomaticMessagePersisted(knownIds, messages, pending.text),
    replyArrived: messages.some(message =>
      message.role === 'polity' && !!message.id && !knownIds.has(message.id)),
  };
}

/** Bozza dopo la riconciliazione: una nota consegnata si toglie dal composer
 *  solo se è ancora lei; un testo digitato in autonomia non viene mai perso.
 *  Una nota confermata non inviata torna nel composer, senza sovrascrivere
 *  altro testo già presente. */
export function reconciledDraft(
  outcome: 'delivered' | 'unsent',
  currentDraft: string,
  originalText: string,
): string {
  const current = currentDraft.trim();
  const original = originalText.trim();
  if (outcome === 'delivered') return current === original ? '' : currentDraft;
  if (!current || current === original) return originalText;
  return currentDraft;
}
