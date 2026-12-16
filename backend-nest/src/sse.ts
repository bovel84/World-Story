/**
 * World Story — SSE (Server-Sent Events)
 * ====================================
 * Real-time event streaming for game updates
 */

import { Response } from 'express';

export interface SSEClient {
  id: string;
  response: Response;
}

export type SSEEventType =
  | 'connected'
  | 'turn_start'
  | 'turn_progress'
  | 'turn_complete'
  | 'autosave_failed'
  | 'council_proposals_failed'
  | 'generating_narration'
  | 'processing_npcs_complete'
  | 'world_event'
  | 'narration_generated'
  | 'llm_progress'
  | 'jump_event'
  | 'simulation_no_event'
  | 'action_voided'
  | 'chat_message'
  | 'advisor_proactive'
  | 'game_over'
  | 'error'
  | 'ping';

export interface SSEEvent {
  type: SSEEventType;
  data: any;
  timestamp: number;
}

// In-memory client registry (per-game)
const gameClients = new Map<string, Set<SSEClient>>();

export function addSSEClient(gameId: string, client: SSEClient): void {
  if (!gameClients.has(gameId)) {
    gameClients.set(gameId, new Set());
  }
  gameClients.get(gameId)!.add(client);
  console.log(`[SSE] Client connected to game ${gameId}. Total clients: ${gameClients.get(gameId)!.size}`);
}

export function removeSSEClient(gameId: string, clientId: string): void {
  const clients = gameClients.get(gameId);
  if (clients) {
    for (const client of clients) {
      if (client.id === clientId) {
        clients.delete(client);
        console.log(`[SSE] Client disconnected from game ${gameId}. Remaining: ${clients.size}`);
        break;
      }
    }
    if (clients.size === 0) {
      gameClients.delete(gameId);
    }
  }
}

/** True se c'è almeno un client collegato (per la simulazione live). */
export function hasClients(gameId: string): boolean {
  const clients = gameClients.get(gameId);
  return !!clients && clients.size > 0;
}

export function emitSSEEvent(gameId: string, event: SSEEvent): void {
  const clients = gameClients.get(gameId);
  if (!clients || clients.size === 0) {
    console.log(`[SSE] No clients for game ${gameId}, event dropped: ${event.type}`);
    return;
  }

  const message = `event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;

  for (const client of clients) {
    client.response.write(message);
  }
}

export function broadcastToGame(gameId: string, eventType: SSEEventType, data: any): void {
  emitSSEEvent(gameId, {
    type: eventType,
    data,
    timestamp: Date.now(),
  });
}
