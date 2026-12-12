/**
 * World Story — Profili iniziali degli NPC (fase B): selezione e contratto.
 * ========================================================================
 * Modulo **puro** (niente IO, provider o database): decide *chi* merita una
 * stima militare iniziale, *come* chiederla in una sola richiesta aggregata,
 * *come* leggere una risposta parziale e *come* applicarla riusando la pipeline
 * militare del bootstrap.
 *
 * Regole:
 *  - al massimo tre NPC, con priorità stabile «filone del preset → vicino →
 *    alleato/ostile» e ID crescente a parità di livello; il giocatore non è mai
 *    un candidato e nessuno viene aggiunto per riempire il tetto;
 *  - ID, nome e data sono metadati del server, non valori da generare; il
 *    modello stima solo attributi aggregati del gioco (mai piani, coordinate o
 *    posizioni);
 *  - l'impronta della cache dipende dagli input effettivi del prompt e dai
 *    vincoli di validazione, mai dalla data di generazione o dagli ID di
 *    storage di una partita;
 *  - una riga rotta non invalida le altre; un ID richiesto duplicato viene
 *    scartato del tutto per non dipendere dall'ordine della risposta;
 *  - una stima accettata cambia solo la sezione militare: difesa/bilancio, note
 *    e sezioni civili restano quelli authored/deterministici.
 */
import { createHash } from 'node:crypto';
import {
  NPC_MILITARY_ESTIMATE_NOTE, countryProfileSections, withNpcMilitaryEstimate,
  type CountryInitialProfile, type CountryProfileInput, type MilitaryEstimateConstraints,
} from './CountryInitialProfile';
import type { NpcEstimatedMilitaryProfile } from './OperationalState';
import { epochForDate } from './MilitaryDoctrine';
import { parseJsonLoose } from '../../utils/json-repair';

export { NPC_MILITARY_ESTIMATE_NOTE };

/** Tetto di NPC stimati per partita (vincolo globale del piano). */
export const NPC_SELECTION_LIMIT = 3;
/** Tetto di polity in UNA richiesta aggregata: mai una seconda richiesta. */
export const NPC_ESTIMATE_REQUEST_LIMIT = 3;
/** Versione del contratto prompt/validazione: entra nell'impronta della cache,
 * così un cambio di schema invalida le stime vecchie. */
export const NPC_ESTIMATE_SCHEMA_VERSION = 1;
/** Contesto di scenario ammesso nel prompt: un testo più lungo non allarga la
 * richiesta e non è un input effettivo della stima. */
export const NPC_ESTIMATE_CONTEXT_MAX_CHARS = 600;
/** Prefisso dell'impronta: chiave testuale della cache delle stime. */
export const NPC_ESTIMATE_KEY_PREFIX = 'npc-estimate';

/** Il contesto di selezione: insiemi già letti dal mondo e dalla diplomazia
 * (baseline, non stato mutato della partita). */
export interface NpcSelectionInput {
  playerPolityId: string;
  /** Politie esistenti nel mondo (owner delle regioni, `neutral` escluso). */
  ownedPolityIds: readonly string[];
  /** Partecipanti ai filoni attivi che toccano il giocatore. */
  storylinePolityIds?: readonly string[];
  /** Paesi limitrofi del giocatore. */
  neighbourPolityIds?: readonly string[];
  /** Controparti con un rapporto registrato alleato. */
  alliedPolityIds?: readonly string[];
  /** Controparti con un rapporto registrato ostile. */
  hostilePolityIds?: readonly string[];
}

/** Base di una stima: metadati server + profilo deterministico. Niente ID di
 * partita né valori generati dal modello. */
export interface NpcEstimateBasis {
  polityId: string;
  countryName: string;
  startDate: string;
  /** Contesto di scenario limitato (preset, filone, diplomazia), non piani. */
  context: string;
  /** Profilo deterministico già calcolato: base, fallback e pin del profilo. */
  baseline: CountryInitialProfile;
  /** Vincoli REALI del firewall (personale, formazioni, difesa, equipaggiamenti
   * ammessi) calcolati con gli stessi helper della validazione. Task 2 li
   * ricava dalle regioni con `militaryEstimateConstraints`: qui non si
   * approssimano dal totale di mappa né dal registro geografico statico. */
  constraints: MilitaryEstimateConstraints;
}

