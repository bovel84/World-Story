/**
 * P3 — Consultazione sui transiti: decisioni pure della scheda nel thread
 * ======================================================================
 *
 * La scheda non decide il negoziato: legge una proiezione del server, mostra i
 * termini prima della replica della controparte e consente solo due gesti
 * esatti — confermare la durata sostenuta o chiudere. Questo modulo contiene le
 * regole verificabili senza DOM e senza rete:
 *
 *  - scope letto = partita + chat + ancora (ramo/turno/revisione); una lettura
 *    o una risposta di un altro scope non viene mai applicata;
 *  - token di decisione: quello dichiarato dal server (`decisionToken`) oppure,
 *    solo con id e ancora verificati, quello che il client ha spedito;
 *  - `Impegno registrato` esiste solo se la prova reale del Registro c'è; una
 *    prova assente si dice assente, mai «decaduta» o «in vigore»;
 *  - nessuno stato si deduce dal giornale: `state`/`stateLabel` arrivano dal
 *    server e il client non li ricalcola.
 */

import {
  ApiError,
  type ChatSummaryData,
  type ConsultationAnchor,
  type ConsultationCommandAnchor,
  type ConsultationDuration,
  type ConsultationOffer,
  type ConsultationRead,
} from '../../services/api';
import { formatGameDate } from './chatTimeline';

export const CONSULTATION_DURATIONS: readonly ConsultationDuration[] = [30, 60, 90];

export function isConsultationDuration(value: unknown): value is ConsultationDuration {
  return value === 30 || value === 60 || value === 90;
}

/** La proiezione appartiene davvero alla chat aperta? */
export function isConsultationReadFor(read: unknown, chatId: string): read is ConsultationRead {
  if (!read || typeof read !== 'object' || !chatId) return false;
  const candidate = read as Partial<ConsultationRead>;
  return candidate.chat?.id === chatId
    && typeof candidate.canWrite === 'boolean'
    && Array.isArray(candidate.history)
    && typeof candidate.anchor?.branchId === 'string'
    && !!candidate.anchor.branchId;
}

/**
 * Una trattativa bilaterale è una controparte sola. I payload vecchi non hanno
 * `participants`: in quel caso il thread ha comunque una sola `polityId`, quindi
 * la scheda può provare la lettura calda (il server resta l'autorità).
 */
export function isBilateralConsultationChat(
  chat: Pick<ChatSummaryData, 'participants'> | null | undefined,
): boolean {
  if (!chat) return false;
  const participants = chat.participants;
  if (!participants || participants.length === 0) return true;
  return participants.filter(participant => participant.role !== 'player').length === 1;
}

/** Nei comandi va solo l'ancora verificabile: la data la risolve il server. */
export function consultationCommandAnchor(anchor: ConsultationAnchor): ConsultationCommandAnchor {
  return { branchId: anchor.branchId, turn: anchor.turn, worldRevision: anchor.worldRevision };
}

export function sameConsultationScope(
  left: Pick<ConsultationAnchor, 'branchId' | 'turn' | 'worldRevision'> | null | undefined,
  right: Pick<ConsultationAnchor, 'branchId' | 'turn' | 'worldRevision'> | null | undefined,
): boolean {
  if (!left || !right) return false;
  return left.branchId === right.branchId
    && left.turn === right.turn
    && left.worldRevision === right.worldRevision;
}

/**
 * Token opaco di un intento: identifica il retry esatto, non un testo. Non è un
 * ID dell'offerta e non viene mai riusato per un intento diverso.
 */
export function newConsultationToken(): string {
  const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  const random = Math.random().toString(36).slice(2, 12);
  return `tc-${Date.now().toString(36)}-${random}`;
}

/** Token che il client ha spedito e che ha potuto verificare sul filo. */
export interface SentConsultationToken {
  token: string;
  offerId: string;
  anchor: ConsultationAnchor;
}

/**
 * Token per confermare/rifiutare QUESTA offerta.
 *
 * Preferisce il token dichiarato dal server (`decisionToken`), che rende
 * riconfermabile una scheda riaperta. Senza di esso ripiega sul token spedito
 * dal client **solo** se la risposta ha lo stesso id e la stessa ancora: una
 * risposta di un altro tavolo non presta mai il suo token.
 */
