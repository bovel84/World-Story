/**
 * Task C — il tentativo di salto e il suo errore
 * ==============================================
 * Un salto può restare senza risposta (proxy, rete, tab chiuso): in quel caso
 * l'esito è **ignoto**, non fallito. La sola cosa che impedisce un secondo run
 * è riusare la stessa chiave di idempotenza con lo stesso payload. Questo
 * modulo tiene quella decisione pura e testabile; l'hook la applica e la UI
 * mostra il messaggio italiano restituito da qui.
 *
 * L'identità del tentativo è **gioco + ramo + generazione dello snapshot**
 * (`advanceLifecycleFor`). Data, turno e revisione si muovono anche durante il
 * tentativo (SSE, checkpoint, completamento tardivo): non possono far parte
 * della decisione, altrimenti «Riprova» inventerebbe una chiave nuova per un
 * salto già pagato. La generazione cambia solo con un fence esplicito
 * (caricamento partita, restore, rewind, cambio di ramo).
 *
 * Una volta accettato, il job ha un `jobId`: i tentativi successivi
 * interrogano **quello**, senza una nuova POST.
 *
 * Solo un job che il server dichiara `failed` libera la chiave. Un 5xx, un
 * timeout o un 409 non la liberano mai.
 */
import type { Game } from '../types';
import { ApiError, SimulationJobFailedError } from '../services/api';

export type AdvanceFailureKind = 'uncertain' | 'confirmed_failed' | 'sync';

export interface AdvanceFailure {
  kind: AdvanceFailureKind;
  /** Messaggio italiano, già privo di dettagli tecnici. */
  message: string;
  /** Etichetta del pulsante di ripresa nella HUD. */
  retryLabel: string;
}

export interface PendingAdvance {
  key: string;
  days: number;
  /** Ancora iniziale del tentativo, solo diagnostica. */
  anchor: string;
  /**
   * Fence della vita della partita: gioco + ramo + generazione dello snapshot.
   * Non contiene data/turno/revisione, che possono avanzare durante il salto.
   */
  lifecycle: string;
  /** Job accettato dal server: se noto si interroga lui, senza nuova POST. */
  jobId?: string;
  /**
   * `pending` = esito ignoto, la chiave è vincolata al tentativo;
   * `released` = il server ha dichiarato `failed`, una nuova chiave è ammessa
   * (ma solo dentro la stessa vita della partita).
   */
  status: 'pending' | 'released';
}

type AnchorGame = Pick<Game, 'id' | 'headBranchId' | 'currentTurn' | 'worldRevision' | 'currentDate'>;
type LifecycleGame = Pick<Game, 'id' | 'headBranchId'>;

/** Firma diagnostica dell'ancora a cui il tentativo è partito. */
export function advanceAnchorFor(game: AnchorGame | null | undefined): string {
  if (!game) return '';
  return [
    game.id || '',
    game.headBranchId || 'unknown',
    Number(game.currentTurn) || 0,
    Number(game.worldRevision) || 0,
    game.currentDate || '',
  ].join('|');
}

/**
 * Fence stabile del tentativo. `snapshotGeneration` incrementa solo su un
 * evento esplicito di sostituzione della partita (load, restore, rewind,
 * cambio gioco/ramo): un comando qualunque non la cambia.
 */
export function advanceLifecycleFor(
  game: LifecycleGame | null | undefined,
  snapshotGeneration: number,
): string {
  if (!game) return '';
  return [
    game.id || '',
    game.headBranchId || 'unknown',
    Number(snapshotGeneration) || 0,
  ].join('|');
}

/**
 * Decide quale tentativo eseguire. Su un esito ignoto la chiave e i giorni
 * restano quelli del tentativo precedente finché la partita non viene
 * sostituita esplicitamente, anche se data/turno/revisione sono avanzati.
 * Su un fallimento confermato la chiave può cambiare.
 */
export function resolveAdvanceAttempt(args: {
  pending: PendingAdvance | null;
  lifecycle: string;
  anchor: string;
  requestedDays: number;
  freshKey: string;
}): { attempt: PendingAdvance; reused: boolean } {
  const { pending, lifecycle, anchor, requestedDays, freshKey } = args;
  if (pending && pending.lifecycle === lifecycle && pending.status === 'pending') {
    return { attempt: pending, reused: true };
  }
  return {
    attempt: { key: freshKey, days: requestedDays, anchor, lifecycle, status: 'pending' },
    reused: false,
  };
}

/** Registra il fallimento: libera la chiave solo se il server ha detto `failed`. */
export function markAdvanceFailure(pending: PendingAdvance | null, error: unknown): PendingAdvance | null {
  if (!pending) return null;
  // Un fallimento confermato chiude quel job: la nuova chiave farà una nuova
  // POST, quindi il vecchio `jobId` non va più interrogato.
  if (isConfirmedJobFailure(error)) return { ...pending, status: 'released', jobId: undefined };
  return pending;
}

/** Solo `SimulationJobFailedError` è un fallimento confermato dal job. */
export function isConfirmedJobFailure(error: unknown): boolean {
  return error instanceof SimulationJobFailedError;
}

