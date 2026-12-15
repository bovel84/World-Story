/**
 * World Story — Diplomacy Panel Component
 * =====================================
 * Shows diplomatic relationships (allies/hostile/neutral) for the selected country.
 */

import React, { useEffect, useState } from 'react';
import { chatsApi, gameApi } from '../../services/api';
import { combinePolityNames } from '../../services/gameWorld';
import { useChatStore, useGameStore, useUIStore } from '../../stores';
import { useSimulationStore } from '../../stores/simulationRuntime';
import { findActiveBilateralChat } from './diplomaticChatNavigation';
import type { Region } from '../../types';
import { deriveDiplomacyPresence, type DiplomacyEntry } from './diplomacyPresence';

interface DiplomacyPanelProps {
  gameId: string;
  selectedRegionId?: string;
  playerPolityId: string;
  regions: Region[];
/** Cambia dopo ogni turno (currentTurn) — innesca il ricaricamento della matrice */
  refreshKey?: number | string;
}

interface RelationshipData {
  // Chiavi = polityId (codici paese per i template, 'player'/'ai-N' per mappe personalizzate)
  [polityId: string]: { [polityId: string]: string };
}

type RelationshipEntry = DiplomacyEntry;

const REL_COLOR: Record<string, string> = {
  ally: '#22c55e',
  hostile: '#ef4444',
  neutral: '#6b7280',
};

/** Colori dei TITOLI (testo): ≥ 4,5:1 sulla carta chiara; i pallini restano vivi. */
const REL_TEXT: Record<string, string> = {
  ally: '#1f5f3a',
  hostile: '#9f3028',
  neutral: '#4b5563',
};

const FLAG_EMOJI: Record<string, string> = {
  USA: '🇺🇸', RUS: '🇷🇺', CHN: '🇨🇳', GBR: '🇬🇧', FRA: '🇫🇷',
  DEU: '🇩🇪', JPN: '🇯🇵', IND: '🇮🇳', BRA: '🇧🇷', CAN: '🇨🇦',
  ITA: '🇮🇹', ESP: '🇪🇸', MEX: '🇲🇽', AUS: '🇦🇺', KOR: '🇰🇷',
  SAU: '🇸🇦', TUR: '🇹🇷', POL: '🇵🇱', NLD: '🇳🇱', BEL: '🇧🇪',
  SWE: '🇸🇪', NOR: '🇳🇴', DNK: '🇩🇰', FIN: '🇫🇮', AUT: '🇦🇹',
  CHE: '🇨🇭', PRT: '🇵🇹', GRC: '🇬🇷', CZE: '🇨🇿', HUN: '🇭🇺',
  ROU: '🇷🇴', BGR: '🇧🇬', UKR: '🇺🇦', KAZ: '🇰🇿', ARG: '🇦🇷',
  CHL: '🇨🇱', COL: '🇨🇴', PER: '🇵🇪', VEN: '🇻🇪', ECU: '🇪🇨',
  BOL: '🇧🇴', PRY: '🇵🇾', URY: '🇺🇾', GTM: '🇬🇹', CUB: '🇨🇺',
  HTI: '🇭🇹', DOM: '🇩🇴', HND: '🇭🇳', NIC: '🇳🇮', CRI: '🇨🇷',
  PAN: '🇵🇦', SLV: '🇸🇻', JAM: '🇯🇲', TTO: '🇹🇹', PRK: '🇰🇵',
  VNM: '🇻🇳', THA: '🇹🇭', IDN: '🇮🇩', MYS: '🇲🇾', PHL: '🇵🇭',
  PAK: '🇵🇰', BGD: '🇧🇩', IRN: '🇮🇷', IRQ: '🇮🇶', SYR: '🇸🇾',
  ISR: '🇮🇱', EGY: '🇪🇬', LBY: '🇱🇾', DZA: '🇩🇿', MAR: '🇲🇦',
  TUN: '🇹🇳', NGA: '🇳🇬', ZAF: '🇿🇦', ETH: '🇪🇹', KEN: '🇰🇪',
  GHA: '🇬🇭', AGO: '🇦🇴', MOZ: '🇲🇿', TZA: '🇹🇿', CMR: '🇨🇲',
  COD: '🇨🇩', SDN: '🇸🇩', SOM: '🇸🇴', YEM: '🇾🇪', AFG: '🇦🇫',
  MMR: '🇲🇲', KHM: '🇰🇭', LAO: '🇱🇦', MNG: '🇲🇳', NPL: '🇳🇵',
  LKA: '🇱🇰', AZE: '🇦🇿', GEO: '🇬🇪', ARM: '🇦🇲', BLR: '🇧🇾',
  MDA: '🇲🇩', LTU: '🇱🇹', LVA: '🇱🇻', EST: '🇪🇪', SRB: '🇷🇸',
  HRV: '🇭🇷', BIH: '🇧🇦', SVN: '🇸🇮', SVK: '🇸🇰', MKD: '🇲🇰',
  MNE: '🇲🇪', ALB: '🇦🇱', RWA: '🇷🇼', UZB: '🇺🇿', TKM: '🇹🇲',
  KGZ: '🇰🇬', TJK: '🇹🇯',
};

