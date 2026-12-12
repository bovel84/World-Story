/**
 * P3 — Task C: controller della «Consultazione sui transiti» nel thread
 * ====================================================================
 *
 * Vive accanto al pannello chat e possiede SOLO il confine della consultazione:
 * lettura calda all'apertura del thread, tre comandi (proposta, conferma,
 * rifiuto) e il retry esatto di un esito ignoto. Non scrive messaggi, non chiama
 * il provider e non decide la controparte.
 *
 * Regole di scope:
 *  - la chiave è partita + chat + ramo + turno + revisione; una lettura o una
 *    risposta che arriva quando lo scope è cambiato viene scartata (la scheda
 *    non mostra mai termini di un altro tavolo o di un turno superato);
 *  - il tentativo in attesa è per CHAT: uscire e rientrare non lo perde e non
 *    lo mostra su un'altra conversazione;
 *  - il retry rimanda lo stesso token, la stessa versione e la stessa ancora
 *    (il repository è idempotente): nessuna seconda offerta, nessun doppio POST;
 *  - dopo un conflitto si rilegge lo stato autorevole invece di ripetere il
 *    comando; un esito ignoto resta in attesa finché il giocatore non riprova;
 *  - un avviso appartiene al tavolo che l'ha prodotto: la rilettura forzata
 *    dello stesso scope non lo cancella e resta visibile anche con un errore;
 *    un comando esplicito o un lifecycle nuovo lo azzerano.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  chatsApi,
  type ConsultationCommandAnchor,
  type ConsultationDuration,
  type ConsultationOffer,
  type ConsultationRead,
} from '../services/api';
import { useGameStore } from '../stores';
import { useSimulationStore } from '../stores/simulationRuntime';
import {
  applyConsultationOffer,
  carryConsultationNotice,
  classifyConsultationFailure,
  consultationCanDecide,
  consultationCanReject,
  consultationCommandAnchor,
  consultationDecisionToken,
  consultationOfferMatchesPending,
  CONSULTATION_PENDING_NOTICES,
  isConsultationDuration,
  isConsultationReadFor,
  newConsultationToken,
  resolveConsultationPending,
  sameConsultationScope,
  type ConsultationPending,
  type SentConsultationToken,
} from '../components/Game/transitConsultation';

export type ConsultationPhase = 'idle' | 'loading' | 'ready' | 'unavailable' | 'error';
export type ConsultationBusy = 'get' | 'propose' | 'confirm' | 'reject';

interface ConsultationRecord {
  /** Ancora della proiezione corrente: partita+chat+ramo+turno+revisione. */
  scopeKey: string;
  phase: ConsultationPhase;
  read: ConsultationRead | null;
  notice: string | null;
  /** Scope del tavolo a cui appartiene l'avviso corrente. */
  noticeScopeKey: string | null;
  error: string | null;
  pending: ConsultationPending | null;
  retryable: boolean;
  busy: ConsultationBusy | null;
  /** Token spediti e verificati, per il ripiego quando il server non li dichiara. */
  sentTokens: Record<string, SentConsultationToken>;
}

const emptyRecord = (): ConsultationRecord => ({
  scopeKey: '',
  phase: 'idle',
  read: null,
  notice: null,
  noticeScopeKey: null,
  error: null,
  pending: null,
  retryable: false,
  busy: null,
  sentTokens: {},
});

export interface UseTransitConsultationParams {
  gameId: string;
  chatId: string | null;
  /** Il thread è aperto in una partita server (mai per le partite locali). */
  enabled: boolean;
  /** Solo le trattative tra due nazioni hanno il tavolo della consultazione. */
  bilateral: boolean;
}

export interface TransitConsultationController {
  phase: ConsultationPhase;
  read: ConsultationRead | null;
  notice: string | null;
  error: string | null;
  pending: ConsultationPending | null;
  retryable: boolean;
  busy: ConsultationBusy | null;
  /** Token verificato per questa offerta (server, o token spedito con id+ancora). */
  decisionTokenFor: (offer: ConsultationOffer) => string | null;
  reload: () => void;
  propose: (days: ConsultationDuration) => void;
  confirm: (offer: ConsultationOffer) => void;
  reject: (offer: ConsultationOffer) => void;
  retry: () => void;
}

