/**
 * World Story — DiplomacyService
 * =============================
 * Relazioni internazionali e canali diplomatici, estratti da `game-session.ts`
 * (Fase 1).
 *
 * Contiene:
 *  - la **matrice delle relazioni** (stato posseduto dal servizio, letta
 *    tramite `matrix()` e reimpostata da JSON in save/load/checkpoint);
 *  - i **canali diplomatici deterministici**: read model delle chat,
 *    creazione/riapertura (`ensureChat`) e apertura causale dopo un evento
 *    (`openSimulationChats`). Nessun LLM qui.
 *
 * La conversazione LLM (repliche, scelta dell'interlocutore, reazioni NPC)
 * resta in `GameSession` per un sotto-passo successivo.
 */

import { RelationshipMatrix, type RelationshipMap } from '../core/RelationshipMatrix';
import type { PolityResolver } from '../utils/name-resolver';
import { shortId } from '../utils/short-id';
import { chatRepository } from '../repositories';
import { simulationThreadKey, reactionThreadKey, canonicalParticipantKey } from '../core/chat/threads';
import { addressedDelegations, sameDiplomaticTopic } from '../core/chat/dialogue';
import { WorldStateEngine, type NationalAccount } from '../core/simulation/WorldStateEngine';
import { currentStrategicPriorities, strategicProfileForPolity } from '../npc-agents';
import { difficultyPromptBlock, type Difficulty } from '../prompts/difficulty';
import { buildChatPrompt, buildNextSpeakerPrompt, parseChatResponse, parseNextSpeakerResponse, diplomaticEventContext, diplomaticOpeningText } from '../prompts/chat';
import { LLMContractError } from '../llm';
import type { LLMRouter } from '../llm/router';
import type { SSEEventType } from '../sse';
import type { ChatRecord, ChatSummary, ChatMessageRecord, ChatParticipant } from '../repositories';
import type { SimulationChatStart } from '../prompts/types';
import type { TimelineEventRecord, TurnResultRecord } from './TimelineService';
import { ingestJevBatch, diplomaticMemoryInputs, getDiplomaticMemory } from '../core/government/jev/jev-memory.service';

import { HISTORICAL_BASELINE_RULE, historicalBaselineExcerpt, type PolityHistoricalBaseline } from '../core/government/HistoricalBaseline';
import { compileDiplomaticSituation } from '../core/government/NarrativeContextCompiler';

/** Fence di contesto (ramo + revisione) per la protezione late-writeback. */
export interface DiplomacyFence {
  branchId: string | null;
  revision: number;
}

/** Regione minima richiesta dalla diplomazia (compatibile con RegionState). */
export interface DiplomacyRegion {
  id: string;
  name: string;
  owner: string;
  color?: string;
  population: number;
  gdp: number;
  militaryPower: number;
  objects?: Array<{ type?: string; level?: number }>;
  status?: string;
  coastal?: boolean;
}

/** Giocatore minimo richiesto dalla diplomazia. */
export interface DiplomacyPlayer {
  id: string;
  polityId?: string;
  color: string;
}

/** Dipendenze fornite da GameSession: stato che NON appartiene a questo dominio. */
export interface DiplomacyContext {
  readonly gameId: string;
  playerPolityId(): string;
  players(): DiplomacyPlayer[];
  regions(): Map<string, DiplomacyRegion>;
  buildResolvers(): { polities: PolityResolver };
  publicPolityName(polityId: string): string;
  polityColor(polityId: string, excludeRegionId?: string): string | undefined;
  publicText(value: unknown): string;
  /** Fase 2 (identificazione attori): resta in GameSession. */
  crisisRelevantPolityIds(texts: string[], seedPolityIds?: string[]): Set<string>;
  hasGeographicAdjacency(): boolean;

  // ── Conversazione LLM: policy di run/fence (autorità in GameSession) ──
  /** Lancia SimulationInProgressError se un run è attivo o sospeso. */
  assertNoActiveRun(): void;
  fenceContext(): DiplomacyFence;
  assertFenceValid(fence: DiplomacyFence): void;

  // ── Stato e servizi della partita usati dalle repliche/reazioni ──
  currentTurn(): number;
  currentDate(): string;
  results(): TurnResultRecord[];
  worldBasePrompt(): string;
  worldSimulationRules(): string | undefined;
  difficulty(): Difficulty;
  llm: LLMRouter;
  broadcast(type: SSEEventType, data: any): boolean;
  worldStateOptions(): { modernFacts: boolean; startDate: string; taxRateByPolity?: Record<string, number> };
  nationalEffectiveMilitaryPower(polityId: string, accounts?: Record<string, NationalAccount>): number;
  hostileNeighbourCount(polityId: string): number;
  recentStrategicMemory(polityId: string, limit?: number): string[];
  /** Agenda strategica della polity (GAMEPLAY-LONG): strategia, non intenzioni. */
  strategicAgenda?(polityId: string): string;
  /** Impegni in vigore che legano la polity (GAMEPLAY-LONG). */
  commitmentsForPolity?(polityId: string): string;
  historicalBaselinesCached?(playerPolityId: string, polityId: string): PolityHistoricalBaseline[];
}

/**
 * In una chat di gruppo la replica può venire da una nazione terza (non dal
 * titolare del canale): la memoria va attribuita al parlante effettivo.
 */
export function diplomaticSpeaker(
  participants: ReadonlyArray<{ id: string; name: string; role: string }>,
  senderName: string | undefined,
): { id: string; name: string } | undefined {
  return participants.find(participant => participant.role !== 'player' && participant.name === senderName);
}

export class DiplomacyService {
  private relationships = new RelationshipMatrix();

  constructor(private readonly ctx: DiplomacyContext) {}

  // ── Relazioni ────────────────────────────────────────────────────────────

  /** Riferimento vivo alla matrice (read model, NPC, checkpoint). */
  matrix(): RelationshipMatrix {
    return this.relationships;
  }

  /** Reimposta la matrice da JSON (save/load/checkpoint/paused run). */
  replaceFromJSON(data: RelationshipMap | undefined): void {
    this.relationships = RelationshipMatrix.fromJSON(data as RelationshipMap);
  }

  toJSON(): RelationshipMap {
    return this.relationships.toJSON();
  }

  /** Read model pubblico: relazioni serializzate per API e dossier. */
  getRelationships(): Record<string, Record<string, string>> {
    return this.relationships.toJSON();
  }

  // ── Canali diplomatici (deterministici) ──────────────────────────────────

  /** Elenco chat del gioco (per l'elenco frontend). */
  getChats(includeArchived = false): ChatSummary[] {
    return chatRepository.getChatsByGame(this.ctx.gameId, includeArchived);
  }

  /** Archivia una discussione (resta consultabile nell'archivio). */
  archiveChat(chatId: string): void {
    const chat = chatRepository.getChatById(chatId);
    if (!chat || chat.gameId !== this.ctx.gameId) {
      throw new Error(`Chat not found: ${chatId}`);
    }
    chatRepository.archiveChat(chatId);
  }

