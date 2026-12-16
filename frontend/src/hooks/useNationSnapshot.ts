/**
 * World Story — Fase 2: `useNationSnapshot`
 * ========================================
 * Il «Dossier Nazione» è stato per anni una trentina di `useState` sparsi in
 * `App.tsx`, mescolati a effetti di caricamento e alle azioni economiche che
 * li aggiornano. Questo hook possiede quella porzione di stato — conti,
 * storico, magazzino, arsenale, governo, fisco, sfide di pace, crisi, voci del
 * consiglio e promemoria dei mandati — e le azioni che la mutano.
 *
 * Contratto (comportamento invariato rispetto ad `App.tsx`):
 *  - il caricamento avviene al cambio partita e al cambio turno;
 *  - le voci del consiglio appartengono al turno e vengono azzerate a ogni
 *    cambio: rigenerate su richiesta quando si apre la scheda Governo;
 *  - nessuna azione materiale si applica finché il motore non risponde: qui si
 *    aggiorna solo lo snapshot pubblicato dal server.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  gameApi,
  type CountryInitialProfilePayload,
  type CrisisSnapshot,
  type Commitment,
  type PowerAgenda,
  type FiscalPolicyInfo,
  type GameEnding,
  type GovernmentSnapshot,
  type GovernmentVoicesResponse,
  type PeacetimePressure,
  type GovernmentFollowUpView,
  type GovernmentAdvisorBriefView,
  type FormationImpactPayload,
  type UnitActionImpactPayload,
  type UnitActionRequest,
  type UnitOrderImpactPayload,
  type UnitOrderRequest,
  type MilitaryUnitPayload,
  type OrganizationImpactPayload,
  type OrganizationRequest,
  type ForceRecallPreview,
  type ForceRecallResult,
  type ForceReceiptPayload,
  type WarFrontPayload,
  type WorldMapAssetsPayload,
  type WorldMapAssetsStatus,
} from '../services/api';
import { normalizeResources } from '../components/Game/nationDossier';
import { formatDecimal, formatMoney, formatPercent } from '../utils/format';
import { actionSnapshotKey } from '../components/Game/actionSnapshot';
import { combinePolityNames } from '../services/gameWorld';
import { useGameStore } from '../stores';

export type NationalResources = Awaited<ReturnType<typeof normalizeResources>>;

export type NationalArms = Awaited<ReturnType<typeof gameApi.arsenal>>;
/**
 * Matrice diplomatica canonica `da → verso → tipo`.
 * Valori del motore: `'ally' | 'neutral' | 'hostile'`.
 */
export type RelationshipMap = Record<string, Record<string, string>>;
/** OP-OBJECTS — parametri della creazione di reparti (armata esistente o nuova). */
export interface FormationOptions { formations?: number; armyId?: string | null; name?: string }
export type NationalAccountMap = Record<string, any>;
export interface NationalHistoryEntry {
  date: string;
  turn?: number;
  account: Record<string, any>;
}

export interface MandateDecision {
  mandateId: string;
  kind: string;
  resourceId: string;
  minStock: string;
  availableStock: string;
  shortfall: string;
  asOfDate: string;
  status: string;
}

/** M07 passo 2 — obblighi di manutenzione degli impianti (proiezione read-only). */
export interface MaintenanceObligationView {
  facilityId: string;
  typeId: string;
  typeName: string;
  regionId: string;
  operational: boolean;
  resourceId: string;
  baseUnits: string;
  periodDays: number;
  available: string;
  sufficient: boolean;
  shortfall: string;
}

export type NotifyFn = (message: string, kind?: 'info' | 'success' | 'error') => void;

export interface UseNationSnapshotOptions {
  gameId: string | null;
  currentTurn: number | undefined;
  currentDate?: string;
  worldRevision?: number;
  headBranchId?: string | null;
  notify: NotifyFn;
}