/**
 * La chiave è già legata a un payload diverso. Non è un invito a riprovare:
 * il job esistente non descrive questo comando e non va caricato.
 */
export function isIdempotencyConflict(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'idempotency_conflict';
}

export interface AdvanceResultProbe {
  type?: string;
  newTurn?: number;
  newDate?: string;
  result?: { turn?: number; periodEnd?: string } | null;
  actions?: Array<{ result?: { turn?: number; periodEnd?: string } | null }>;
}

/**
 * Turno/data che il risultato del job porterebbe. `actions_processed` chiude
 * l'ultima azione, quindi il turno è quello successivo (come nell'applicazione).
 */
export function advanceResultTarget(result: AdvanceResultProbe | null | undefined): { turn: number; date: string } | null {
  if (!result || typeof result.type !== 'string') return null;
  if (result.type === 'actions_processed') {
    const last = result.actions?.[result.actions.length - 1]?.result;
    const turn = Number(last?.turn);
    if (!last || !Number.isFinite(turn)) return null;
    return { turn: turn + 1, date: last.periodEnd || '' };
  }
  const turn = Number(result.newTurn ?? result.result?.turn);
  if (!Number.isFinite(turn)) return null;
  return { turn, date: result.newDate || result.result?.periodEnd || '' };
}

/**
 * True quando il risultato descrive un turno già presente nel client (SSE
 * arrivata prima del polling, job completato in ritardo, replay esatto). In
 * quel caso si rilegge la partita canonica: niente cronaca duplicata e
 * nessuna regressione di data/turno.
 */
export function isAdvanceResultAlreadyApplied(
  result: AdvanceResultProbe | null | undefined,
  current: { currentTurn?: number; currentDate?: string } | null | undefined,
): boolean {
  const target = advanceResultTarget(result);
  if (!target || !current) return false;
  const liveTurn = Number(current.currentTurn) || 0;
  if (target.turn < liveTurn) return true;
  if (target.turn > liveTurn) return false;
  const liveDate = current.currentDate || '';
  if (!target.date || !liveDate) return target.turn === liveTurn;
  return target.date <= liveDate;
}

/**
 * Errore italiano per il giocatore. Il testo è **sempre** costruito da codici
 * noti (HTTP/status, pattern di autenticazione): mai il corpo libero del
 * provider, che può contenere chiavi, JSON, percorsi o stack trace.
 */
export function describeAdvanceFailure(error: unknown, options: { sync?: boolean } = {}): AdvanceFailure {
  if (options.sync) {
    return {
      kind: 'sync',
      message: 'Il salto è stato registrato sul server, ma la partita non si è riallineata. Sincronizza per vedere lo stato aggiornato.',
      retryLabel: 'Sincronizza',
    };
  }

  const status = error instanceof ApiError ? error.status : 0;
  const code = error instanceof ApiError ? (error.code || '') : '';
  const raw = error instanceof Error ? error.message : '';

  if (isIdempotencyConflict(error)) {
    return {
      kind: 'sync',
      message: 'Il server ha già legato questo tentativo a un altro salto. Sincronizza per riallineare la partita, senza ripetere il comando.',
      retryLabel: 'Sincronizza',
    };
  }

  if (isConfirmedJobFailure(error)) {
    return {
      kind: 'confirmed_failed',
      message: isAuthFailure(status, code, raw)
        ? 'La simulazione non è riuscita: la chiave del modello IA non è valida o manca. Apri “Modello”, inserisci la chiave e riprova.'
        : 'La simulazione non è riuscita. Controlla il modello IA in “Modello” e riprova lo stesso salto dallo stesso punto.',
      retryLabel: 'Riprova',
    };
  }

  if (isAuthFailure(status, code, raw)) {
    return {
      kind: 'uncertain',
      message: 'La chiave del modello IA non è valida o manca. Apri “Modello”, inserisci la chiave e riprova.',
      retryLabel: 'Riprova',
    };
  }

  if (status === 404) {
    // Il job accettato non è (più) leggibile: l'esito resta ignoto. Se il
    // `jobId` è noto, «Riprova» interroga ancora quel job, mai una nuova POST.
    return {
      kind: 'uncertain',
      message: 'Il server non ha ancora confermato questo tentativo di salto. Riprova: ripartirà dallo stesso job, senza creare un secondo salto.',
      retryLabel: 'Riprova',
    };
  }

  return {
    kind: 'uncertain',
    message: 'Il salto non ha ricevuto conferma dal server. Riprova: ripartirà dallo stesso tentativo, senza creare un secondo salto.',
    retryLabel: 'Riprova',
  };
}

/** Autenticazione riconosciuta solo da status/codice/pattern noti, mai mostrata. */
function isAuthFailure(status: number, code: string, raw: string): boolean {
  if (status === 401 || status === 403) return true;
  if (/auth|unauthori[sz]ed|invalid[_-]?api[_-]?key|api[_-]?key[_-]?invalid/i.test(code)) return true;
  return /\bunauthori[sz]ed\b|\bauthentication\b|invalid[^.\n]{0,40}api[ _-]?key|api[ _-]?key[^.\n]{0,40}invalid/i.test(raw);
}