  /** Riapre una discussione archiviata. */
  unarchiveChat(chatId: string): void {
    const chat = chatRepository.getChatById(chatId);
    if (!chat || chat.gameId !== this.ctx.gameId) {
      throw new Error(`Chat not found: ${chatId}`);
    }
    chatRepository.unarchiveChat(chatId);
  }

  /** Messaggi della chat (404 se la chat è di un'altra partita). */
  getChatMessages(chatId: string): ChatMessageRecord[] {
    const chat = chatRepository.getChatById(chatId);
    if (!chat || chat.gameId !== this.ctx.gameId) {
      throw new Error(`Chat not found: ${chatId}`);
    }
    return chatRepository.getMessages(chatId);
  }

  /** Segna i messaggi delle politie della chat come letti. */
  markChatRead(chatId: string): void {
    const chat = chatRepository.getChatById(chatId);
    if (!chat || chat.gameId !== this.ctx.gameId) {
      throw new Error(`Chat not found: ${chatId}`);
    }
    chatRepository.markRead(chatId);
  }

  /**
   * Trova o crea la chat con le nazioni indicate PER NOME (come le chiama il
   * giocatore). Con più nomi crea una chat di gruppo: i partecipanti sono
   * risolti via PolityResolver; nome giocatore/neutral/inesistenti → errore.
   *
   * Ogni discussione è una chat distinta: con gli stessi interlocutori le
   * precedenti sullo stesso argomento vanno in archivio. Per non moltiplicare i canali si riapre
   * soltanto una bozza ancora vuota; `dedupeKey` rende idempotenti i
   * ritentativi dello stesso evento o turno.
   */
  ensureChat(polityNames: string[], options: {
    dedupeKey?: string;
    subject?: string;
    origin?: 'player' | 'simulation';
  } = {}): ChatRecord {
    const resolvers = this.ctx.buildResolvers();
    const interlocutors: ChatParticipant[] = [];
    const playerPolityId = this.ctx.playerPolityId();

    for (const rawName of polityNames) {
      const name = (rawName || '').trim();
      if (!name) continue;
      const resolution = resolvers.polities.resolve(name);
      if (!resolution || resolution.isNew
          || resolution.polityId === 'neutral'
          || resolution.polityId === playerPolityId) {
        throw new Error(`Polity not found: ${name}`);
      }
      if (interlocutors.some(p => p.id === resolution.polityId)) continue;

      const polityRegions = Array.from(this.ctx.regions().values()).filter(r => r.owner === resolution.polityId);
      const displayName = this.ctx.publicPolityName(resolution.polityId);
      const color = this.ctx.polityColor(resolution.polityId) || polityRegions[0]?.color || '#888888';
      interlocutors.push({ id: resolution.polityId, name: displayName, color, role: 'polity' });
    }

    if (interlocutors.length === 0) {
      throw new Error('Polity not found: nessun interlocutore valido');
    }

    const player = this.ctx.players()[0];
    const participants: ChatParticipant[] = [
      {
        id: playerPolityId,
        name: this.ctx.publicPolityName(playerPolityId),
        color: player?.color || '#667eea',
        role: 'player',
      },
      ...interlocutors,
    ];
    const participantIds = participants.map(p => p.id);

    // Ritentativo dello stesso evento/turno: restituisci la chat già creata.
    if (options.dedupeKey) {
      const existing = chatRepository.getChatByDedupeKey(this.ctx.gameId, options.dedupeKey);
      if (existing) return existing;
    }

    // Bozza ancora vuota: riaprila invece di crearne una nuova. La simulazione
    // crea sempre una discussione propria e non scrive nella bozza del giocatore.
    if (options.origin !== 'simulation') {
      const draft = chatRepository.getEmptyChatByParticipants(this.ctx.gameId, participantIds, options.subject);
      if (draft) return draft;
    }

    // Only replace the same topic: trade and security talks can coexist with the same nations.
    chatRepository.archiveChatsForParticipants(this.ctx.gameId, participantIds, undefined, options.subject);

    const primary = interlocutors[0];
    const displayName = interlocutors.length > 1
      ? interlocutors.map(p => p.name).join(' + ')
      : primary.name;

    return chatRepository.createChat({
      id: shortId(),
      gameId: this.ctx.gameId,
      polityId: primary.id,
      polityName: displayName,
      polityColor: primary.color,
      participants,
      subject: options.subject,
      dedupeKey: options.dedupeKey,
    });
  }

  /**
   * Apre i canali diplomatici richiesti dagli eventi applicati: ogni canale ha
   * già il messaggio d'apertura della controparte e non richiede LLM.
   */
  private simulationConversation(ids: string[], topic: string, threadId?: string): ChatRecord | null {
    const key = canonicalParticipantKey([this.ctx.playerPolityId(), ...ids]);
    const matches = (chat: ChatRecord) => chat.gameId === this.ctx.gameId && !chat.archived
      && canonicalParticipantKey(chat.participants.map(p => p.id)) === key;
    const hinted = threadId ? chatRepository.getChatById(threadId) : null;
    if (hinted && matches(hinted)) return hinted;
    const related = chatRepository.getChatsByGame(this.ctx.gameId)
      .find(chat => matches(chat) && sameDiplomaticTopic(chat.subject, topic));
    return related ? chatRepository.getChatById(related.id) : null;
  }