const scopeFor = (
  gameId: string,
  chatId: string,
  branchId: string | null,
  turn: number | null,
  worldRevision: number | null,
): string | null => (
  chatId && branchId && turn != null && worldRevision != null
    ? `${gameId}:${chatId}:${branchId}:${turn}:${worldRevision}`
    : null
);

export function useTransitConsultation({
  gameId, chatId, enabled, bilateral,
}: UseTransitConsultationParams): TransitConsultationController {
  // Sono primitive: il pannello non si ridisegna a ogni envelope della coda.
  const branchId = useSimulationStore(state => (
    state.state?.gameId === gameId ? state.state.branchId : null
  ));
  const worldRevision = useSimulationStore(state => (
    state.state?.gameId === gameId ? state.state.worldRevision : null
  ));
  const currentTurn = useGameStore(state => (
    state.currentGame?.id === gameId ? state.currentGame.currentTurn : null
  ));

  const scopeKey = chatId ? scopeFor(gameId, chatId, branchId, currentTurn, worldRevision) : null;
  const recordKey = chatId ? `${gameId}:${chatId}` : null;

  const [records, setRecords] = useState<Record<string, ConsultationRecord>>({});
  const recordsRef = useRef(records);
  recordsRef.current = records;
  /** Reset esplicito dopo un conflitto: forza una nuova lettura. */
  const [reloadNonce, setReloadNonce] = useState(0);
  /** Ultimo scope richiesto per chiave: evita richieste in loop. */
  const attempted = useRef<Record<string, string>>({});
  /**
   * Guardia sincrona per chat: due click nello stesso tick non devono creare
   * due intenti (e quindi due token/offerte). Lo stato React arriva dopo.
   */
  const inFlight = useRef<Record<string, boolean>>({});

  /**
   * Scope reale di una chat ADESSO, letto dagli store: serve a scartare una
   * risposta che appartiene a un altro turno/snapshot anche quando il giocatore
   * ha già cambiato conversazione.
   */
  const currentAnchorFor = useCallback((targetChatId: string): ConsultationCommandAnchor | null => {
    const simulation = useSimulationStore.getState().state;
    const game = useGameStore.getState().currentGame;
    const branch = simulation?.gameId === gameId ? simulation.branchId : null;
    const revision = simulation?.gameId === gameId ? simulation.worldRevision : null;
    const turn = game?.id === gameId ? game.currentTurn : null;
    return branch && turn != null && revision != null
      ? { branchId: branch, turn, worldRevision: revision }
      : null;
  }, [gameId]);

  const currentScopeFor = useCallback((targetChatId: string): string | null => {
    const anchor = currentAnchorFor(targetChatId);
    return anchor
      ? scopeFor(gameId, targetChatId, anchor.branchId, anchor.turn, anchor.worldRevision)
      : null;
  }, [currentAnchorFor, gameId]);

  const patch = useCallback((key: string, update: (record: ConsultationRecord) => ConsultationRecord) => {
    setRecords(previous => {
      const record = previous[key] ?? emptyRecord();
      const next = update(record);
      if (next === record) return previous;
      return { ...previous, [key]: next };
    });
  }, []);

  const triggerReload = useCallback((key: string) => {
    attempted.current[key] = '';
    setReloadNonce(value => value + 1);
  }, []);

  const load = useCallback(async (
    targetChatId: string,
    key: string,
    targetScope: string,
    targetAnchor: ConsultationCommandAnchor,
  ) => {
    attempted.current[key] = targetScope;
    patch(key, record => {
      // L'avviso di un altro tavolo non sopravvive nemmeno alla fase di
      // caricamento: durante la rilettura si mostra solo quello dello scope
      // corrente (o nessuno).
      const carried = carryConsultationNotice({ previous: record, scopeKey: targetScope });
      return {
        ...record, scopeKey: targetScope, phase: 'loading', error: null, retryable: false,
        notice: carried.notice, noticeScopeKey: carried.noticeScopeKey,
      };
    });
    try {
      const read = await chatsApi.consultation.get(gameId, targetChatId);
      // Una lettura di un altro turno/snapshot non viene applicata. Se il
      // thread non è più aperto ma l'ancora è la stessa, la sua scheda si
      // aggiorna comunque (la chiave è per chat).
      if (currentScopeFor(targetChatId) !== targetScope) return;
      if (!isConsultationReadFor(read, targetChatId)) {
        // Una risposta che non è una lettura di QUESTA chat non diventa una
        // scheda: niente termini inventati da un payload inatteso. Il tentativo
        // resta solo se l'ancora non è cambiata.
        patch(key, record => {
          const resolution = record.pending
            ? resolveConsultationPending({ pending: record.pending, read: null, anchor: targetAnchor })
            : null;
          const keep = !!resolution?.keep;
          const carried = carryConsultationNotice({
            previous: record,
            scopeKey: targetScope,
            next: resolution?.notice ?? null,
          });
          return {
            ...record, scopeKey: targetScope, phase: 'unavailable',
            read: null, notice: carried.notice, noticeScopeKey: carried.noticeScopeKey,
            error: null, busy: null,
            retryable: keep ? record.retryable : false,
            pending: keep ? record.pending : null,
          };
        });
        return;
      }
      patch(key, record => {
        // La lettura canonica è l'unica prova ammessa: se l'offerta del
        // tentativo è già confermata dal server si adotta la sua prova; se
        // l'ancora è cambiata e l'esito non è attribuibile il tentativo si
        // ritira con un avviso onesto, senza bloccare il nuovo tavolo.
        const resolution = record.pending
          ? resolveConsultationPending({ pending: record.pending, read })
          : null;
        const keep = !!resolution?.keep;
        // La rilettura dello stesso tavolo non cancella un avviso già dato:
        // il tentativo ritirato resta spiegato anche quando la GET successiva
        // rinnova la proiezione. Un'altra ancora azzera l'avviso vecchio.
        const carried = carryConsultationNotice({
          previous: record,
          scopeKey: targetScope,
          next: resolution?.notice ?? null,
        });
        return {
          ...record,
          scopeKey: targetScope,
          phase: 'ready',
          read: resolution?.adopt ? applyConsultationOffer(read, resolution.adopt) : read,
          notice: carried.notice,
          noticeScopeKey: carried.noticeScopeKey,
          error: keep ? record.error : null,
          busy: null,
          retryable: keep ? record.retryable : false,
          pending: keep ? record.pending : null,
        };
      });
    } catch (error) {
      if (currentScopeFor(targetChatId) !== targetScope) return;
      const failure = classifyConsultationFailure(error, 'read');
      patch(key, record => {
        const resolution = record.pending
          ? resolveConsultationPending({ pending: record.pending, read: null, anchor: targetAnchor })
          : null;
        const keep = !!resolution?.keep;
        // Termini di un altro tavolo non restano sotto l'ancora nuova: se la
        // lettura fallisce non si mostrano i numeri del turno precedente.
        const sameTable = !!record.read && sameConsultationScope(record.read.anchor, targetAnchor);
        // Un avviso già ancorato a questo tavolo (il tentativo ritirato)
        // sopravvive alla rilettura fallita e convive con l'errore: non si
        // sostituisce con un avviso generico né si cancella.
        const carried = carryConsultationNotice({
          previous: record,
          scopeKey: targetScope,
          next: resolution?.notice ?? null,
        });
        const notice = carried.notice ?? failure.notice;
        return {
          ...record,
          scopeKey: targetScope,
          busy: null,
          phase: failure.unavailable ? 'unavailable' : (sameTable ? 'ready' : 'error'),
          read: failure.unavailable ? null : (sameTable ? record.read : null),
          notice,
          noticeScopeKey: notice ? targetScope : null,
          error: failure.error,
          retryable: failure.retryable,
          pending: keep ? record.pending : null,
        };
      });
    }
  }, [currentScopeFor, gameId, patch]);

  const reload = useCallback(() => {
    if (!chatId) return;
    triggerReload(`${gameId}:${chatId}`);
  }, [chatId, gameId, triggerReload]);

  // Lettura calda all'apertura del thread, al cambio di chat e al cambio di
  // snapshot/turno. Le chat archiviate e i gruppi non interrogano il server.
  // Una consultazione archiviata resta leggibile: la GET non scrive e il server
  // risponde con `canWrite: false`. È il client a non offrire alcun comando.
  useEffect(() => {
    if (!enabled || !bilateral || !chatId || !scopeKey) return;
    if (branchId === null || currentTurn === null || worldRevision === null) return;
    const key = `${gameId}:${chatId}`;
    if (attempted.current[key] === scopeKey) return;
    // L'ancora accompagna la richiesta: una lettura fallita non conserva un
    // tentativo che appartiene a un altro tavolo.
    void load(chatId, key, scopeKey, { branchId, turn: currentTurn, worldRevision });
  }, [enabled, bilateral, chatId, scopeKey, branchId, currentTurn, worldRevision, gameId, load, reloadNonce]);

  const startCommand = useCallback((pending: ConsultationPending) => {
    const targetChatId = chatId;
    if (!targetChatId) return;
    const key = `${gameId}:${targetChatId}`;
    const targetScope = currentScopeFor(targetChatId);
    if (!targetScope) return;
    if (inFlight.current[key]) return;
    // Una schermata arretrata (turno o snapshot cambiati) non crea bozze.
    if (recordsRef.current[key]?.scopeKey !== targetScope) {
      triggerReload(key);
      return;
    }
    inFlight.current[key] = true;
    // Un comando non è una nuova lettura: la guardia dello scope resta quella.
    attempted.current[key] = targetScope;
    patch(key, record => ({
      ...record, busy: pending.kind, error: null, notice: null, noticeScopeKey: null,
      retryable: false, pending,
    }));

    const run = async () => {
      try {
        const response = pending.kind === 'propose'
          ? await chatsApi.consultation.propose(gameId, targetChatId, {
            token: pending.token,
            requestedDays: pending.requestedDays!,
            anchor: pending.anchor,
          })
          : pending.kind === 'confirm'
            ? await chatsApi.consultation.confirm(gameId, targetChatId, pending.offerId!, {
              token: pending.token,
              version: pending.version!,
              selectedDays: pending.selectedDays!,
              anchor: pending.anchor,
            })
            : await chatsApi.consultation.reject(gameId, targetChatId, pending.offerId!, {
              token: pending.token,
              version: pending.version!,
              anchor: pending.anchor,
            });

        // Il comando è ancora l'intento corrente di questa chat?
        const record = recordsRef.current[key];
        if (!record || record.pending?.token !== pending.token) return;
        // Il tavolo è cambiato mentre il comando era in volo: non si applica
        // una proiezione di un altro scope. Il tentativo resta finché la
        // lettura canonica non dice se l'esito è noto o non verificabile.
        if (currentScopeFor(targetChatId) !== targetScope) {
          const tableScope = currentScopeFor(targetChatId) ?? targetScope;
          patch(key, current => ({
            ...current, busy: null, error: null, retryable: false,
            notice: 'Il tavolo è cambiato: rileggo lo stato della consultazione.',
            noticeScopeKey: tableScope,
          }));
          triggerReload(key);
          return;
        }
        const offer = response?.offer;
        if (!consultationOfferMatchesPending(offer, pending)) {
          // Scope o id non verificati: il tentativo resta in attesa, non si
          // applica una proiezione che non sappiamo attribuire.
          patch(key, current => ({
            ...current, busy: null, retryable: true,
            error: 'La risposta del server non corrisponde alla richiesta: l’esito resta da verificare.',
          }));
          return;
        }
        patch(key, current => ({
          ...current,
          busy: null,
          error: null,
          notice: null,
          noticeScopeKey: null,
          retryable: false,
          pending: null,
          read: current.read ? applyConsultationOffer(current.read, offer) : current.read,
          sentTokens: {
            ...current.sentTokens,
            [offer.id]: { token: pending.token, offerId: offer.id, anchor: offer.anchor },
          },
        }));
      } catch (error) {
        const record = recordsRef.current[key];
        if (!record || record.pending?.token !== pending.token) return;
        if (currentScopeFor(targetChatId) !== targetScope) {
          const tableScope = currentScopeFor(targetChatId) ?? targetScope;
          patch(key, current => ({
            ...current, busy: null, error: null, retryable: false,
            notice: 'Il tavolo è cambiato: rileggo lo stato della consultazione.',
            noticeScopeKey: tableScope,
          }));
          triggerReload(key);
          return;
        }
        const failure = classifyConsultationFailure(error, 'command');
        patch(key, current => ({
          ...current,
          busy: null,
          error: failure.error,
          notice: failure.notice,
          noticeScopeKey: failure.notice ? targetScope : null,
          retryable: failure.retryable,
          pending: failure.keepPending ? current.pending : null,
        }));
        if (failure.reload) triggerReload(key);
      } finally {
        inFlight.current[key] = false;
      }
    };

    void run();
  }, [chatId, currentScopeFor, gameId, patch, triggerReload]);

  const propose = useCallback((requestedDays: ConsultationDuration) => {
    if (!recordKey) return;
    const record = recordsRef.current[recordKey];
    if (!record?.read || record.busy || record.pending) return;
    if (!isConsultationDuration(requestedDays)) return;
    startCommand({
      kind: 'propose',
      token: newConsultationToken(),
      requestedDays,
      anchor: consultationCommandAnchor(record.read.anchor),
    });
  }, [recordKey, startCommand]);

  const confirm = useCallback((offer: ConsultationOffer) => {
    if (!recordKey) return;
    const record = recordsRef.current[recordKey];
    if (!record?.read || record.busy || record.pending) return;
    const token = consultationDecisionToken(offer, record.sentTokens[offer.id]);
    if (!token || !consultationCanDecide(offer, true, token)) return;
    if (!isConsultationDuration(offer.supportedDays)) return;
    startCommand({
      kind: 'confirm',
      token,
      offerId: offer.id,
      version: offer.version,
      selectedDays: offer.supportedDays,
      anchor: consultationCommandAnchor(record.read.anchor),
    });
  }, [recordKey, startCommand]);

  const reject = useCallback((offer: ConsultationOffer) => {
    if (!recordKey) return;
    const record = recordsRef.current[recordKey];
    if (!record?.read || record.busy || record.pending) return;
    const token = consultationDecisionToken(offer, record.sentTokens[offer.id]);
    if (!token || !consultationCanReject(offer, true, token)) return;
    startCommand({
      kind: 'reject',
      token,
      offerId: offer.id,
      version: offer.version,
      anchor: consultationCommandAnchor(record.read.anchor),
    });
  }, [recordKey, startCommand]);

  const retry = useCallback(() => {
    if (!recordKey || !chatId) return;
    const record = recordsRef.current[recordKey];
    if (!record || record.busy) return;
    if (record.pending) {
      const pending = record.pending;
      // Un tentativo appartiene all'ancora che l'ha creato: su un altro tavolo
      // non si rimanda mai il vecchio payload. Si ritira con un avviso e si
      // rilegge lo stato reale (la scheda non resta bloccata).
      const anchor = currentAnchorFor(chatId);
      if (!anchor || !sameConsultationScope(pending.anchor, anchor)) {
        // L'avviso si ancora al tavolo corrente: la rilettura forzata che
        // segue non lo cancella, un tavolo successivo non lo eredita.
        const retireScope = anchor
          ? scopeFor(gameId, chatId, anchor.branchId, anchor.turn, anchor.worldRevision)
          : null;
        patch(recordKey, current => ({
          ...current,
          busy: null,
          pending: null,
          error: null,
          retryable: false,
          ...carryConsultationNotice({
            previous: current,
            scopeKey: retireScope ?? record.scopeKey,
            next: CONSULTATION_PENDING_NOTICES.unverified[pending.kind],
          }),
        }));
        triggerReload(recordKey);
        return;
      }
      // Retry esatto: stesso token, stessa versione, stessa ancora.
      startCommand(pending);
      return;
    }
    reload();
  }, [chatId, currentAnchorFor, gameId, patch, recordKey, reload, startCommand, triggerReload]);

  const stored = recordKey ? records[recordKey] : undefined;
  const current = stored && stored.scopeKey === scopeKey ? stored : null;

  const decisionTokenFor = useCallback((offer: ConsultationOffer): string | null => {
    if (!recordKey) return null;
    const record = records[recordKey];
    if (!record || record.scopeKey !== scopeKey) return null;
    return consultationDecisionToken(offer, record.sentTokens[offer.id]);
  }, [records, recordKey, scopeKey]);

  return {
    phase: current?.phase ?? (scopeKey ? 'loading' : 'idle'),
    read: current?.read ?? null,
    notice: current?.notice ?? null,
    error: current?.error ?? null,
    pending: current?.pending ?? null,
    retryable: current?.retryable ?? false,
    busy: current?.busy ?? null,
    decisionTokenFor,
    reload,
    propose,
    confirm,
    reject,
    retry,
  };
}
