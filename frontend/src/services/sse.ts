/**
 * World Story — SSE Hook
 * ====================
 * React hook for SSE real-time updates
 */

import { useEffect, useRef, useCallback } from 'react';
import type { WorldEventPayload } from './dispatches';
import { withOwnerToken } from './ownerToken';
import { sseScopeAllows, type SSEScope } from './sseScope';

export type { SSEScope } from './sseScope';

export interface SSEEvent {
  type: string;
  data: any;
}

/**
 * Terminale di un turno.
 *
 * `simulationId` è additivo (PlaybackService): dichiara il run scaglionato
 * appena chiuso, così il client azzera **solo** la pausa esatta di quel gioco
 * e run. I server precedenti non lo inviano: in quel caso l'identità la
 * conferma la GET del run, mai il timing o un ref indovinato.
 */
export interface TurnCompletePayload {
  simulationId?: string;
  /** Campi del contratto esistente (turno, narrazione, regioni, ecc.): il
   *  client li legge come prima, senza una whitelist che li perda. */
  [key: string]: any;
}

interface UseSSEOptions {
  onTurnStart?: (data: any) => void;
  onTurnComplete?: (data: TurnCompletePayload) => void;
  onGeneratingNarration?: (data: any) => void;
  onLLMProgress?: (data: { mechanic: string; chars: number; eventsReady?: number }) => void;
  onJumpEvent?: (data: {
    index: number;
    total?: number;
    streaming?: boolean;
    /** Solo un checkpoint committato può aggiornare data e mappa. */
    checkpoint?: boolean;
    event: any;
    changedRegions?: any[];
    /** §9.3: ID canonico dell'evento applicato (dedup feed HTTP/SSE). */
    eventId?: string;
    /** Run che ha prodotto il checkpoint per-evento. */
    simulationId?: string;
    /** Ancora G22 del checkpoint mostrato. */
    checkpointId?: string;
    revision?: number;
    /** Il run resta in pausa: il giocatore decide sul checkpoint mostrato. */
    awaitingNext?: { remaining: number; destination: string };
    newDate?: string;
    newTurn?: number;
  }) => void;
  // Eventi committati: formato canonico a evento singolo o legacy aggregato.
  onWorldEvent?: (data: WorldEventPayload) => void;
  onActionVoided?: (data: { action: string; reason: string }) => void;
  // Fase 3: messaggio in arrivo da una chat diplomatica
  onChatMessage?: (data: {
    chatId: string;
    archived?: boolean;
    polityId: string;
    polityName: string;
    participants?: Array<{ id: string; name: string; color: string; role?: 'player' | 'polity' }>;
    meetingKind?: 'meeting' | 'summit' | 'negotiation' | 'conference' | 'ultimatum' | 'technical' | 'statement';
    eventHeadline?: string;
    senderName?: string;
    message: any;
  }) => void;
  // Fase 3: commento proattivo del consulente dopo il turno
  onAdvisorProactive?: (data: { content: string }) => void;
  onError?: (error: any) => void;
  onConnected?: () => void;
  /** La nazione è caduta: la partita è finita (rivolta, default, invasione). */
  onGameOver?: (data: { ending: any; turn?: number; date?: string }) => void;
  /** L'avanzamento è salvo, ma il salvataggio automatico è fallito. */
  onAutosaveFailed?: (data: { message?: string; build?: string }) => void;
}

export interface SSEScopeBinding {
  /** Ramo a cui questa connessione è legata; `null` finché non è noto. */
  branchId?: string | null;
  /** Proprietario vivo dell'interfaccia; `null` finché lo store non è pronto. */
  currentScope: () => SSEScope | null;
}