export function consultationDecisionToken(
  offer: Pick<ConsultationOffer, 'id' | 'anchor' | 'decisionToken'>,
  sent?: SentConsultationToken | null,
): string | null {
  const declared = typeof offer.decisionToken === 'string' ? offer.decisionToken.trim() : '';
  if (declared) return declared;
  if (!sent) return null;
  if (sent.offerId !== offer.id) return null;
  if (!sameConsultationScope(sent.anchor, offer.anchor)) return null;
  return sent.token;
}

/** Una risposta di comando appartiene all'intento solo se scope e id combaciano. */
export function consultationOfferMatchesPending(
  offer: ConsultationOffer | null | undefined,
  pending: Pick<ConsultationPending, 'offerId' | 'anchor'>,
): offer is ConsultationOffer {
  if (!offer || typeof offer.id !== 'string' || !offer.anchor) return false;
  if (pending.offerId && offer.id !== pending.offerId) return false;
  return sameConsultationScope(offer.anchor, pending.anchor);
}

/**
 * Esiti possibili di un tentativo irrisolto davanti a una lettura canonica.
 *
 * Un esito ignoto non si cancella in silenzio e non si ripete su un altro
 * tavolo: se l'ancora è cambiata il tentativo si ritira, ma solo dopo aver
 * guardato la proiezione autorevole. Lo stato confermato dal server si dice
 * con la sua prova; tutto il resto resta «non verificabile». Mai «non inviata»
 * e mai «applicata» senza prova.
 */
export const CONSULTATION_PENDING_NOTICES = {
  unverified: {
    propose: 'Il tavolo è cambiato: l’esito della proposta precedente non è verificabile e non viene ripetuto.',
    confirm: 'Il tavolo è cambiato: l’esito della conferma precedente non è verificabile e non viene ripetuto.',
    reject: 'Il tavolo è cambiato: l’esito della chiusura precedente non è verificabile e non viene ripetuto.',
  },
  confirmedWithProof:
    'La consultazione risulta confermata: la prova dell’impegno è nel Registro.',
  confirmedWithoutProof:
    'La consultazione risulta confermata, ma la prova dell’impegno non è disponibile.',
  closedWithoutCommitment: 'L’offerta risulta chiusa senza impegno.',
} as const;

/** Decisione pura su un tentativo irrisolto: resta, oppure si ritira con avviso. */
export interface PendingResolution {
  /** Il retry esatto resta valido: stesso token, versione e ancora. */
  keep: boolean;
  /** Il tentativo è sciolto: non esiste più una richiesta da ripetere. */
  retire: boolean;
  /** Offerta già confermata dal server, da portare in testa con la sua prova. */
  adopt: ConsultationOffer | null;
  /** Perché il tentativo è stato sciolto (stato noto o non verificabile). */
  notice: string | null;
}

/**
 * Come si scioglie un tentativo in attesa davanti a una lettura canonica.
 *
 *  - offerta dello stesso tentativo già confermata/chiusa dal server → si
 *    adotta la proiezione (con la prova, se c'è) e il tentativo non serve più;
 *  - stessa ancora → il tentativo resta intatto per il retry esatto;
 *  - ancora cambiata e stato non attribuibile → si ritira con un avviso
 *    «non verificabile», così il nuovo tavolo non resta bloccato;
 *  - senza lettura né ancora nota non si decide nulla: il tentativo resta.
 */
