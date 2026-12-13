/**
 * World Story — Game Store (Zustand)
 * ===============================
 */

import { create } from 'zustand';
import type { Game, World } from '../types';
import { normalizeGameWorld } from '../services/gameWorld';

export interface HistoryItem {
  turn: number;
  action: string;
  result: string;
  events?: string[];
  /**
   * DECISION-IMPACT: effetto misurabile che il motore ha attribuito a questa
   * decisione (addebito in tesoreria, copertura parziale, ordine annullato).
   * Assente quando l'ordine non è stato eseguito o per i turni riletti dal
   * server, che non conservano l'addebito per singolo ordine.
   */
  settlement?: {
    kind: 'charged' | 'partial' | 'unfunded';
    requestedMld: number;
    chargedMld: number;
    label: string;
  };
  outcomeStatus?: string;
  eventDetails?: Array<{
    id: string;
    date: string;
    headline: string;
    detail: string;
    source: 'world' | 'diplomacy';
    chatId?: string;
    speakerName?: string;
  }>;
  periodStart?: string;
  periodEnd?: string;
  date?: string;
}

export interface PendingAction {
  id: string;
  text: string;
}

export interface GeneratedWorld {
  date: string;
  countries: Record<string, any>;
  regions: Record<string, any>;
  playerCountryCode: string;
}

type GameUpdater = (game: Game | null) => Game | null;

interface GameState {
  // Core game state
  currentGame: Game | null;
  currentWorld: World | null;
  selectedRegion: string | null;
  history: HistoryItem[];
  pendingActions: PendingAction[];
  changedRegions: string[];

  // Template-based world generation
  generatedWorld: GeneratedWorld | null;
  selectedCountry: string | null;

  // Actions
  setCurrentGame: (game: Game | null | GameUpdater) => void;
  setCurrentWorld: (world: World | null) => void;
  setSelectedRegion: (regionId: string | null) => void;
  setHistory: (history: HistoryItem[]) => void;
  addHistory: (item: HistoryItem) => void;
  setPendingActions: (actions: PendingAction[]) => void;
  addPendingAction: (action: PendingAction) => void;
  removePendingAction: (id: string) => void;
  clearPendingActions: () => void;
  setChangedRegions: (regions: string[]) => void;
  addChangedRegion: (regionId: string) => void;
  clearChangedRegions: () => void;
  setGeneratedWorld: (world: GeneratedWorld | null) => void;
  setSelectedCountry: (countryCode: string | null) => void;

  // Computed
  reset: () => void;
}

const initialState = {
  currentGame: null,
  currentWorld: null,
  selectedRegion: null,
  history: [] as HistoryItem[],
  pendingActions: [] as PendingAction[],
  changedRegions: [] as string[],
  generatedWorld: null,
  selectedCountry: null,
};

export const useGameStore = create<GameState>((set) => ({
  ...initialState,

  setCurrentGame: (gameOrUpdater) => set((state) => ({
    currentGame: typeof gameOrUpdater === 'function'
      ? gameOrUpdater(state.currentGame)
      : gameOrUpdater
  })),
  // HTTP/save snapshots use an array; SSE checkpoints address regions by ID.
  // Normalize at the store boundary so no loading path can drop live deltas and
  // every path applies the world's authoritative polity names to the actual owner.
  setCurrentWorld: (world) => set(state => ({ currentWorld: normalizeGameWorld(world, state.currentWorld) })),
  setSelectedRegion: (regionId) => set({ selectedRegion: regionId }),

  setHistory: (history) => set({ history }),
  addHistory: (item) => set((state) => {
    // Il completamento SSE è una conferma del turno già ricevuto via HTTP.
    // Non duplicarlo, ma conserva i singoli ordini dello stesso lotto.
    if (item.action === 'Mossa' && state.history.some(existing =>
      existing.turn === item.turn
      && existing.periodEnd === item.periodEnd
      && (existing.eventDetails?.some(event =>
        item.eventDetails?.some(incoming => incoming.id === event.id)
      ) || false)
    )) {
      return state;
    }
    return { history: [...state.history, item] };
  }),

  setPendingActions: (actions) => set({ pendingActions: actions }),
  addPendingAction: (action) => set((state) => ({
    pendingActions: [...state.pendingActions, action]
  })),
  removePendingAction: (id) => set((state) => ({
    pendingActions: state.pendingActions.filter(a => a.id !== id)
  })),
  clearPendingActions: () => set({ pendingActions: [] }),

  setChangedRegions: (regions) => set({ changedRegions: regions }),
  addChangedRegion: (regionId) => set((state) => ({
    changedRegions: [...state.changedRegions, regionId]
  })),
  clearChangedRegions: () => set({ changedRegions: [] }),

  setGeneratedWorld: (world) => set({ generatedWorld: world }),
  setSelectedCountry: (countryCode) => set({ selectedCountry: countryCode }),

  reset: () => set(initialState),
}));
