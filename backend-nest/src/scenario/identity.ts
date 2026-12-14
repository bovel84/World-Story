/**
 * IDENTITÀ DI SCENARIO — geografia politica e nomi autorevoli
 * ===========================================================
 * Alcune mappe native sono fotografie MODERNE (la `pax_modern_provinces` del
 * 2026): contengono Stati nati o rinominati dopo la data del preset. Un mondo
 * storico non può nascere da quella fotografia senza una **proiezione**.
 *
 * Questo modulo è il seam unico e puro:
 *   1. legge il registro di scenario `data/presets/<id>/map-identity.json`
 *      (opzionale: un preset senza registro segue il percorso precedente);
 *   2. proietta le feature alla data dichiarata cambiando **solo l'owner**
 *      (`properties.country`); `properties.code` e la geometria restano
 *      intatti, così provincia, catalogo e salvataggi continuano a usare lo
 *      stesso id;
 *   3. costruisce il piano usato da elenco, raccomandazioni e generazione:
 *      stesse politie, stessi nomi, stesse esclusioni. Nessun secondo elenco.
 *
 * Il registro è anche il contratto per B2: `scenarioPolityName` risolve il
 * nome canonico di un codice e `buildScenarioMapPlan(...).metadata` espone i
 * metadati della proiezione (data, sorgente, ritirati, non giocabili) senza
 * toccare lo schema del database. B2 potrà consumarlo da
 * `GameSession`/`state.routes`.
 */

import fs from 'fs';
import path from 'path';
import type { MapFeature } from '../utils/map-detail';
import {
  curatedPolityCodes,
  mapPolitiesFromFeatures,
  polityEntriesFromFeatures,
  type MapPolity,
} from '../utils/map-polities';
import { loadNativeMap, resolveMapSource, type MapSource } from '../utils/native-maps';
import { loadPresetMap, PRESET_ID_RE, type PresetPackage } from '../utils/preset-loader';

export type HistoricalDisposition = 'kept' | 'merged' | 'non_playable' | 'renamed' | 'created';

export interface ScenarioMapIdentityEntity {
  /** Nome canonico nella lingua del gioco (italiano). */
  name: string;
  /** Colore autoriale facoltativo per questa identità. */
  color?: string;
  /** False = territorio presente ma non selezionabile come Stato alla data. */
  playable?: boolean;
  /** Esito dell'audit: mantenuta, fusa, non giocabile, rinominata o creata. */
  disposition?: HistoricalDisposition | string;
  /** Provenienza del nome (preset, prompt utente, traduzione, scenario…). */
  nameSource?: string;
  /** Prova dichiarata per ogni caso non banale. */
  evidence?: string;
}

export interface ScenarioMapMerge {
  /** Codice moderno che non esiste alla data storica. */
  from: string;
  /** Codice storico che assorbe le province. */
  to: string;
  /** Prova documentata della transizione. */
  evidence: string;
  /** Nota editoriale (es. amministrazione UNMIK), mai una promessa storica. */
  note?: string;
}

export interface ScenarioMapIdentity {
  schemaVersion: number;
  scenarioId: string;
  /** Data della geografia politica, `YYYY-MM-DD`. */
  asOf: string;
  mapSource?: string;
  registry?: string;
  policy?: Record<string, string>;
  sources?: Array<{ id: string; description: string }>;
  merges: ScenarioMapMerge[];
  /** Etichette locali per ID provincia e grafia esatta della mappa sorgente. */
  places?: Record<string, { source: string; name: string }>;
  entities: Record<string, ScenarioMapIdentityEntity>;
}

export interface ScenarioMapPlan {
  presetId: string;
  source: MapSource;
  identity: ScenarioMapIdentity | null;
  /** Feature proiettate: stessi codici/geometrie, owner storico. */
  features: MapFeature[];
  polities: MapPolity[];
  /** Codici curati dal preset che esistono ancora e sono giocabili. */
  recommendedCodes: string[];
  playableCodes: string[];
  nonPlayableCodes: string[];
  /** Codice moderno → codice storico che lo assorbe. */
  retired: Record<string, string>;
  metadata: ScenarioMapMetadata | null;
}

