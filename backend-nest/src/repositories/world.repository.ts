/**
 * World Story — World Repository
 * ===========================
 */

import fs from 'fs';
import path from 'path';
import db from '../database';
import { enrichGeographicObjects, getCapitalsRegistry } from '../utils/cities';
import { coastalFromGeojson } from '../core/simulation/NationCapacity';
import { largestRingCentroid } from '../utils/geo';
import { loadNativeMap, resolveMapSource, NATIVE_MAPS } from '../utils/native-maps';
import type { MapFeature } from '../utils/map-detail';
import { loadPresetMap } from '../utils/preset-loader';
import { boundScenarioPreset, resolveWorldPackage, type ScenarioPackageBinding } from '../scenario/package-binding';
import { OPENING_IDENTITY_KEY, openingIdentityWitness, type WorldIdentitySource } from '../scenario/world-naming';

// Migrazione lazy: ogni mondo viene arricchito una volta per processo e salvato.
const geoObjectsHydratedWorlds = new Set<string>();

/**
 * BUG 3 — template (preset) a cui un mondo è legato, o null per i mondi
 * legacy. Il preset indica il candidato preferito per risolvere la capitale.
 */
function worldTemplateId(worldId: string): string | null {
  const row = db.prepare('SELECT template_id AS t FROM worlds WHERE id = ?').get(worldId) as { t?: string | null } | undefined;
  return row && typeof row.t === 'string' && row.t ? row.t : null;
}

interface CapitalMapIndex {
  readonly codeCounts: ReadonlyMap<string, number>;
  readonly capitals: ReadonlySet<string>;
}

function indexCapitalMap(map: { features?: MapFeature[] } | null): CapitalMapIndex | null {
  if (!map?.features) return null;
  const codeCounts = new Map<string, number>();
  const capitals = new Set<string>();
  for (const feature of map.features) {
    const code = feature?.properties?.code;
    if (typeof code !== 'string' || !code) continue;
    codeCounts.set(code, (codeCounts.get(code) ?? 0) + 1);
    if (feature.properties?.is_capital === true) capitals.add(code);
  }
  return { codeCounts, capitals };
}

// Cache solo degli indici delle mappe native distribuite. L'esito del
// confronto non è condiviso fra mondi e i GeoJSON dei preset restano editabili.
const nativeCapitalIndexes = new Map<string, CapitalMapIndex>();

function nativeCapitalIndex(id: string): CapitalMapIndex | null {
  const cached = nativeCapitalIndexes.get(id);
  if (cached) return cached;
  const index = indexCapitalMap(loadNativeMap(id));
  if (index) nativeCapitalIndexes.set(id, index);
  return index;
}

/** Candidato preferito del pacchetto, in cache per cartella. Le revisioni
 * sono immutabili; per i pacchetti distribuiti conta anche la data dei file. */
const packageCapitalCandidates = new Map<string, { stamp: string; index: CapitalMapIndex | null; nativeId?: string }>();

function fileStamp(file: string): string {
  try { return String(fs.statSync(file).mtimeMs); } catch { return '-'; }
}

function packageCapitalCandidate(bound: ScenarioPackageBinding): { index: CapitalMapIndex | null; nativeId?: string } {
  const stamp = bound.revisionId ?? `${fileStamp(path.join(bound.directory, 'preset.json'))}:${fileStamp(path.join(bound.directory, 'map.geojson'))}`;
  const cached = packageCapitalCandidates.get(bound.directory);
  if (cached && cached.stamp === stamp) return cached;
  let entry: { stamp: string; index: CapitalMapIndex | null; nativeId?: string } = { stamp, index: null };
  const preset = boundScenarioPreset(bound);
  if (preset) {
    const source = resolveMapSource({ hasCustomMap: preset.has_custom_map, mapBase: preset.map_base });
    entry = source.kind === 'preset'
      ? { stamp, index: indexCapitalMap(loadPresetMap(bound.scenarioId, bound.directory)) }
      : { stamp, index: nativeCapitalIndex(source.id), nativeId: source.id };
  }
  packageCapitalCandidates.set(bound.directory, entry);
  return entry;
}

