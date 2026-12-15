/**
 * World Story — Chats Panel Component
 * =================================
 * Pannello delle chat diplomatiche (stile Pax Historia).
 * Elenco chat (cerchio colorato, ultimo messaggio, badge unread), thread dei
 * messaggi con nome del mittente e turno, «Nuova chat» = scelta di UNA o PIÙ
 * nazioni (chat di gruppo), «Lascia che parlino» = le nazioni proseguono
 * tra loro.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { chatsApi } from '../../services/api';
import { useChatStore } from '../../stores';
import type { ChatSummary } from '../../stores/chatStore';
import { useSimulationStore } from '../../stores/simulationRuntime';
import type { Region } from '../../types';
import { publicNarrativeText } from '../../services/publicNarrative';
import { formatGameDate, formatChatStamp, orderChatsByLatest, groupChatsByGameDate } from './chatTimeline';
import {
  isNewDiplomaticMessagePersisted, isPendingUnknownSameThread, pendingUnknownFor, pickDiplomaticTargetIds,
  reconcileUnknownSend, reconciledDraft, diplomaticSendFailure,
  type DiplomaticSendFailureKind, type PendingUnknownSend,
} from './diplomaticChatNavigation';
import { isNearBottom } from './chatScroll';
import { diplomaticMessageForDisplay } from './diplomaticOpeningView';
import { TransitConsultationCard } from './TransitConsultationCard';
import { isBilateralConsultationChat } from './transitConsultation';
import { useTransitConsultation } from '../../hooks/useTransitConsultation';
import { WaitElapsed } from './WaitElapsed';
import { displayPolityName } from '../../utils/displayNames';
import { diplomaticChatTitle } from './diplomaticChatTitle';

interface ChatsPanelProps {
  gameId: string;
  regions: Region[];
  /** polityId del giocatore — lo escludiamo dall'elenco degli interlocutori */
  playerPolityId: string;
  /** Modalità riunione: una sola chat di gruppo con tutte le nazioni, niente elenco */
  uniqueMeeting?: boolean;
}

/** Operazione di rete in corso per una chat: invio di una nota o dialogo auto. */
type ChatActivity = 'send' | 'auto';

/** Operazione attiva con il suo inizio reale, conservato per chat. */
interface ChatOperation {
  kind: ChatActivity;
  startedAt: number;
}

/** Politia interlocutrice, dedotta dalle regioni (owner = polityId) */
interface PolityOption {
  id: string;
  /** Etichetta di presentazione (italiana quando il nome è un esatto inglese). */
  name: string;
  /** Testo per la ricerca: conserva anche il nome grezzo del dataset. */
  search: string;
  color: string;
}

const participantName = (participant: { id?: string; name?: string; polityId?: string }): string =>
  displayPolityName(participant.name || participant.polityId || participant.id || '', participant.id || participant.polityId);

const ISO3_TO_ISO2: Record<string, string> = {
  USA: 'us', RUS: 'ru', CHN: 'cn', GBR: 'gb', FRA: 'fr', DEU: 'de', ITA: 'it',
  ESP: 'es', PRT: 'pt', JPN: 'jp', IND: 'in', BRA: 'br', CAN: 'ca', MEX: 'mx',
  ARG: 'ar', AUS: 'au', KOR: 'kr', PRK: 'kp', TUR: 'tr', IRN: 'ir', IRQ: 'iq',
  SAU: 'sa', ISR: 'il', PSE: 'ps', JOR: 'jo', LBN: 'lb', EGY: 'eg', UKR: 'ua',
  POL: 'pl', SWE: 'se', NOR: 'no', FIN: 'fi', DNK: 'dk', NLD: 'nl', BEL: 'be',
  CHE: 'ch', AUT: 'at', GRC: 'gr', PAK: 'pk', IDN: 'id', VNM: 'vn', THA: 'th',
  UGA: 'ug', RWA: 'rw', BDI: 'bi', TZA: 'tz', COD: 'cd', COG: 'cg', SSD: 'ss', SDN: 'sd',
  KHM: 'kh', LAO: 'la', MMR: 'mm', ERI: 'er', CZE: 'cz', SVK: 'sk', HUN: 'hu', ROU: 'ro',
  ZAF: 'za', NGA: 'ng', ETH: 'et', KEN: 'ke', MAR: 'ma', DZA: 'dz', TUN: 'tn',
};

const NAME_TO_ISO3: Record<string, string> = {
  francia: 'FRA', france: 'FRA', germania: 'DEU', germany: 'DEU',
  italia: 'ITA', italy: 'ITA', spagna: 'ESP', spain: 'ESP',
  'regno unito': 'GBR', 'united kingdom': 'GBR', russia: 'RUS',
  'stati uniti': 'USA', 'united states': 'USA', cina: 'CHN', china: 'CHN',
  giappone: 'JPN', japan: 'JPN', turchia: 'TUR', turkey: 'TUR',
};

/** Bandiera vera per i codici noti; stringa vuota per gli sconosciuti (mai un segnaposto bianco). */
function flagEmoji(code?: string): string {
  const raw = String(code || '').trim();
  const named = NAME_TO_ISO3[raw.toLocaleLowerCase('it')] || '';
  const iso3 = (raw.length === 3 ? raw : named).toUpperCase();
  const alpha2 = ISO3_TO_ISO2[iso3] || raw.toLowerCase();
  if (!/^[a-z]{2}$/.test(alpha2)) return '';
  return alpha2.toUpperCase().split('').map(char => String.fromCodePoint(127397 + char.charCodeAt(0))).join('');
}