export function resolveConsultationPending(input: {
  pending: ConsultationPending;
  read?: ConsultationRead | null;
  /** Ancora corrente (dagli store) quando la lettura non è disponibile. */
  anchor?: Pick<ConsultationAnchor, 'branchId' | 'turn' | 'worldRevision'> | null;
}): PendingResolution {
  const pending = input.pending;
  const read = input.read ?? null;
  const match = read && pending.offerId
    ? [read.latest, ...read.history].find(entry => !!entry && entry.id === pending.offerId) ?? null
    : null;

  if (match && (match.state === 'confirmed' || match.state === 'rejected')) {
    // Se l'offerta non è più la più recente (una nuova è nata nel frattempo),
    // non si riscrive la testa della storia: si scioglie solo il tentativo.
    const adopt = !read!.latest || read!.latest.id === match.id ? match : null;
    if (match.state === 'confirmed') {
      const hasProof = !!match.commitment && match.commitment !== 'unknown';
      return {
        keep: false,
        retire: true,
        adopt,
        notice: hasProof
          ? CONSULTATION_PENDING_NOTICES.confirmedWithProof
          : CONSULTATION_PENDING_NOTICES.confirmedWithoutProof,
      };
    }
    return {
      keep: false, retire: true, adopt,
      notice: CONSULTATION_PENDING_NOTICES.closedWithoutCommitment,
    };
  }

  const canonical = read?.anchor ?? input.anchor ?? null;
  if (!canonical || sameConsultationScope(pending.anchor, canonical)) {
    return { keep: true, retire: false, adopt: null, notice: null };
  }
  return {
    keep: false,
    retire: true,
    adopt: null,
    notice: CONSULTATION_PENDING_NOTICES.unverified[pending.kind],
  };
}

/**
 * Un avviso appartiene al tavolo che l'ha prodotto: sopravvive alle riletture
 * forzate dello stesso scope (anche quando la lettura fallisce) e non a un
 * tavolo successivo. Un avviso nuovo sostituisce il precedente.
 */
export interface ConsultationNoticeState {
  notice: string | null;
  /** Scope (partita+chat+ramo+turno+revisione) a cui l'avviso appartiene. */
  noticeScopeKey: string | null;
}

export function carryConsultationNotice(input: {
  previous: ConsultationNoticeState;
  scopeKey: string;
  /** Avviso appena deciso da una lettura canonica: vince su quello vecchio. */
  next?: string | null;
}): ConsultationNoticeState {
  if (input.next) return { notice: input.next, noticeScopeKey: input.scopeKey };
  if (input.previous.notice && input.previous.noticeScopeKey === input.scopeKey) {
    return { notice: input.previous.notice, noticeScopeKey: input.scopeKey };
  }
  return { notice: null, noticeScopeKey: null };
}

/** L'offerta appena decisa è la più recente; le precedenti restano storia. */
export function applyConsultationOffer(
  read: ConsultationRead,
  offer: ConsultationOffer,
): ConsultationRead {
  const limit = Math.max(1, Number(read.historyLimit) || 20);
  const previous = [
    ...(read.latest && read.latest.id !== offer.id ? [read.latest] : []),
    ...read.history.filter(entry => entry.id !== offer.id && entry.id !== read.latest?.id),
  ];
  return { ...read, latest: offer, history: previous.slice(0, limit) };
}

/** Intento in corso: il retry rimanda esattamente questo payload. */
export interface ConsultationPending {
  kind: 'propose' | 'confirm' | 'reject';
  token: string;
  requestedDays?: ConsultationDuration;
  offerId?: string;
  version?: number;
  selectedDays?: ConsultationDuration;
  anchor: ConsultationCommandAnchor;
}

/**
 * `canWrite` del server **e** stato locale: una consultazione storica di una
 * discussione archiviata è sempre di sola lettura, anche se la lettura l'aveva
 * dichiarata scrivibile prima dell'archiviazione.
 */
export function consultationCanWrite(read: ConsultationRead | null, archived: boolean): boolean {
  if (!read) return false;
  return read.canWrite === true && !archived;
}

/** Perché la scrittura è chiusa, in italiano e senza dettagli tecnici. */
export function consultationBlockedNote(read: ConsultationRead | null, archived: boolean): string | null {
  if (archived) return 'Discussione archiviata: la consultazione resta in sola lettura.';
  if (!read) return null;
  switch (read.writeBlockedReason) {
    case 'strict_world':
      return 'Mondo strict: la consultazione si legge, non si propone.';
    case 'game_finished':
      return 'Partita conclusa: la consultazione resta in sola lettura.';
    case 'simulation_in_progress':
      return 'Una simulazione è in corso: la consultazione attende la fine del turno.';
    case 'chat_archived':
      return 'Discussione archiviata: la consultazione resta in sola lettura.';
    default:
      return read.canWrite ? null : 'La consultazione è in sola lettura.';
  }
}