/** Sceglie la mappa con più province combacianti. A parità vince il
 * candidato del preset; senza corrispondenze non si indovina una capitale. */
function nativeCapitalCodes(bound: ScenarioPackageBinding | null, provinceCodes: string[]): ReadonlySet<string> {
  const needed = new Set(provinceCodes.filter(Boolean));
  const candidates: CapitalMapIndex[] = [];
  let preferredNative: string | undefined;
  if (bound) {
    const preferred = packageCapitalCandidate(bound);
    if (preferred.index) {
      candidates.push(preferred.index);
      preferredNative = preferred.nativeId;
    }
  }
  for (const def of NATIVE_MAPS) {
    if (def.id === preferredNative) continue;
    const index = nativeCapitalIndex(def.id);
    if (index) candidates.push(index);
  }

  let best: CapitalMapIndex | null = null;
  let bestScore = 0;
  for (const candidate of candidates) {
    let score = 0;
    for (const code of needed) score += candidate.codeCounts.get(code) ?? 0;
    if (score > bestScore) { bestScore = score; best = candidate; }
  }
  return best?.capitals ?? new Set<string>();
}

function projectedOpening(source: WorldIdentitySource): boolean {
  const witness = openingIdentityWitness(source.witness);
  return Boolean(witness && witness.presetId === source.templateId && witness.asOf === source.startDate);
}