  openSimulationChats(
    starts: SimulationChatStart[] | undefined,
    options: {
      turn: number;
      fallbackDate: string;
      /** Batch contacts arrive when the jump ends; event dates stay in the chronicle. */
      deliveryDate?: string;
      simulationId?: string;
      events?: Array<{ headline: string; date: string; description?: string; reactions?: Array<{ actorId?: string; polityName?: string; note?: string }> }>;
      requireEventLink?: boolean;
      /** Confirmed player-action outcomes linked to committed event headlines. */
      playerActionEventHeadlines?: ReadonlySet<string>;
    },
  ): {
    /** Canali che portano un fatto nuovo: diventano voci di cronaca. */
    timelineEvents: TimelineEventRecord[];
    /**
     * Canali aperti come conseguenza di una reazione **già raccontata** nel
     * dispaccio dell'evento: esistono, ma non generano una seconda voce nello
     * stesso giorno. Il chiamante li ignora nella cronaca; il broadcast parte
     * comunque, così il giocatore riceve la notifica e trova il canale.
     */
    suppressedTimelineEvents: TimelineEventRecord[];
    /** Solo le richieste che hanno davvero aperto un canale. */
    acceptedStarts: SimulationChatStart[];
    broadcasts: Array<Record<string, unknown>>;
    participantPolityIds: Set<string>;
  } {
    const suppressedTimelineEvents: TimelineEventRecord[] = [];
    const acceptedStarts: SimulationChatStart[] = [];
    const timelineEvents: TimelineEventRecord[] = [];
    const broadcasts: Array<Record<string, unknown>> = [];
    const participantPolityIds = new Set<string>();
    const eventByHeadline = new Map(
      (options.events || []).map(event => [event.headline.trim().toLocaleLowerCase('it'), event] as const),
    );
    const opened = new Set<string>();
    const openedEvents = new Set<string>();
    const deliveredActors = new Map<string, Set<string>>();
    const resolver = this.ctx.buildResolvers().polities;

    for (const start of starts || []) {
      const eventHeadline = (start.eventHeadline || '').trim();
      const linkedEvent = eventHeadline
        ? eventByHeadline.get(eventHeadline.toLocaleLowerCase('it'))
        : undefined;
      if (options.requireEventLink && !linkedEvent) {
        console.warn('[GameSession] startChat ignorata: evento causale non applicato:', eventHeadline || '(mancante)');
        continue;
      }
      // Una crisi fra terzi non crea automaticamente una chat col giocatore:
      // il dispaccio deve coinvolgere esplicitamente la sua nazione.
      if (linkedEvent) {
        const playerId = this.ctx.playerPolityId();
        const playerName = this.ctx.publicPolityName(playerId).trim().toLocaleLowerCase('it');
        const source = `${linkedEvent.headline} ${linkedEvent.description || ''}`.toLocaleLowerCase('it');
        const playerMentioned = (playerName && source.includes(playerName))
          || source.includes(`[${playerId.toLocaleLowerCase('it')}]`);
        const playerActionLinked = options.playerActionEventHeadlines?.has(eventHeadline.toLocaleLowerCase('it')) ?? false;
        // `note` is the validated event's direct message to the player. Its
        // recipient need not be repeated literally in the narrative ("voi").
        // Only the internal reaction pathway may use this evidence, and the
        // exact note and sender must belong to this committed event.
        const initiator = resolver.resolve(start.polityName || start.participants?.[0] || '');
        const linkedDirectNote = start.alreadyNarrated && !!initiator && !initiator.isNew
          && linkedEvent.reactions?.some(reaction => reaction.note?.trim()
            && reaction.note.trim() === (start.message?.trim() || start.topic.trim())
            && resolver.resolve(reaction.actorId || reaction.polityName || '')?.polityId === initiator.polityId);
        if (!playerMentioned && !playerActionLinked && !linkedDirectNote) {
          console.warn('[GameSession] startChat ignorata: il giocatore non è coinvolto nel dispaccio:', eventHeadline);
          continue;
        }
      }

      const requestedNames = [...(Array.isArray(start.participants) ? start.participants : [])];
      if (start.polityName && !requestedNames.some(name =>
        name.toLocaleLowerCase('it') === start.polityName!.toLocaleLowerCase('it'))) {
        requestedNames.unshift(start.polityName);
      }
      const validPolityIds: string[] = [];
      for (const rawName of requestedNames) {
        const resolution = resolver.resolve(String(rawName || '').trim());
        if (!resolution || resolution.isNew || resolution.polityId === 'neutral'
            || resolution.polityId === this.ctx.playerPolityId()
            || validPolityIds.includes(resolution.polityId)) continue;
        validPolityIds.push(resolution.polityId);
        if (validPolityIds.length >= 8) break;
      }
      if (validPolityIds.length === 0) {
        console.warn('[GameSession] startChat ignorata: nessuna politia partecipante valida');
        continue;
      }
      // Crisi locali: una potenza lontana senza interesse documentato non
      // entra in una riunione né in una nota di comodo. Il filtro agisce solo
      // quando il mondo offre dati di adiacenza reali, così non svuota i mondi
      // senza confini registrati (fixture e test).
      if (this.ctx.hasGeographicAdjacency()) {
        // A validated event reaction is itself an authoritative reason for
        // that nation to be present. Headline-only text matching discarded
        // these NPCs even when the event's reaction listed them explicitly.
        const eventActors = (linkedEvent?.reactions || [])
          .map(reaction => resolver.resolve(reaction.actorId || reaction.polityName || '')?.polityId)
          .filter((id): id is string => !!id && id !== 'neutral');
        const relevant = this.ctx.crisisRelevantPolityIds(
          [linkedEvent?.headline || '', linkedEvent?.description || ''],
          eventActors,
        );
        const kept = validPolityIds.filter(id => relevant.has(id));
        if (kept.length === 0) {
          console.warn('[GameSession] startChat ignorata: partecipanti fuori dal teatro della crisi:', requestedNames.join(', '));
          continue;
        }
        if (kept.length < validPolityIds.length) {
          validPolityIds.length = 0;
          validPolityIds.push(...kept);
        }
      }

      const eventKey = eventHeadline.toLocaleLowerCase('it');
      const duplicateKey = [
        [...validPolityIds].sort().join('|'),
        eventKey,
      ].join('::');
      // One explicit conference per event; separate direct notes still reach
      // their bilateral threads unless that actor is already in the conference.
      const covered = deliveredActors.get(eventKey) || new Set<string>();
      if (opened.has(duplicateKey)
          || (!start.alreadyNarrated && eventKey && openedEvents.has(eventKey))
          || (start.alreadyNarrated && validPolityIds.every(id => covered.has(id)))) continue;
      const markDelivered = () => {
        opened.add(duplicateKey);
        validPolityIds.forEach(id => covered.add(id));
        deliveredActors.set(eventKey, covered);
        if (eventKey && !start.alreadyNarrated) openedEvents.add(eventKey);
      };

      try {
        const liveThread = this.simulationConversation(validPolityIds, start.topic, start.threadId)
          || (start.alreadyNarrated ? chatRepository.getActiveChatByParticipantIds(
            this.ctx.gameId, [this.ctx.playerPolityId(), ...validPolityIds],
          ) : null);
        if (start.closeThread && (!linkedEvent || !start.threadId || liveThread?.id !== start.threadId || !start.message?.trim())) {
          console.warn('[Diplomacy] Chiusura ignorata: servono evento, thread attivo corrispondente e nota conclusiva.');
          continue;
        }
        const chat = liveThread || this.ensureChat(validPolityIds, {
          dedupeKey: simulationThreadKey({
            simulationId: options.simulationId,
            turn: options.turn,
            eventHeadline,
            participantIds: validPolityIds,
          }),
          subject: this.ctx.publicText(start.topic).slice(0, 90),
          origin: 'simulation',
        });
        const initiatorId = validPolityIds[0];
        const sender = chat.participants.find(p => p.id === initiatorId && p.role === 'polity')
          || chat.participants.find(p => p.role === 'polity');
        if (!sender) continue;
        const gameDate = options.deliveryDate || linkedEvent?.date || options.fallbackDate;
        const topic = this.ctx.publicText(start.topic) || 'Consultazione diplomatica';
        // A direct note already quoted in the event must stay byte-identical;
        // explicit invitations instead use the model's own spoken opening.
        const opening = start.alreadyNarrated
          ? this.ctx.publicText(start.message) || topic
          : diplomaticOpeningText(topic, this.ctx.publicText(start.message));
        // Replayed SSE/checkpoints must not deliver the same dispatch twice
        // even when the reaction appended to a pre-existing bilateral thread.
        const existingMessages = chatRepository.getMessages(chat.id);
        const lastMessage = existingMessages[existingMessages.length - 1];
        const sameNote = (text: string) => text.replace(/\s+/g, ' ').trim();
        const repeatedPendingQuestion = !start.closeThread && start.kind !== 'ultimatum' && lastMessage?.role === 'polity' && lastMessage.senderName === sender.name
          && sameNote(lastMessage.content) === sameNote(opening);
        const alreadyDelivered = repeatedPendingQuestion || existingMessages.some(message =>
          message.role === 'polity' && message.turn === options.turn
          && message.gameDate === gameDate && message.senderName === sender.name
          && (message.content === opening || message.content === topic)
        );
        if (alreadyDelivered) {
          markDelivered();
          continue;
        }
        const firstMessage = chatRepository.addMessage(
          chat.id, 'polity', opening, options.turn, sender.name, gameDate,
        );
        if (start.closeThread) chatRepository.archiveChat(chat.id);
        const group = validPolityIds.length > 1;
        const openingByKind: Record<string, string> = {
          meeting: group ? 'convoca una riunione multilaterale' : 'chiede una riunione',
          summit: 'propone un vertice',
          negotiation: 'avvia un negoziato',
          conference: 'convoca una conferenza',
          ultimatum: 'apre un confronto su un ultimatum',
          technical: 'propone un tavolo tecnico',
          statement: 'invia una nota diplomatica',
        };
        const kind = start.kind || (group ? 'meeting' : 'negotiation');
        // Il canale contiene sempre anche il giocatore (serve a leggere e
        // rispondere), ma il dispaccio non deve far apparire la sua nazione
        // in un incontro fra terzi: elenchiamo solo i partecipanti NPC
        // realmente convocati.
        const npcParticipantNames = validPolityIds
          .map(id => this.ctx.publicPolityName(id))
          .filter((name): name is string => !!name && name !== this.ctx.publicPolityName(this.ctx.playerPolityId()));
        const participantsText = group && npcParticipantNames.length > 0
          ? `Alla riunione prendono parte ${npcParticipantNames.join(', ')}. `
          : '';
        const voce = {
          id: `chat-${firstMessage.id}`,
          date: gameDate,
          headline: start.closeThread ? `${sender.name} chiude la trattativa` : `${sender.name} ${openingByKind[kind] || openingByKind.negotiation}`,
          detail: `${eventHeadline ? `In seguito a «${this.ctx.publicText(eventHeadline)}». ` : ''}${participantsText}${sender.name} dichiara: ${firstMessage.content}`,
          source: 'diplomacy' as const,
          simulationId: options.simulationId,
          chatId: chat.id,
          speakerName: sender.name,
        };
        // La reazione è già nel blocco «Reazioni internazionali» del dispaccio:
        // la voce esiste ma non entra in cronaca (invariante I5). Un canale
        // chiesto dal modello, invece, è un fatto nuovo e resta una notizia.
        // L'invito era già narrato nell'evento causale: il canale non
        // aggiunge un secondo dispaccio che oscuri la cronaca.
        (linkedEvent || start.alreadyNarrated ? suppressedTimelineEvents : timelineEvents).push(voce);
        broadcasts.push({
          chatId: chat.id,
          polityId: chat.polityId,
          polityName: chat.polityName,
          participants: chat.participants,
          subject: chat.subject,
          senderName: sender.name,
          meetingKind: kind,
          archived: !!start.closeThread,
          eventHeadline: eventHeadline || undefined,
          message: firstMessage,
        });
        validPolityIds.forEach(id => participantPolityIds.add(id));
        markDelivered();
        if (!start.closeThread) acceptedStarts.push(start);
      } catch (error) {
        console.warn('[GameSession] startChat: impossibile aprire il canale diplomatico:', requestedNames, error);
      }
    }

    return { timelineEvents, suppressedTimelineEvents, acceptedStarts, broadcasts, participantPolityIds };
  }