/**
 * Si può aprire una nuova proposta?
 *  - no senza scrittura, né sopra un tentativo irrisolto;
 *  - no sopra un'offerta ancora decidibile (si conferma o si rifiuta);
 *  - sì dopo un rifiuto, una chiusura o una scadenza (serve un token nuovo);
 *  - su una conferma solo se il Registro dichiara la clausola scaduta; con una
 *    prova assente non si presume nulla;
 *  - sì su un'offerta pendente **senza token di decisione**: è l'unica via
 *    d'uscita onesta, con termini nuovi.
 */
export function consultationCanPropose(
  read: ConsultationRead | null,
  canWrite: boolean,
  latestDecisionToken: string | null,
): boolean {
  if (!read || !canWrite) return false;
  const latest = read.latest;
  if (!latest) return true;
  if (latest.state === 'refused' || latest.state === 'rejected' || latest.state === 'stale') return true;
  if (latest.state === 'offered' || latest.state === 'countered') return !latestDecisionToken;
  if (latest.state === 'confirmed') {
    const proof = latest.commitment;
    return proof !== null && proof !== 'unknown' && proof.status === 'scaduta';
  }
  return false;
}

/** Conferma esattamente i giorni sostenuti; nessun altro valore è valido. */
export function consultationCanDecide(
  offer: ConsultationOffer | null | undefined,
  canWrite: boolean,
  decisionToken: string | null,
): boolean {
  if (!offer || !canWrite || !decisionToken) return false;
  if (offer.state !== 'offered' && offer.state !== 'countered') return false;
  return isConsultationDuration(offer.supportedDays);
}

/** La chiusura esplicita richiede la stessa versione/token, non i termini. */
export function consultationCanReject(
  offer: ConsultationOffer | null | undefined,
  canWrite: boolean,
  decisionToken: string | null,
): boolean {
  if (!offer || !canWrite || !decisionToken) return false;
  return offer.state === 'offered' || offer.state === 'countered';
}

/** Termini leggibili, sempre prima della replica della controparte. */
export interface ConsultationTerms {
  requested: string;
  supported: string | null;
}

export function consultationTerms(offer: ConsultationOffer): ConsultationTerms {
  const requested = `${offer.requestedDays} giorni richiesti`;
  switch (offer.state) {
    case 'offered':
      return { requested, supported: `La controparte ne sostiene ${offer.supportedDays ?? offer.requestedDays}` };
    case 'countered':
      return { requested, supported: `La controparte ne sostiene ${offer.supportedDays}` };
    case 'refused':
      return { requested, supported: 'La controparte rifiuta' };
    case 'stale':
      return { requested, supported: 'Ancora superata: la proposta è scaduta' };
    case 'confirmed':
      return { requested, supported: `Concordati ${offer.selectedDays ?? offer.supportedDays} giorni` };
    case 'rejected':
      return { requested, supported: 'Chiusa senza impegno' };
    default:
      return { requested, supported: null };
  }
}

/**
 * Resoconto della firma. Il titolo «Impegno registrato» esiste SOLO quando la
 * proiezione porta la prova reale del Registro; con `unknown` si dichiara che
 * la prova non è disponibile. Mai uno stato dedotto.
 */
export type ConsultationReceipt =
  | { kind: 'proof'; title: string; detail: string; note: string }
  | { kind: 'unknown'; title: string; detail: null; note: string };

export function consultationReceipt(offer: ConsultationOffer): ConsultationReceipt | null {
  if (offer.state !== 'confirmed') return null;
  const note = 'nessun effetto materiale automatico';
  if (!offer.commitment || offer.commitment === 'unknown') {
    return { kind: 'unknown', title: 'Prova dell’impegno non disponibile', detail: null, note };
  }
  const deadline = formatGameDate(offer.commitment.deadline) || offer.commitment.deadline;
  return {
    kind: 'proof',
    title: 'Impegno registrato',
    detail: `Consultazione fino al ${deadline} · ${offer.commitment.status}`,
    note,
  };
}