export interface WorldRecord {
  id: string;
  name: string;
  description: string;
  start_date: string;
  base_prompt: string;
  historical_accuracy: number;
  /** Этап 5: кастомные правила симуляции пресета (rules.md) */
  simulation_rules: string | null;
  /** Переопределённые промпты ИИ мира (секция "prompts" пресета, JSON) */
  prompts: string | null;
  /** M01 passo 4 (MAT18): impronta di contenuto del catalogo simulation/; NULL per i mondi legacy. */
  catalog_fingerprint: string | null;
  scenario_revision_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface RegionRecord {
  id: string;
  name: string;
  svgPath: string;
  geojson?: string;
  color: string;
  owner: string;
  population: number;
  gdp: number;
  militaryPower: number;
  borders: string[];
  objects: any[];
  status: string;
  metadata?: Record<string, any>;
  flag?: string;
  /** Provincia con sbocco al mare: dedotta una volta dal GeoJSON. */
  coastal: boolean;
}

type WorldCreation = {
  id: string; name: string; description?: string; startDate?: string; basePrompt?: string;
  historicalAccuracy?: number; simulationRules?: string | null; prompts?: string | null;
  catalogFingerprint?: string | null; templateId?: string | null; scenarioRevisionId?: string | null;
};

export const worldRepository = {
  create: (world: WorldCreation) => {
    if (world.scenarioRevisionId != null && !db.prepare(
      'SELECT 1 FROM scenario_revisions WHERE id = ? AND scenario_id = ?',
    ).get(world.scenarioRevisionId, world.templateId ?? null)) {
      throw new Error('Revisione non appartenente allo scenario del mondo.');
    }
    const stmt = db.prepare(`
      INSERT INTO worlds (id, name, description, start_date, base_prompt, historical_accuracy, simulation_rules, prompts, catalog_fingerprint, template_id, scenario_revision_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      world.id,
      world.name,
      world.description || '',
      world.startDate || '1951-01-01',
      world.basePrompt || 'Storia alternativa',
      world.historicalAccuracy ?? 0.8,
      // Этап 5: правила симуляции пресета (NULL для обычных миров)
      world.simulationRules ?? null,
      // Переопределённые промпты пресета (JSON-строка; NULL — дефолтные промпты)
      world.prompts ?? null,
      // M01 passo 4 (MAT18): impronta del catalogo di scenario; NULL per i mondi legacy
      world.catalogFingerprint ?? null,
      // M03 µ4-bis: il server carica solo questo preset, mai un catalogo body.
      world.templateId ?? null,
      world.scenarioRevisionId ?? null,
    );
    return world;
  },

  findById: (id: string): (WorldRecord & { regions: RegionRecord[] }) | null => {
    const stmt = db.prepare('SELECT * FROM worlds WHERE id = ?');
    const row = stmt.get(id) as any;
    if (!row) return null;

    const regions = worldRepository.getRegions(id);
    return {
      ...row,
      regions,
    };
  },

  /**
   * R2 — Riga del mondo **senza regioni**: chi crea una partita ha bisogno di
   * `start_date` e `template_id`, non di idratare migliaia di geometrie sul
   * percorso del POST. La lettura completa resta dentro il bootstrap, dove il
   * tempo è già contato dalla finestra del client.
   */
  findMeta: (id: string): WorldRecord | null => (db.prepare('SELECT * FROM worlds WHERE id = ?').get(id) as WorldRecord | undefined) ?? null,

  /**
   * B2 — Provenienza d'apertura del mondo: preset, data e la testimonianza
   * d'identità scritta alla nascita in `world_regions.metadata`.
   *
   * Lettura **pura** e world-scoped: nessuna idratazione delle geometrie,
   * nessuna scrittura, nessun indovinello dal nome. `witness` è `null` per i
   * mondi creati prima della proiezione (nessun rename retroattivo).
   */
  openingIdentity: (worldId: string): WorldIdentitySource & { templateId: string | null; startDate: string | null; witness: unknown } => {
    const world = db.prepare('SELECT template_id AS templateId, start_date AS startDate FROM worlds WHERE id = ?')
      .get(worldId) as { templateId?: string | null; startDate?: string | null } | undefined;
    if (!world) return { templateId: null, startDate: null, witness: null };
    // Una sola riga del mondo (l'indice su `world_id` evita la scansione di
    // tutte le geometrie). La testimonianza è identica su ogni regione del
    // mondo appena generato; la ricerca della chiave rende la lettura robusta
    // anche se una regione viene rimossa.
    const row = db.prepare(
      'SELECT metadata FROM world_regions WHERE world_id = ? AND metadata LIKE ? LIMIT 1',
    ).get(worldId, `%"${OPENING_IDENTITY_KEY}"%`) as { metadata?: string | null } | undefined;
    let witness: unknown = null;
    if (row?.metadata) {
      try {
        const parsed = JSON.parse(row.metadata);
        witness = parsed && typeof parsed === 'object' ? parsed[OPENING_IDENTITY_KEY] ?? null : null;
      } catch { /* metadata corrotta: nessuna prova, nessun rename */ }
    }
    const bound = witness ? resolveWorldPackage(worldId) : null;
    return {
      ...(bound?.revisionId ? { packageDirectory: bound.directory } : {}),
      templateId: typeof world.templateId === 'string' && world.templateId ? world.templateId : null,
      startDate: typeof world.startDate === 'string' && world.startDate ? world.startDate : null,
      witness,
    };
  },

  /** R2 — Una sola regione **del mondo indicato**, senza caricare il mondo:
   *  la scelta del giocatore (l'id da solo non basta: due mondi possono
   *  condividere un id di provincia). */
  findRegion: (worldId: string, regionId: string): { id: string; name: string; owner: string; color: string } | null =>
    (db.prepare('SELECT id, name, owner, color FROM world_regions WHERE world_id = ? AND id = ?').get(worldId, regionId) as
      { id: string; name: string; owner: string; color: string } | undefined) ?? null,

  /**
   * Solo il `template_id` (preset) del mondo, **senza** caricare le regioni.
   * `findById` include `regions` (migliaia di geometrie): chi deve solo leggere
   * il template — es. i filoni del preset — non deve pagarne il costo.
   */
  getTemplateId: (id: string): string | null => worldTemplateId(id),

  scenarioRevisionId: (worldId: string): string | null =>
    (db.prepare('SELECT scenario_revision_id FROM worlds WHERE id = ?').get(worldId) as { scenario_revision_id: string | null } | undefined)?.scenario_revision_id ?? null,

  /** MAP P6 — solo gli id delle regioni: lettura pura, senza idratazione degli oggetti. */
  regionIds: (worldId: string): string[] => (db.prepare('SELECT id FROM world_regions WHERE world_id = ? ORDER BY id').all(worldId) as Array<{ id: string }>)
    .map(row => row.id),

  /**
   * BUG 3 — fatti di ancoraggio di ogni regione del mondo: id, paese (ISO3) e
   * capitale. Lettura **pura** (nessuna idratazione di oggetti, nessuna
   * scrittura), ordinata per id: la stessa che usa il layer Risorse per
   * collocare i beni del catalogo quando i codici non combaciano con la mappa.
   *
   * Il paese è quello **geografico originario** (`flag`, verificato ISO3): una
   * provincia conquistata cambia `owner`, non il paese.
   *
   * Un mondo storico con provenienza legge il capoluogo dall'apertura
   * proiettata, mai dalla foto moderna. Per i mondi legacy la capitale
   * viene dalla **mappa nativa reale** del mondo
   * (`properties.is_capital` via `resolveMapSource` + `loadNativeMap`): la
   * mappa è identificata confrontando i codici delle province del mondo con le
   * mappe native (map-agnostico), con la sorgente del template come candidato
   * preferito. Solo gli indici delle mappe native sono condivisi.
   */
  regionFacts: (worldId: string): Array<{ id: string; country: string; isCapital: boolean }> => {
    const opening = worldRepository.openingIdentity(worldId);
    const projected = projectedOpening(opening);
    const rows = db.prepare(`SELECT id, flag${projected ? ', metadata' : ''} FROM world_regions WHERE world_id = ? ORDER BY id`).all(worldId) as any[];
    const prefix = worldId.length + 1;
    const capitalCodes = projected ? null : nativeCapitalCodes(resolveWorldPackage(worldId), rows.map(row => String(row.id).slice(prefix)));
    return rows.map(row => {
      const flag = String(row.flag || '').trim().toUpperCase();
      let isCapital = capitalCodes?.has(String(row.id).slice(prefix)) ?? false;
      if (projected && row.metadata) {
        try {
          const metadata = JSON.parse(row.metadata);
          isCapital = metadata?.isCapitalProvince === true;
        } catch { /* senza prova non è la capitale */ }
      }
      return { id: row.id, country: /^[A-Z]{3}$/.test(flag) ? flag : '', isCapital };
    });
  },

  getRegions: (worldId: string): RegionRecord[] => {
    const stmt = db.prepare('SELECT * FROM world_regions WHERE world_id = ?');
    const rows = stmt.all(worldId) as any[];

    // Vecchi salvataggi: aggiunge capitale e tutte le città principali con
    // coordinate reali. Usiamo flag (paese geografico originario), non owner:
    // una provincia conquistata resta geograficamente nello stesso paese.
    if (!geoObjectsHydratedWorlds.has(worldId) && projectedOpening(worldRepository.openingIdentity(worldId))) {
      // La proiezione ha già inserito città e capitali giuste; la riparazione
      // legacy userebbe coordinate e confini moderni.
      geoObjectsHydratedWorlds.add(worldId);
    }
    if (!geoObjectsHydratedWorlds.has(worldId)) {
      const updateObjects = db.prepare('UPDATE world_regions SET objects = ? WHERE id = ?');
      const hydrate = db.transaction(() => {
        for (const row of rows) {
          if (!row.geojson) continue;
          try {
            const feature = JSON.parse(row.geojson);
            const geometry = feature?.geometry ?? feature;
            const countryCode = String(row.flag || row.owner || '').toUpperCase();
            const oldObjects = JSON.parse(row.objects || '[]');
            const metadata = JSON.parse(row.metadata || '{}');
            const objects = enrichGeographicObjects(oldObjects, geometry, countryCode, Boolean(metadata.pax_region_id));
            const serialized = JSON.stringify(objects);
            if (serialized !== JSON.stringify(oldObjects)) {
              row.objects = serialized;
              updateObjects.run(serialized, row.id);
            }
          } catch { /* geometria/oggetti corrotti: conserva lo stato esistente */ }
        }

        // Garanzia finale: ogni nazione ISO ha almeno la sua capitale. Alcune
        // mappe storiche hanno bordi approssimati e il punto reale può cadere
        // appena fuori da tutti i poligoni; in quel caso associamo il marker
        // alla provincia col centroide più vicino, mantenendo lat/lng reali.
        const byCountry = new Map<string, any[]>();
        for (const row of rows) {
          const code = String(row.flag || row.owner || '').toUpperCase();
          if (/^[A-Z]{3}$/.test(code)) (byCountry.get(code) || (byCountry.set(code, []), byCountry.get(code)!)).push(row);
        }
        for (const [code, countryRows] of byCountry) {
          const hasGeoObject = countryRows.some(row => {
            try { return JSON.parse(row.objects || '[]').some((o: any) => o.type === 'city' || o.type === 'capital'); }
            catch { return false; }
          });
          const cap = getCapitalsRegistry()[code];
          if (hasGeoObject || !cap) continue;
          let nearest: any = null;
          let bestDistance = Infinity;
          for (const row of countryRows) {
            try {
              const feature = JSON.parse(row.geojson);
              const center = largestRingCentroid(feature?.geometry ?? feature);
              if (!center) continue;
              const distance = Math.hypot(center.lat - cap.lat, center.lng - cap.lng);
              if (distance < bestDistance) { bestDistance = distance; nearest = row; }
            } catch { /* passa alla regione successiva */ }
          }
          if (!nearest) continue;
          const objects = JSON.parse(nearest.objects || '[]');
          objects.push({ id: `cap-${code}-${worldId}`, type: 'capital', name: cap.capital, lat: cap.lat, lng: cap.lng });
          nearest.objects = JSON.stringify(objects);
          updateObjects.run(nearest.objects, nearest.id);
        }
      });
      hydrate();
      geoObjectsHydratedWorlds.add(worldId);
    }

    return rows.map(row => ({
      id: row.id,
      name: row.name,
      svgPath: row.svg_path,
      geojson: row.geojson,
      color: row.color,
      owner: row.owner,
      population: row.population,
      gdp: row.gdp,
      militaryPower: row.military_power,
      borders: JSON.parse(row.borders),
      objects: JSON.parse(row.objects || '[]'),
      status: row.status,
      metadata: JSON.parse(row.metadata || '{}'),
      flag: row.flag,
      // La costa serve alla capacità navale del paese: si legge dal GeoJSON e
      // resta in cache per id, così un tick non ri-scandisce 7 MB di mappe.
      coastal: coastalFromGeojson(row.id, row.geojson),
    }));
  },

  addRegion: (region: { id: string; worldId: string; name: string; svgPath?: string; geojson?: string; color?: string; owner?: string; population?: number; gdp?: number; militaryPower?: number; flag?: string; borders?: string[]; objects?: any[]; metadata?: Record<string, any> }) => {
    const stmt = db.prepare(`
      INSERT INTO world_regions (id, world_id, name, svg_path, geojson, color, owner, population, gdp, military_power, flag, borders, objects, metadata)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      region.id,
      region.worldId,
      region.name,
      region.svgPath || '',
      region.geojson || null,
      region.color || '#888888',
      region.owner || 'neutral',
      region.population || 1000000,
      region.gdp || 100,
      region.militaryPower || 100,
      region.flag || null,
      JSON.stringify(region.borders ?? []),
      // Этап 4: маркеры на карте (столицы/города/батальоны) — иначе терялись при создании
      JSON.stringify(region.objects ?? []),
      // B2: la metadata è una colonna che esiste già e viene già letta da
      // `getRegions`; qui si conserva ciò che il generatore vi scrive
      // (testimonianza d'apertura compresa). Assente → NULL, come prima.
      region.metadata === undefined ? null : JSON.stringify(region.metadata)
    );
    return region;
  },

  updateRegion: (regionId: string, updates: Partial<{
    name: string; color: string; owner: string; population: number; gdp: number; militaryPower: number; objects: any[]; geojson: string
  }>) => {
    const fields: string[] = [];
    const values: any[] = [];

    if (updates.name !== undefined) { fields.push('name = ?'); values.push(updates.name); }
    if (updates.color !== undefined) { fields.push('color = ?'); values.push(updates.color); }
    if (updates.owner !== undefined) { fields.push('owner = ?'); values.push(updates.owner); }
    if (updates.population !== undefined) { fields.push('population = ?'); values.push(updates.population); }
    if (updates.gdp !== undefined) { fields.push('gdp = ?'); values.push(updates.gdp); }
    if (updates.militaryPower !== undefined) { fields.push('military_power = ?'); values.push(updates.militaryPower); }
    if (updates.objects !== undefined) { fields.push('objects = ?'); values.push(JSON.stringify(updates.objects)); }
    if (updates.geojson !== undefined) { fields.push('geojson = ?'); values.push(updates.geojson); }

    if (fields.length === 0) return;

    values.push(regionId);
    const stmt = db.prepare(`UPDATE world_regions SET ${fields.join(', ')} WHERE id = ?`);
    stmt.run(...values);
  },

  update: (worldId: string, updates: Partial<{
    name: string;
    description: string;
    startDate: string;
    basePrompt: string;
    historicalAccuracy: number;
    simulationRules: string | null;
    prompts: string | null;
  }>) => {
    const fields: string[] = [];
    const values: any[] = [];

    if (updates.name !== undefined) { fields.push('name = ?'); values.push(updates.name); }
    if (updates.description !== undefined) { fields.push('description = ?'); values.push(updates.description); }
    if (updates.startDate !== undefined) { fields.push('start_date = ?'); values.push(updates.startDate); }
    if (updates.basePrompt !== undefined) { fields.push('base_prompt = ?'); values.push(updates.basePrompt); }
    if (updates.historicalAccuracy !== undefined) { fields.push('historical_accuracy = ?'); values.push(updates.historicalAccuracy); }
    if (updates.simulationRules !== undefined) { fields.push('simulation_rules = ?'); values.push(updates.simulationRules); }
    if (updates.prompts !== undefined) { fields.push('prompts = ?'); values.push(updates.prompts); }

    if (fields.length === 0) return;

    values.push(worldId);
    const stmt = db.prepare(`UPDATE worlds SET ${fields.join(', ')} WHERE id = ?`);
    stmt.run(...values);
  },

  createWithRegions: (world: WorldCreation, regions: any[]) => {
    const createWorld = db.transaction(() => {
      worldRepository.create(world);
      for (const region of regions) {
        worldRepository.addRegion({
          id: region.id,
          worldId: world.id,
          name: region.name,
          svgPath: region.svgPath,
          geojson: region.geojson,
          color: region.color,
          owner: region.owner,
          population: region.population,
          gdp: region.gdp,
          militaryPower: region.militaryPower,
          flag: region.flag,
          borders: region.borders,
          // Этап 4: маркеры на карте (столицы/города/батальоны)
          objects: region.objects,
          // B2: senza questo passaggio la colonna `metadata` (già esistente)
          // non riceverebbe la testimonianza d'apertura del mondo.
          metadata: region.metadata,
        });
      }
    });
    createWorld();
    return worldRepository.findById(world.id);
  },

  /**
   * Batch update multiple regions in a single transaction.
   * Much faster than calling updateRegion() N times.
   *
   * `owner`, `color` and `objects` are optional; if omitted, the existing
   * value is preserved (the prepared statement writes NULL, which we guard
   * with a COALESCE in the SET clause). This lets callers persist only the
   * fields that actually changed.
   */
  updateRegionsBatch: (updates: {
    id: string;
    population?: number;
    gdp?: number;
    militaryPower?: number;
    owner?: string;
    color?: string;
    objects?: any[];
  }[]) => {
    if (updates.length === 0) return;

    const stmt = db.prepare(`
      UPDATE world_regions SET
        population   = COALESCE(?, population),
        gdp          = COALESCE(?, gdp),
        military_power = COALESCE(?, military_power),
        owner        = COALESCE(?, owner),
        color        = COALESCE(?, color),
        objects      = COALESCE(?, objects)
      WHERE id = ?
    `);

    const updateAll = db.transaction((items) => {
      for (const item of items) {
        stmt.run(
          item.population ?? null,
          item.gdp ?? null,
          item.militaryPower ?? null,
          item.owner ?? null,
          item.color ?? null,
          // Этап 4: без этой строки батальоны/столицы терялись при перезагрузке
          item.objects !== undefined ? JSON.stringify(item.objects) : null,
          item.id,
        );
      }
    });

    updateAll(updates);
  },
};
