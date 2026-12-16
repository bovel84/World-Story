/**
 * World Story — Fase 2: `GameScreen`
 * =================================
 * La vista della partita: HUD, rail dei moduli, mappa e desk. Era la funzione
 * `renderGame()` di `App.tsx` (~215 righe di JSX). Qui è un componente.
 *
 * Gli hook di gioco restano montati in `App` (devono sopravvivere al ritorno
 * alla landing per la ripresa di un salvataggio): questo componente riceve i
 * loro valori già calcolati come «bundle» tipizzati, mentre legge dagli store
 * Zustand tutto ciò che è già stato globale (gioco, UI, chat, bozza d'ordine).
 * Nessuna logica di gioco nuova: solo presentazione e selezione.
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Region } from '../../types';
import { selectTotalUnread, useActionsStore, useChatStore, useGameStore, useUIStore } from '../../stores';
import { useOrderDraftStore } from '../../stores/orderDraftStore';
import { useSimulationStore } from '../../stores/simulationRuntime';
import type { MapRegionFocusRequest } from '../Map/mapFocus';
import { regionIdsForFocus } from '../Map/mapFocus';
import { buildGovernmentVisualSnapshot, governmentVisualEpoch, governmentVisualRuntimeMatches, mapFocusFromVisual, mapLayerForVisual, type MapFocusVisual } from './governmentVisual';
import { useToast } from '../ui/ToastProvider';
import { deriveNationalContext } from './nationalContext';
import { councilPresence } from './governmentDossier';
import { deriveWorldPresence } from './worldPresence';
import { deriveStrategicBriefing } from './strategicBriefing';
import { deriveGameOpening, type GameOpeningBriefing as GameOpeningData } from './openingBriefing';
import type { OpeningDoor } from './GameOpeningBriefing';
import { markOpeningSeen } from './openingFlag';
import { useOpeningNarrative } from '../../hooks/useOpeningNarrative';
import { useIsMobile } from '../../hooks/useIsMobile';
import { deriveImpactAtDate } from './checkpointImpact';
import { CompactBriefing } from './CompactBriefing';
import type { NationSnapshot } from '../../hooks/useNationSnapshot';
import type { WorldTimeline } from '../../hooks/useWorldTimeline';
import type { Feed } from '../../hooks/useFeed';
import type { OrderQueue } from '../../hooks/useOrderQueue';
import type { SimulationPlayback } from '../../hooks/useSimulationPlayback';
import type { WorldAdvance } from '../../hooks/useWorldAdvance';
import type { ShellState } from '../../hooks/useShellState';
import { GameShell } from '../Shell/GameShell';
import { HudBar } from './HudBar';
import { NewsFlash } from './NewsFlash';
import { SimulationEventReader } from './SimulationEventReader';
import { buildEventLocationIndex, resolveEventLocation } from './eventLocation';
import {
  describeReaderPage, displayedFocusHighlights, displayedMapFocus, nextFocusIdentity, readerFocusKey,
  type ReaderFocusIdentity,
} from './eventReaderFocus';
import { GameMenu } from '../Shell/GameMenu';
import { CommandRail } from '../Shell/CommandRail';
// I pannelli ricchi restano fuori dal bundle della mappa finché non servono.
const DeskContent = lazy(() => import('../Shell/DeskContent').then(mod => ({ default: mod.DeskContent })));
const GovernmentOffice = lazy(() => import('./GovernmentOffice').then(mod => ({ default: mod.GovernmentOffice })));
const ProvinceInspector = lazy(() => import('../Shell/ProvinceInspector').then(mod => ({ default: mod.ProvinceInspector })));
const GameOpeningBriefing = lazy(() => import('./GameOpeningBriefing').then(mod => ({ default: mod.GameOpeningBriefing })));
import { GameMap } from './GameMap';
import { deriveRailItems } from './nationalContext';
import { countOpenQuestions } from './pressureWindow';
import { countTroubledUnits } from './operationalObjects';
import { actionSnapshotKey } from './actionSnapshot';
import type { MapFilters, MapLayer } from '../Map/mapModel';
import {
  buildMapContextIndex,
  mapContextRegionId,
  resolveMapContext,
  type MapContextSelection,
} from '../Map/mapContext';
import type { ActiveModule } from '../../stores/moduleState';
import { buildThematicMapModel } from '../Map/thematicMapModel';
import { assetsForStatus } from '../Map/mapThematicContext';
import { WaitElapsed } from './WaitElapsed';

export interface GameScreenProps {
  nation: NationSnapshot;
  timeline: WorldTimeline;
  feed: Feed;
  orders: OrderQueue;
  playback: SimulationPlayback;
  advance: WorldAdvance;
  shell: ShellState;
}

export function GameScreen({ nation, timeline, feed, orders, playback, advance, shell }: GameScreenProps) {
  // P02 — La seduta del gabinetto arriva dall'hook degli ordini, non dallo
  // store della bozza: è una lettura del Governo, non una proprietà del testo.
  const { cabinet, cabinetLoading, cabinetError, loadCabinet, queuePlayerAction, refreshPendingActions } = orders;
  const {
    currentGame, currentWorld, selectedRegion, setSelectedRegion, setCurrentGame, setCurrentWorld,
    setHistory, pendingActions, changedRegions, history: actionHistory,
  } = useGameStore();
  const { loading, activeModule, openModule, closeModule, setShowPromptEditor, setCurrentView, showOpening, setShowOpening } = useUIStore();
  const {
    text: orderDraftText, enhancedPreview, enhanceLoading, enhanceError,
    update: updateOrderDraft, acceptEnhanced: acceptOrderEnhanced, rejectEnhanced: rejectOrderEnhanced,
  } = useOrderDraftStore();
  const totalUnread = useChatStore(selectTotalUnread);
  const { notify } = useToast();
  // Manteniamo montato il Governo dopo la prima apertura: le sedute in corso
  // non devono perdere il loro stato quando il giocatore torna alla mappa.
  const [governmentVisited, setGovernmentVisited] = useState(false);
  useEffect(() => {
    if (activeModule === 'orders') setGovernmentVisited(true);
  }, [activeModule]);

  // Legenda mappa: livello attivo e filtri
  const [mapLegendLayer, setMapLegendLayer] = useState<MapLayer>('political');
  const [mapLegendFilters, setMapLegendFilters] = useState<MapFilters>({
    showCities: true,
    showPorts: true,
    showIndustry: true,
    showUnits: true,
  });
  // MAP P4 — un solo contesto della mappa, composto esclusivamente da ID.
  const [mapContextSelection, setMapContextSelection] = useState<MapContextSelection>(null);
  const [mapFocusRequest, setMapFocusRequest] = useState<MapRegionFocusRequest | null>(null);
  // B1 — l'ultima inquadratura del lettore resta dopo la chiusura: la mappa
  // non salta indietro a un vecchio comando manuale e non ricentra da sola.
  const retainedReaderFocusRef = useRef<MapRegionFocusRequest | null>(null);
  // Task B — la visibilità del lettore è presentazione separata dalla pausa:
  // chiuderlo non risolve il checkpoint e non manda nessuna POST.
  const [playbackReaderClosed, setPlaybackReaderClosed] = useState(false);

  // Keep map props stable when chat/HUD state changes without a world update.
  const regions: Region[] = useMemo(() => Object.values(currentWorld?.regions || {}), [currentWorld?.regions]);
  // MAP P2.1: uno snapshot precedente non resta mai presentato come stato
  // operativo attuale in caso di errore (fail-closed), ma durante il pending il
  // read model resta quello pubblicato e il banner di caricamento lo dichiara:
  // P4 non cambia questa semantica. La sicurezza della preview è garantita dal
  // reset su `snapshotKey` in UnitActionPanel; MAP P4.1 passa la stessa identità
  // sia al context inspector della mappa sia al dossier nazionale (DeskContent
  // → NationDock → ObjectsBoard), così non esistono due nozioni di snapshot.
  const mapContextIndex = useMemo(() => buildMapContextIndex({
    regions, units: nation.militaryUnits, fronts: nation.militaryFronts,
  }), [regions, nation.militaryUnits, nation.militaryFronts]);
  const mapContext = useMemo(
    () => resolveMapContext(mapContextSelection, mapContextIndex),
    [mapContextSelection, mapContextIndex],
  );
  const contextRegionId = mapContextRegionId(mapContext);
  // La stessa identità di snapshot alimenta i **due** punti d'uso di
  // `UnitActionPanel`: context inspector della mappa e sala di governo del
  // dossier nazionale (DeskContent → NationDock → ObjectsBoard).
  const {
    currentRegion, playerPolityId, nationalName, nationalRegions, nationalAccount, governmentType, externalRegionSelected,
    playerRegionId,
  } = deriveNationalContext({ regions, currentGame, selectedRegion, nationalAccounts: nation.nationalAccounts, relationshipNames: nation.relationshipNames });
  const snapshotKey = actionSnapshotKey(currentGame);
  const visualRuntimeKey = useSimulationStore(governmentVisualEpoch);
  const visualRuntimeMatches = useSimulationStore(({ state }) => governmentVisualRuntimeMatches(currentGame, state));
  const visualScopeKey = `${snapshotKey}|${currentWorld?.id ?? ''}|${visualRuntimeKey}`;
  const eventLocationIndex = useMemo(() => buildEventLocationIndex(regions), [regions]);
  const currentNews = feed.newsOpen ? feed.newsQueue[0] : undefined;
  // B1 — il lettore possiede la mappa solo mentre il dialog è visibile; il
  // teaser del feed può mostrare il luogo ma non è un comando di camera.
  const readerEvent = playback.pausedReader?.event;
  const readerRunId = playback.pausedReader?.simulationId;
  const readerVisible = Boolean(playback.pausedReader) && !playbackReaderClosed;
  const readerPageKey = readerFocusKey(Boolean(readerEvent), readerRunId, readerEvent?.id);
  const snapshotGeneration = useSimulationStore(state => state.snapshotGeneration);
  // Un avanzamento cambia data/revisione, ma non invalida l'inquadratura
  // del lettore dentro lo stesso run. Un restore o cambio di ramo sì.
  const readerScopeKey = [currentGame?.id, currentWorld?.id, currentGame?.headBranchId, snapshotGeneration, readerRunId].join('|');
  // Identità del passo aperto: due eventi consecutivi producono due richieste
  // distinte anche a parità di revisione o di geografia (la mappa confronta
  // l'identità della richiesta, non il luogo).
  const readerIdentityRef = useRef<ReaderFocusIdentity>({ key: '', requestId: 0 });
  readerIdentityRef.current = nextFocusIdentity(readerIdentityRef.current, readerPageKey);
  const readerPage = useMemo(() => describeReaderPage({
    // La pagina esiste finché esiste il checkpoint: la visibilità del dialog
    // decide solo chi possiede la mappa, e riaprirla non è un nuovo comando.
    simulationId: readerRunId,
    event: readerEvent,
    index: eventLocationIndex,
    requestId: readerIdentityRef.current.requestId,
    scopeKey: readerScopeKey,
    homelandRegionId: playerRegionId,
  }), [readerRunId, readerEvent, eventLocationIndex, readerIdentityRef.current.requestId, readerScopeKey, playerRegionId]);
  const teaserEvent = currentNews && !playback.pausedReader ? currentNews : undefined;
  const teaserLocation = useMemo(() => (teaserEvent
    ? resolveEventLocation({ headline: teaserEvent.text, detail: teaserEvent.detail, regionIds: teaserEvent.regionIds }, eventLocationIndex)
    : null), [teaserEvent, eventLocationIndex]);
  const visualSnapshot = useMemo(() => buildGovernmentVisualSnapshot({
    scopeKey: visualScopeKey, canonicalSnapshotKey: snapshotKey, militarySnapshotKey: nation.militarySnapshotKey,
    index: mapContextIndex, unavailable: !visualRuntimeMatches || loading,
    militaryUnavailable: nation.militaryStateLoading || Boolean(nation.militaryStateError), playerPolityId,
    relationships: nation.relationshipsSnapshotKey === snapshotKey && !nation.relationshipsLoading && !nation.relationshipsError ? nation.relationships : null,
  }), [visualScopeKey, visualRuntimeMatches, snapshotKey, mapContextIndex, loading, nation.militarySnapshotKey, nation.militaryStateLoading, nation.militaryStateError,
    playerPolityId, nation.relationshipsSnapshotKey, nation.relationships, nation.relationshipsLoading, nation.relationshipsError]);
  const visualSnapshotRef = useRef(visualSnapshot);
  visualSnapshotRef.current = visualSnapshot;

  useEffect(() => {
    if (!currentWorld) return;
    if (selectedRegion && !currentWorld.regions[selectedRegion]) setSelectedRegion(null);
  }, [currentWorld?.regions, selectedRegion, setSelectedRegion]);
  // Nuova partita/mondo: un ID omonimo non eredita il vecchio contesto.
  useEffect(() => {
    setMapContextSelection(null);
    setMapFocusRequest(null);
    retainedReaderFocusRef.current = null;
  }, [currentGame?.id, currentWorld?.id]);
  // B1 — quando un evento diventa attivo (lettore o teaser in primo piano) i
  // pannelli sovrapposti si chiudono; la camera è decisa più sotto, dal solo
  // lettore visibile.
  const activeEventId = readerEvent?.id ?? currentNews?.id;
  useEffect(() => {
    if (!activeEventId) return;
    setMapContextSelection(null);
    setSelectedRegion(null);
    setShowOpening(false);
    closeModule();
  }, [activeEventId, closeModule, setSelectedRegion, setShowOpening]);
  // B1 — il lettore visibile prende la mappa: il comando manuale precedente è
  // superato e non può riapparire alla sola chiusura del dialog.
  useEffect(() => {
    if (!readerVisible) return;
    setMapFocusRequest(null);
    if (readerPage.request) retainedReaderFocusRef.current = readerPage.request;
  }, [readerVisible, readerPageKey, readerPage.request]);
  // Rewind/restore/refresh: durante il pending conserviamo soltanto l'ID; alla
  // risposta, un oggetto davvero assente/chiuso fa chiudere il contesto.
  useEffect(() => {
    if (mapContextSelection && !mapContext && !nation.militaryStateLoading) {
      setMapContextSelection(null);
      if (mapContextSelection.kind !== 'region') setSelectedRegion(null);
    }
  }, [mapContextSelection, mapContext, nation.militaryStateLoading, setSelectedRegion]);
  // Un modulo sostituisce il dossier contestuale: non deve riapparire alla chiusura.
  useEffect(() => {
    if (activeModule !== 'none') setMapContextSelection(null);
  }, [activeModule]);

  const selectRegionContext = useCallback((regionId: string) => {
    if (!mapContextIndex.regionsById.has(regionId)) return;
    setMapContextSelection({ kind: 'region', regionId });
    setSelectedRegion(regionId);
    if (activeModule !== 'none') closeModule();
  }, [activeModule, closeModule, mapContextIndex, setSelectedRegion]);

  const selectUnitContext = useCallback((unitId: string) => {
    const unit = mapContextIndex.unitsById.get(unitId);
    if (!unit || unit.status === 'destroyed') return;
    setMapContextSelection({ kind: 'unit', unitId });
    setSelectedRegion(unit.regionId || null);
    if (activeModule !== 'none') closeModule();
  }, [activeModule, closeModule, mapContextIndex, setSelectedRegion]);

  const selectFrontContext = useCallback((frontId: string) => {
    const front = mapContextIndex.frontsById.get(frontId);
    if (!front || front.status === 'closed') return;
    setMapContextSelection({ kind: 'front', frontId });
    const regionId = front.objectiveRegionId || front.regionIds[0];
    setSelectedRegion(regionId || null);
    if (activeModule !== 'none') closeModule();
  }, [activeModule, closeModule, mapContextIndex, setSelectedRegion]);

  const focusMapRegion = useCallback((regionId: string) => {
    if (!mapContextIndex.regionsById.has(regionId)) return;
    setMapFocusRequest(previous => ({ regionId, requestId: (previous?.requestId || 0) + 1, scopeKey: visualScopeKey }));
  }, [mapContextIndex, visualScopeKey]);

  // Un articolo del feed può attribuire più regioni allo stesso evento: la
  // camera le inquadra tutte, senza scegliere la prima a caso. La validazione
  // resta tutto-o-niente: un ID sconosciuto (altro salvataggio) non riduce il fuoco.
  const focusMapRegions = useCallback((regionIds: readonly string[]) => {
    const ids = regionIdsForFocus({ regionIds, requestId: 0 }, mapContextIndex.regionsById);
    if (!ids.length) return;
    setMapFocusRequest(previous => ({ regionIds: ids, requestId: (previous?.requestId || 0) + 1, scopeKey: visualScopeKey }));
  }, [mapContextIndex, visualScopeKey]);

  // Task B — riapre lo **stesso** checkpoint dopo una chiusura di sola
  // presentazione. Riusa il percorso esistente del lettore: il dialog montato
  // riprende il focus sul suo pulsante iniziale.
  const focusPlaybackReader = useCallback(() => {
    if (playback.pausedReader) setPlaybackReaderClosed(false);
    requestAnimationFrame(() => {
      document.getElementById('simulation-event-reader')?.focus({ preventScroll: true });
    });
  }, [playback.pausedReader]);

  // Task B — la visibilità segue l'identità del checkpoint: un nuovo
  // checkpoint torna visibile, la stessa pagina riaperta resta quella scelta.
  const readerCheckpointKey = playback.pausedReader
    ? `${playback.pausedReader.simulationId}:${playback.pausedReader.checkpointId ?? ''}:${playback.pausedReader.revision ?? 0}:${playback.pausedReader.event.id}`
    : null;
  useEffect(() => {
    setPlaybackReaderClosed(false);
  }, [readerCheckpointKey]);

  // Task B — chiudere il lettore (Chiudi o Esc) è sola presentazione: il focus
  // va sul controllo visibile che riapre lo **stesso** checkpoint. Il banner è
  // già committato quando questo effetto gira, quindi nessun focus nel body.
  useEffect(() => {
    if (!playbackReaderClosed) return;
    document.querySelector<HTMLElement>('.hud-reader-resume-btn')?.focus({ preventScroll: true });
  }, [playbackReaderClosed]);

  // Task B — a salto concluso la mappa torna alla patria reale del giocatore
  // (players[0].regionId / regione nazionale), con la richiesta di focus già
  // esistente. Mai durante la lettura attiva, che possiede la mappa. Il
  // confronto è turno/giorno crescente: non ricentra su rewind né all'apertura
  // di un'altra partita; caricare un salvataggio della **stessa** partita a un
  // turno successivo ricentra, ed è voluto.
  const homelandRegionId = playerRegionId;
  // Wait for this revision before moving the camera. The last confirmed
  // marching IDs still identify an arrival after its route has disappeared.
  const marching = useRef(new Set<string>());
  const pendingAdvance = useRef<string | null>(null);
  const lastAdvanceKeyRef = useRef<{ gameId: string; branch?: string | null; turn: number; date: string } | null>(null);
  useEffect(() => {
    if (!currentGame) {
      lastAdvanceKeyRef.current = null;
      pendingAdvance.current = null;
      marching.current.clear();
      return;
    }
    const next = {
      gameId: currentGame.id,
      branch: currentGame.headBranchId,
      turn: Number(currentGame.currentTurn) || 0,
      date: currentGame.currentDate || '',
    };
    const previous = lastAdvanceKeyRef.current;
    // Prima fotografia di questa partita: nessun ricentra all'apertura.
    const sameBranch = previous?.gameId === next.gameId && previous.branch === next.branch;
    if (!sameBranch || next.turn < previous.turn || next.date < previous.date) {
      pendingAdvance.current = null;
      marching.current.clear();
    }
    // Durante la lettura attiva la mappa appartiene al checkpoint: la
    // fotografia precedente resta ferma, così il terminale successivo è
    // riconosciuto come l'avanzamento da ricentrare.
    if (playback.pausedReader) return;
    const firstPhoto = !previous || previous.gameId !== next.gameId;
    lastAdvanceKeyRef.current = next;
    // All'apertura (o al cambio partita) la mappa parte dalla nazione giocata,
    // non dal centro del mondo: è un'inquadratura, non un comando di evento.
    if (firstPhoto && homelandRegionId) focusMapRegion(homelandRegionId);
    if (sameBranch && (next.turn > previous.turn
      || (next.turn === previous.turn && next.date > previous.date))) pendingAdvance.current = snapshotKey;
    if (nation.militarySnapshotKey !== snapshotKey) {
      // A failed refresh cannot establish arrival; keep the last viewport.
      if (nation.militaryStateError) pendingAdvance.current = null;
      return;
    }
    const own = nation.militaryUnits.filter(unit => unit.polityId === playerPolityId && unit.status !== 'destroyed');
    const followed = own.flatMap(unit => unit.regionId && (unit.movement || marching.current.has(unit.id)) ? [unit.regionId] : []);
    marching.current = new Set(own.filter(unit => unit.movement).map(unit => unit.id));
    if (pendingAdvance.current !== snapshotKey) return;
    pendingAdvance.current = null;
    if (followed.length) focusMapRegions([...new Set(followed)]);
    else if (homelandRegionId) focusMapRegion(homelandRegionId);
  }, [currentGame?.id, currentGame?.currentTurn, currentGame?.currentDate, playback.pausedReader, homelandRegionId,
    snapshotKey, nation.militarySnapshotKey, nation.militaryStateError, nation.militaryUnits, playerPolityId, focusMapRegions, focusMapRegion]);

  const focusGovernmentMap = useCallback((card: MapFocusVisual) => {
    const snapshot = visualSnapshotRef.current;
    const live = useGameStore.getState();
    const liveScope = `${actionSnapshotKey(live.currentGame)}|${live.currentWorld?.id ?? ''}|${governmentVisualEpoch(useSimulationStore.getState())}`;
    if (!snapshot || snapshot.scopeKey !== liveScope || useUIStore.getState().loading
      || card.regionIds.some(id => !live.currentWorld?.regions[id]) || !mapFocusFromVisual(card, snapshot, 0)) return;
    setMapFocusRequest(previous => mapFocusFromVisual(card, snapshot, (previous?.requestId || 0) + 1));
    // MAP11 — La mappa grande si apre sulla **stessa** lettura della scheda: se la
    // scheda è colorata dal prodotto, il layer è quello del prodotto. Le altre
    // grandezze restano sulla mappa politica: `military` mostra fronti e reparti,
    // che è un'altra cosa, e sarebbe una mappa che dice qualcosa di diverso.
    setMapLegendLayer(mapLayerForVisual(card) ?? 'political');
    setMapContextSelection(null);
    setSelectedRegion(null);
    setShowOpening(false);
    closeModule(); // Reveals the existing main map on mobile as well as desktop.
  }, [closeModule, setSelectedRegion, setShowOpening]);

  const closeMapContext = useCallback(() => {
    const closing = mapContextSelection;
    setMapContextSelection(null);
    setSelectedRegion(null);
    requestAnimationFrame(() => {
      const id = closing?.kind === 'unit' ? closing.unitId : closing?.kind === 'front' ? closing.frontId : null;
      const selector = closing?.kind === 'unit' ? 'data-unit-id' : closing?.kind === 'front' ? 'data-front-id' : null;
      const trigger = id && selector
        ? document.querySelector<HTMLElement>(`[${selector}="${CSS.escape(id)}"]`)
        : null;
      (trigger || document.querySelector<HTMLElement>('.map-keyboard-surface'))?.focus({ preventScroll: true });
    });
  }, [mapContextSelection, setSelectedRegion]);

  // WS-GOVOFFICE-03 — Il percorso «la fazione propone → una bozza d'ordine nel
  // compositore» è uscito insieme al compositore libero: la bozza non aveva più
  // un posto dove essere vista. La richiesta di una fazione resta nel pannello
  // del consiglio, in lettura, e il giocatore la porta al ministro a parole.

  // P02 — La seduta del gabinetto si carica all'apertura del Governo: è una
  // lettura, e il momento in cui serve è quello in cui il giocatore entra.
  useEffect(() => {
    if (activeModule === 'orders') void loadCabinet();
  }, [activeModule, loadCabinet]);

  // MAP P5 — un solo modello tematico P3 per mappa e dossier: stesse soglie,
  // stessi bucket, stessi siti. Nessun fetch al click, nessuna duplicazione.
  // MAP P6.1 — tre stati distinti, mai confusi:
  //  · `canonical` → giacimenti e impianti canonici **mondiali** del catalogo;
  //  · `legacy` (canonical:false) → fallback player-scoped P5.1 (oggetti
  //    operativi `mine` con `regionId` pubblicato): il mondo non ha catalogo;
  //  · `error` → **nessun** fallback: mostrare una mappa mondiale parziale solo
  //    del giocatore la farebbe sembrare corrente. Fail-closed.
  //  · `loading` → nessun asset corrente (mai quello dello snapshot precedente).
  // Mai due sorgenti insieme: nessuna miniera doppia, nessuna dedup per nome.
  const assetSources = useMemo(() => assetsForStatus({
    status: nation.worldMapAssetsStatus,
    assets: nation.worldMapAssets,
    playerPicture: nation.nationalArms?.objects,
  }), [nation.worldMapAssetsStatus, nation.worldMapAssets, nation.nationalArms?.objects]);
  const worldFacilities = assetSources.facilities;
  const resourceCandidates = assetSources.resources;
  // Costruire un modello tematico mondiale a ogni aggiornamento del feed è
  // superfluo: serve solo all'ispettore di una selezione sulla mappa.
  const thematicModel = useMemo(() => (
    mapContext && activeModule === 'none'
      ? buildThematicMapModel({
          regions, relationships: nation.relationships, playerPolityId, resourceCandidates, worldFacilities,
        })
      : null
  ), [mapContext, activeModule, regions, nation.relationships, playerPolityId, resourceCandidates, worldFacilities]);

  const railItems = deriveRailItems({
    activeModule,
    totalUnread,
    unreadFeedCount: feed.unreadFeedCount,
    // V01 — il distintivo dice quante sfide attendono una risposta: è la
    // stessa lista che monta il pannello, contata dalla funzione pura.
    openQuestions: countOpenQuestions(nation.nationalPressures),
    // D-1 — il distintivo di «Forze» sono i reparti con un problema.
    troubledUnits: countTroubledUnits(nation.nationalArms?.objects ?? null),
    openModule: (module) => openModule(module as ActiveModule),
  });

  // LW04 — presenza del consiglio al momento della decisione (desk del tempo).
  const council = useMemo(() => councilPresence(nation.nationalGovernment), [nation.nationalGovernment]);

  // LW05 — presenza del mondo: variazioni estere già simulate, rese osservabili.
  const worldFacts = useMemo(() => deriveWorldPresence({
    regions,
    changedRegionIds: changedRegions,
    playerPolityId,
    feedItems: feed.feedItems,
  }).facts, [regions, changedRegions, playerPolityId, feed.feedItems]);

  // LW01/LW06.1 — il briefing è derivato UNA sola volta, qui, e condiviso con
  // la striscia compatta nella HUD e con la card nel Dossier. Stesso read model,
  // nessuna seconda verità.
  const briefing = useMemo(() => deriveStrategicBriefing({
    account: nationalAccount,
    resources: nation.nationalResources,
    crisis: nation.nationalCrisis,
    pressures: nation.nationalPressures,
    ongoingProcesses: timeline.ongoingProcesses,
    mandateDecisions: nation.mandateDecisions,
    maintenanceObligations: nation.maintenanceObligations,
    government: nation.nationalGovernment,
    fiscalPolicy: nation.nationalFiscalPolicy,
    worldFacts,
    // GAMEPLAY-LONG: una riga sulla strategia più urgente fra le potenze.
    strategicAgenda: nation.strategicAgenda,
    playerPolityId,
    playerPolityName: nationalName,
    commitments: nation.commitments,
    today: currentGame?.currentDate || '',
  }), [
    nationalAccount, nation.nationalResources, nation.nationalCrisis, nation.nationalPressures,
    timeline.ongoingProcesses, nation.mandateDecisions, nation.maintenanceObligations,
    nation.nationalGovernment, nation.nationalFiscalPolicy, worldFacts,
    nation.strategicAgenda, playerPolityId, nationalName, nation.commitments, currentGame?.currentDate,
  ]);

  // WS-GAME-OPENING — la narrativa del server (prologo + voci del consiglio),
  // con fallback locale. Una sola richiesta, solo mentre l'apertura è in vista.
  const openingVisible = showOpening;
  const openingNarrative = useOpeningNarrative(currentGame?.id ?? null, openingVisible);
  const openingCompact = useIsMobile();
  const opening: GameOpeningData = useMemo(() => deriveGameOpening({
    world: currentWorld
      ? {
          name: currentWorld.name,
          displayName: currentWorld.displayName ?? null,
          basePrompt: currentWorld.basePrompt ?? null,
          simulationRules: currentWorld.simulationRules ?? null,
        }
      : null,
    currentDate: currentGame?.currentDate ?? null,
    nationalName,
    nationalAccount,
    crisis: nation.nationalCrisis,
    government: nation.nationalGovernment,
    relationships: nation.relationships,
    relationshipNames: nation.relationshipNames,
    strategicAgenda: nation.strategicAgenda,
    worldFacts,
    resources: nation.nationalResources,
    playerPolityId,
    council: openingNarrative?.council ?? null,
    narrative: openingNarrative?.world?.narrative ?? null,
    nationFraming: openingNarrative?.nation?.framing ?? null,
    nationQuestions: openingNarrative?.nation?.questions ?? null,
    cabinetAddresses: cabinet?.addresses ?? null,
    items: briefing.items,
  }, { compact: openingCompact }), [
    currentWorld?.name, currentWorld?.displayName, currentWorld?.basePrompt, currentWorld?.simulationRules, currentGame?.currentDate, nationalName, nationalAccount,
    nation.nationalCrisis, nation.nationalGovernment, nation.relationships, nation.relationshipNames,
    nation.strategicAgenda, worldFacts, nation.nationalResources, playerPolityId,
    openingNarrative?.council, openingNarrative?.world?.narrative, openingNarrative?.nation?.framing, openingNarrative?.nation?.questions,
    cabinet?.addresses, briefing.items, openingCompact,
  ]);

  const finishOpening = useCallback((door?: OpeningDoor) => {
    markOpeningSeen(currentGame?.id ?? null);
    setShowOpening(false);
    if (door === 'orders') openModule('orders');
    else if (door === 'advisor') openModule('orders');
    else if (door === 'map') { closeModule(); setSelectedRegion(null); }
  }, [currentGame?.id, setShowOpening, openModule, closeModule, setSelectedRegion]);

  const skipOpening = useCallback(() => {
    markOpeningSeen(currentGame?.id ?? null);
    setShowOpening(false);
  }, [currentGame?.id, setShowOpening]);

  // LW06.1 / MIGLIORIA 2 — variazioni reali del periodo del checkpoint in
  // lettura, derivate dallo storico conti del motore (stessa data del punto).
  const checkpointImpact = useMemo(() => (
    playback.pausedReader ? deriveImpactAtDate(nation.nationalHistory, playback.pausedReader.event.date) : null
  ), [playback.pausedReader, nation.nationalHistory]);

  // DECISION-IMPACT: le decisioni del turno in lettura, con l'effetto che il
  // motore ha loro attribuito (nessun ricalcolo client). La chiave è la stessa
  // del delta LW02: la data registrata del checkpoint. Se nessuna decisione
  // riletta corrisponde, il blocco mostra solo la variazione del periodo.
  const readerDecisions = useMemo(() => {
    const date = playback.pausedReader?.event?.date;
    if (!date) return [];
    return actionHistory
      .filter(item => item.periodEnd === date)
      .map(item => ({ turn: item.turn, action: item.action, settlement: item.settlement ?? null }));
  }, [actionHistory, playback.pausedReader?.event?.date]);

  const handleRewind = () => {
    if (!currentGame || loading) return;
    shell.setShowRewindConfirm(true);
  };

  // Un passo senza luogo non muove la camera ma spegne l'evidenziazione
  // lasciata dal passo precedente: l'inquadratura resta, la pittura no.
  const displayedFocusInput = {
    readerVisible,
    readerRequest: readerPage.request,
    manualRequest: mapFocusRequest,
    retainedRequest: retainedReaderFocusRef.current,
    scopeKey: visualScopeKey,
    readerScopeKey,
  };
  const mapFocusHighlight = displayedFocusHighlights(displayedFocusInput);
  const mapContent = (
    <GameMap
      worldId={currentWorld?.id}
      regions={regions}
      activeLayer={mapLegendLayer}
      onLayerChange={setMapLegendLayer}
      filters={mapLegendFilters}
      onFiltersChange={(partial) => setMapLegendFilters(prev => ({ ...prev, ...partial }))}
      selectedRegion={mapContextSelection ? contextRegionId || undefined : selectedRegion || undefined}
      onRegionClick={selectRegionContext}
      onUnitClick={selectUnitContext}
      onFrontClick={selectFrontContext}
      focusRegionRequest={displayedMapFocus(displayedFocusInput)}
      focusHighlight={mapFocusHighlight}
      changedRegionIds={changedRegions}
      temporalScars={playback.temporalScars}
      events={feed.feedItems}
      currentDate={currentGame?.currentDate}
      militaryUnits={nation.militaryUnits}
      militaryFronts={nation.militaryFronts}
      militaryStateLoading={nation.militaryStateLoading}
      militaryStateError={nation.militaryStateError}
      relationships={nation.relationships}
      resourceCandidates={resourceCandidates}
      worldFacilities={worldFacilities}
      resourcesUnavailableReason={nation.worldMapAssetsError}
      showFlags={!!useGameStore.getState().selectedCountry}
      playerCountryCode={playerPolityId}
      onBackToScenarios={() => {
        setMapContextSelection(null);
        setCurrentView('menu');
        setCurrentWorld(null);
        setCurrentGame(null);
      }}
    />
  );

  return (
    <>
      {(activeModule === 'orders' || governmentVisited) && (
        <Suspense fallback={null}>
      <GovernmentOffice
        open={activeModule === 'orders'}
        onClose={closeModule}
        gameId={currentGame?.id ?? ''}
        session={cabinet}
        worldMapAssets={nation.worldMapAssets}
        visualSnapshot={visualSnapshot}
        onFocusMap={focusGovernmentMap}
        sessionLoading={cabinetLoading}
        sessionError={cabinetError}
        onQueueOrder={queuePlayerAction}
        onRefreshPendingActions={refreshPendingActions}
        pendingActions={pendingActions}
        nationalName={nationalName}
        onWithdrawOrder={orders.removeQueuedAction}
        currentDate={currentGame?.currentDate ?? null}
        currentTurn={currentGame?.currentTurn ?? null}
        pictureSources={{
          regions,
          account: nationalAccount,
          resources: nation.nationalResources,
          arms: nation.nationalArms,
          government: nation.nationalGovernment,
          commitments: nation.commitments,
          accountHistory: nation.nationalHistory,
          ongoingProcesses: timeline.ongoingProcesses,
          maintenanceObligations: nation.maintenanceObligations,
          crisis: nation.nationalCrisis,
          pressures: nation.nationalPressures,
          followUps: nation.nationalFollowUps,
          brief: nation.nationalAdvisorBrief,
          today: currentGame?.currentDate ?? undefined,
        }}
      />
        </Suspense>
      )}
      <GameShell
      hud={
        <>
          <HudBar
            worldName={currentWorld?.displayName || currentWorld?.name || ''}
            turn={currentGame?.currentTurn || 1}
            // N08: la HUD non inventa una data. Il fallback era «1951-01-01», e
            // in uno scenario del 1815 o del 2026 mostrava per un istante il
            // 1° gennaio 1951 — un dato falso, non un dato mancante.
            dateISO={currentGame?.currentDate || ''}
            loading={loading}
            timeline={timeline.timeline}
            timelineLoading={timeline.timelineLoading}
            timelineError={timeline.timelineError}
            timelineHasMore={timeline.timelineHasMore}
            timelineLoadingOlder={timeline.timelineLoadingOlder}
            ongoingProcesses={timeline.ongoingProcesses}
            dispatchCount={feed.unreadFeedCount}
            dispatchLive={shell.isProcessingTurn}
            advancing={shell.isProcessingTurn}
            pendingOrdersCount={pendingActions.length}
            pendingOrders={pendingActions.map(action => ({ id: action.id, text: action.text }))}
            history={nation.nationalHistory}
            decisions={actionHistory}
            council={council}
            onOpenDispatches={() => openModule('news')}
            onTimelineOpen={timeline.handleTimelineOpen}
            onLoadOlder={timeline.loadOlderTimeline}
            onBack={() => {
              setCurrentView('menu');
              setCurrentWorld(null);
              setCurrentGame(null);
              setHistory([]);
            }}
            onRewind={handleRewind}
            onTimeSkip={advance.handleTimeSkip}
            onRestoreCheckpoint={advance.handleRestoreCheckpoint}
            onContinueFrom={advance.handleContinueFrom}
            activePlayback={playback.pausedReader ? {
              simulationId: playback.pausedReader.simulationId,
              eventId: playback.pausedReader.event.id,
              revision: playback.pausedReader.revision,
            } : null}
            onFocusPlaybackReader={focusPlaybackReader}
            playbackReaderCollapsed={Boolean(playback.pausedReader) && playbackReaderClosed}
            playerPolityName={nationalName}
            menu={(
              <GameMenu
                onSave={() => shell.setShowSaveModal(true)}
                onLoad={() => shell.setShowSavePicker(true)}
                onEditWorld={() => setShowPromptEditor(true)}
                onEditModel={() => shell.setShowLLMSettings(true)}
                onReviewOpening={() => setShowOpening(true)}
                disabled={shell.isProcessingTurn}
              />
            )}
          />
          {feed.newsOpen && !playback.pausedReader && (
            <NewsFlash
              item={feed.newsQueue[0] || null}
              pendingCount={feed.newsQueue.length}
              onClose={() => feed.dismissNews(false)}
              onNext={() => feed.dismissNews(true)}
              onOpenArchive={() => {
                feed.dismissNews(false);
                openModule('news');
              }}
              onRead={feed.markFeedRead}
              playerPolityName={nationalName}
              locationLabel={teaserLocation?.label}
            />
          )}
          <CompactBriefing briefing={briefing} onOpenDossier={() => openModule('nation')} />
          {shell.isProcessingTurn && (
            <div className="turn-progress-banner">
              <span className="turn-progress-spinner" aria-hidden="true" />
              <span className="turn-progress-text" role="status" aria-live="polite">{shell.turnProgress || 'Elaborazione mossa...'}</span>
              {/* Fase del job indipendente: non sostituisce SSE né ack locali. */}
              {shell.turnJobPhase && (
                <span className="turn-job-phase" role="status" aria-live="polite" data-turn-job-phase>
                  {shell.turnJobPhase}
                </span>
              )}
              {/* Fuori dalla live region: il tempo non viene annunciato ad ogni tick. */}
              <WaitElapsed />
              <button
                className="btn-intervene"
                onClick={advance.handleIntervene}
                title="Ferma la simulazione dopo l'evento corrente"
              >
                <svg className="line-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg> Intervieni
              </button>
            </div>
          )}
          {shell.advanceFailure && !shell.isProcessingTurn && !playback.pausedReader && (
            // Task C — l'esito incerto/fallito resta a schermo (nessun timer che
            // lo cancella) e offre una sola azione: riprovare lo stesso salto
            // oppure, dopo un HTTP riuscito, riallineare la partita.
            <div className="advance-error-banner" role="alert" data-advance-error>
              <span className="advance-error-text">{shell.advanceFailure.message}</span>
              <button
                type="button"
                className="advance-error-retry"
                onClick={advance.handleAdvanceRetry}
                disabled={loading}
              >
                {shell.advanceFailure.retryLabel}
              </button>
            </div>
          )}
          {playback.pausedReader && !playbackReaderClosed && (
            <SimulationEventReader
              playback={playback.pausedReader}
              loading={loading}
              onContinue={playback.handleContinueNext}
              onSkipToDestination={playback.handleSkipToDestination}
              skipping={playback.skippingToDestination}
              onIntervene={playback.handleInterveneHere}
              onDismiss={() => setPlaybackReaderClosed(true)}
              impact={checkpointImpact}
              decisions={readerDecisions}
              playerPolityName={nationalName}
              locationLabel={readerPage.location?.label}
            />
          )}
        </>
      }
      rail={
        <>
          <CommandRail
            items={railItems}
            activeModule={activeModule}
            onModuleClick={openModule}
          />
        </>
      }
      map={mapContent}
      desk={
        mapContext && activeModule === 'none' ? (
          <Suspense fallback={<div className="loading" role="status">Caricamento ispettore…</div>}>
          <ProvinceInspector
            context={mapContext}
            index={mapContextIndex}
            allRegions={regions}
            playerPolityId={playerPolityId}
            operatingPicture={nation.nationalArms?.objects}
            snapshotKey={snapshotKey}
            activeLayer={mapLegendLayer}
            thematicModel={thematicModel!}
            relationships={nation.relationships}
            changedRegionIds={changedRegions}
            strategicAgenda={nation.strategicAgenda}
            commitments={nation.commitments?.commitments ?? null}
            onClose={closeMapContext}
            onSelectRegion={selectRegionContext}
            onSelectUnit={selectUnitContext}
            onSelectFront={selectFrontContext}
            onFocusRegion={focusMapRegion}
            onOpenArmedForces={() => { setMapContextSelection(null); openModule('nation'); }}
            onUnitAction={nation.unitAction}
            onUnitOrder={nation.unitOrder}
          />
          </Suspense>
        ) : activeModule !== 'none' && activeModule !== 'orders' ? (
          <Suspense fallback={<div className="loading" role="status">Caricamento pannello…</div>}>
          <DeskContent
            activeModule={activeModule}
            closeModule={closeModule}
            openModule={(module) => openModule(module as ActiveModule)}
            currentGame={currentGame}
            currentWorld={currentWorld}
            currentRegion={currentRegion ?? null}
            selectedRegion={selectedRegion}
            externalRegionSelected={externalRegionSelected}
            nationalName={nationalName}
            governmentType={governmentType}
            nationalAccount={nationalAccount}
            nationalResources={nation.nationalResources}
            nationalInitialProfile={nation.nationalInitialProfile}
            nationalOpeningSnapshot={nation.nationalOpeningSnapshot}
            nationalArms={nation.nationalArms}
            procureEquipment={nation.procureEquipment}
            onPreviewFormation={nation.previewFormation}
            onRaiseFormation={nation.raiseFormation}
            onUnitAction={nation.unitAction}
            onUnitOrder={nation.unitOrder}
            onOrganizeForces={nation.organizeForces}
            onRecallReserves={nation.recallReserves}
            forceReceipts={nation.forceReceipts}
            snapshotKey={snapshotKey}
            tradeResource={nation.tradeNaturalResource}
            nationalHistory={nation.nationalHistory}
            // C01: gli asset territoriali canonici servono ai grafici del Consulente.
            worldMapAssets={nation.worldMapAssets}
            nationalGovernment={nation.nationalGovernment}
            nationalFiscalPolicy={nation.nationalFiscalPolicy}
            onSetFiscalPolicy={nation.setFiscalPolicy}
            fiscalPolicyBusy={nation.fiscalPolicyBusy}
            nationalPressures={nation.nationalPressures}
            recentPressures={nation.recentPressures}
            onResolvePressure={nation.resolvePressure}
            pressureBusy={nation.pressureBusy}
            nationalCrisis={nation.nationalCrisis}
            strategicAgenda={nation.strategicAgenda}
            commitments={nation.commitments}
            // H11 — i filoni del mondo che toccano questa nazione.
            storylines={nation.storylines}
            briefing={briefing}
            governmentVoices={nation.governmentVoices}
            governmentVoicesLoading={nation.governmentVoicesLoading}
            governmentVoicesError={nation.governmentVoicesError}
            onLoadGovernmentVoices={nation.loadGovernmentVoices}
            onBorrowDebt={nation.borrowSovereignDebt}
            isProcessingTurn={shell.isProcessingTurn}
            ongoingProcesses={timeline.ongoingProcesses}
            completedProcesses={timeline.completedProcesses}
            mandateDecisions={nation.mandateDecisions}
            maintenanceObligations={nation.maintenanceObligations}
            onAcknowledgeMandateDecision={nation.acknowledgeMandateDecision}
            feedItems={feed.feedItems}
            unreadFeedCount={feed.unreadFeedCount}
            onFocusRegion={(regionIds) => {
              // G4-C / MAP P4: selezione e inspector condividono lo stesso ID.
              // Un solo luogo apre l'ispettore; più luoghi muovono la camera
              // su tutti senza eleggere una regione arbitraria.
              if (regionIds.length === 1) selectRegionContext(regionIds[0]);
              focusMapRegions(regionIds);
              if (regionIds.length > 1) closeModule();
            }}
            onMarkFeedRead={feed.markFeedRead}
            onMarkAllFeedRead={feed.markAllFeedRead}
            playerPolityId={playerPolityId}
            currentGameId={currentGame?.id}
          />
          </Suspense>
        ) : null
      }
      deskOpen={(activeModule !== 'none' && activeModule !== 'orders') || mapContext !== null}
    />
      {openingVisible && (
        <Suspense fallback={null}>
        <GameOpeningBriefing
          briefing={opening}
          onFinish={finishOpening}
          onSkip={skipOpening}
          mapRegions={regions}
          highlightRegionIds={nationalRegions.map(region => region.id)}
        />
        </Suspense>
      )}
    </>
  );
}