  // ── Conversazione LLM (repliche, «lascia che parlino», reazioni NPC) ──────

  /**
   * Invia un messaggio del giocatore: salva il messaggio, chiede all'LLM
   * (meccanica 'chat') CHI risponde e COSA, salva la replica e la broadcasta.
   */
  async sendChatMessage(chatId: string, content: string): Promise<{
    message: ChatMessageRecord; reply: ChatMessageRecord; replies: ChatMessageRecord[]; continuationError?: string;
  }> {
    const chat = chatRepository.getChatById(chatId);
    if (!chat || chat.gameId !== this.ctx.gameId) {
      throw new Error(`Chat not found: ${chatId}`);
    }
    // F04 passo 3: durante un run la chat risponde 409 — nessuna scrittura
    // nel contesto già congelato (politica esplicita, non bozza silenziosa).
    this.ctx.assertNoActiveRun();
    const fence = this.ctx.fenceContext();

    // Cronaca PRIMA del nuovo messaggio del giocatore
    const history = chatRepository.getMessages(chatId)
      .map(m => ({ role: m.role === 'player' ? 'player' : (m.senderName || chat.polityName), content: m.content }));

    const player = this.ctx.players()[0];
    const message = chatRepository.addMessage(
      chatId,
      'player',
      content.trim(),
      this.ctx.currentTurn(),
      this.ctx.publicPolityName(this.ctx.playerPolityId()),
      this.ctx.currentDate(),
    );

    const reply = await this.generateChatReply(chat, history, content, 'reply', fence);
    // WS-JEV-W5 — SIDECAR: lo scambio entra nella memoria diplomatica (fatto
    // condiviso + viste). Best-effort: non lancia mai e non cambia la risposta.
    this.recordDiplomaticExchange(chat, content.trim(), reply);
    const replies = [reply];
    const delegates = chat.participants.filter(p => p.role !== 'player');
    // A collective proposal receives a short political exchange. An explicitly
    // addressed government answers alone. Never simulate the player's next words.
    if (delegates.length > 1 && addressedDelegations(content, delegates).length !== 1) {
      try {
        const updatedHistory = [...history, { role: 'player', content: content.trim() },
          { role: reply.senderName || chat.polityName, content: reply.content }];
        const response = await this.generateChatReply(chat, updatedHistory, '', 'auto', fence);
        this.recordDiplomaticExchange(chat, reply.content, response, reply.senderName);
        replies.push(response);
      } catch (error) {
        this.ctx.assertFenceValid(fence);
        console.warn('[Diplomacy] Second delegation could not complete its intervention:', error);
        return { message, reply, replies,
          continuationError: 'La prima risposta è stata ricevuta; un’altra delegazione non ha completato il suo intervento. Puoi usare Prosegui dialogo.' };
      }
    }
    return { message, reply, replies };
  }