export const DiplomacyPanel: React.FC<DiplomacyPanelProps> = ({
  gameId,
  playerPolityId,
  regions,
  refreshKey,
}) => {
  const [relationships, setRelationships] = useState<RelationshipData | null>(null);
  // Nomi pubblici delle polity, dal motore: la relazione è per codice (`ITA`) e
  // il codice non è un nome. Prima il client lo risolveva con la provincia
  // capitale, e «ITA» diventava «Aosta».
  const [polityNames, setPolityNames] = useState<Record<string, string> | null>(null);
  const [loading, setLoading] = useState(true);
  const [relationshipError, setRelationshipError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [openingChatId, setOpeningChatId] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);

  const fetchRelationships = React.useCallback(async () => {
    setLoading(true);
    setRelationshipError(null);
    try {
      const data = await gameApi.getRelationships(gameId);
      if (!data || typeof data !== 'object' || !('relationships' in data)) {
        throw new Error('Risposta del server priva delle relazioni diplomatiche.');
      }
      // Il motore risponde `{ relationships, names }`; un server precedente
      // rispondeva con la sola matrice — in quel caso i nomi restano assenti e
      // il read model ripiega sul codice polity, mai sul nome di una città.
      const wrapped = data as unknown as {
        relationships?: RelationshipData | null;
        names?: Record<string, string> | null;
      };
      setRelationships(wrapped.relationships ?? {});
      // Stessa autorità del resto della partita: la risposta strutturata del
      // motore vince, `world.polityNames` copre le voci che non pubblica.
      // Senza nomi del mondo resta la forma legacy, oggetto vuoto compreso.
      setPolityNames(combinePolityNames(
        useGameStore.getState().currentWorld?.polityNames,
        wrapped.names,
      ) ?? wrapped.names ?? null);
    } catch (e) {
      console.error('[DiplomacyPanel] Failed to load relationships:', e);
      setRelationships(null);
      setRelationshipError(e instanceof Error ? e.message : 'Impossibile caricare le relazioni diplomatiche.');
    } finally {
      setLoading(false);
    }
  }, [gameId]);

  // Ricaricamento al cambio partita e dopo ogni turno (refreshKey = currentTurn).
  // Bug fix: in precedenza il pannello ascoltava l'evento window 'turn_complete', che
  // nessuno ha mai inviato, quindi la matrice non si aggiornava dopo i turni.
  useEffect(() => {
    fetchRelationships();
  }, [fetchRelationships, refreshKey]);

  // The national relationship matrix is always about the player's country, not
  // the selected province; a click must preserve existing bilateral history.
  const regionOwner = playerPolityId;
  if (!regionOwner || regionOwner === 'neutral') return null;

  const handleOpenChat = async (polityId: string) => {
    if (!polityId || polityId === playerPolityId || openingChatId || gameId.startsWith('local_')) return;
    setOpeningChatId(polityId);
    setChatError(null);
    const commandGeneration = useSimulationStore.getState().commandGeneration;
    try {
      // A new chat archives sibling threads on the server. Resume the existing
      // active bilateral conversation rather than silently losing its context.
      const { chats } = await chatsApi.list(gameId);
      const existing = findActiveBilateralChat(chats ?? [], playerPolityId, polityId);
      // The resolver accepts canonical polity IDs; province/country names are
      // presentation labels and must never be sent as participant identity.
      const chat = existing ?? (await chatsApi.create(gameId, [polityId])).chat;
      const { messages } = await chatsApi.messages(gameId, chat.id);
      const store = useChatStore.getState();
      if (store.gameId !== gameId || useSimulationStore.getState().commandGeneration !== commandGeneration) return;
      store.upsertChat(chat);
      store.setMessages(chat.id, messages ?? []);
      store.markRead(chat.id);
      store.setActiveChat(chat.id);
      store.setPanelTab('chats');
      store.setChatPanelVisible(true);
      useUIStore.getState().openModule('diplomacy');
      void store.refreshChats();
    } catch (error) {
      if (useChatStore.getState().gameId !== gameId
          || useSimulationStore.getState().commandGeneration !== commandGeneration) return;
      setChatError(error instanceof Error ? error.message : 'Non è stato possibile aprire la trattativa.');
    } finally {
      setOpeningChatId(null);
    }
  };

  const openDiplomaticWorkspace = () => {
    // The diplomatic desk must remain reachable even if the relations
    // read-model cannot be loaded (e.g. a temporarily unavailable endpoint).
    useChatStore.getState().setChatPanelVisible(true);
    useUIStore.getState().openModule('diplomacy');
  };

  if (!relationships) {
    return (
      <div className="diplomacy-panel">
        <div role="status" style={{ padding: 8 }}>
          {loading ? 'Caricamento diplomazia…' : 'Relazioni diplomatiche non disponibili.'}
        </div>
        {relationshipError && <p className="diplomacy-chat-error" role="alert">{relationshipError}</p>}
        {relationshipError && (
          <button type="button" className="btn-negotiate" onClick={() => void fetchRelationships()}>
            Riprova il caricamento
          </button>
        )}
        <button type="button" className="btn-negotiate"
          disabled={gameId.startsWith('local_')}
          onClick={openDiplomaticWorkspace}>
          Apri comunque le trattative diplomatiche →
        </button>
      </div>
    );
  }

  const presence = deriveDiplomacyPresence({ relationships, regionOwner, regions, names: polityNames });
  const entries: RelationshipEntry[] = [...presence.allies, ...presence.hostiles];
  entries.sort((a, b) => {
    const order = { ally: 0, hostile: 1 };
    return (order[a.relationship as keyof typeof order] ?? 2) - (order[b.relationship as keyof typeof order] ?? 2);
  });

  const allies = entries.filter(e => e.relationship === 'ally');
  const hostiles = entries.filter(e => e.relationship === 'hostile');

  const closeSelf = () => {
    // Chiude il modulo diplomazia tramite l'evento globale ascoltato da App
    window.dispatchEvent(new CustomEvent('ws:close-module', { detail: 'diplomacy' }));
  };

  return (
    <div className="diplomacy-panel" style={{ position: 'relative' }}>
      <button type="button" className="desk-close-x" onClick={closeSelf} aria-label="Chiudi pannello diplomazia" title="Chiudi">✕</button>
      <div className="diplomacy-header" onClick={() => setCollapsed(c => !c)} style={{ cursor: 'pointer' }}>
        <span>Relazioni estere</span>
        <span className="diplomacy-summary" title="Quadro letto dal motore">{presence.summary}</span>
        <span style={{ fontSize: 11, color: '#888' }}>{collapsed ? '▶' : '▼'}</span>
      </div>

      {!collapsed && (
        <div className="diplomacy-content">
          <button type="button" className="btn-negotiate"
            disabled={gameId.startsWith('local_')}
            onClick={openDiplomaticWorkspace}
            aria-label="Apri le chat diplomatiche con tutte le nazioni">
            Apri le trattative diplomatiche →
          </button>
          {allies.length === 0 && hostiles.length === 0 && (
            <div className="diplomacy-section">
              <div className="diplomacy-section-title" style={{ color: REL_TEXT.neutral }}>Nessuna alleanza o ostilità aperta</div>
              {presence.neutrals > 0 && (
                <div className="diplomacy-entry">
                  <span className="diplomacy-status-dot" style={{ backgroundColor: REL_COLOR.neutral }} />
                  <span>{presence.neutrals} {presence.neutrals === 1 ? 'partner neutrale' : 'partner neutrali'}</span>
                </div>
              )}
            </div>
          )}
          {chatError && <p role="alert" className="diplomacy-chat-error">{chatError}</p>}
          {allies.length > 0 && (
            <div className="diplomacy-section">
              <div className="diplomacy-section-title" style={{ color: REL_TEXT.ally }}>
                Alleati ({allies.length})
              </div>
              {allies.map(e => (
                <div key={e.id} className="diplomacy-entry">
                  <span className="diplomacy-status-dot" style={{ backgroundColor: REL_COLOR.ally }} />
                  {FLAG_EMOJI[e.id] && <span className="diplomacy-flag" aria-hidden="true">{FLAG_EMOJI[e.id]}</span>}
                  <span>{e.name}</span>
                  <button type="button" className="btn-negotiate"
                    disabled={!!openingChatId || gameId.startsWith('local_')}
                    onClick={() => void handleOpenChat(e.id)}
                    aria-label={`Apri trattativa diplomatica con ${e.name}`}>
                    {openingChatId === e.id ? 'Apertura…' : '💬 Trattative'}
                  </button>
                </div>
              ))}
            </div>
          )}

          {hostiles.length > 0 && (
            <div className="diplomacy-section">
              <div className="diplomacy-section-title" style={{ color: REL_TEXT.hostile }}>
                Nemici ({hostiles.length})
              </div>
              {hostiles.map(e => (
                <div key={e.id} className="diplomacy-entry">
                  <span className="diplomacy-status-dot" style={{ backgroundColor: REL_COLOR.hostile }} />
                  {FLAG_EMOJI[e.id] && <span className="diplomacy-flag" aria-hidden="true">{FLAG_EMOJI[e.id]}</span>}
                  <span>{e.name}</span>
                  <button type="button" className="btn-negotiate"
                    disabled={!!openingChatId || gameId.startsWith('local_')}
                    onClick={() => void handleOpenChat(e.id)}
                    aria-label={`Apri trattativa diplomatica con ${e.name}`}>
                    {openingChatId === e.id ? 'Apertura…' : '💬 Trattative'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default DiplomacyPanel;