export interface ScenarioMapMetadata {
  schema_version: number;
  as_of: string;
  map_source: string;
  polity_count: number;
  playable_count: number;
  non_playable_codes: string[];
  retired_codes: Record<string, string>;
  registry: string;
}

export class ScenarioMapIdentityError extends Error {
  readonly code = 'scenario_identity_unavailable';

  constructor(presetId: string, reason: string) {
    super(`Registro storico non disponibile per ${presetId}: ${reason}`);
    this.name = 'ScenarioMapIdentityError';
  }
}

/** Il preset distribuito richiede il pacchetto storico anche se i dati del
 * deployment sono rimasti alla versione precedente. */
export function requiresScenarioIdentity(preset: Pick<PresetPackage, 'id' | 'map_identity'> & { identity_variant?: string }): boolean {
  if (preset.map_identity === 'map-identity.json') return true;
  // Solo una variante dichiarata esplicitamente nello Studio rinuncia al registro.
  return preset.id === 'millennium_dawn' && preset.identity_variant !== 'alternative';
}

/** Percorso convenzionale del registro, dentro il pacchetto del preset. */
export function scenarioRegistryPath(presetId: string): string {
  return path.join('data', 'presets', presetId, 'map-identity.json');
}

/**
 * Registro di scenario, o `null` per i preset che non ne hanno uno.
 *
 * Un registro PRESENTE ma malformato è un errore bloccante: non si deve
 * degradare in silenzio in un mondo anacronistico. L'assenza, invece, è il
 * percorso storico legittimo degli altri preset.
 */
export function loadScenarioMapIdentity(presetId: string, directory?: string): ScenarioMapIdentity | null {
  if (typeof presetId !== 'string' || !PRESET_ID_RE.test(presetId)) return null;
  const file = directory ? path.join(directory, 'map-identity.json') : path.join(process.cwd(), scenarioRegistryPath(presetId));
  if (!fs.existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    throw new ScenarioMapIdentityError(presetId, 'JSON illeggibile');
  }
  return validateScenarioMapIdentity(presetId, raw);
}