export interface NationSnapshot {
  nationalAccounts: NationalAccountMap;
  setNationalAccounts: React.Dispatch<React.SetStateAction<NationalAccountMap>>;
  nationalHistory: NationalHistoryEntry[];
  setNationalHistory: React.Dispatch<React.SetStateAction<NationalHistoryEntry[]>>;
  nationalResources: NationalResources;
  setNationalResources: React.Dispatch<React.SetStateAction<NationalResources>>;
  /** Dossier Nazionale — baseline canonica del Turno 0 (sola lettura). */
  nationalInitialProfile: CountryInitialProfilePayload | null;
  setNationalInitialProfile: React.Dispatch<React.SetStateAction<CountryInitialProfilePayload | null>>;
  /**
   * Dossier Nazionale — la baseline **verificata**: la riga di
   * `national_account_history` scritta dal bootstrap al giorno Mondo, turno 1.
   * `null` per un salvataggio legacy: in quel caso resta il profilo stimato.
   */
  nationalOpeningSnapshot: NationalHistoryEntry | null;
  setNationalOpeningSnapshot: React.Dispatch<React.SetStateAction<NationalHistoryEntry | null>>;
  nationalArms: NationalArms | null;
  /** Registro degli ordini di forza: si ricarica a ogni nuovo arsenale. */
  forceReceipts: ForceReceiptPayload[] | null;
  setNationalArms: React.Dispatch<React.SetStateAction<NationalArms | null>>;
  nationalGovernment: GovernmentSnapshot | null;
  setNationalGovernment: React.Dispatch<React.SetStateAction<GovernmentSnapshot | null>>;
  nationalFiscalPolicy: FiscalPolicyInfo | null;
  setNationalFiscalPolicy: React.Dispatch<React.SetStateAction<FiscalPolicyInfo | null>>;
  fiscalPolicyBusy: boolean;
  nationalPressures: PeacetimePressure[];
  setNationalPressures: React.Dispatch<React.SetStateAction<PeacetimePressure[]>>;
  recentPressures: PeacetimePressure[];
  setRecentPressures: React.Dispatch<React.SetStateAction<PeacetimePressure[]>>;
  /** WS-GOV-SITUATIONS-LOOP P1.8 — i seguiti dovuti delle decisioni chiuse. */
  nationalFollowUps: GovernmentFollowUpView[];
  /** WS-GOV-ADVISOR-HUB — il briefing del Primo Consulente. */
  nationalAdvisorBrief: GovernmentAdvisorBriefView | null;
  pressureBusy: boolean;
  nationalCrisis: CrisisSnapshot | null;
  /** GAMEPLAY-LONG: obiettivi persistenti delle potenze del teatro. */
  /** H11 — filoni del mondo che toccano il giocatore. */
  storylines: NonNullable<Awaited<ReturnType<typeof gameApi.nationalState>>['storylines']>;
  strategicAgenda: { powers: PowerAgenda[] } | null;
  /** Registro strutturato degli impegni (trattati, promesse, ultimatum). */
  commitments: { commitments: Commitment[]; attention: Commitment[] } | null;
  setNationalCrisis: React.Dispatch<React.SetStateAction<CrisisSnapshot | null>>;
  gameEnding: GameEnding | null;
  setGameEnding: React.Dispatch<React.SetStateAction<GameEnding | null>>;
  governmentVoices: GovernmentVoicesResponse | null;
  setGovernmentVoices: React.Dispatch<React.SetStateAction<GovernmentVoicesResponse | null>>;
  governmentVoicesLoading: boolean;
  governmentVoicesError: string | null;
  setGovernmentVoicesError: React.Dispatch<React.SetStateAction<string | null>>;
  mandateDecisions: MandateDecision[];
  setMandateDecisions: React.Dispatch<React.SetStateAction<MandateDecision[]>>;
  maintenanceObligations: MaintenanceObligationView[];
  /** MAP P2 — read model militare persistente globale (player + NPC). */
  militaryUnits: MilitaryUnitPayload[];
  militaryFronts: WarFrontPayload[];
  militaryStateLoading: boolean;
  militaryStateError: string | null;
  /** Provenance of the published military read model; never a simulation revision. */
  militarySnapshotKey: string | null;
  refreshMilitaryState: () => Promise<void>;
  /** MAP P3 — relazioni canoniche per il layer Diplomazia (fail-closed). */
  relationships: RelationshipMap | null;
  /** Provenance of the already-loaded diplomatic read model. */
  relationshipsSnapshotKey: string | null;
  /**
   * N01 — nomi pubblici delle polity, dalla stessa risposta della matrice.
   * `null` = il motore non li ha pubblicati (o la fonte è caduta): il nome della
   * nazione si dichiara assente, non si ricava dalla geografia.
   */
  relationshipNames: Record<string, string> | null;
  /** MAP P6 — geografia economica canonica mondiale dello snapshot corrente. */
  worldMapAssets: WorldMapAssetsPayload | null;
  /**
   * MAP P6.1 — tre stati distinti, perché `null` da solo confondeva
   * «mondo legacy» (fallback P5.1 ammesso) con «errore della sorgente»
   * (fail-closed: nessun fallback, il layer dichiara l'indisponibilità).
   */
  worldMapAssetsStatus: WorldMapAssetsStatus;
  worldMapAssetsError: string | null;
  relationshipsLoading: boolean;
  relationshipsError: string | null;
  refreshRelationships: () => Promise<void>;
  /** Azzera l'intero snapshot (nessuna partita attiva). */
  resetNational: () => void;
  procureEquipment: (mode: 'build' | 'buy', equipmentId: string, quantity?: number) => Promise<void>;
  /** OP-OBJECTS — anteprima PRIMA → DOPO della creazione di reparti (sola lettura). */
  previewFormation: (options?: FormationOptions) => Promise<FormationImpactPayload>;
  /** OP-OBJECTS — crea davvero i reparti: il motore paga e aggiorna il mondo. */
  raiseFormation: (options?: FormationOptions) => Promise<void>;
  /**
   * MILITARY-UNITS — azione su un reparto: `dryRun` è l'anteprima PRIMA → DOPO,
   * altrimenti il motore applica e i dati pubblicati vengono ricaricati.
   */
  unitAction: (request: UnitActionRequest) => Promise<UnitActionImpactPayload>;
  /** P1 Forze — Arruola / Richiama dal bacino: anteprima o esecuzione. */
  recallReserves: (men: number, dryRun?: boolean) => Promise<ForceRecallPreview | ForceRecallResult>;
  /** P1 Forze — organizzazione libera delle divisioni. */
  organizeForces: (request: OrganizationRequest) => Promise<OrganizationImpactPayload>;
  /**
   * MILITARY-UNITS PR2 — mossa di un reparto sul fronte (Attacca · Difendi ·
   * Riserva · Ripiega): `dryRun` è l'anteprima, altrimenti il motore applica.
   */
  unitOrder: (request: UnitOrderRequest) => Promise<UnitOrderImpactPayload>;
  tradeNaturalResource: (mode: 'sell' | 'buy', resourceId: string, quantity: number) => Promise<void>;
  borrowSovereignDebt: (amountMld: number, termYears: number) => Promise<void>;
  setFiscalPolicy: (taxRatePct: number) => Promise<void>;
  resolvePressure: (pressureId: string, optionId: string) => Promise<void>;
  loadGovernmentVoices: () => Promise<void>;
  acknowledgeMandateDecision: (mandateId: string, kind: string) => Promise<void>;
}