  /**
   * WS-JEV-W5 — La trattativa tra il giocatore e una nazione diventa memoria
   * condivisa (chiave ordinata) e due viste di percezione separate. Best-effort:
   * non lancia mai e non modifica lo stato deterministico.
   */
  private recordDiplomaticExchange(chat: ChatRecord, previousText: string, reply: ChatMessageRecord, previousSender?: string): void {
    try {
      // In auto mode the previous voice can be another NPC, never the player by implication.
      const previousSpeaker = diplomaticSpeaker(chat.participants, previousSender);
      const player = previousSpeaker?.id ?? this.ctx.playerPolityId();
      const speaker = diplomaticSpeaker(chat.participants, reply.senderName);
      const counterparty = speaker?.id ?? chat.polityId;
      if (!player || !counterparty || player === counterparty) return;
      const branchId = this.ctx.fenceContext().branchId;
      const playerName = previousSpeaker?.name ?? this.ctx.publicPolityName(player);
      const counterpartyName = speaker?.name ?? this.ctx.publicPolityName(counterparty);
      const matrix = this.matrix();
      const replyText = typeof reply.content === 'string' ? reply.content.trim() : '';
      ingestJevBatch(diplomaticMemoryInputs({
        gameId: this.ctx.gameId,
        branchId,
        gameDate: this.ctx.currentDate(),
        turn: this.ctx.currentTurn(),
        a: player,
        b: counterparty,
        eventType: 'diplomatic_exchange',
        text: `Trattativa${chat.subject ? ` «${chat.subject}»` : ''} tra ${playerName} e ${counterpartyName}. ${previousText ? `${playerName}: ${previousText}. ` : ''}${counterpartyName}: ${replyText}`,
        sourceEventId: `chat:${chat.id}:${reply.id}`,
        views: [
          { observer: player, subject: counterparty, text: `${playerName} verso ${counterpartyName}: ${matrix.get(player, counterparty)}.` },
          { observer: counterparty, subject: player, text: `${counterpartyName} verso ${playerName}: ${matrix.get(counterparty, player)}.` },
        ],
      }));
    } catch (error) {
      console.warn('[JEV] scambio diplomatico non registrato:', error);
    }
  }

  /**
   * «Lascia che parlino»: le nazioni della chat proseguono la trattativa tra
   * loro per un numero limitato di repliche, senza intervento del giocatore.
   */
  async continueChat(
    chatId: string,
    exchanges: number = 2,
    options: { replyToLastPlayer?: boolean } = {},
  ): Promise<{ replies: ChatMessageRecord[] }> {
    const chat = chatRepository.getChatById(chatId);
    if (!chat || chat.gameId !== this.ctx.gameId) {
      throw new Error(`Chat not found: ${chatId}`);
    }
    // F04 passo 3: come per `sendChatMessage`, durante un run (anche in pausa)
    // la politica è 409 ESPLICITO prima di generare: nessuna scrittura nel
    // contesto congelato e nessuna chiamata al provider sprecata.
    this.ctx.assertNoActiveRun();

    const replies: ChatMessageRecord[] = [];
    const rounds = Math.max(1, Math.min(exchanges, 4));
    const fence = this.ctx.fenceContext();

    // P0.1a — Ripresa di una nota registrata rimasta senza replica: si
    // risponde all'ULTIMA nota del giocatore in modalità replica (testo esatto,
    // delegazione interpellata), senza rispedire nulla. Se l'ultima riga non è
    // del giocatore la replica è già arrivata: nessuna nuova generazione, si
    // riconcilia soltanto la cronologia (un `auto` qui inventerebbe un dialogo
    // non richiesto).
    const stored = chatRepository.getMessages(chatId);
    const last = stored[stored.length - 1];
    if (options.replyToLastPlayer && (last?.role !== 'player' || !last.content.trim())) {
      return { replies: [] };
    }
    if (options.replyToLastPlayer) {
      const history = stored.slice(0, -1)
        .map(m => ({ role: m.role === 'player' ? 'player' : (m.senderName || chat.polityName), content: m.content }));
      const reply = await this.generateChatReply(chat, history, last.content, 'reply', fence);
      this.recordDiplomaticExchange(chat, last.content, reply);
      return { replies: [reply] };
    }

    for (let i = 0; i < rounds; i++) {
      const history = chatRepository.getMessages(chatId)
        .map(m => ({ role: m.role === 'player' ? 'player' : (m.senderName || chat.polityName), content: m.content }));
      const reply = await this.generateChatReply(chat, history, '', 'auto', fence);
      const previous = history[history.length - 1];
      this.recordDiplomaticExchange(chat, previous?.content || '', reply, previous?.role);
      replies.push(reply);
    }
    return { replies };
  }

  /**
   * SIDE-CAR: history is read synchronously from cache and NEVER awaits a provider
   * call. A missing background is simply absent, so cancellation, fence capture and
   * the single-call contract of chat/reaction are byte-for-byte unchanged.
   */
  private historicalContext(polityId: string, query: string): string {
    const baselines = this.ctx.historicalBaselinesCached?.(this.ctx.playerPolityId(), polityId) ?? [];
    return [...baselines.map(baseline => `[${baseline.polityId === polityId ? 'OWN' : 'COUNTERPARTY'} HISTORICAL BASELINE — ${baseline.countryName} (${baseline.polityId}) — prima di ${baseline.startDate}]\n${historicalBaselineExcerpt(baseline.historicalBackground, query)}`),
      `[CURRENT VERIFIED STATE]\nRelazione corrente di ${polityId} con ${this.ctx.playerPolityId()}: ${this.matrix().get(polityId, this.ctx.playerPolityId())}.`,
      '[RELATIONSHIP / GAME HISTORY] Gli scambi, gli eventi recenti e gli impegni forniti sono la storia alternativa: prevalgono sul passato reale. Usa il passato per capire sensibilità e obiettivi, non per correggere la partita.',
      HISTORICAL_BASELINE_RULE].join('\n\n');
  }