export const ChatsPanel: React.FC<ChatsPanelProps> = ({ gameId, regions, playerPolityId, uniqueMeeting }) => {
  const {
    chats, activeChatId, messagesByChat, chatLoadError,
    refreshChats, upsertChat, setActiveChat, setMessages, appendMessage, markRead,
    archiveChat, unarchiveChat,
  } = useChatStore();

  const [showNewChat, setShowNewChat] = useState(false);
  const [showArchive, setShowArchive] = useState(false);
  const [inputText, setInputText] = useState('');
  /** Operazione in corso PER CHAT: un invio su A non blocca il composer di B
   *  e non mostra il suo indicatore di scrittura nel thread aperto. Per ogni
   *  operazione si conserva l'istante reale di inizio: uscire e rientrare
   *  nella stessa chat non azzera il tempo trascorso. */
  const [activityByChat, setActivityByChat] = useState<Record<string, ChatOperation>>({});
  const activityRef = useRef<Record<string, ChatOperation>>({});
  const [loadingChatId, setLoadingChatId] = useState<string | null>(null);
  /** Selezione multipla per le chat di gruppo (stile Pax Historia) */
  const [selectedPolityIds, setSelectedPolityIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  /** P0.1a — tipo di esito fallito: decide testo e azione di «Riprova». */
  const [failureKind, setFailureKind] = useState<DiplomaticSendFailureKind | null>(null);
  /** P0.1a — invii con esito ignoto, per chat: finché non sono riconciliati
   *  il composer non può inviare di nuovo la stessa nota. */
  const [pendingUnknown, setPendingUnknown] = useState<Record<string, PendingUnknownSend>>({});
  /** L'esito ignoto corrente, leggibile anche dall'effetto di cambio chat senza
   *  ri-eseguirlo quando il record viene riconciliato. */
  const pendingUnknownRef = useRef(pendingUnknown);
  pendingUnknownRef.current = pendingUnknown;
  const [subject, setSubject] = useState('');
  const [countrySearch, setCountrySearch] = useState('');
  const [creating, setCreating] = useState(false);
  const messagesRef = useRef<HTMLDivElement>(null);
  const followMessages = useRef(true);
  const openingRequest = useRef(0);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const isBusy = (chatId: string) => Boolean(activityRef.current[chatId]);
  const setActivity = (chatId: string, activity: ChatActivity | null) => {
    const next = { ...activityRef.current };
    if (activity) {
      // Stessa operazione già in corso: conserva il suo inizio. Una nuova
      // operazione (o un tipo diverso) parte dall'istante reale attuale.
      const previous = activityRef.current[chatId];
      next[chatId] = {
        kind: activity,
        startedAt: previous?.kind === activity ? previous.startedAt : Date.now(),
      };
    } else {
      delete next[chatId];
    }
    activityRef.current = next;
    setActivityByChat(next);
  };
  /** Una risposta appartiene alla partita e al turno correnti: il thread
   *  autorevole si aggiorna anche se il giocatore ha aperto un'altra chat. */
  const currentContext = () => {
    const generation = useSimulationStore.getState().commandGeneration;
    return () => useSimulationStore.getState().commandGeneration === generation
      && useChatStore.getState().gameId === gameId;
  };
  /** Composer, avviso e «Riprova» appartengono alla chat che li ha originati:
   *  l'esito di A non deve mai comparire nel composer di B. */
  const visibleContext = (chatId: string) => {
    const isCurrent = currentContext();
    return () => isCurrent() && useChatStore.getState().activeChatId === chatId;
  };

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const playerRegion = regions.find(region => region.owner === playerPolityId);
  const playerPolityName = displayPolityName(playerRegion?.polityName || playerRegion?.name || playerPolityId, playerPolityId);

  // Partita locale senza backend — chat non disponibili
  const isLocal = gameId.startsWith('local_');

  // P3 — Task C: la scheda della consultazione sui transiti vive nel thread e
  // possiede solo il proprio confine (lettura calda + tre comandi). Il thread
  // attivo decide scope e bilateralità: un gruppo non interroga il server.
  const consultationChat = useMemo(
    () => chats.find(candidate => candidate.id === activeChatId) ?? null,
    [chats, activeChatId],
  );
  const consultation = useTransitConsultation({
    gameId,
    chatId: activeChatId,
    enabled: !isLocal,
    bilateral: isBilateralConsultationChat(consultationChat),
  });

  const activeActivity = activeChatId ? activityByChat[activeChatId] : undefined;
  const activeActivityKind = activeActivity?.kind;
  const sending = activeActivityKind === 'send';
  const autoRunning = activeActivityKind === 'auto';
  const loadingMessages = loadingChatId === activeChatId;

  // Un cambio partita azzera le operazioni in corso del pannello.
  useEffect(() => {
    activityRef.current = {};
    setActivityByChat({});
    setLoadingChatId(null);
  }, [gameId]);

  // Caricamento dell'elenco chat al mount
  useEffect(() => {
    if (!isLocal) {
      refreshChats();
    }
  }, [gameId, isLocal, refreshChats]);

  // Scroll del thread in basso con nuovi messaggi e quando la scheda della
  // consultazione cambia stato (comparsa, offerta, ricevuta): chi stava
  // leggendo più sopra non viene trascinato giù.
  const activeMessages = activeChatId ? (messagesByChat[activeChatId] || []) : [];
  useEffect(() => {
    if (followMessages.current) messagesEndRef.current?.scrollIntoView({ block: 'end' });
  }, [activeMessages.length, activeChatId, loadingMessages, consultation.phase, consultation.read?.latest?.id]);

  useEffect(() => {
    followMessages.current = true;
    // Un invio irrisolto resta nel suo thread: tornando su quella chat la sua
    // bozza è di nuovo visibile (e bloccata dal guard), mai su un'altra.
    setInputText(pendingUnknownFor(pendingUnknownRef.current, activeChatId, gameId)?.text ?? '');
    setError('');
    // L'esito fallito appartiene alla conversazione lasciata: non deve
    // proporre «Riprova» su una chat diversa. Un invio irrisolto resta però
    // tracciato e viene mostrato di nuovo tornando su quella chat.
    setFailureKind(null);
  }, [activeChatId, gameId]);

  const clearPendingUnknown = (chatId: string) => setPendingUnknown(prev => {
    if (!(chatId in prev)) return prev;
    const next = { ...prev };
    delete next[chatId];
    return next;
  });

  // Politie dalle regioni: owner unici, esclusi giocatore e neutri
  const polities = useMemo<PolityOption[]>(() => {
    const byId = new Map<string, PolityOption>();
    for (const r of regions) {
      if (!r.owner || r.owner === 'neutral' || r.owner === playerPolityId) continue;
      if (!byId.has(r.owner)) {
        // In una mappa provinciale `r.name` è il nome della provincia; il
        // backend fornisce polityName per mostrare la nazione corretta.
        const rawName = r.polityName || r.owner;
        const name = displayPolityName(rawName, r.owner);
        byId.set(r.owner, { id: r.owner, name, search: `${rawName} ${name} ${r.owner}`, color: r.color });
      }
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'it'));
  }, [regions, playerPolityId]);

  // Riunione unica: una sola chat di gruppo con tutte le nazioni (create è
  // idempotente sul backend, quindi riapre sempre la stessa riunione).
  const meetingStarted = useRef(false);
  useEffect(() => {
    if (!uniqueMeeting || isLocal || meetingStarted.current) return;
    if (polities.length === 0) return;
    meetingStarted.current = true;
    (async () => {
      try {
        // Il backend risolve le politie via resolver sui nomi REGIONE: nei
        // mondi provinciali il nome nazione («China») non è una regione e la
        // riunione resta bloccata su «Apertura…». Il codice polity (p.id,
        // es. «CHN») è invece sempre un alias valido nel PolityResolver.
        const names = polities.map(p => p.id);
        const { chat } = await chatsApi.create(gameId, names, {
          subject: 'Riunione plenaria',
          dedupeKey: `meeting:${[...names].sort().join('|')}`,
        });
        upsertChat(chat);
        setActiveChat(chat.id);
        const data = await chatsApi.messages(gameId, chat.id);
        setMessages(chat.id, data.messages || []);
        markRead(chat.id);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Impossibile aprire la riunione.');
      }
    })();
  }, [uniqueMeeting, isLocal, polities, gameId]);

  // Apri la chat: carica i messaggi (il backend li segna letti) e azzera unread
  const openChat = async (chatId: string) => {
    const request = ++openingRequest.current;
    const isCurrent = currentContext();
    followMessages.current = true;
    setActiveChat(chatId);
    setShowNewChat(false);
    if (isLocal) return;
    setLoadingChatId(chatId);
    try {
      const data = await chatsApi.messages(gameId, chatId);
      if (!isCurrent() || request !== openingRequest.current) return;
      setMessages(chatId, data.messages || []);
      markRead(chatId);
      setError('');
      setFailureKind(null);
    } catch (e) {
      if (!isCurrent() || request !== openingRequest.current) return;
      console.error('[ChatsPanel] Impossibile caricare i messaggi:', e);
      setError(e instanceof Error ? e.message : 'Impossibile caricare i messaggi.');
    } finally {
      if (isCurrent() && request === openingRequest.current) setLoadingChatId(null);
    }
  };

  // A new topic coexists with other negotiations involving the same governments.
  const handleCreateChat = async (names: string[]) => {
    if (names.length === 0 || !subject.trim() || creating) return;
    const isCurrent = currentContext();
    setCreating(true);
    try {
      setError('');
      setFailureKind(null);
      const { chat } = await chatsApi.create(gameId, names, { subject: subject.trim() });
      if (!isCurrent()) return;
      setSubject('');
      setCountrySearch('');
      upsertChat(chat);
      setSelectedPolityIds(new Set());
      setShowNewChat(false);
      await openChat(chat.id);
      void refreshChats();
    } catch (e) {
      if (!isCurrent()) return;
      console.error('[ChatsPanel] Impossibile creare la chat:', e);
      setError(e instanceof Error ? e.message : 'Impossibile creare la chat.');
    } finally {
      setCreating(false);
    }
  };

  // Select one or more delegations, then explicitly open the named discussion.
  const togglePolitySelection = (id: string) => {
    setSelectedPolityIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // «Lascia che parlino»: le nazioni proseguono la trattativa tra loro.
  // Un errore del provider resta un avviso italiano: si riconcilia la
  // cronologia e «Riprova» prosegue il dialogo, senza rinviare note.
  const runAutoChat = async (chatId: string, exchanges: number) => {
    const isCurrent = currentContext();
    const isVisible = visibleContext(chatId);
    if (isVisible()) {
      setError('');
      setFailureKind(null);
    }
    setActivity(chatId, 'auto');
    try {
      const { replies } = await chatsApi.auto(gameId, chatId, exchanges);
      if (!isCurrent()) return;
      for (const r of replies || []) {
        appendMessage(chatId, r);
      }
      await chatsApi.markRead(gameId, chatId);
      if (!isCurrent()) return;
      markRead(chatId);
      refreshChats();
    } catch (e) {
      if (!isCurrent()) return;
      // Earlier replies may already be persisted when a later delegate fails.
      try {
        const data = await chatsApi.messages(gameId, chatId);
        if (isCurrent()) setMessages(chatId, data.messages || []);
      } catch { /* preserve the messages already delivered via SSE */ }
      if (!isCurrent()) return;
      console.error('[ChatsPanel] Impossibile far parlare le nazioni:', e);
      // L'avviso e «Riprova» restano sulla chat che ha avviato il dialogo.
      if (isVisible()) {
        const failure = diplomaticSendFailure('auto');
        setError(failure.notice);
        setFailureKind(failure.kind);
      }
    } finally {
      setActivity(chatId, null);
    }
  };

  const handleAutoChat = async () => {
    if (!activeChatId || isBusy(activeChatId)) return;
    await runAutoChat(activeChatId, 2);
  };

  // The backend persists the player note BEFORE requesting the LLM answer.
  // If the provider fails, reconcile the thread instead of resending the same note.
  const handleSend = async () => {
    const text = inputText.trim();
    const chatId = activeChatId;
    if (!text || !chatId || isBusy(chatId) || pendingUnknownFor(pendingUnknown, chatId, gameId)) return;
    const previousIds = new Set((useChatStore.getState().messagesByChat[chatId] ?? [])
      .map(message => message.id).filter(Boolean));
    const isCurrent = currentContext();
    const isVisible = visibleContext(chatId);
    followMessages.current = true;
    setInputText('');
    setActivity(chatId, 'send');
    try {
      const { message, reply, replies, continuationError } = await chatsApi.send(gameId, chatId, text);
      if (!isCurrent()) return;
      appendMessage(chatId, message);
      for (const response of replies?.length ? replies : reply ? [reply] : []) appendMessage(chatId, response);
      if (isVisible()) {
        setError(continuationError || '');
        setFailureKind(null);
      }
      clearPendingUnknown(chatId);
      try {
        await chatsApi.markRead(gameId, chatId);
        if (isCurrent()) markRead(chatId);
      } catch (readError) {
        console.warn('[ChatsPanel] Messaggio inviato, lettura non sincronizzata:', readError);
      }
      void refreshChats();
    } catch (e) {
      if (!isCurrent()) return;
      console.error('[ChatsPanel] Impossibile completare la risposta diplomatica:', e);
      try {
        const data = await chatsApi.messages(gameId, chatId);
        if (!isCurrent()) return;
        const messages = data.messages ?? [];
        const persisted = isNewDiplomaticMessagePersisted(previousIds, messages, text);
        // La risposta può essere arrivata anche se il client ha perso l'HTTP:
        // in quel caso non c'è nulla da riprovare e nessuna replica da duplicare.
        const replyArrived = messages.some(message => message.role === 'polity'
          && !!message.id && !previousIds.has(message.id));
        setMessages(chatId, messages);
        markRead(chatId);
        clearPendingUnknown(chatId);
        if (persisted && replyArrived) {
          if (isVisible()) {
            setError('');
            setFailureKind(null);
          }
          void refreshChats();
        } else {
          const failure = diplomaticSendFailure(persisted ? 'persisted' : 'draft');
          // Bozza e «Riprova» appartengono ad A: mai al composer di B.
          if (isVisible()) {
            if (!persisted) setInputText(text);
            setError(failure.notice);
            setFailureKind(failure.kind);
          }
          if (persisted) void refreshChats();
        }
      } catch {
        if (!isCurrent()) return;
        // Esito ignoto: conserva testo e ID noti. Fino alla riconciliazione
        // il composer non invia nulla, così la nota non può essere duplicata.
        setPendingUnknown(prev => ({
          ...prev,
          [chatId]: {
            chatId, text, previousIds: [...previousIds], gameId,
          },
        }));
        if (isVisible()) {
          setInputText(text);
          const failure = diplomaticSendFailure('unknown');
          setError(failure.notice);
          setFailureKind(failure.kind);
        }
      }
    } finally {
      setActivity(chatId, null);
    }
  };

  // «Riprova» dopo una nota registrata senza replica: modalità replica sul
  // testo esatto dell'ultima nota del giocatore. In un gruppo risponde la
  // delegazione interpellata e la nota non viene rispedita.
  const requestReply = async (chatId: string) => {
    const isCurrent = currentContext();
    const isVisible = visibleContext(chatId);
    if (isVisible()) {
      setError('');
      setFailureKind(null);
    }
    setActivity(chatId, 'auto');
    try {
      const { replies } = await chatsApi.auto(gameId, chatId, 1, { replyToLastPlayer: true });
      if (!isCurrent()) return;
      if (replies?.length) {
        for (const reply of replies) appendMessage(chatId, reply);
      } else {
        // La nota aveva già una replica: il servizio non genera un nuovo
        // intervento. Si riconcilia il thread autorevole senza inventare
        // dialoghi e senza toccare il composer di un'altra chat.
        const data = await chatsApi.messages(gameId, chatId);
        if (!isCurrent()) return;
        const messages = data.messages ?? [];
        setMessages(chatId, messages);
        if (isVisible()) {
          const last = messages[messages.length - 1];
          const next = last && last.role !== 'player' ? null : diplomaticSendFailure('persisted');
          setError(next ? next.notice : '');
          setFailureKind(next ? next.kind : null);
        }
      }
      try {
        await chatsApi.markRead(gameId, chatId);
        if (isCurrent()) markRead(chatId);
      } catch (readError) {
        console.warn('[ChatsPanel] Replica ricevuta, lettura non sincronizzata:', readError);
      }
      void refreshChats();
    } catch (e) {
      if (!isCurrent()) return;
      console.error('[ChatsPanel] La controparte non ha ancora risposto:', e);
      if (isVisible()) {
        const next = diplomaticSendFailure('persisted');
        setError(next.notice);
        setFailureKind(next.kind);
      }
    } finally {
      setActivity(chatId, null);
    }
  };

  // Esito ignoto: prima si riconcilia la cronologia, senza chiamare il
  // provider. Testo registrato e ID precedenti dicono se la nota è arrivata:
  // una nota consegnata si toglie dal composer solo se è ancora lei, una bozza
  // confermata non inviata torna nel composer. L'identità è partita + chat: un
  // nuovo turno o una revisione (commandGeneration) non rende l'esito certo,
  // quindi la generazione non sblocca mai il composer senza aver interrogato
  // il thread autorevole.
  const reconcileUnknown = async (chatId: string) => {
    const pending = pendingUnknown[chatId];
    if (!pending) {
      await openChat(chatId);
      return;
    }
    // Se il contesto cambia durante la GET, il risultato viene scartato e il
    // record resta in guardia (finally riabilita il pulsante, non l'invio).
    const isCurrent = currentContext();
    const isVisible = visibleContext(chatId);
    if (!isPendingUnknownSameThread(pending, { chatId, gameId })) {
      // Il record appartiene a un'altra partita: non va applicato né
      // cancellato da qui. Si apre solo il thread della partita corrente.
      await openChat(chatId);
      return;
    }
    setActivity(chatId, 'send');
    try {
      const data = await chatsApi.messages(gameId, chatId);
      if (!isCurrent()) return;
      const messages = data.messages ?? [];
      setMessages(chatId, messages);
      markRead(chatId);
      clearPendingUnknown(chatId);
      const { delivered, replyArrived } = reconcileUnknownSend(pending, messages);
      // Il testo riconciliato entra solo nel composer della chat di origine.
      if (isVisible()) {
        setInputText(current => reconciledDraft(delivered ? 'delivered' : 'unsent', current, pending.text));
      }
      if (delivered && replyArrived) {
        if (isVisible()) {
          setError('');
          setFailureKind(null);
        }
        void refreshChats();
        return;
      }
      if (isVisible()) {
        const next = diplomaticSendFailure(delivered ? 'persisted' : 'draft');
        setError(next.notice);
        setFailureKind(next.kind);
      }
      if (delivered) void refreshChats();
    } catch (e) {
      if (!isCurrent()) return;
      console.error('[ChatsPanel] Impossibile verificare l’esito dell’invio:', e);
      if (isVisible()) {
        const next = diplomaticSendFailure('unknown');
        setError(next.notice);
        setFailureKind(next.kind);
      }
    } finally {
      setActivity(chatId, null);
    }
  };

  // P0.1a — «Riprova» non ripete mai una nota già registrata: dopo un invio
  // fallito con nota persistita chiede una sola replica sul testo esatto,
  // mentre una bozza mai accettata può essere rispedita. Se l'esito è ignoto
  // prima riconcilia la cronologia, senza chiamare il provider.
  const handleRetry = async () => {
    const chatId = activeChatId;
    // Anche un invio irrisolto lasciato in un'altra conversazione e ritrovato
    // qui ha il suo «Riprova»: l'esito ignoto vive nel record per chat.
    const kind = failureKind ?? (pendingUnknownFor(pendingUnknown, chatId, gameId) ? 'unknown' : null);
    if (!kind || !chatId || isBusy(chatId)) return;
    const failure = diplomaticSendFailure(kind);
    if (failure.retry === 'resend') {
      setFailureKind(null);
      await handleSend();
      return;
    }
    if (failure.retry === 'reconcile') {
      setFailureKind(null);
      await reconcileUnknown(chatId);
      return;
    }
    if (failure.retry === 'auto') {
      await runAutoChat(chatId, 1);
      return;
    }
    await requestReply(chatId);
  };

  if (isLocal) {
    return (
      <div className="chats-panel">
        <div className="chats-empty">Le chat diplomatiche sono disponibili solo nella partita server</div>
      </div>
    );
  }

  const activeChat = chats.find(c => c.id === activeChatId);
  // Un invio irrisolto in questa chat resta visibile (e blocca il composer)
  // anche dopo aver cambiato conversazione e essere tornati qui.
  const activePendingUnknown = pendingUnknownFor(pendingUnknown, activeChatId, gameId);
  const shownFailureKind = failureKind ?? (activePendingUnknown ? 'unknown' : null);
  const shownError = error || (activePendingUnknown ? diplomaticSendFailure('unknown').notice : '');
  const activeInterlocutors = activeChat?.participants?.filter(p => p.role !== 'player') || [];
  const activeTitle = diplomaticChatTitle(
    activeInterlocutors.length > 0
      ? activeInterlocutors.map(participantName)
      : [displayPolityName(activeChat?.polityName || '', activeChat?.polityId)],
    activeChat?.subject,
    'Trattativa diplomatica',
  );

  const flagForPolity = (polityId?: string, name?: string) => {
    const region = regions.find(r => r.owner === polityId || r.polityName === name || r.name === name);
    return flagEmoji(region?.flag || polityId);
  };
  const messageMeta = (message: { turn?: number; gameDate?: string }) =>
    formatGameDate(message.gameDate) || 'Data non registrata';

  // Elenco sempre dal più recente: una chat appena aggiornata sale in cima,
  // così si vede subito quale conversazione è l'ultima. Le discussioni chiuse
  // finiscono nell'archivio, non nell'elenco attivo.
  const orderedChats = orderChatsByLatest(chats);
  const activeChats = orderedChats.filter(c => !c.archived);
  const archivedChats = orderedChats.filter(c => c.archived);

  const renderChatItem = (c: ChatSummary) => {
    const interlocutors = c.participants?.filter(p => p.role !== 'player') || [];
    const names = interlocutors.map(participantName).join(' · ')
      || displayPolityName(c.polityName || '', c.polityId);
    const title = diplomaticChatTitle(
      interlocutors.map(participantName),
      c.subject,
      names || 'Trattativa diplomatica',
    );
    return (
      <div key={c.id} className="chat-list-entry">
        <button type="button" className={`chat-item${c.unread ? ' unread' : ''}${c.archived ? ' archived' : ''}`}
          onClick={() => void openChat(c.id)} aria-label={`${title}${c.unread ? `, ${c.unread} messaggi non letti` : ''}`}>
          {(() => {
            const flags = (interlocutors.length ? interlocutors : [{ id: c.polityId, name: c.polityName }])
              .slice(0, 3)
              .map((p, i) => ({ key: p.id || i, name: participantName(p), flag: flagForPolity(p.id, p.name) }))
              .filter(entry => entry.flag);
            if (!flags.length && interlocutors.length <= 3) return null;
            return (
              <span className="chat-list-flags" aria-label={names}>
                {flags.map(entry => (
                  <span key={entry.key} className="chat-flag" title={entry.name}>{entry.flag}</span>
                ))}
                {interlocutors.length > 3 && <span className="chat-flags-more">+{interlocutors.length - 3}</span>}
              </span>
            );
          })()}
          <span className="chat-item-main">
            <span className="chat-item-name">{title}</span>
            <span className="chat-item-last">{c.lastMessage
              ? (c.lastMessageRole === 'player'
                ? c.lastMessage
                : publicNarrativeText(
                  diplomaticMessageForDisplay(c.lastMessage, c.subject, c.lastMessageRole || 'polity'),
                  playerPolityName,
                ))
              : 'La trattativa è aperta. Scrivi il primo messaggio.'}</span>
            <span className="chat-item-participants">{names}</span>
          </span>
          <span className="chat-item-end">
            <time className="chat-item-time" dateTime={c.lastMessageGameDate || undefined}>
              {formatChatStamp(c.lastMessageGameDate, c.lastMessageAt || c.createdAt)}
            </time>
            {!!c.unread && <span className="chat-unread-badge">{c.unread}</span>}
            <span aria-hidden="true" className="chat-item-chevron">›</span>
          </span>
        </button>
        {!c.archived && <button type="button" className="chat-item-archive"
          onClick={() => void archiveChat(c.id)} aria-label={`Archivia la conversazione ${title}`} title="Archivia conversazione">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 7h16v13H4zM3 3h18v4H3zM9 11h6" />
          </svg>
        </button>}
      </div>
    );
  };
  const renderChatGroups = (items: ChatSummary[]) => groupChatsByGameDate(items).map(group => (
    <section key={group.date || 'undated'} className="chat-date-group" aria-label={formatGameDate(group.date) || 'Data non registrata'}>
      <div className="chat-date-divider"><time dateTime={group.date || undefined}>{formatGameDate(group.date) || 'Data non registrata'}</time></div>
      {group.chats.map(renderChatItem)}
    </section>
  ));

  // --- Thread dei messaggi ---
  if (activeChatId) {
    return (
      <div className="chats-panel">
        <div className="chat-thread-header">
          <div className="chat-thread-heading">
            {!uniqueMeeting && (
              <button type="button" className="btn-chat-back" onClick={() => { setError(''); setFailureKind(null); setActiveChat(null); }} aria-label="Torna alle conversazioni" title="Alle chat">←</button>
            )}
            <div className="chat-thread-identity">
              <strong className="chat-thread-title" title={activeTitle}>{activeTitle}</strong>
              <time className="chat-thread-stamp" title="Ultimo messaggio nel calendario di gioco">
                {formatChatStamp(
                  activeMessages.length ? activeMessages[activeMessages.length - 1].gameDate : activeChat?.lastMessageGameDate,
                  activeChat?.lastMessageAt || activeChat?.createdAt,
                )}
              </time>
            </div>
            <details className="chat-thread-details" ref={detailsRef} id="diplomatic-participants">
              <summary title="Partecipanti e opzioni">
                <span className="chat-details-accessible">Partecipanti e opzioni</span>
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 3.5l1.4 1 2-.1.9 1.8 1.9.8v2l1.3 1.5-1.3 1.5v2l-1.9.8-.9 1.8-2-.1-1.4 1-1.4-1-2 .1-.9-1.8-1.9-.8v-2L4.5 10.5 5.8 9v-2l1.9-.8.9-1.8 2 .1L12 3.5Z" transform="translate(0 1.5)"/>
                  <circle cx="12" cy="12" r="2.5"/>
                </svg>
              </summary>
              <div className="chat-thread-details-popover">
                <h3>Partecipanti · {activeInterlocutors.length + 1}</h3>
                <div className="chat-participants">{activeChat?.participants?.map(p => {
                  const flag = flagForPolity(p.id, p.name);
                  return (
                    <span key={p.id}>{flag && <span className="chat-flag">{flag}</span>} {participantName(p)}{p.role === 'player' ? ' (tu)' : ''}</span>
                  );
                })}</div>
                <div className="chat-thread-actions">
                  <button type="button" className="btn-chat-auto" onClick={handleAutoChat}
                    disabled={autoRunning || sending || !!activeChat?.archived}
                    title="Lascia che la delegazione prosegua la trattativa">
                    {autoRunning ? 'In corso…' : 'Prosegui dialogo'}
                  </button>
                  {activeChat?.archived ? (
                    <button type="button" className="btn-chat-archive reopen"
                      onClick={() => { if (activeChat) unarchiveChat(activeChat.id); }}
                      title="Riapri la discussione archiviata">↩ Riapri</button>
                  ) : (
                    <button type="button" className="btn-chat-archive"
                      onClick={() => { if (activeChatId) archiveChat(activeChatId); }}
                      title="Sposta la discussione nell'archivio">Archivia</button>
                  )}
                </div>
              </div>
            </details>
          </div>
        </div>

        {activeChat?.archived && (
          <div className="chat-archived-banner" role="status">
            Discussione archiviata · riaprila per continuare
          </div>
        )}

        <div className="chat-messages" ref={messagesRef} onScroll={() => { if (messagesRef.current) followMessages.current = isNearBottom(messagesRef.current); }}>
          {activeMessages.length === 0 && loadingMessages && (
            <div className="chats-empty">Caricamento messaggi...</div>
          )}
          {activeMessages.length === 0 && !loadingMessages && (
            <div className="chats-empty">Nessun messaggio — inizia le negoziazioni</div>
          )}
          {activeMessages.map((m, index) => (
            <React.Fragment key={m.id || `${m.role}-${m.createdAt}`}>
              {(index === 0 || m.gameDate !== activeMessages[index - 1].gameDate) && (
                <div className="chat-date-divider"><time dateTime={m.gameDate}>{messageMeta(m)}</time></div>
              )}
              <article className={`chat-msg-wrap ${m.role}`}>
                <div className="chat-sender">
                  <span className="chat-sender-name">{m.role === 'player' ? `${playerPolityName} (tu)` : displayPolityName(m.senderName || activeChat?.polityName || '', activeChat?.polityId) || activeChat?.polityName}</span>
                </div>
                <div className={`chat-bubble ${m.role}`}>
                  {m.role === 'player'
                    ? m.content
                    : publicNarrativeText(diplomaticMessageForDisplay(m.content, activeChat?.subject, m.role), playerPolityName)}
                </div>
              </article>
            </React.Fragment>
          ))}
          {/* P3 — Task C: termini del motore dentro il thread, prima della
              risposta del composer. Nessun messaggio viene creato qui. */}
          {!isLocal && activeChatId && (
            <TransitConsultationCard
              bilateral={isBilateralConsultationChat(consultationChat)}
              archived={!!consultationChat?.archived}
              phase={consultation.phase}
              read={consultation.read}
              notice={consultation.notice}
              error={consultation.error}
              pending={consultation.pending}
              retryable={consultation.retryable}
              busy={consultation.busy}
              decisionTokenFor={consultation.decisionTokenFor}
              onPropose={consultation.propose}
              onConfirm={consultation.confirm}
              onReject={consultation.reject}
              onRetry={consultation.retry}
            />
          )}
          {(sending || autoRunning) && (
            <div className="chat-wait">
              <div className="chat-typing" role="status" aria-live="polite">
                <span className="typing-dot" /><span className="typing-dot" /><span className="typing-dot" />
                <span>{autoRunning ? 'Le nazioni stanno dialogando' : 'La delegazione sta scrivendo'}</span>
              </div>
              <WaitElapsed
                operationKey={`${activeChatId}:${sending ? 'send' : 'auto'}`}
                startedAt={activeActivity?.startedAt}
                className="chat-elapsed"
              />
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        {shownError && (
          <div className="chat-error" role="alert">
            <span>{shownError}</span>
            {shownFailureKind && (
              <button type="button" className="btn-chat-retry" onClick={() => void handleRetry()}>
                {diplomaticSendFailure(shownFailureKind).retryLabel}
              </button>
            )}
          </div>
        )}
        <div className="chat-composer">
          {!activeChat?.archived && !sending && !autoRunning && activeMessages.length > 0 && activeMessages[activeMessages.length - 1].role === 'polity' && (
            <p className="chat-turn-hint">Le delegazioni attendono la vostra risposta</p>
          )}
          <form className="chat-input-row" onSubmit={(event) => { event.preventDefault(); void handleSend(); }}>
            <div className="chat-compose-field">
              <textarea
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder={activeChat?.archived ? 'Discussione archiviata — riaprila per scrivere' : 'Scrivi il tuo messaggio…'}
                aria-label="Messaggio diplomatico"
                rows={1}
                disabled={sending || autoRunning || !!activeChat?.archived}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
              />
              <button type="button" className="btn-chat-participants" aria-label="Mostra partecipanti e opzioni" aria-controls="diplomatic-participants"
                onClick={() => { if (detailsRef.current) detailsRef.current.open = !detailsRef.current.open; }}>
                <svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                  <circle cx="9" cy="8" r="3" /><path d="M3 21v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6M18 15a5 5 0 0 1 3 4v2" />
                </svg>
              </button>
            </div>
            <button
              className="btn-chat-send"
              type="submit"
              disabled={!inputText.trim() || sending || autoRunning || !!activeChat?.archived || !!activePendingUnknown}
              title="Invia" aria-label="Invia messaggio"
            >
              {sending ? '…' : <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m21 3-7 18-4-7-7-4 18-7Z M10 14 21 3" /></svg>}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // --- Elenco chat ---
  if (uniqueMeeting && !activeChatId) {
    return (
      <div className="chats-panel">
        <div className="chats-empty">Apertura della riunione…</div>
      </div>
    );
  }
  return (
    <div className="chats-panel">
      <header className="chat-list-header"><h2>{showNewChat ? 'Nuova chat diplomatica' : 'Chat diplomatiche'}</h2></header>
      {/* Nell'elenco non c'è una chat attiva: nessun «Riprova» senza contesto
          (sarebbe un pulsante che non può fare nulla). Il messaggio resta. */}
      {error && <div className="chat-error" role="alert"><span>{error}</span></div>}
      {chatLoadError && <div className="chat-error" role="alert">Impossibile aggiornare le chat: {chatLoadError}</div>}
      <div className="chats-list">
        {showNewChat ? (
          <form id="diplomatic-new-chat-form" className="new-chat-picker" onSubmit={event => { event.preventDefault(); void handleCreateChat(pickDiplomaticTargetIds(polities, selectedPolityIds)); }}>
            <label htmlFor="diplomatic-subject">Argomento della trattativa</label>
            <input id="diplomatic-subject" value={subject} onChange={event => setSubject(event.target.value)} maxLength={120}
              placeholder="Es. Accordo sui transiti commerciali" required disabled={creating} />
            <p className="picker-hint">Invita una o più nazioni. Puoi tenere aperte trattative su argomenti diversi con gli stessi governi.</p>
            <label htmlFor="diplomatic-country-search">Nazioni da invitare · {selectedPolityIds.size} {selectedPolityIds.size === 1 ? "selezionata" : "selezionate"}</label>
            <input id="diplomatic-country-search" type="search" value={countrySearch} onChange={event => setCountrySearch(event.target.value)} placeholder="Cerca una nazione…" />
            <div className="polity-pick-list">
              {polities.filter(p => p.search.toLocaleLowerCase('it').includes(countrySearch.toLocaleLowerCase('it'))).map(p => (
                <label key={p.id} className={`polity-pick-item${selectedPolityIds.has(p.id) ? ' selected' : ''}`}>
                  <input type="checkbox" checked={selectedPolityIds.has(p.id)} onChange={() => togglePolitySelection(p.id)} disabled={creating} />
                  {flagForPolity(p.id, p.name) && <span className="chat-flag">{flagForPolity(p.id, p.name)}</span>}<span>{p.name}</span>
                </label>
              ))}
              {!polities.length && <p className="chats-empty">Nessun paese disponibile per le negoziazioni</p>}
            </div>
          </form>
        ) : <>
          {!activeChats.length && <div className="chats-empty">Nessuna discussione aperta.<br />Inizia una nuova chat per invitare le delegazioni.</div>}
          {renderChatGroups(activeChats)}
          {archivedChats.length > 0 && <div className="chats-archive">
            <button type="button" className="btn-toggle-archive" onClick={() => setShowArchive(v => !v)} aria-expanded={showArchive}>
              {showArchive ? '▾' : '▸'} Archivio ({archivedChats.length})
            </button>
            {showArchive && renderChatGroups(archivedChats)}
          </div>}
        </>}
      </div>
      <div className={`chat-list-footer${showNewChat ? ' is-new-chat' : ''}`}>
        {showNewChat ? (
          <>
            <button type="button" className="btn-new-chat btn-ghost" disabled={creating}
              onClick={() => { setShowNewChat(false); setSelectedPolityIds(new Set()); setCountrySearch(''); setError(''); }}>
              Annulla
            </button>
            <button className="btn-create-group-chat" type="submit" form="diplomatic-new-chat-form"
              disabled={!subject.trim() || !selectedPolityIds.size || creating}>
              {creating ? 'Apertura…' : `Apri trattativa · ${selectedPolityIds.size} ${selectedPolityIds.size === 1 ? 'nazione' : 'nazioni'}`}
            </button>
          </>
        ) : (
          <button type="button" className="btn-new-chat" disabled={creating}
            onClick={() => { setShowNewChat(true); setSelectedPolityIds(new Set()); setCountrySearch(''); setError(''); }}>
            Inizia una nuova chat
          </button>
        )}
      </div>
    </div>
  );
};

export default ChatsPanel;