const normalizePolityId = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toUpperCase() : '';

const uniqueOwned = (values: readonly string[] | undefined, owned: ReadonlyMap<string, string>): string[] => {
  const ids = new Set<string>();
  for (const value of values ?? []) {
    const key = normalizePolityId(value);
    if (owned.has(key)) ids.add(key);
  }
  // A parità di livello l'ordine è l'ID crescente: nessuna dipendenza
  // dall'ordine in cui il chiamante ha letto gli insiemi.
  return [...ids].sort();
};

/**
 * Al massimo tre NPC, in ordine di priorità stabile:
 *   1. partecipanti ai filoni attivi del giocatore (preset);
 *   2. paesi limitrofi;
 *   3. controparti alleate o ostili.
 * Giocatore, neutrali (nessun rapporto rilevante) e polity assenti dal mondo
 * non sono candidati; una polity presente in più livelli occupa il più alto e
 * non viene ripetuta. Nessuna aggiunta per riempire il tetto.
 */
export function selectNpcCandidates(input: NpcSelectionInput): string[] {
  const player = normalizePolityId(input.playerPolityId);
  // La grafia canonica è quella dell'owner: è l'unica polity che può essere NPC.
  const owned = new Map<string, string>();
  for (const raw of input.ownedPolityIds ?? []) {
    const key = normalizePolityId(raw);
    if (!key || key === player || key === 'NEUTRAL' || owned.has(key)) continue;
    owned.set(key, raw.trim());
  }
  const tiers = [
    uniqueOwned(input.storylinePolityIds, owned),
    uniqueOwned(input.neighbourPolityIds, owned),
    uniqueOwned([...(input.alliedPolityIds ?? []), ...(input.hostilePolityIds ?? [])], owned),
  ];
  const picked: string[] = [];
  const seen = new Set<string>();
  for (const tier of tiers) {
    for (const key of tier) {
      if (seen.has(key)) continue;
      seen.add(key);
      picked.push(owned.get(key)!);
      if (picked.length >= NPC_SELECTION_LIMIT) return picked;
    }
  }
  return picked;
}

/** Contesto di scenario limitato: spazi normalizzati, tetto esplicito. Due
 * testi che differiscono solo oltre il tetto sono lo stesso input effettivo. */
function boundedContext(value: unknown): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= NPC_ESTIMATE_CONTEXT_MAX_CHARS) return normalized;
  return `${normalized.slice(0, NPC_ESTIMATE_CONTEXT_MAX_CHARS - 1).trimEnd()}…`;
}

const boundedName = (value: unknown, fallback: string): string => {
  const name = typeof value === 'string' ? value.trim() : '';
  return (name || fallback).slice(0, 120);
};

/** `averageFormationSize` è derivato dal server: non si chiede al modello e non
 * entra nell'impronta (dipende già da personale e formazioni). */
function baselineMilitary(basis: NpcEstimateBasis): Record<string, unknown> {
  const { averageFormationSize: _derivedByServer, ...military } = basis.baseline.military;
  return { ...military };
}

const NPC_ESTIMATE_RULES = [
  'Stima valori AGGREGATI del simulatore per il profilo militare iniziale di una polity non giocante alla data indicata.',
  'Usa solo gli ID elencati in requested e restituisci al massimo una riga per polityId: nessuna riga per ID non richiesti.',
  'NON aggiungere piani operativi, ordini, coordinate o posizioni: nessun dato geografico e nessuna disposizione di reparti.',
  'Non presentare la stima come un fatto verificato: è un valore aggregato di gioco, dichiarato come tale dalla provenienza.',
  'Rispetta i tetti demografici e usa SOLO gli ID di allowedEquipmentIds; averageFormationSize è derivato dal server, non restituirlo.',
  'Le formazioni di terra devono stare fra minFormations e maxFormations: il minimo è il numero di formazioni authored (armate + battaglioni), il massimo il tetto del firewall.',
  'defenceBurdenPct è conservato dal server: il suo valore nella risposta viene ignorato e non sposta le voci di bilancio.',
  'Se un paese non è stimabile con prudenza, ometti la sua riga: il motore usa il profilo deterministico.',
];