/** Chiede alla cronaca di rileggere subito (voce immediata dopo un'operazione). */
function requestFeedRefresh() {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('ws:feed-refresh'));
}
export function useNationSnapshot({
  gameId,
  currentTurn,
  currentDate,
  worldRevision,
  headBranchId,
  notify,
}: UseNationSnapshotOptions): NationSnapshot {
  const [nationalAccounts, setNationalAccounts] = useState<NationalAccountMap>({});
  const [nationalHistory, setNationalHistory] = useState<NationalHistoryEntry[]>([]);
  const [nationalResources, setNationalResources] = useState<NationalResources>(null);
  const [nationalInitialProfile, setNationalInitialProfile] = useState<CountryInitialProfilePayload | null>(null);
  const [nationalOpeningSnapshot, setNationalOpeningSnapshot] = useState<NationalHistoryEntry | null>(null);
  const [nationalArms, setNationalArms] = useState<NationalArms | null>(null);
  const [forceReceipts, setForceReceipts] = useState<ForceReceiptPayload[] | null>(null);
  // Ogni nuovo arsenale (operazione Forze, chat, turno) rilegge le ricevute:
  // il registro non resta indietro rispetto ai numeri che il giocatore vede.
  useEffect(() => {
    if (!gameId || !nationalArms) return;
    let cancelled = false;
    gameApi.forceReceipts(gameId)
      .then(result => { if (!cancelled) setForceReceipts(result.receipts); })
      .catch(() => { if (!cancelled) setForceReceipts(null); });
    return () => { cancelled = true; };
  }, [gameId, nationalArms, currentTurn]);
  const [nationalGovernment, setNationalGovernment] = useState<GovernmentSnapshot | null>(null);
  const [nationalFiscalPolicy, setNationalFiscalPolicy] = useState<FiscalPolicyInfo | null>(null);
  const [fiscalPolicyBusy, setFiscalPolicyBusy] = useState(false);
  const [nationalPressures, setNationalPressures] = useState<PeacetimePressure[]>([]);
  const [recentPressures, setRecentPressures] = useState<PeacetimePressure[]>([]);
  const [nationalFollowUps, setNationalFollowUps] = useState<GovernmentFollowUpView[]>([]);
  const [nationalAdvisorBrief, setNationalAdvisorBrief] = useState<GovernmentAdvisorBriefView | null>(null);
  const [pressureBusy, setPressureBusy] = useState(false);
  const [nationalCrisis, setNationalCrisis] = useState<CrisisSnapshot | null>(null);
  const [strategicAgenda, setStrategicAgenda] = useState<{ powers: PowerAgenda[] } | null>(null);
  // H11 — filoni del mondo che toccano il giocatore (significato del preset).
  const [storylines, setStorylines] = useState<NonNullable<Awaited<ReturnType<typeof gameApi.nationalState>>['storylines']>>([]);
  const [commitments, setCommitments] = useState<{ commitments: Commitment[]; attention: Commitment[] } | null>(null);
  const [gameEnding, setGameEnding] = useState<GameEnding | null>(null);
  const [governmentVoices, setGovernmentVoices] = useState<GovernmentVoicesResponse | null>(null);
  const [governmentVoicesLoading, setGovernmentVoicesLoading] = useState(false);
  const [governmentVoicesError, setGovernmentVoicesError] = useState<string | null>(null);
  const [mandateDecisions, setMandateDecisions] = useState<MandateDecision[]>([]);
  const [maintenanceObligations, setMaintenanceObligations] = useState<MaintenanceObligationView[]>([]);
  const [militaryUnits, setMilitaryUnits] = useState<MilitaryUnitPayload[]>([]);
  const [militaryFronts, setMilitaryFronts] = useState<WarFrontPayload[]>([]);
  const [militaryStateLoading, setMilitaryStateLoading] = useState(false);
  const [militaryStateError, setMilitaryStateError] = useState<string | null>(null);
  const militaryRequest = useRef(0);
  const militarySourceKey = actionSnapshotKey({ id: gameId, currentTurn, currentDate, worldRevision, headBranchId });
  const [militarySnapshotKey, setMilitarySnapshotKey] = useState<string | null>(null);
  /**
   * MAP P6 — asset economici canonici **dello snapshot corrente**: legati a
   * turno/data/revisione/ramo, invalidati all'avvio di ogni refresh. Una
   * risposta di un ramo precedente non può sovrascrivere quella nuova.
   */
  const [worldMapAssets, setWorldMapAssets] = useState<WorldMapAssetsPayload | null>(null);
  const [worldMapAssetsStatus, setWorldMapAssetsStatus] = useState<WorldMapAssetsStatus>('loading');
  const [worldMapAssetsError, setWorldMapAssetsError] = useState<string | null>(null);
  const worldMapAssetsRequest = useRef(0);
  const [relationships, setRelationships] = useState<RelationshipMap | null>(null);
  const [relationshipsSnapshotKey, setRelationshipsSnapshotKey] = useState<string | null>(null);
  // N01: i nomi pubblici delle polity arrivano dalla **stessa** risposta che
  // porta la matrice (`{ relationships, names }`). Prima venivano scartati, e il
  // nome della nazione finiva per essere ricavato dalla geografia — col risultato
  // che il dossier si intitolava col nome di una provincia.
  const [relationshipNames, setRelationshipNames] = useState<Record<string, string> | null>(null);
  const [relationshipsLoading, setRelationshipsLoading] = useState(false);
  const [relationshipsError, setRelationshipsError] = useState<string | null>(null);
  const relationshipsRequest = useRef(0);
  // Generazione del canonical snapshot: impedisce a refresh post-mutation
  // iniziati in turno/ramo A di pubblicare dati dentro B.
  const snapshotEpoch = useRef(0);
  useEffect(() => { snapshotEpoch.current += 1; }, [gameId, currentTurn, currentDate, worldRevision, headBranchId]);

  const resetNational = useCallback(() => {
    setNationalAccounts({});
    setNationalHistory([]);
    setNationalResources(null);
    setNationalInitialProfile(null);
    setNationalOpeningSnapshot(null);
    setNationalArms(null);
    setNationalGovernment(null);
    setNationalFiscalPolicy(null);
    setNationalPressures([]);
    setRecentPressures([]);
    setNationalCrisis(null);
    setGameEnding(null);
    setGovernmentVoices(null);
    setGovernmentVoicesError(null);
    setMandateDecisions([]);
    setMaintenanceObligations([]);
    setMilitaryUnits([]);
    setMilitaryFronts([]);
    setMilitaryStateLoading(false);
    setMilitaryStateError(null);
    setMilitarySnapshotKey(null);
    militaryRequest.current += 1;
    setRelationships(null);
    setRelationshipNames(null);
    setRelationshipsLoading(false);
    setRelationshipsError(null);
    relationshipsRequest.current += 1;
    setRelationshipsSnapshotKey(null);
    setWorldMapAssets(null);
    setWorldMapAssetsStatus('loading');
    setWorldMapAssetsError(null);
    worldMapAssetsRequest.current += 1;
    snapshotEpoch.current += 1;
  }, []);

  /**
   * MAP P2 — units e fronts condividono un solo lifecycle. Sono una proiezione
   * delle API persistenti, mai uno stato militare parallelo della mappa.
   */
  const refreshMilitaryState = useCallback(async () => {
    if (!gameId) return;
    const request = ++militaryRequest.current;
    setMilitaryStateLoading(true);
    setMilitaryStateError(null);
    setMilitarySnapshotKey(null);
    try {
      const [unitResponse, frontResponse] = await Promise.all([
        gameApi.militaryUnits(gameId),
        gameApi.militaryFronts(gameId),
      ]);
      if (request !== militaryRequest.current) return;
      setMilitaryUnits(unitResponse.units || []);
      setMilitaryFronts(frontResponse.fronts || []);
      setMilitarySnapshotKey(militarySourceKey);
    } catch (error) {
      if (request !== militaryRequest.current) return;
      console.warn('[App] Situazione militare non disponibile:', error);
      // Fail closed: lo stato operativo attuale è una fotografia, non una cache.
      // Uno snapshot precedente non deve restare visibile come se fosse corrente
      // (advance, rewind, restore, branch change o load potrebbero averlo reso falso).
      setMilitaryUnits([]);
      setMilitaryFronts([]);
      setMilitaryStateError('Situazione militare non disponibile');
    } finally {
      if (request === militaryRequest.current) setMilitaryStateLoading(false);
    }
  }, [gameId, militarySourceKey]);

  // Non mostrare mai per un istante i reparti della partita precedente.
  useEffect(() => {
    setMilitaryUnits([]);
    setMilitaryFronts([]);
    setMilitaryStateError(null);
    setRelationships(null);
    setRelationshipsError(null);
    setRelationshipsSnapshotKey(null);
  }, [gameId]);

  /**
   * MAP P3 / P3.1 — le relazioni diplomatiche seguono lo stesso lifecycle della
   * partita e sono fail-closed. All'avvio del refresh la matrice precedente
   * viene invalidata: `CURRENT STATE ≠ LAST KNOWN STATE`. Durante il pending il
   * layer Diplomazia resta non disponibile invece di mostrare una fotografia
   * che potrebbe descrivere un mondo che non esiste più.
   */
  const refreshRelationships = useCallback(async () => {
    if (!gameId) return;
    const request = ++relationshipsRequest.current;
    setRelationshipsLoading(true);
    setRelationshipsError(null);
    setRelationships(null);
    setRelationshipsSnapshotKey(null);
    try {
      const data = await gameApi.getRelationships(gameId);
      if (request !== relationshipsRequest.current) return;
      // Il motore risponde `{ relationships, names }`: la matrice serve al layer
      // diplomazia, i nomi servono al nome della nazione (N01). Una sola
      // risposta, un solo stato: nessuna seconda fonte di nomi nel client.
      setRelationships(data?.relationships || {});
      // Il nome canonico può arrivare da entrambe le fonti strutturate del
      // motore: la risposta delle relazioni vince, `world.polityNames` riempie
      // solo le voci che quella risposta non pubblica. Senza nessuna delle due
      // resta la forma legacy (anche l'oggetto vuoto resta vuoto).
      const worldNames = useGameStore.getState().currentWorld?.polityNames;
      setRelationshipNames(data?.names
        ? (combinePolityNames(worldNames, data.names) ?? data.names)
        : (combinePolityNames(worldNames, null) ?? null));
      setRelationshipsSnapshotKey(militarySourceKey);
    } catch (error) {
      if (request !== relationshipsRequest.current) return;
      console.warn('[App] Relazioni diplomatiche non disponibili:', error);
      setRelationships(null);
      // I nomi non vengono conservati da un tentativo precedente: se la fonte è
      // caduta, l'assenza va dichiarata, non mascherata con dati vecchi.
      setRelationshipNames(null);
      setRelationshipsError('Relazioni diplomatiche non disponibili');
    } finally {
      if (request === relationshipsRequest.current) setRelationshipsLoading(false);
    }
  }, [gameId, militarySourceKey]);

  /**
   * MAP P6 — giacimenti e impianti canonici di **tutte** le potenze. Fail closed:
   * all'avvio del refresh la fotografia precedente viene scartata (mai asset
   * stale di un turno o di un ramo più vecchio); in errore resta `null`, quindi
   * il layer torna al fallback player-scoped invece di mostrare un mondo vecchio.
   * Un mondo legacy (`canonical: false`) non è un errore: significa «nessun dato
   * canonico», e il fallback P5.1 resta valido.
   */
  const refreshWorldMapAssets = useCallback(async () => {
    if (!gameId) return;
    const request = ++worldMapAssetsRequest.current;
    setWorldMapAssetsError(null);
    setWorldMapAssets(null);
    setWorldMapAssetsStatus('loading');
    try {
      const data = await gameApi.mapAssets(gameId);
      if (request !== worldMapAssetsRequest.current) return;
      setWorldMapAssets(data?.canonical ? data : null);
      setWorldMapAssetsStatus(data?.canonical ? 'canonical' : 'legacy');
    } catch (error) {
      if (request !== worldMapAssetsRequest.current) return;
      console.warn('[App] Asset economici canonici non disponibili:', error);
      setWorldMapAssets(null);
      setWorldMapAssetsStatus('error');
      setWorldMapAssetsError('Dati territoriali non disponibili');
    }
  }, [gameId]);

  // Turno, data, revisione e ramo coprono advance, checkpoint, rewind e load.
  useEffect(() => {
    if (!gameId) return;
    void refreshMilitaryState();
    void refreshRelationships();
    void refreshWorldMapAssets();
  }, [gameId, currentTurn, currentDate, worldRevision, headBranchId, refreshMilitaryState, refreshRelationships, refreshWorldMapAssets]);

  // Il bollettino usa dati aggregati dal motore, non formule del browser.
  useEffect(() => {
    if (!gameId) {
      resetNational();
      return;
    }
    // Cambia il turno: le voci del consiglio appartengono al turno e vanno rigenerate.
    setGovernmentVoices(null);
    setGovernmentVoicesError(null);
    let cancelled = false;
    // Fence della lettura: una risposta partita in un turno/ramo precedente non
    // pubblica la sua fotografia dentro quello corrente.
    const epoch = snapshotEpoch.current;
    // Il conto nazionale è disponibile anche nei giochi legacy; le decisioni
    // mandato appartengono invece solo al percorso strict e un 409 significa
    // semplicemente «nessuna decisione applicabile», non un errore del dossier.
    gameApi.nationalState(gameId)
      .then((national) => {
        if (!cancelled && epoch === snapshotEpoch.current) {
          setNationalAccounts(national.accounts || {});
          setNationalHistory(national.history || []);
          setNationalResources(normalizeResources(national.resources));
          setNationalInitialProfile(national.initialProfile ?? null);
          setNationalOpeningSnapshot(national.openingSnapshot ?? null);
          setNationalGovernment(national.government ?? null);
          setNationalFiscalPolicy(national.fiscalPolicy ?? null);
          setNationalCrisis(national.crisis ?? null);
          setStrategicAgenda(national.strategicAgenda ?? null);
          setCommitments(national.commitments ?? null);
          setStorylines(national.storylines ?? []);
          setGameEnding(national.crisis?.ending ?? null);
        }
      })
      .catch(error => console.warn('[App] Impossibile caricare il conto nazionale:', error));
    // Le sfide di pace nascono dal motore e vivono nel dossier: leggerle qui
    // evita che un turno senza sfide visibili sembri vuoto.
    gameApi.peacetimePressures(gameId)
      .then((data) => { if (!cancelled) { setNationalPressures(data.pressures || []); setRecentPressures(data.recent || []); setNationalFollowUps(data.followUps || []); setNationalAdvisorBrief(data.brief ?? null); } })
      .catch(error => console.warn('[App] Impossibile caricare le sfide del momento:', error));
    gameApi.arsenal(gameId)
      .then((arms) => { if (!cancelled) setNationalArms(arms); })
      .catch(error => console.warn('[App] Impossibile caricare l’arsenale:', error));
    gameApi.mandateDecisions(gameId)
      .then((decisions) => {
        if (!cancelled) {
          setMandateDecisions(decisions.decisions || []);
          setMaintenanceObligations(decisions.maintenance || []);
        }
      })
      .catch((error: any) => {
        if (!cancelled) { setMandateDecisions([]); setMaintenanceObligations([]); }
        if (error?.status !== 409) console.warn('[App] Impossibile caricare le decisioni mandato:', error);
      });
    return () => { cancelled = true; };
  }, [gameId, currentTurn, currentDate, worldRevision, headBranchId, resetNational]);

  const acknowledgeMandateDecision = useCallback(async (mandateId: string, kind: string) => {
    if (!gameId) return;
    const epoch = snapshotEpoch.current;
    try {
      await gameApi.acknowledgeMandateDecision(gameId, mandateId, kind);
      // Il promemoria appartiene al turno/ramo in cui è stato chiesto: una
      // risposta che arriva dopo un cambio non deve aggiornare né avvisare.
      if (epoch !== snapshotEpoch.current) return;
      setMandateDecisions((previous) => previous.filter((item) => !(item.mandateId === mandateId && item.kind === kind)));
      notify('Promemoria del mandato registrato.', 'success');
    } catch (error) {
      if (epoch !== snapshotEpoch.current) return;
      console.error('[App] Impossibile registrare la decisione mandato:', error);
      notify('Impossibile registrare il promemoria del mandato.', 'error');
    }
  }, [gameId, notify]);

  // Le anime del governo parlano con il motore LLM: una chiamata on-demand per
  // turno, quando il giocatore apre la scheda Governo. Se il modello non
  // risponde, la scheda resta utilizzabile con la richiesta deterministica.
  const governmentVoicesRequestedRef = useRef<string | null>(null);
  const loadGovernmentVoices = useCallback(async () => {
    if (!gameId) return;
    // Un tentativo per turno: un errore non deve innescare un ciclo di retry.
    const requestKey = `${gameId}:${currentTurn ?? 0}:${currentDate ?? ''}:${worldRevision ?? 0}:${headBranchId ?? ''}`;
    if (governmentVoicesRequestedRef.current === requestKey) return;
    governmentVoicesRequestedRef.current = requestKey;
    const epoch = snapshotEpoch.current;
    setGovernmentVoicesLoading(true);
    setGovernmentVoicesError(null);
    try {
      const voices = await gameApi.governmentVoices(gameId);
      if (epoch !== snapshotEpoch.current) return;
      setGovernmentVoices(voices);
    } catch (error) {
      if (epoch !== snapshotEpoch.current) return;
      console.warn('[App] Impossibile far parlare il consiglio:', error);
      setGovernmentVoicesError('Il consiglio non ha risposto: restano le richieste ufficiali.');
    } finally {
      setGovernmentVoicesLoading(false);
    }
  }, [gameId, currentTurn, currentDate, worldRevision, headBranchId]);

  // Costruisci o importa equipaggiamento: aggiorna arsenale e scorte.
  const procureEquipment = useCallback(async (mode: 'build' | 'buy', equipmentId: string, quantity = 1) => {
    if (!gameId) return;
    const epoch = snapshotEpoch.current;
    try {
      const result = await gameApi.procure(gameId, mode, equipmentId, quantity);
      // Il motore ha già applicato la mutazione; la notifica e la fotografia
      // pubblicata appartengono però al turno/ramo che ha inviato la richiesta.
      // Se nel frattempo è cambiato, non si annuncia un esito vecchio né si
      // sovrascrive lo snapshot nuovo con il reload di quello precedente.
      if (epoch !== snapshotEpoch.current) return;
      if (result.complete) {
        notify(`Importati ${result.quantity} × ${result.name}.`, 'success');
      } else {
        notify(`Ordine avviato: ${result.quantity} × ${result.name} — completamento ${result.order?.progress ?? 0}%.`, 'success');
      }
      if (result.financedMln > 0) {
        notify(`Spesa finanziata a debito: ${formatMoney(result.financedMln / 1000, { currency: 'mld', decimals: 3 })} (debito ${formatMoney(result.debtMld, { currency: 'mld', decimals: 2 })}).`, 'info');
      }
      requestFeedRefresh();
      const [arms, national] = await Promise.all([
        gameApi.arsenal(gameId),
        gameApi.nationalState(gameId),
      ]);
      if (epoch !== snapshotEpoch.current) return;
      setNationalArms(arms);
      setNationalResources(normalizeResources(national.resources));
      setNationalInitialProfile(national.initialProfile ?? null);
      setNationalOpeningSnapshot(national.openingSnapshot ?? null);
      setNationalAccounts(national.accounts || {});
      setNationalGovernment(national.government ?? null);
    } catch (error: any) {
      if (epoch !== snapshotEpoch.current) return;
      console.error('[App] Procurement fallito:', error);
      const message = String(error?.message || '');
      const reason = message.includes('credit_exhausted') ? 'Cassa e credito insufficienti: debito al limite.'
        : message.includes('build_unavailable') ? 'Capacità insufficienti per costruire questa arma.'
        : message.includes('equipment_quantity_invalid') ? 'Quantità richiesta troppo grande.'
        : 'Acquisto non riuscito.';
      notify(reason, 'error');
    }
  }, [gameId, notify]);

  /**
   * OP-OBJECTS — creazione di reparti. Il motore calcola l'anteprima PRIMA → DOPO
   * e, alla conferma, paga il materiale, scala il deposito e aggiunge l'armata al
   * mondo: qui si ricaricano soltanto i dati pubblicati, senza ricalcolare nulla.
   */
  const previewFormation = useCallback(async (options: FormationOptions = {}) => {
    if (!gameId) throw new Error('formation_blocked: nessuna partita attiva');
    return gameApi.formationPreview(gameId, options);
  }, [gameId]);

  const raiseFormation = useCallback(async (options: FormationOptions = {}) => {
    if (!gameId) return;
    const epoch = snapshotEpoch.current;
    try {
      const result = await gameApi.raiseFormation(gameId, options);
      if (epoch !== snapshotEpoch.current) return;
      notify(
        `${result.formations > 1 ? `${result.formations} reparti` : result.name} in linea${result.regionName ? ` a ${result.regionName}` : ''}: ${result.spentMln >= 1000 ? formatMoney(result.spentMln / 1000, { currency: 'mld', decimals: 3 }) : `${formatDecimal(Math.round(result.spentMln), 0)} mln`} di materiale.`,
        'success',
      );
      if (result.financedMln > 0) {
        notify(`Spesa finanziata a debito: ${formatMoney(result.financedMln / 1000, { currency: 'mld', decimals: 3 })}.`, 'info');
      }
      const [arms, national] = await Promise.all([
        gameApi.arsenal(gameId),
        gameApi.nationalState(gameId),
        refreshMilitaryState(),
      ]);
      if (epoch !== snapshotEpoch.current) return;
      setNationalArms(arms);
      setNationalResources(normalizeResources(national.resources));
      setNationalInitialProfile(national.initialProfile ?? null);
      setNationalOpeningSnapshot(national.openingSnapshot ?? null);
      setNationalAccounts(national.accounts || {});
      setNationalGovernment(national.government ?? null);
    } catch (error: any) {
      if (epoch !== snapshotEpoch.current) return;
      console.error('[App] Formazione reparto fallita:', error);
      const message = String(error?.message || '');
      const reason = message.includes('formation_blocked')
        ? message.replace(/^.*formation_blocked:\s*/, '') || 'Materiale insufficiente per formare il reparto.'
        : message.includes('credit_exhausted') ? 'Cassa e credito insufficienti: debito al limite.'
        : 'Reparto non formato.';
      notify(reason, 'error');
    }
  }, [gameId, notify, refreshMilitaryState]);

  /**
   * MILITARY-UNITS — azione su un reparto (Rinforza · Riequipaggia · Trasferisci
   * · Cambia armata). Il motore decide e applica; qui si ricaricano soltanto i
   * dati pubblicati e, quando l'azione è andata a segno, lo si dice al giocatore.
   */
  /**
   * MILITARY-UNITS PR2 — mossa del reparto sul fronte. Stesso motore degli NPC:
   * qui cambia solo chi sceglie l'ordine. L'anteprima non scrive nulla.
   */
  const unitOrder = useCallback(async (request: UnitOrderRequest) => {
    if (!gameId) throw new Error('unit_unknown: nessuna partita attiva');
    const epoch = snapshotEpoch.current;
    try {
      const result = await gameApi.unitOrder(gameId, request);
      if (request.dryRun || epoch !== snapshotEpoch.current) return result;
      if (!result.applied) {
        notify(result.note || 'Ordine non applicato.', 'info');
        return result;
      }
      notify(result.note, 'success');
      requestFeedRefresh();
      const [arms, national] = await Promise.all([
        gameApi.arsenal(gameId),
        gameApi.nationalState(gameId),
        refreshMilitaryState(),
      ]);
      if (epoch !== snapshotEpoch.current) return result;
      setNationalArms(arms);
      setNationalResources(normalizeResources(national.resources));
      setNationalInitialProfile(national.initialProfile ?? null);
      setNationalOpeningSnapshot(national.openingSnapshot ?? null);
      setNationalAccounts(national.accounts || {});
      setNationalGovernment(national.government ?? null);
      return result;
    } catch (error: any) {
      if (epoch !== snapshotEpoch.current) throw error;
      console.error('[App] Ordine del reparto fallito:', error);
      const message = String(error?.message || '');
      const reason = message.includes('front_unknown')
        ? 'Il reparto non e\' in un fronte: nessun ordine da dare.'
        : message.includes('order_unknown')
          ? 'Ordine non riconosciuto dal motore.'
          : message.includes('unit_unknown')
            ? message.replace(/^.*unit_unknown:\s*/, '') || 'Reparto inesistente.'
            : message.replace(/^.*(front_unknown|order_unknown|unit_unknown):\s*/, '') || 'Ordine non applicato.';
      notify(reason, 'error');
      throw error;
    }
  }, [gameId, notify, refreshMilitaryState]);

  const unitAction = useCallback(async (request: UnitActionRequest) => {
    if (!gameId) throw new Error('unit_unknown: nessuna partita attiva');
    const epoch = snapshotEpoch.current;
    try {
      const result = await gameApi.unitAction(gameId, request);
      if (request.dryRun || epoch !== snapshotEpoch.current) return result;
      if (!result.applied) {
        notify(result.blockedReason || result.note || 'Azione non applicata.', 'info');
        return result;
      }
      notify(result.blockedReason || result.note, result.blocked ? 'info' : 'success');
      requestFeedRefresh();
      const [arms, national] = await Promise.all([
        gameApi.arsenal(gameId),
        gameApi.nationalState(gameId),
        refreshMilitaryState(),
      ]);
      if (epoch !== snapshotEpoch.current) return result;
      setNationalArms(arms);
      setNationalResources(normalizeResources(national.resources));
      setNationalInitialProfile(national.initialProfile ?? null);
      setNationalOpeningSnapshot(national.openingSnapshot ?? null);
      setNationalAccounts(national.accounts || {});
      setNationalGovernment(national.government ?? null);
      return result;
    } catch (error: any) {
      if (epoch !== snapshotEpoch.current) throw error;
      console.error('[App] Azione sul reparto fallita:', error);
      const message = String(error?.message || '');
      const reason = message.includes('unit_unknown')
        ? message.replace(/^.*unit_unknown:\s*/, '') || 'Reparto inesistente.'
        : message.includes('region_unknown') || message.includes('army_unknown')
          ? message.replace(/^.*(region_unknown|army_unknown):\s*/, '') || 'Destinazione non valida.'
          : message.includes('equipment_unknown') || message.includes('unit_invalid')
            ? message.replace(/^.*(equipment_unknown|unit_invalid):\s*/, '') || 'Azione non valida.'
            : 'Azione non eseguita.';
      notify(reason, 'error');
      throw error;
    }
  }, [gameId, notify, refreshMilitaryState]);


  /**
   * P1 — Arruola / Richiama: `dryRun` è l'anteprima (costo, tetto, delta),
   * altrimenti il motore richiama davvero e le cifre si ricaricano subito.
   */
  const recallReserves = useCallback(async (men: number, dryRun = false): Promise<ForceRecallPreview | ForceRecallResult> => {
    if (!gameId) throw new Error('unit_unknown: nessuna partita attiva');
    const epoch = snapshotEpoch.current;
    const result = await gameApi.recallReserves(gameId, men, dryRun);
    if (dryRun || epoch !== snapshotEpoch.current) return result;
    if ('blocked' in result && result.blocked) {
      notify(result.blockedReason || 'Richiamo non applicato.', 'info');
      return result;
    }
    notify((result as ForceRecallResult).note || 'Richiamo eseguito.', 'success');
    requestFeedRefresh();
    const [arms, national] = await Promise.all([gameApi.arsenal(gameId), gameApi.nationalState(gameId), refreshMilitaryState()]);
    if (epoch === snapshotEpoch.current) {
      setNationalArms(arms);
      setNationalResources(normalizeResources(national.resources));
      setNationalInitialProfile(national.initialProfile ?? null);
      setNationalOpeningSnapshot(national.openingSnapshot ?? null);
      setNationalAccounts(national.accounts || {});
      setNationalGovernment(national.government ?? null);
    }
    return result;
  }, [gameId, notify, refreshMilitaryState]);

  const organizeForces = useCallback(async (request: OrganizationRequest) => {
    if (!gameId) throw new Error('unit_unknown: nessuna partita attiva');
    const epoch = snapshotEpoch.current;
    try {
      const result = await gameApi.organizeForces(gameId, request);
      if (request.dryRun || epoch !== snapshotEpoch.current) return result;
      if (!result.applied) {
        notify(result.blockedReason || result.note || 'Organizzazione non applicata.', 'info');
        return result;
      }
      notify(result.note, 'success');
      const [arms, national] = await Promise.all([
        gameApi.arsenal(gameId),
        gameApi.nationalState(gameId),
        refreshMilitaryState(),
      ]);
      if (epoch !== snapshotEpoch.current) return result;
      setNationalArms(arms);
      setNationalResources(normalizeResources(national.resources));
      setNationalInitialProfile(national.initialProfile ?? null);
      setNationalOpeningSnapshot(national.openingSnapshot ?? null);
      setNationalAccounts(national.accounts || {});
      setNationalGovernment(national.government ?? null);
      return result;
    } catch (error: any) {
      if (epoch !== snapshotEpoch.current) throw error;
      const message = String(error?.message || '');
      const reason = message.includes('unit_forbidden')
        ? message.replace(/^.*unit_forbidden:\s*/, '') || 'La divisione può nascere solo in una provincia controllata dal paese.'
        : message.includes('unit_invalid')
          ? message.replace(/^.*unit_invalid:\s*/, '') || 'Operazione non valida.'
          : 'Organizzazione non eseguita.';
      notify(reason, 'error');
      throw error;
    }
  }, [gameId, notify, refreshMilitaryState]);
  // Vendi o compra una risorsa naturale sul mercato: denaro ↔ magazzino.
  const tradeNaturalResource = useCallback(async (mode: 'sell' | 'buy', resourceId: string, quantity: number) => {
    if (!gameId) return;
    const epoch = snapshotEpoch.current;
    try {
      const result = await gameApi.tradeResource(gameId, mode, resourceId, quantity);
      if (epoch !== snapshotEpoch.current) return;
      notify(
        `${mode === 'sell' ? 'Vendute' : 'Comprate'} ${result.quantity} unità di ${result.quote.label} per ${result.total} mld.`,
        'success',
      );
      const national = await gameApi.nationalState(gameId);
      if (epoch !== snapshotEpoch.current) return;
      setNationalResources(normalizeResources(national.resources));
      setNationalInitialProfile(national.initialProfile ?? null);
      setNationalOpeningSnapshot(national.openingSnapshot ?? null);
      setNationalGovernment(national.government ?? null);
    } catch (error: any) {
      if (epoch !== snapshotEpoch.current) return;
      console.error('[App] Scambio risorsa fallito:', error);
      const message = String(error?.message || '');
      const reason = message.includes('insufficient_stockpile') ? 'Magazzino insufficiente per vendere.'
        : message.includes('insufficient_money') ? 'Cassa insufficiente per comprare.'
        : message.includes('resource_not_held') ? 'La nazione non possiede questa risorsa.'
        : message.includes('unknown_resource') ? 'Risorsa sconosciuta.'
        : 'Scambio non riuscito.';
      notify(reason, 'error');
    }
  }, [gameId, notify]);

  // La nazione fa debito: emette titoli per cassa, con interessi e scadenza.
  const borrowSovereignDebt = useCallback(async (amountMld: number, termYears: number) => {
    if (!gameId) return;
    const epoch = snapshotEpoch.current;
    try {
      const result = await gameApi.borrowDebt(gameId, amountMld, termYears);
      if (epoch !== snapshotEpoch.current) return;
      notify(
        `Emessi ${formatMoney(result.tranche.principal, { currency: 'mld', decimals: 2 })} al ${formatPercent(result.tranche.annualRatePct, 0)} a ${termYears} anni: cassa in aumento, interessi ${formatMoney(result.annualInterest, { currency: 'mld', decimals: 2 })}/anno.`,
        'success',
      );
      const national = await gameApi.nationalState(gameId);
      if (epoch !== snapshotEpoch.current) return;
      setNationalResources(normalizeResources(national.resources));
      setNationalInitialProfile(national.initialProfile ?? null);
      setNationalOpeningSnapshot(national.openingSnapshot ?? null);
      setNationalAccounts(national.accounts || {});
      setNationalGovernment(national.government ?? null);
    } catch (error: any) {
      if (epoch !== snapshotEpoch.current) return;
      console.error('[App] Emissione di debito fallita:', error);
      const message = String(error?.message || '');
      const reason = message.includes('credit_exhausted') ? 'Tetto di credito raggiunto: il mercato non presta oltre.'
        : message.includes('amount_invalid') ? 'Importo non valido: indica una cifra positiva.'
        : 'Emissione non riuscita.';
      notify(reason, 'error');
    }
  }, [gameId, notify]);

  // Politica fiscale: il giocatore sceglie l'aliquota; il motore ricalcola
  // entrate, saldo, stabilità, tensione e crescita. Una manovra brusca lascia
  // un costo politico transitorio (modificatore che poi decade).
  const setFiscalPolicy = useCallback(async (taxRatePct: number) => {
    if (!gameId) return;
    const epoch = snapshotEpoch.current;
    setFiscalPolicyBusy(true);
    try {
      const result = await gameApi.setFiscalPolicy(gameId, taxRatePct);
      if (epoch !== snapshotEpoch.current) return;
      setNationalFiscalPolicy(result.policy);
      notify(result.note, 'success');
      const national = await gameApi.nationalState(gameId);
      if (epoch !== snapshotEpoch.current) return;
      setNationalAccounts(national.accounts || {});
      setNationalInitialProfile(national.initialProfile ?? null);
      setNationalOpeningSnapshot(national.openingSnapshot ?? null);
      setNationalGovernment(national.government ?? null);
      setNationalFiscalPolicy(national.fiscalPolicy ?? result.policy);
    } catch (error: any) {
      if (epoch !== snapshotEpoch.current) return;
      console.error('[App] Cambio della politica fiscale fallito:', error);
      notify('Modifica della pressione fiscale non riuscita.', 'error');
    } finally {
      setFiscalPolicyBusy(false);
    }
  }, [gameId, notify]);

  // Risposta a una sfida di pace: modificatori, cassa e relazioni applicati dal
  // motore; poi si rilegge lo stato per allineare dossier e conti.
  const resolvePressure = useCallback(async (pressureId: string, optionId: string) => {
    if (!gameId) return;
    const epoch = snapshotEpoch.current;
    setPressureBusy(true);
    try {
      const result = await gameApi.resolvePeacetimePressure(gameId, pressureId, optionId);
      if (epoch !== snapshotEpoch.current) return;
      notify(result.effect?.note || 'Sfida affrontata.', 'success');
      setNationalPressures((previous) => previous.filter((item) => item.id !== pressureId));
      setRecentPressures((previous) => [result.pressure, ...previous].slice(0, 6));
      const [national, pressures] = await Promise.all([
        gameApi.nationalState(gameId),
        gameApi.peacetimePressures(gameId),
      ]);
      if (epoch !== snapshotEpoch.current) return;
      setNationalAccounts(national.accounts || {});
      setNationalGovernment(national.government ?? null);
      setNationalResources(normalizeResources(national.resources));
      setNationalInitialProfile(national.initialProfile ?? null);
      setNationalOpeningSnapshot(national.openingSnapshot ?? null);
      setNationalPressures(pressures.pressures || []);
      setRecentPressures(pressures.recent || []);
    } catch (error: any) {
      if (epoch !== snapshotEpoch.current) return;
      console.error('[App] Risposta alla sfida fallita:', error);
      notify(String(error?.message || 'Non è stato possibile rispondere alla sfida.'), 'error');
    } finally {
      setPressureBusy(false);
    }
  }, [gameId, notify]);

  return {
    nationalAccounts, setNationalAccounts,
    nationalHistory, setNationalHistory,
    nationalResources, setNationalResources,
    nationalInitialProfile, setNationalInitialProfile,
    nationalOpeningSnapshot, setNationalOpeningSnapshot,
    nationalArms, setNationalArms,
    forceReceipts,
    nationalGovernment, setNationalGovernment,
    nationalFiscalPolicy, setNationalFiscalPolicy,
    fiscalPolicyBusy,
    nationalPressures, setNationalPressures,
    recentPressures, setRecentPressures,
    nationalFollowUps,
    nationalAdvisorBrief,
    pressureBusy,
    nationalCrisis, setNationalCrisis,
    strategicAgenda,
    storylines,
    commitments,
    gameEnding, setGameEnding,
    governmentVoices, setGovernmentVoices,
    governmentVoicesLoading,
    governmentVoicesError, setGovernmentVoicesError,
    mandateDecisions, setMandateDecisions,
    maintenanceObligations,
    militaryUnits,
    militaryFronts,
    militaryStateLoading,
    militaryStateError,
    militarySnapshotKey,
    refreshMilitaryState,
    relationships,
    relationshipsSnapshotKey,
    relationshipNames,
    relationshipsLoading,
    relationshipsError,
    worldMapAssets,
    worldMapAssetsStatus,
    worldMapAssetsError,
    refreshRelationships,
    resetNational,
    procureEquipment,
    previewFormation,
    raiseFormation,
    unitAction,
    organizeForces,
  recallReserves,
    unitOrder,
    tradeNaturalResource,
    borrowSovereignDebt,
    setFiscalPolicy,
    resolvePressure,
    loadGovernmentVoices,
    acknowledgeMandateDecision,
  };
}