  /**
   * Chiama l'LLM per la prossima battuta della chat (reply o auto), la salva
   * e la broadcasta via SSE.
   */
  private async generateChatReply(
    chat: ChatRecord,
    history: { role: string; content: string }[],
    playerMessage: string,
    mode: 'reply' | 'auto' | 'reaction',
    fence?: DiplomacyFence,
  ): Promise<ChatMessageRecord> {
    const polityParticipants = chat.participants.filter(
      p => p.role !== 'player' && p.id !== this.ctx.playerPolityId()
    );
    if (polityParticipants.length === 0) {
      polityParticipants.push({
        id: chat.polityId,
        name: chat.polityName,
        color: chat.polityColor,
        role: 'polity',
      });
    }

    const memoryQuery = `${chat.subject || ''} ${playerMessage || history[history.length - 1]?.content || ''}`.trim();
    const participantsVars = this.chatParticipantVarsFor(chat, memoryQuery, history[history.length - 1]?.role);

    const lastSpeaker = history[history.length - 1]?.role;
    const addressed = mode === 'reply' ? addressedDelegations(playerMessage, polityParticipants) : [];
    const candidates = addressed.length === 1 ? participantsVars.filter(p => p.name === addressed[0])
      : mode === 'auto' && participantsVars.length > 1
        ? participantsVars.filter(p => p.name !== lastSpeaker) : participantsVars;
    let speakerName = candidates[0].name;
    if (candidates.length > 1) {
      const nextSpeakerPrompt = buildNextSpeakerPrompt({
        playerPolityName: this.ctx.publicPolityName(this.ctx.playerPolityId()),
        participantNames: candidates.map(p => p.name),
        history,
        playerMessage,
        mode: mode === 'reaction' ? 'auto' : mode,
      });
      try {
        const selection = await this.ctx.llm.generate(
          'chat',
          'Seleziona il prossimo interlocutore diplomatico. Rispondi soltanto con JSON {"speaker"}.',
          nextSpeakerPrompt,
          { temperature: 0.15, maxTokens: 120 },
        );
        speakerName = parseNextSpeakerResponse(
          selection.content,
          candidates.map(p => p.name),
          speakerName,
        );
      } catch (error) {
        // La selezione è ausiliaria: se un modello free la salta, il primo
        // partecipante valido può comunque rispondere senza perdere la chat.
        console.warn('[GameSession] Selezione interlocutore non disponibile; uso il fallback canonico:', error);
      }
    }
    const respondingParticipant = participantsVars.find(p => p.name === speakerName) || participantsVars[0];
    const recentEvents = diplomaticEventContext({ date: this.ctx.currentDate(), results: this.ctx.results(),
      names: [this.ctx.publicPolityName(this.ctx.playerPolityId()), ...participantsVars.map(p => p.name)] });
    const prompt = buildChatPrompt({
      playerPolityName: this.ctx.publicPolityName(this.ctx.playerPolityId()),
      participants: participantsVars,
      respondingParticipant,
      worldContext: this.ctx.worldBasePrompt() || 'Storia alternativa',
      simulationRules: this.ctx.worldSimulationRules() || '',
      mapContext: this.buildChatMapContext([respondingParticipant.polityId, ...polityParticipants.map(p => p.id)]),
      difficultyContext: difficultyPromptBlock(this.ctx.difficulty()),
      date: this.ctx.currentDate(),
      recentEvents,
      history,
      playerMessage,
      mode,
      subject: chat.subject,
    }) + '\n\n' + (respondingParticipant.diplomaticSituation ?? '')
      + '\n\n' + this.historicalContext(respondingParticipant.polityId, playerMessage);

    const response = await this.ctx.llm.generate(
      'chat',
      `Interpreta ${speakerName} in una trattativa storica: voce del suo governo in prima persona plurale, mai un elenco di fatti. Rispondi in italiano e SOLO con JSON {"message"}.`,
      prompt,
      { temperature: 0.7, maxTokens: 900 },
    );
    let messageText = parseChatResponse(response.content).message;
    // P0.1a — Un solo tentativo breve quando la replica non è utilizzabile:
    // un involucro tagliato non diventa mai una battuta. Il fence è ricontrollato
    // PRIMA della seconda chiamata e prima della scrittura/broadcast.
    if (!messageText) {
      if (fence) this.ctx.assertFenceValid(fence);
      const retry = await this.ctx.llm.generate(
        'chat',
        `Ripeti in italiano una replica diplomatica breve e completa. Rispondi SOLO con JSON {"message"}.`,
        `${prompt}\n\n[RIPETI LA REPLICA]\nLa risposta precedente non era utilizzabile: era tagliata o non conteneva un messaggio leggibile. Scrivi di nuovo la replica in italiano, breve e completa (1–3 frasi), senza testo fuori dall'oggetto JSON:\n{"message":"<replica breve e completa>"}`,
        { temperature: 0.3, maxTokens: 300 },
      );
      messageText = parseChatResponse(retry.content).message;
    }
    if (!messageText) {
      throw new LLMContractError('la controparte non ha prodotto una replica leggibile', { mechanic: 'chat' });
    }
    // F04 passo 3: verifica del fence PRIMA della scrittura — una risposta
    // tardiva (run partito, restore con ramo nuovo, revisione cambiata) non
    // muta il ramo nuovo né broadcasta nulla.
    if (fence) this.ctx.assertFenceValid(fence);
    const reply = chatRepository.addMessage(
      chat.id,
      'polity',
      messageText,
      this.ctx.currentTurn(),
      speakerName,
      this.ctx.currentDate(),
    );

    this.ctx.broadcast('chat_message', {
      chatId: chat.id,
      polityId: chat.polityId,
      polityName: chat.polityName,
      participants: chat.participants,
      subject: chat.subject,
      senderName: speakerName,
      message: reply,
    });

    return reply;
  }