/**
 * Prompt JSON di UNA richiesta aggregata: massimo tre polity, solo attributi
 * aggregati del gioco. Ogni voce porta i metadati server (ID, nome, data), il
 * contesto limitato e il profilo deterministico come ordine di grandezza.
 */
export function buildNpcEstimatePrompt(inputs: readonly NpcEstimateBasis[]): string {
  const requested = (inputs ?? []).slice(0, NPC_ESTIMATE_REQUEST_LIMIT).map(input => {
    const polityId = normalizePolityId(input.polityId);
    const startDate = String(input.startDate ?? '').trim();
    const constraints = input.constraints;
    const bounded = (value: unknown): number => Math.max(0, Math.floor(Number(value) || 0));
    return {
      polityId,
      profileVersion: input.baseline?.version ?? 1,
      country: boundedName(input.countryName, polityId),
      startDate,
      context: boundedContext(input.context),
      // Vincoli del firewall riportati così come sono: nessun tetto
      // approssimato dal totale di mappa (che include flotta e missili).
      anchors: {
        population: bounded(constraints?.population),
        epoch: epochForDate(startDate),
        landlocked: constraints?.landlocked === true,
        maxActivePersonnel: bounded(constraints?.maxActivePersonnel),
        maxTotalPersonnel: bounded(constraints?.maxTotalPersonnel),
        minFormations: bounded(constraints?.minFormations),
        maxFormations: bounded(constraints?.maxFormations),
        maxDefenceBurdenPct: bounded(constraints?.maxDefenceBurdenPct),
        allowedEquipmentIds: [...(constraints?.allowedEquipmentIds ?? [])],
      },
      baselineMilitary: baselineMilitary(input),
    };
  });
  return JSON.stringify({
    task: 'npc-initial-military-estimates',
    schemaVersion: NPC_ESTIMATE_SCHEMA_VERSION,
    rules: NPC_ESTIMATE_RULES,
    response: { estimates: [{ polityId: 'string', military: 'object' }] },
    requested,
  });
}

/** Serializzazione canonica (chiavi ordinate in modo ricorsivo, array in
 * ordine): due basi con gli stessi valori e chiavi in ordine diverso devono
 * produrre la stessa impronta. Il prompt resta JSON leggibile con l'ordine di
 * lettura; solo il digest passa da qui. */
function canonicalJson(value: unknown): string {
  const canonical = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(item => canonical(item === undefined ? null : item));
    if (input && typeof input === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(input as Record<string, unknown>).sort()) {
        const item = (input as Record<string, unknown>)[key];
        if (item === undefined) continue;
        out[key] = canonical(item);
      }
      return out;
    }
    return input;
  };
  return JSON.stringify(canonical(value));
}

/**
 * Impronta SHA-256 **versionata** degli input effettivi del prompt (data,
 * contesto, profilo deterministico e vincoli reali) — non della data di
 * generazione, degli ID di storage o dell'ordine delle chiavi. Stesso scenario
 * → stessa chiave; scenario, data o versione diversi → chiave diversa, quindi
 * nessun riuso improprio.
 */
export function npcEstimateKey(input: NpcEstimateBasis): string {
  const payload = JSON.parse(buildNpcEstimatePrompt([input])) as unknown;
  const digest = createHash('sha256').update(canonicalJson(payload)).digest('hex');
  return `${NPC_ESTIMATE_KEY_PREFIX}:v${NPC_ESTIMATE_SCHEMA_VERSION}:${digest}`;
}