export function useSSE(gameId: string | null, options: UseSSEOptions, binding?: SSEScopeBinding) {
  const eventSourceRef = useRef<EventSource | null>(null);
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const bindingRef = useRef(binding);
  bindingRef.current = binding;
  const boundBranchId = binding?.branchId ?? null;

  const connect = useCallback(() => {
    if (!gameId) return;

    // Close existing connection
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
    }

    // Base URL API da env (senza hardcode), lo stesso di services/api.ts
    const apiBase = import.meta.env.VITE_API_URL || '/api';
    const url = withOwnerToken(`${apiBase}/games/${gameId}/events`);
    console.log('[SSE] Connecting to:', url);

    const eventSource = new EventSource(url);
    eventSourceRef.current = eventSource;

    // Il gioco e il ramo sono congelati alla connessione: un evento che arriva
    // dopo un restore (ramo nuovo) appartiene a un mondo abbandonato e non
    // può pubblicare notizie, lettori o pause. Vale anche per la vecchia
    // EventSource già chiusa: solo quella corrente pubblica.
    const boundScope: SSEScope = { gameId, branchId: boundBranchId };
    const canPublish = (): boolean => eventSourceRef.current === eventSource
      && (!bindingRef.current || sseScopeAllows(boundScope, bindingRef.current.currentScope()));
    const publish = (name: keyof UseSSEOptions, ...args: any[]): void => {
      if (!canPublish()) return;
      const handler = optionsRef.current[name] as ((...values: any[]) => void) | undefined;
      handler?.(...args);
    };

    eventSource.onopen = () => {
      if (!canPublish()) return;
      console.log('[SSE] Connected to game:', gameId);
      publish('onConnected');
    };

    eventSource.onerror = (error) => {
      if (eventSourceRef.current !== eventSource) return;
      if (bindingRef.current && !sseScopeAllows(boundScope, bindingRef.current.currentScope())) {
        eventSource.close();
        return;
      }
      console.error('[SSE] Error:', error);
      publish('onError', error);

      // Reconnect after 5 seconds
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
      }
      reconnectTimeoutRef.current = setTimeout(() => {
        // Una connessione sostituita o un ramo cambiato non riaprono nulla.
        if (eventSourceRef.current !== eventSource) return;
        console.log('[SSE] Reconnecting...');
        connect();
      }, 5000);
    };

    // Handle specific events
    eventSource.addEventListener('connected', (e) => {
      console.log('[SSE] Received connected event:', e);
    });

    eventSource.addEventListener('turn_start', (e) => {
      console.log('[SSE] Turn start:', e.data);
      try {
        const data = JSON.parse(e.data);
        publish('onTurnStart', data);
      } catch (err) {
        console.error('[SSE] Failed to parse turn_start:', err);
      }
    });

    eventSource.addEventListener('turn_complete', (e) => {
      console.log('[SSE] Turn complete:', e.data);
      try {
        const data = JSON.parse(e.data);
        publish('onTurnComplete', data);
      } catch (err) {
        console.error('[SSE] Failed to parse turn_complete:', err);
      }
    });

    eventSource.addEventListener('autosave_failed', (e) => {
      try {
        publish('onAutosaveFailed', JSON.parse(e.data));
      } catch (err) {
        console.error('[SSE] Failed to parse autosave_failed:', err);
      }
    });

    eventSource.addEventListener('world_event', (e) => {
      try {
        const data = JSON.parse(e.data);
        publish('onWorldEvent', data);
      } catch (err) {
        console.error('[SSE] Failed to parse world_event:', err);
      }
    });

    eventSource.addEventListener('generating_narration', (e) => {
      console.log('[SSE] Generating narration:', e.data);
      publish('onGeneratingNarration', {});
    });

    eventSource.addEventListener('processing_npcs_complete', (e) => {
      console.log('[SSE] NPCs processed:', e.data);
    });

    eventSource.addEventListener('narration_generated', (e) => {
      console.log('[SSE] Narration generated:', e.data);
    });

    eventSource.addEventListener('llm_progress', (e) => {
      try {
        const data = JSON.parse(e.data);
        publish('onLLMProgress', data);
      } catch (err) {
        console.error('[SSE] Failed to parse llm_progress:', err);
      }
    });

    eventSource.addEventListener('jump_event', (e) => {
      try {
        const data = JSON.parse(e.data);
        publish('onJumpEvent', data);
      } catch (err) {
        console.error('[SSE] Failed to parse jump_event:', err);
      }
    });

    eventSource.addEventListener('action_voided', (e) => {
      try {
        const data = JSON.parse(e.data);
        publish('onActionVoided', data);
      } catch (err) {
        console.error('[SSE] Failed to parse action_voided:', err);
      }
    });

    eventSource.addEventListener('ping', () => {
      // Keep-alive, no action needed
    });

    // Fase 3: chat diplomatiche + Consulente live
    eventSource.addEventListener('chat_message', (e) => {
      try {
        const data = JSON.parse(e.data);
        publish('onChatMessage', data);
      } catch (err) {
        console.error('[SSE] Failed to parse chat_message:', err);
      }
    });

    eventSource.addEventListener('advisor_proactive', (e) => {
      try {
        const data = JSON.parse(e.data);
        publish('onAdvisorProactive', data);
      } catch (err) {
        console.error('[SSE] Failed to parse advisor_proactive:', err);
      }
    });

    eventSource.addEventListener('game_over', (e) => {
      try {
        const data = JSON.parse(e.data);
        publish('onGameOver', data);
      } catch (err) {
        console.error('[SSE] Failed to parse game_over:', err);
      }
    });

  }, [gameId, boundBranchId]);

  useEffect(() => {
    connect();

    return () => {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
      }
    };
  }, [connect]);

  return {
    reconnect: connect,
  };
}