  /**
   * Variabili prompt dei partecipanti NPC di una chat: stato materiale
   * (regioni, popolazione, PIL, forza) + personalità. Condivisa da repliche
   * normali e reazioni automatiche agli ordini.
   */
  private chatParticipantVarsFor(chat: ChatRecord, query = chat.subject || '', previousSender?: string) {
    const polityParticipants = chat.participants.filter(
      p => p.role !== 'player' && p.id !== this.ctx.playerPolityId()
    );
    if (polityParticipants.length === 0) {
      polityParticipants.push({
        id: chat.polityId,
        name: chat.polityName,
        color: chat.polityColor,
        role: 'polity',
      });
    }
    const allRegions = Array.from(this.ctx.regions().values());
    const accounts = WorldStateEngine.accounts(allRegions, this.ctx.worldStateOptions());
    const playerMilitary = this.ctx.nationalEffectiveMilitaryPower(this.ctx.playerPolityId(), accounts);
    return polityParticipants.map(p => {
      const owned = allRegions.filter(r => r.owner === p.id);
      const population = owned.reduce((sum, r) => sum + (r.population || 0), 0);
      const gdp = owned.reduce((sum, r) => sum + (r.gdp || 0), 0);
      const military = owned.reduce((sum, r) => sum + (r.militaryPower || 0), 0);
      const effectiveMilitary = this.ctx.nationalEffectiveMilitaryPower(p.id, accounts);
      const relationship = this.matrix().get(p.id, this.ctx.playerPolityId());
      const profile = strategicProfileForPolity(p.id);
      const hostileNeighbours = this.ctx.hostileNeighbourCount(p.id);
      const allRelations = [...new Set(Array.from(this.ctx.regions().values()).map(region => region.owner))]
        .filter(owner => owner && owner !== 'neutral' && owner !== p.id)
        .map(owner => this.matrix().get(p.id, owner));
      const priorities = currentStrategicPriorities(profile, {
        relationshipToPlayer: relationship,
        hostileNeighbours,
        hostileActors: allRelations.filter(value => value === 'hostile').length,
        alliedActors: allRelations.filter(value => value === 'ally').length,
        militaryPower: effectiveMilitary,
        playerMilitaryPower: playerMilitary,
        monthlyBalance: accounts[p.id]?.monthlyBalance,
        stability: accounts[p.id]?.stability,
        socialTension: accounts[p.id]?.socialTension,
        warEffort: accounts[p.id]?.warEffort,
      });
      const memory = this.ctx.recentStrategicMemory(p.id, 2);
      // WS-JEV-W5 — La memoria diplomatica entra nel briefing del colloquio:
      // fatto condiviso e percezione di questa nazione, tenuti separati.
      // Best-effort: un problema di memoria non deve far fallire la risposta.
      try {
        const previous = diplomaticSpeaker(chat.participants, previousSender);
        const subjects = [...new Set([this.ctx.playerPolityId(), previous?.id])]
          .filter((id): id is string => !!id && id !== p.id);
        for (const subject of subjects) {
          const diplomatic = getDiplomaticMemory({
            gameId: this.ctx.gameId,
            branchId: this.ctx.fenceContext().branchId,
            observer: p.id, subject, query,
            maxTokens: Math.floor(1_800 / subjects.length),
            asOf: { gameDate: this.ctx.currentDate(), turn: this.ctx.currentTurn() },
          });
          const jev = [diplomatic.shared.text, diplomatic.view.text].filter(Boolean).join('\n');
          if (jev) memory.push(jev);
        }
      } catch (error) {
        console.warn('[JEV] memoria diplomatica non disponibile per il colloquio:', error);
      }
      // GAMEPLAY-LONG: la chat resta coerente con la strategia in corso: la
      // controparte non cambia obiettivi a ogni messaggio.
      const agenda = this.ctx.strategicAgenda?.(p.id) ?? '';
      // GAMEPLAY-LONG: gli accordi non si dimenticano fra un messaggio e l'altro.
      const commitments = this.ctx.commitmentsForPolity?.(p.id) ?? '';
      // WS-GOV-NARRATIVE-CONTEXT-COMPILER fase 2 — la posizione di governo
      // dell'NPC, deterministica e senza chiamate: precede i dati verificati.
      const counterpartyName = this.ctx.publicPolityName(this.ctx.playerPolityId());
      const diplomaticSituation = compileDiplomaticSituation({
        countryName: p.name, counterpartyName, relationship, priorities,
        recentMemory: memory, agenda, commitments, hostileNeighbours,
      });
      return {
        polityId: p.id,
        name: p.name,
        relationship,
        diplomaticSituation,
        delegationRelations: polityParticipants.filter(other => other.id !== p.id)
          .map(other => `${other.name}: ${this.matrix().get(p.id, other.id)}`).join('; '),
        personality: `${profile.personality}; dottrina ${profile.doctrine}; stile ${profile.negotiationStyle}`,
        interests: [
          `ciò che conta di più in questo periodo: ${priorities.join('; ')}`,
          `ciò che non sei disposto ad accettare: ${profile.redLines.join('; ')}`,
          `ciò che ricordi della controparte: ${memory.length ? memory.join(' | ') : 'nessun precedente specifico registrato'}`,
          `obiettivo che stai perseguendo: ${agenda || 'nessun obiettivo attivo'}`,
          `impegni in vigore da onorare: ${commitments || 'nessuno registrato'}`,
          `[valutazione interna riservata: guida le tue decisioni e non compare mai nelle tue parole, nemmeno per parafrasi] propensione alla forza ${Math.round(profile.aggression * 100)}%; rischio ${profile.riskTolerance}/100; affidabilità verso gli impegni ${profile.allianceReliability}/100; capacità: ${owned.length} regioni, popolazione ${population}, PIL ${gdp}, potenza militare effettiva ${effectiveMilitary} (nominale ${military})`,
        ].join('\n'),
      };
    });
  }

  /** Risposta minima e prudente quando il modello free non produce una nota.
   * Non concede, rifiuta o inventa contromisure: rende visibile che la
   * controparte ha ricevuto l'iniziativa e conserva la propria priorità. */
  private persistNpcReactionFallback(
    polityId: string,
    input: { turn?: number; date?: string },
  ): void {
    try {
      const owned = Array.from(this.ctx.regions().values()).filter(region => region.owner === polityId);
      if (!owned.length) return;
      const displayName = this.ctx.publicPolityName(polityId);
      const profile = strategicProfileForPolity(polityId);
      const priority = currentStrategicPriorities(profile, {
        relationshipToPlayer: this.matrix().get(polityId, this.ctx.playerPolityId()),
        hostileNeighbours: this.ctx.hostileNeighbourCount(polityId),
        militaryPower: this.ctx.nationalEffectiveMilitaryPower(polityId),
        playerMilitaryPower: this.ctx.nationalEffectiveMilitaryPower(this.ctx.playerPolityId()),
      })[0] || profile.baselinePriorities[0];
      const chat = chatRepository.getActiveChatByParticipantIds(this.ctx.gameId, [this.ctx.playerPolityId(), polityId]) || this.ensureChat([displayName], {
        dedupeKey: reactionThreadKey(polityId, input.turn ?? this.ctx.currentTurn()),
        origin: 'simulation',
      });
      const sender = chat.participants.find(participant => participant.role === 'polity')?.name || chat.polityName;
      const priorityText = priority.charAt(0).toLocaleLowerCase('it') + priority.slice(1);
      const content = `Il nostro governo prende atto degli sviluppi comunicati. Non consideriamo concluso alcun accordo e non assumiamo nuovi impegni senza una decisione verificabile; la nostra linea — ${priorityText} — resta invariata, e vi faremo conoscere la nostra decisione.`;
      const reply = chatRepository.addMessage(
        chat.id, 'polity', content, input.turn ?? this.ctx.currentTurn(), sender, input.date || this.ctx.currentDate(),
      );
      this.ctx.broadcast('chat_message', {
        chatId: chat.id,
        polityId: chat.polityId,
        polityName: chat.polityName,
        participants: chat.participants,
        subject: chat.subject,
        senderName: sender,
        message: reply,
        reaction: true,
        degraded: true,
      });
    } catch (error) {
      console.warn('[GameSession] Anche il fallback di reazione NPC è fallito:', polityId, error);
    }
  }