/** Validazione condivisa con l'import/export prima di accettare un pacchetto. */
export function validateScenarioMapIdentity(presetId: string, raw: any): ScenarioMapIdentity {
  const fail = (reason: string): never => { throw new ScenarioMapIdentityError(presetId, reason); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('serve un oggetto');
  if (raw.schemaVersion !== 1 || raw.scenarioId !== presetId) fail('schema o scenario non corrispondente');
  if (typeof raw.asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.asOf)
    || !Number.isFinite(Date.parse(raw.asOf)) || new Date(raw.asOf).toISOString().slice(0, 10) !== raw.asOf) {
    fail('data storica non valida');
  }
  if (typeof raw.mapSource !== 'string' || !raw.mapSource.trim()) fail('sorgente mancante');
  if (!raw.entities || typeof raw.entities !== 'object' || Array.isArray(raw.entities)) fail('entities mancante');
  const keys = new Set(Object.keys(raw.entities));
  for (const [code, entity] of Object.entries(raw.entities) as Array<[string, ScenarioMapIdentityEntity]>) {
    if (!/^[A-Z]{3}$/.test(code) || !entity || typeof entity.name !== 'string' || !entity.name.trim()
      || (entity.playable !== undefined && typeof entity.playable !== 'boolean')
      || (entity.color !== undefined && (typeof entity.color !== 'string' || !/^#[\da-f]{6}$/i.test(entity.color)))) {
      fail(`entità non valida: ${code}`);
    }
  }
  if (raw.places !== undefined) {
    if (!raw.places || typeof raw.places !== 'object' || Array.isArray(raw.places)) fail('places non valido');
    for (const [region, place] of Object.entries(raw.places) as Array<[string, { source?: string; name?: string }]>) {
      if (!/^[\w.-]{1,100}$/.test(region) || typeof place?.source !== 'string' || !place.source.trim()
        || typeof place.name !== 'string' || !place.name.trim()) fail(`etichetta locale non valida: ${region}`);
    }
  }
  if (!Array.isArray(raw.merges)) fail('merges deve essere un array');
  const merged = new Set<string>();
  for (const merge of raw.merges) {
    if (!merge || !keys.has(merge.from) || !keys.has(merge.to) || merge.from === merge.to
      || merged.has(merge.from) || typeof merge.evidence !== 'string' || !merge.evidence.trim()) {
      fail('fusione senza fonte e destinazione distinte e verificate');
    }
    merged.add(merge.from);
  }
  if (raw.merges.some((merge: ScenarioMapMerge) => merged.has(merge.to))) fail('fusioni concatenate non supportate');
  return {
    schemaVersion: Number(raw.schemaVersion) || 1,
    scenarioId: String(raw.scenarioId || presetId),
    asOf: raw.asOf,
    mapSource: typeof raw.mapSource === 'string' ? raw.mapSource : undefined,
    registry: typeof raw.registry === 'string' ? raw.registry : scenarioRegistryPath(presetId),
    policy: raw.policy,
    sources: Array.isArray(raw.sources) ? raw.sources : undefined,
    merges: raw.merges.map((merge: any) => ({
      from: String(merge.from).trim().toUpperCase(),
      to: String(merge.to).trim().toUpperCase(),
      evidence: String(merge.evidence ?? ''),
      note: typeof merge.note === 'string' ? merge.note : undefined,
    })),
    places: raw.places,
    entities: raw.entities,
  };
}

/**
 * Proiezione PURA delle feature alla geografia del registro.
 *
 * - una provincia mantiene codice e geometria; cambia owner e perde
 *   l'eventuale indicatore di capitale della polity assorbita;
 * - una feature nazionale ritirata non si converte implicitamente: il
 *   generatore per paese/province non può assemblarla senza perdere una forma;
 * - nessuna mutazione dell'input; due applicazioni danno lo stesso risultato.
 */
export function projectScenarioFeatures(
  features: MapFeature[] | undefined,
  identity: ScenarioMapIdentity | null,
): MapFeature[] {
  const source = features ?? [];
  if (!identity || (identity.merges.length === 0 && !identity.places)) return source;
  const merge = new Map(identity.merges.map(entry => [entry.from, entry.to]));
  const projected: MapFeature[] = [];
  for (const feature of source) {
    const props = feature?.properties;
    if (!props) {
      projected.push(feature);
      continue;
    }
    const code = typeof props.code === 'string' ? props.code.trim() : '';
    const parent = typeof props.country === 'string' ? props.country.trim() : '';
    const isProvince = !!parent && parent !== code;
    const owner = isProvince ? parent : code;
    const target = merge.get(owner);
    const place = identity.places && Object.prototype.hasOwnProperty.call(identity.places, code) ? identity.places[code] : undefined;
    const label = place && props.name === place.source ? place.name : null;
    if (!target && !label) {
      projected.push(feature);
      continue;
    }
    if (target && !isProvince) throw new ScenarioMapIdentityError(identity.scenarioId, `fusione non provinciale: ${code}`);
    projected.push({
      ...feature,
      properties: {
        ...props,
        ...(target ? { country: target, ...(props.is_capital === true ? { is_capital: false } : {}) } : {}),
        ...(label ? { name: label } : {}),
      },
    });
  }
  return projected;
}

/** Nomi autorevoli del registro: codice → nome canonico. */
export function scenarioNameOverrides(identity: ScenarioMapIdentity | null): Record<string, string> {
  const names: Record<string, string> = {};
  if (!identity) return names;
  for (const [code, entity] of Object.entries(identity.entities)) {
    const name = String(entity?.name ?? '').trim();
    if (name) names[code] = name;
  }
  return names;
}

/**
 * Piano unico di scenario: sorgente risolta con la precedenza di sempre
 * (map.geojson proprio → map_base → standard), proiezione in memoria, politie
 * e raccomandazioni coerenti. Nessuna scrittura su disco o database.
 */
export function buildScenarioMapPlan(preset: PresetPackage, directory?: string): ScenarioMapPlan {
  const source = resolveMapSource({
    hasCustomMap: !!preset.has_custom_map,
    mapBase: preset.map_base,
  });
  const sourceId = source.kind === 'native' ? source.id : 'preset';
  const identity = loadScenarioMapIdentity(preset.id, directory);
  if (!identity && requiresScenarioIdentity(preset)) throw new ScenarioMapIdentityError(preset.id, 'file del pacchetto mancante');
  if (identity && (identity.asOf !== preset.start_date || identity.mapSource !== sourceId)) {
    throw new ScenarioMapIdentityError(preset.id, 'data o mappa difforme dal preset');
  }
  const sourceMap = source.kind === 'preset' ? loadPresetMap(preset.id, directory) : loadNativeMap(source.id);
  const sourceFeatures = (sourceMap?.features ?? []) as MapFeature[];
  const features = projectScenarioFeatures(sourceFeatures, identity);
  if (identity) {
    const sourceOwners = polityEntriesFromFeatures(sourceFeatures);
    const missing = sourceOwners.find(({ code }) => !Object.prototype.hasOwnProperty.call(identity.entities, code));
    if (missing || !sourceOwners.length) {
      throw new ScenarioMapIdentityError(preset.id, missing ? `entità non censita: ${missing.code}` : 'mappa priva di entità');
    }
  }
  const polities = mapPolitiesFromFeatures(preset, features, { names: scenarioNameOverrides(identity) })
    .map(polity => {
      const color = identity?.entities[polity.code]?.color;
      return color ? { ...polity, color } : polity;
    });

  const curated = curatedPolityCodes(preset);
  const playableCodes = identity
    ? polities
      .filter(polity => identity.entities[polity.code]?.playable !== false)
      .map(polity => polity.code)
    : polities.map(polity => polity.code);
  const playableSet = new Set(playableCodes);
  const recommendedCodes = identity
    ? curated.filter(code => playableSet.has(code))
    : curated;
  const nonPlayableCodes = identity
    ? polities
      .filter(polity => identity.entities[polity.code]?.playable === false)
      .map(polity => polity.code)
      .sort()
    : [];
  const retired = identity
    ? Object.fromEntries(identity.merges.map(merge => [merge.from, merge.to]))
    : {};

  return {
    presetId: preset.id,
    source,
    identity,
    features,
    polities,
    recommendedCodes,
    playableCodes,
    nonPlayableCodes,
    retired,
    metadata: identity
      ? {
        schema_version: identity.schemaVersion,
        as_of: identity.asOf,
        map_source: sourceId,
        polity_count: polities.length,
        playable_count: playableCodes.length,
        non_playable_codes: nonPlayableCodes,
        retired_codes: retired,
        registry: identity.registry || scenarioRegistryPath(preset.id),
      }
      : null,
  };
}

/**
 * Nome canonico di un codice nel registro di scenario (seam per B2).
 * `null` = nessun registro o codice non registrato: il chiamante mantiene il
 * proprio ripiego, senza inventare un nome.
 */
export function scenarioPolityName(presetId: string, code: string): string | null {
  const identity = loadScenarioMapIdentity(presetId);
  const normalized = String(code || '').trim().toUpperCase();
  if (!identity || !normalized) return null;
  const entity = identity.entities[normalized];
  // Un codice ritirato non è una polity del mondo: il nome canonico è quello
  // dell'entità storica che ne assorbe le province (es. MNE/SSD → RFY/SDN).
  const target = identity.merges.find(merge => merge.from === normalized)?.to;
  if (target) {
    const targetName = String(identity.entities[target]?.name ?? '').trim();
    if (targetName) return targetName;
  }
  const name = String(entity?.name ?? '').trim();
  return name || null;
}

/**
 * Entità del registro (nome, giocabilità, prova) per un codice.
 * `null` = nessun registro o codice non registrato.
 */
export function scenarioPolityEntity(
  presetId: string,
  code: string,
): ScenarioMapIdentityEntity | null {
  const identity = loadScenarioMapIdentity(presetId);
  const normalized = String(code || '').trim().toUpperCase();
  if (!identity || !normalized) return null;
  return identity.entities[normalized] ?? null;
}

/**
 * Politie di un preset con la proiezione di scenario, per i chiamanti che non
 * hanno bisogno dell'intero piano. Stesso percorso di `buildScenarioMapPlan`.
 */
export function scenarioPolitiesForPreset(preset: PresetPackage): MapPolity[] {
  return buildScenarioMapPlan(preset).polities;
}