/** Esito di una lettura o di un comando fallito, già in italiano. */
export interface ConsultationFailure {
  /** La scheda non è disponibile in questa forma (server vecchio, gruppo, …). */
  unavailable: boolean;
  notice: string | null;
  error: string | null;
  /** «Riprova»: rilegge (lettura) o rimanda lo stesso payload (comando). */
  retryable: boolean;
  /** Il tentativo resta in attesa: niente secondo intento. */
  keepPending: boolean;
  /** Lo stato autorevole va riletto: l'intento non va ripetuto. */
  reload: boolean;
}

const emptyFailure = (): ConsultationFailure => ({
  unavailable: false, notice: null, error: null,
  retryable: false, keepPending: false, reload: false,
});

const CONFLICT_CODES = new Set([
  'stale_anchor', 'stale_version', 'already_decided', 'token_reuse', 'active_agreement_exists',
]);

const INVALID_CODES = new Set([
  'invalid_terms', 'invalid_payload', 'invalid_token', 'invalid_id', 'invalid_version',
  'invalid_scope', 'not_found',
]);

/**
 * Classifica un errore del confine consultazione. Le scritture chiuse (strict,
 * partita conclusa, simulazione in corso) non ripetono il comando: si rilegge lo
 * stato reale e la scheda lo mostra in sola lettura. Un esito ignoto conserva il
 * tentativo per il retry esatto, così non nasce una seconda offerta.
 */
export function classifyConsultationFailure(
  error: unknown,
  mode: 'read' | 'command',
): ConsultationFailure {
  const status = error instanceof ApiError ? error.status : 0;
  const code = error instanceof ApiError ? error.code : undefined;
  const failure = emptyFailure();

  if (code === 'chat_not_bilateral') {
    return {
      ...failure, unavailable: true,
      notice: 'La consultazione sui transiti è disponibile solo nelle trattative tra due nazioni.',
    };
  }
  if (code === 'chat_archived') {
    return {
      ...failure, unavailable: mode === 'read',
      notice: 'Discussione archiviata: la consultazione non è più disponibile.',
      reload: mode === 'command',
    };
  }
  if (mode === 'read' && (status === 404 || status === 405) && !code) {
    return {
      ...failure, unavailable: true,
      notice: 'La consultazione sui transiti non è disponibile in questa versione del server.',
    };
  }
  if (status === 425 || code === 'session_cold') {
    return {
      ...failure,
      notice: 'La partita si sta risvegliando: riprova tra un istante.',
      retryable: true,
      keepPending: mode === 'command',
    };
  }
  if (code === 'strict_world') {
    return {
      ...failure,
      notice: 'Mondo strict: la consultazione si legge, non si propone.',
      reload: mode === 'command',
    };
  }
  if (code === 'game_finished') {
    return {
      ...failure,
      notice: 'Partita conclusa: la consultazione resta in sola lettura.',
      reload: mode === 'command',
    };
  }
  if (code === 'simulation_in_progress') {
    return {
      ...failure,
      notice: 'Una simulazione è in corso: la consultazione attende la fine del turno.',
      reload: mode === 'command',
    };
  }
  if (code === 'commitment_failed') {
    return {
      ...failure,
      error: 'L’impegno non è stato registrato: riprova l’operazione.',
      retryable: true,
      keepPending: true,
    };
  }
  if (code && CONFLICT_CODES.has(code)) {
    return {
      ...failure,
      notice: 'Il tavolo è cambiato: rileggo lo stato della consultazione.',
      reload: true,
    };
  }
  if (code && INVALID_CODES.has(code)) {
    return {
      ...failure,
      error: 'Dati della consultazione non validi.',
      reload: mode === 'read' && code === 'not_found',
    };
  }
  if (mode === 'read') {
    return {
      ...failure,
      notice: 'Consultazione non disponibile: riprova.',
      retryable: true,
    };
  }
  return {
    ...failure,
    error: 'Esito non verificato: l’operazione non è stata ripetuta.',
    retryable: true,
    keepPending: true,
  };
}