  /**
   * Reazioni diplomatiche automatiche agli ordini del giocatore.
   *
   * Dopo un turno con ordini, le politie NPC direttamente interessate
   * (cambi di relazione, trasferimenti territoriali, oppure un vicino
   * ostile come fallback) prendono posizione con un messaggio ufficiale
   * nella chat diplomatica: la nota è persistita e broadcastata via SSE
   * (badge «Diplomazia» + cronaca), così l'ordine produce non solo notizie
   * ma anche reazioni visibili.
   *
   * Fire-and-forget: il turno è già committato; un errore LLM non lo tocca.
   * Limite fallback: massimo 4 reazioni per turno (solo controparti riconosciute).
   */
  async generateNpcReactions(input: {
    actionTexts: string[];
    eventHeadlines: string[];
    candidatePolityIds: string[];
    turn?: number;
    date?: string;
  }): Promise<void> {
    if (input.actionTexts.length === 0 && input.eventHeadlines.length === 0) return;
    const candidates = input.candidatePolityIds
      .filter(id => id && id !== this.ctx.playerPolityId() && id !== 'neutral')
      .filter((id, index, all) => all.indexOf(id) === index)
      .filter(id => Array.from(this.ctx.regions().values()).some(r => r.owner === id))
      .slice(0, 4);
    if (candidates.length === 0) return;

    const playerPolityName = this.ctx.publicPolityName(this.ctx.playerPolityId());
    const reactionBrief = [
      input.actionTexts.length > 0
        ? `Ordini resi pubblici da ${playerPolityName} in questo turno: ${input.actionTexts.join(' | ')}`
        : '',
      input.eventHeadlines.length > 0
        ? `Eventi del periodo: ${input.eventHeadlines.slice(0, 8).join('; ')}`
        : '',
    ].filter(Boolean).join('\n');

    for (const polityId of candidates) {
      try {
        const owned = Array.from(this.ctx.regions().values()).filter(r => r.owner === polityId);
        if (owned.length === 0) continue;
        // Stessa convenzione di ensureChat: nome nazionale dal registro ISO
        // per i mondi provinciali, nome della regione per le politie singole.
        const displayName = this.ctx.publicPolityName(polityId);
        const reactionSubject = (input.eventHeadlines[0] || input.actionTexts[0] || '').trim().slice(0, 90);
        const chat = this.simulationConversation([polityId], reactionSubject) || this.ensureChat([displayName], {
          dedupeKey: reactionThreadKey(polityId, input.turn ?? this.ctx.currentTurn()),
          subject: reactionSubject || undefined,
          origin: 'simulation',
        });
        const sender = chat.participants.find(p => p.role === 'polity')?.name || chat.polityName;
        const history = chatRepository.getMessages(chat.id)
          .map(m => ({ role: m.role === 'player' ? 'player' : (m.senderName || chat.polityName), content: m.content }));
        const participantsVars = this.chatParticipantVarsFor(chat);
        const responding = participantsVars.find(p => p.name === sender) || participantsVars[0];
        if (!responding) continue;

        const prompt = buildChatPrompt({
          playerPolityName,
          participants: participantsVars,
          respondingParticipant: responding,
          worldContext: this.ctx.worldBasePrompt() || 'Storia alternativa',
          simulationRules: this.ctx.worldSimulationRules() || '',
          mapContext: this.buildChatMapContext([polityId]),
          difficultyContext: difficultyPromptBlock(this.ctx.difficulty()),
          date: input.date || this.ctx.currentDate(),
          recentEvents: input.eventHeadlines.slice(0, 8),
          history,
          playerMessage: reactionBrief,
          mode: 'reaction',
        }) + '\n\n' + (responding.diplomaticSituation ?? '')
          + '\n\n' + this.historicalContext(polityId, reactionBrief);
        const response = await this.ctx.llm.generate(
          'chat',
          `Interpreta ${sender} in una trattativa storica: voce del suo governo in prima persona plurale, mai un elenco di fatti. Rispondi in italiano e SOLO con JSON {"message"}.`,
          prompt,
          { temperature: 0.7 },
        );
        const parsed = parseChatResponse(response.content);
        if (!parsed.message) {
          // Le reazioni non spendono una seconda chiamata: il fallback
          // deterministico del catch resta l'unica risposta possibile.
          throw new LLMContractError('la reazione non contiene un messaggio leggibile', { mechanic: 'chat' });
        }
        const reply = chatRepository.addMessage(
          chat.id,
          'polity',
          parsed.message,
          input.turn ?? this.ctx.currentTurn(),
          sender,
          input.date || this.ctx.currentDate(),
        );
        this.ctx.broadcast('chat_message', {
          chatId: chat.id,
          polityId: chat.polityId,
          polityName: chat.polityName,
          participants: chat.participants,
          subject: chat.subject,
          senderName: sender,
          message: reply,
          reaction: true,
        });
        console.log('[GameSession] NPC reaction generated by', sender);
      } catch (e) {
        console.warn('[GameSession] NPC reaction failed for', polityId, e);
        this.persistNpcReactionFallback(polityId, input);
      }
    }
  }

  /** Keep the governments at the table ahead of unrelated map entries. */
  private buildChatMapContext(participantIds: string[]): string {
    const byOwner = new Map<string, DiplomacyRegion[]>();
    for (const region of this.ctx.regions().values()) {
      if (region.owner === 'neutral') continue;
      if (!byOwner.has(region.owner)) byOwner.set(region.owner, []);
      byOwner.get(region.owner)!.push(region);
    }
    const lines: string[] = [];
    for (const id of new Set([this.ctx.playerPolityId(), ...participantIds])) {
      const regions = byOwner.get(id);
      if (!regions?.length) continue;
      lines.push(`${this.ctx.publicPolityName(id)}: ${regions.slice(0, 8).map(r => r.name).join(', ')}${regions.length > 8 ? ', altri territori' : ''}`);
    }
    return lines.join('\n');
  }

  /** Trascritti delle chat recenti per il prompt di simulazione (le trattative contano). */
  buildChatTranscripts(): string {
    const conversations = chatRepository.getChatsByGame(this.ctx.gameId)
      .map(chat => ({ chat, messages: chatRepository.getMessages(chat.id) }))
      .filter(item => item.messages.length);
    // Old unanswered questions remain visible to the simulation; read/unread is
    // a UI notification and must never be mistaken for a political response.
    conversations.sort((a, b) => {
      const left = a.messages[a.messages.length - 1], right = b.messages[b.messages.length - 1];
      return Number(right.role === 'polity') - Number(left.role === 'polity')
        || (left.gameDate || '').localeCompare(right.gameDate || '');
    });
    return conversations.slice(0, 12).map(({ chat, messages }) => {
      const last = messages[messages.length - 1];
      const state = last.role === 'polity' ? 'IN ATTESA della risposta del giocatore; silenzio non equivale a consenso o rifiuto'
        : 'La dichiarazione del giocatore richiede un seguito coerente';
      const lines = messages.slice(-3).map(m => {
        const text = m.content.length <= 600 ? m.content : `${m.content.slice(0, 295)} […] ${m.content.slice(-300)}`;
        return `${m.gameDate || 'Data non registrata'} — ${m.role === 'player' ? this.ctx.publicPolityName(this.ctx.playerPolityId()) : m.senderName || chat.polityName}: ${text}`;
      });
      return `[Trattativa aperta threadId=${chat.id}; oggetto=${chat.subject || 'Consultazione'}; interlocutori=${chat.polityName}]\n${state}. Ultimo intervento: ${last.gameDate || 'data non registrata'}; data attuale: ${this.ctx.currentDate()}.\n${lines.join('\n')}\nPer sviluppi di questa questione usa lo stesso threadId e gli stessi partecipanti, senza ripetere l'invito.`;
    }).join('\n\n');
  }
}