/** Righe della risposta: array sotto `estimates`, singolo oggetto, o riga nuda. */
function estimateRows(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== 'object') return [];
  const value = (parsed as Record<string, unknown>).estimates;
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') return [value];
  return 'polityId' in parsed ? [parsed] : [];
}

/**
 * Lettura tollerante e isolata per riga. Una risposta non interpretabile vale
 * "nessuna stima" (mai un errore che blocca la partita); le righe per ID non
 * richiesti si ignorano; se un ID richiesto compare più volte si scartano
 * TUTTE le sue righe, così l'esito non dipende dall'ordine della risposta.
 */
export function parseNpcEstimates(raw: string, inputs: readonly NpcEstimateBasis[]): Map<string, unknown> {
  const requested = new Map<string, string>();
  for (const input of (inputs ?? []).slice(0, NPC_ESTIMATE_REQUEST_LIMIT)) {
    const key = normalizePolityId(input.polityId);
    if (key) requested.set(key, input.polityId);
  }
  let parsed: unknown;
  try {
    parsed = parseJsonLoose<unknown>(raw, { mechanic: 'npc-initial-estimates' });
  } catch {
    return new Map();
  }
  const occurrences = new Map<string, number>();
  const rows: Array<{ key: string; military: Record<string, unknown> }> = [];
  for (const row of estimateRows(parsed)) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const polityId = (row as Record<string, unknown>).polityId;
    if (typeof polityId !== 'string') continue;
    const key = normalizePolityId(polityId);
    if (!requested.has(key)) continue;
    occurrences.set(key, (occurrences.get(key) ?? 0) + 1);
    const military = (row as Record<string, unknown>).military;
    if (!military || typeof military !== 'object' || Array.isArray(military)) continue;
    rows.push({ key, military: military as Record<string, unknown> });
  }
  const estimates = new Map<string, unknown>();
  for (const row of rows) {
    if ((occurrences.get(row.key) ?? 0) > 1) continue;
    estimates.set(requested.get(row.key)!, row.military);
  }
  return estimates;
}

/**
 * Applica una stima alla base deterministica riusando la pipeline militare
 * esistente. `null` quando la riga manca o non supera la validazione: il
 * chiamante conserva la base, senza inventare un valore.
 */
export function applyNpcMilitaryEstimate(
  base: CountryInitialProfile,
  raw: unknown,
  input: CountryProfileInput,
): CountryInitialProfile | null {
  return withNpcMilitaryEstimate(base, raw, input);
}

/**
 * Task 3 (blocker review) — il profilo che può alimentare il **primo** seed NPC.
 *
 * Solo la provenienza **strutturata** della sezione `military-resources`
 * (`llm-estimate`) abilita l'ancora di prontezza e la dotazione iniziale dei
 * reparti NPC. Il ripiego legacy sulla fonte complessiva
 * (`countryMilitaryReadinessIsEstimate`: `historical+map` ⇒ stima) non basta:
 * quei profili non nascono dal bootstrap degli NPC stimati, quindi non hanno un
 * deposito seminato e l'ancora descriverebbe reparti che non hanno ricevuto la
 * dotazione. Le note di provenienza restano accettate (profili salvati prima
 * del dato strutturato le dichiarano lì).
 *
 * Guardia strict: la riga deve appartenere alla polity richiesta e — quando il
 * chiamante conosce la data d'inizio del mondo — alla stessa data. Un profilo
 * iniettato o di un'altra epoca non è una stima di questo NPC.
 */
export function npcEstimatedMilitaryProfile(
  profile: CountryInitialProfile | null | undefined,
  polityId: string,
  startDate?: string,
): NpcEstimatedMilitaryProfile | null {
  if (!profile) return null;
  if (String(profile.polityId) !== String(polityId)) return null;
  if (startDate !== undefined && String(profile.startDate) !== String(startDate)) return null;
  const section = countryProfileSections(profile)['military-resources'];
  if (section?.source !== 'llm-estimate') return null;
  const readinessPct = Number(profile.military.readinessPct);
  return {
    startDate: String(profile.startDate),
    ...(Number.isFinite(readinessPct) ? { readinessPct } : {}),
  };
}
