/**
 * World Story — Worlds Routes
 * ========================
 */

import { Router } from 'express';
import { shortId } from '../utils/short-id';
import fs from 'fs';
import path from 'path';
import { worldRepository, relationshipRepository } from '../repositories';
import { svgPathToGeoJSON } from '../utils/svg-to-geojson';
import { BalanceAgent } from '../agents/balance-agent';
import { getLLMRouter } from '../llm';
import type { PresetPackage } from '../utils/preset-loader';
import { boundScenarioPreset, resolveCatalogPackage, ensureOriginalScenarioRevision, type ScenarioPackageBinding } from '../scenario/package-binding';
import { scenarioPublication } from '../scenario/revision-store';
import { loadSimulationCatalog, catalogFingerprint } from '../scenario/loader';
import { buildScenarioMapPlan, requiresScenarioIdentity, ScenarioMapIdentityError, type ScenarioMapPlan } from '../scenario/identity';
import { openingIdentityMetadata } from '../scenario/world-naming';
import { createWorldGenJob, getWorldGenJob, setWorldGenProgress, updateWorldGenJob } from '../utils/world-gen-jobs';
import { computeBorders } from '../utils/borders';
import { resolveRegionColor } from '../utils/color';
import {
  buildProvinceAdjacency,
  deriveGroupBorders,
  deriveGroups,
  distributeCountryStats,
  groupingKeysFor,
  resolveMapDetail,
} from '../utils/map-detail';
import { pointInGeometry } from '../utils/geo';
import { paxSettlementObjectsForGeometry } from '../utils/pax-geography';
import { hasPolity, partitionMapFeatures } from '../utils/map-polities';
import { generatedWorldName } from '../utils/world-name';

export const worldsRouter = Router();

// Этап 4: столицы стран для маркеров на карте.
// Контракт файла (отдаёт параллельный пайплайн Natural Earth):
//   { "USA": { capital: "Washington", lat: 38.9, lng: -77.0 }, ... }
// Читаем лениво и кэшируем; если файла нет или он битый — регионы просто
// остаются без столиц, генерация мира не падает.
interface CapitalEntry { capital: string; lat: number; lng: number }
let capitalsCache: Record<string, CapitalEntry> | null = null;
function getCapitals(): Record<string, CapitalEntry> {
  if (capitalsCache) return capitalsCache;
  try {
    const capitalsPath = path.join(process.cwd(), 'data', 'geojson', 'capitals.json');
    capitalsCache = fs.existsSync(capitalsPath)
      ? JSON.parse(fs.readFileSync(capitalsPath, 'utf-8'))
      : {};
  } catch (e) {
    console.warn('[Generate World] capitals.json non letto — regioni senza capitali:', e);
    capitalsCache = {};
  }
  return capitalsCache!;
}

// Città maggiori del mondo (cities.json): oggetti mappa con coordinate reali.
// Formato: { cities: [{ name, country, lat, lng, pop }] }
interface CityEntry { name: string; country: string; lat: number; lng: number; pop: number }
let citiesCache: CityEntry[] | null = null;
function getCities(): CityEntry[] {
  if (citiesCache) return citiesCache;
  try {
    const citiesPath = path.join(process.cwd(), 'data', 'geojson', 'cities.json');
    const raw = fs.existsSync(citiesPath) ? JSON.parse(fs.readFileSync(citiesPath, 'utf-8')) : { cities: [] };
    citiesCache = (raw.cities || []).filter((c: any) =>
      c && c.name && typeof c.lat === 'number' && typeof c.lng === 'number' && c.country
    );
  } catch (e) {
    console.warn('[Generate World] cities.json non letto — mappa senza città:', e);
    citiesCache = [];
  }
  return citiesCache!;
}

// ---------------------------------------------------------------------------
// Helper geometrici: utils/geo.ts (condivisi con game-session)
// ---------------------------------------------------------------------------

/**
 * Città (dalla registry) dentro la geometria della regione, come oggetti mappa.
 * Max `limit` città per regione, dalla più popolosa. Niente geometria → [].
 */
function citiesForRegion(geometry: any, countryCode: string, limit = 6): any[] {
  if (!geometry) return [];
  // Per la mappa Pax la posizione è la fonte primaria; escludiamo le capitali
  // qui perché il generatore le inserisce separatamente sulla provincia-capitale.
  const paxCities = paxSettlementObjectsForGeometry(geometry, limit)
    .filter(point => point.type === 'city');
  if (paxCities.length > 0) return paxCities;

  const inRegion = getCities().filter(c => c.country === countryCode && pointInGeometry([c.lng, c.lat], geometry));
  inRegion.sort((a, b) => b.pop - a.pop);
  return inRegion.slice(0, limit).map(c => ({
    id: shortId(),
    type: 'city',
    name: c.name,
    lat: c.lat,
    lng: c.lng,
    pop: c.pop,
  }));
}

// Generazione asincrona del mondo. La generazione completa (BalanceAgent su
// preset da 200+ paesi) dura diversi minuti e NON può restare dentro una
// richiesta HTTP: un proxy che interrompe le risposte oltre ~100s con un
// errore 524. Il POST crea un job e risponde
// subito con { jobId }; il lavoro prosegue in background e il client
// interroga GET /worlds/jobs/:jobId finché lo stato diventa "completed".
async function runWorldGeneration(
  jobId: string,
  templateId: string,
  preset: PresetPackage,
  playerCountryCode: string,
  mapPlan: ScenarioMapPlan,
  binding: ScenarioPackageBinding,
): Promise<unknown> {
  const onProgress = (done: number, total: number) =>
    setWorldGenProgress(
      jobId,
      done,
      total,
      done < total ? 'Generazione dei paesi del mondo…' : 'Bilanciamento delle potenze…'
    );

  try {
    // B1 — il piano di scenario è costruito UNA volta dal chiamante e porta
    // già la proiezione storica: elenco, raccomandazioni e mondo generato
    // leggono le stesse feature, gli stessi codici e gli stessi nomi.
    // Geometria delle regioni: map.geojson proprio del preset (vince sempre),
    // altrimenti la mappa nativa dichiarata con `map_base`, altrimenti la
    // mappa mondiale standard (Natural Earth). La scelta NON copia i file.
    const sourceMapFeatures = mapPlan.features;
    let geojsonFeatures: Record<string, any> = {};
    // Мировые пакеты уровня ПРОВИНЦИЙ: feature.properties.country = код страны-владельца.
    // Каждая province — отдельный регион игры, но полития (owner) — страна-мать.
    let provinceFeaturesByCountry: Record<string, any[]> = {};
    // Partizione delle feature con le regole della generazione (vedi
    // utils/map-polities): una funzione pura, riusata dai test per provare che
    // ogni polity della mappa ha una geometria.
    ({ countryFeatures: geojsonFeatures, provinceFeaturesByCountry } =
      partitionMapFeatures(sourceMapFeatures));

    // Livello di dettaglio della mappa scelto dal preset (retrocompatibile:
    // senza campo, mappa provinciale → full, altrimenti nations come oggi).
    const hasProvinceMap = Object.values(provinceFeaturesByCountry).some(list => list.length > 0);
    const mapDetail = resolveMapDetail(preset.map_detail, hasProvinceMap);
    // Adiacenza delle province calcolata una sola volta, e solo se c'è una
    // mappa provinciale: serve ai confini di ogni livello.
    let provinceAdjacency: Record<string, string[]> | null = null;
    const getProvinceAdjacency = (): Record<string, string[]> => {
      if (!provinceAdjacency) {
        provinceAdjacency = buildProvinceAdjacency(Object.values(provinceFeaturesByCountry).flat());
      }
      return provinceAdjacency;
    };

    // MAP-COMPLETE: il concetto di «nazioni giocabili» è abolito. TUTTE le
    // entità della sorgente geometrica diventano politie; il preset decide solo
    // chi ha nome/colore storico (`countries`) e chi è consigliato al giocatore.
    // L'elenco è costruito una volta dalle feature della mappa: nessuna fonte
    // parallela, nessun secondo elenco da mantenere.
    const mapPolities = mapPlan.polities;
    const curatedCodes = mapPlan.recommendedCodes;
    if (mapPolities.length === 0) {
      throw new Error(`La mappa dello scenario non contiene alcuna entità: impossibile generare il mondo (preset ${templateId}).`);
    }
    // La nazione del giocatore deve esistere sulla mappa: nessuna politia
    // fantasma, nessuna partita senza geometria.
    if (playerCountryCode && !hasPolity(mapPolities, playerCountryCode)) {
      throw new Error(`La nazione scelta (${playerCountryCode}) non è presente nella mappa del preset ${templateId}. Scegli una delle ${mapPolities.length} entità della mappa.`);
    }

    const balanceAgent = new BalanceAgent(getLLMRouter());
    // M01 passo 4: il catalogo simulation/ del preset decide modalità di
    // bilanciamento e impronta di contenuto per cache e riuso (MAT18).
    const catalog = loadSimulationCatalog(binding.directory);
    const simulationOptions = {
      mode: catalog.catalog?.manifest.mode,
      catalogFingerprint: catalog.catalog ? catalogFingerprint(catalog.report.catalogHashes) : null,
      editedRevisionId: binding.revisionId && binding.revisionId !== scenarioPublication(templateId)?.baselineRevisionId
        ? binding.revisionId : null,
    };
    // Кастомные страны пакета (имена/цвета) перекрывают реестр data/countries.json
    // MAP-COMPLETE: al bilanciatore vanno TUTTE le politie della mappa; il
    // modello è interrogato solo per quelle curate dal preset (curatedCodes).
    const worldState = await balanceAgent.generateInitialWorldState(
      preset,
      mapPolities,
      onProgress,
      simulationOptions,
      curatedCodes,
    );

    // Цвета карты: приоритет у кураторской палитры пресета (country_colors);
    // для кодов вне палитры — прежний цвет (реестр/countries[]) + анти-тёмный
    // post-process (карта фронта тёмная, #0a0a0f: чёрные регионы невидимы).
    for (const [code, state] of worldState.countries) {
      state.color = resolveRegionColor(code, state.color, preset.country_colors);
    }

    const countriesObj: Record<string, any> = {};
    const regionsObj: Record<string, any> = {};
    // Per mondi provinciali: codice paese → id della provincia-capitale
    // (il giocatore inizia dalla capitale della politia scelta)
    const homeRegionByCountry: Record<string, string> = {};
    // Gruppi proiettati per paese: servono a derivare i confini tra regioni.
    const provinceGroupsByCountry: Record<string, ReturnType<typeof deriveGroups>> = {};

    for (const [code, state] of worldState.countries) {
      countriesObj[code] = state;

      const provinceFeatures = provinceFeaturesByCountry[code];

      // ---------------------------------------------------------------------
      // MODALITÀ PROVINCE: il paese è suddiviso in più regioni-provincia.
      // Statistiche della politia (da BalanceAgent) distribuite per area;
      // la provincia-capitale riceve un bonus. Owner = codice paese.
      // ---------------------------------------------------------------------
      if (provinceFeatures && provinceFeatures.length > 0) {
        // Proiezione del livello scelto: 1 regione per provincia (`full`),
        // 1 per paese (`nations`) o gruppi (`grouped`). Statistiche distribuite
        // con la stessa formula storica (peso d'area + bonus capitale).
        const groups = deriveGroups(provinceFeatures, mapDetail, {
          owner: code,
          countryName: state.name,
          hierarchyKeys: groupingKeysFor(preset.map_grouping),
        });
        const stats = distributeCountryStats(
          { population: state.population || 0, gdp: state.gdp || 0, military: state.military || 0 },
          groups,
        );
        const cap = getCapitals()[code];

        groups.forEach((group, index) => {
          const isCapital = group.hasCapital;
          const groupStats = stats[index];
          // Oggetti: capitale reale sul gruppo che contiene la capitale + città
          // dell'area. `full` mantiene il comportamento storico.
          const capitalObjects = (isCapital && cap && typeof cap.lat === 'number')
            ? [{ id: shortId(), type: 'capital', name: cap.capital, lat: cap.lat, lng: cap.lng }]
            : [];
          const cityObjects = citiesForRegion(group.geometry, code, mapDetail === 'full' ? Infinity : 24);

          regionsObj[group.code] = {
            id: group.code,
            name: group.name,
            color: state.color || '#888888',
            geojson: JSON.stringify({
              type: 'Feature',
              properties: group.properties,
              geometry: group.geometry,
            }),
            owner: code, // la politia è il paese — la conquista cambia il proprietario della regione
            population: groupStats.population,
            gdp: groupStats.gdp,
            militaryPower: groupStats.militaryPower,
            objects: [...capitalObjects, ...cityObjects],
            borders: [],
            status: 'active',
            flag: code,
            metadata: {
              ideology: state.ideology,
              country: code,
              isCapitalProvince: isCapital,
              mapDetail,
            },
          };
          if (isCapital) homeRegionByCountry[code] = group.code;
        });
        // Fallback se nessun gruppo contiene la capitale
        if (!homeRegionByCountry[code] && groups[0]) {
          homeRegionByCountry[code] = groups[0].code;
        }
        provinceGroupsByCountry[code] = groups;
        continue;
      }

      const geojson = geojsonFeatures[code];
      if (geojson) {
        // Этап 4: столица страны как map feature (формат согласован с фронтом:
        // { id, type, name, lat, lng }). Нет записи в capitals.json — без столицы.
        const cap = getCapitals()[code];
        const capitalObjects = (cap && typeof cap.lat === 'number' && typeof cap.lng === 'number')
          ? [{ id: shortId(), type: 'capital', name: cap.capital, lat: cap.lat, lng: cap.lng }]
          : [];
        // Città maggiori del paese dentro i confini nazionali
        const geometry = geojson.geometry ?? geojson;
        // Tutte le città principali del registro (coordinate reali).
        const cityObjects = citiesForRegion(geometry, code, Infinity);
        homeRegionByCountry[code] = code;
        regionsObj[code] = {
          id: code,
          name: state.name,
          color: state.color || '#888888',
          geojson: JSON.stringify(geojson),
          // Unified polity-id convention: owner IS the polity id (country code).
          // Player's polity is identified via players.polity_id, not by a 'player' marker.
          owner: code,
          population: state.population || 0,
          gdp: state.gdp || 0,
          militaryPower: state.military || 0,
          objects: [...capitalObjects, ...cityObjects],
          borders: [],
          status: 'active',
          flag: code,
          metadata: {
            ideology: state.ideology,
            allies: state.allies,
            enemies: state.enemies,
            status: state.status,
          },
        };
      }
    }

    // Un mondo giocabile deve avere una geometria per ogni politia generata.
    // Senza questa guardia un preset con codici fittizi privi di map.geojson
    // veniva persistito come mondo valido con `regions: {}`, lasciando la UI
    // bloccata su «Caricamento mappa…» senza un errore recuperabile.
    const missingGeometry = [...worldState.countries.keys()]
      .filter(code => !homeRegionByCountry[code]);
    if (worldState.countries.size === 0 || missingGeometry.length > 0) {
      const detail = missingGeometry.length > 0
        ? `Nessuna geometria per: ${missingGeometry.join(', ')}`
        : 'Il generatore non ha prodotto alcuna politia.';
      throw new Error(`Mappa dello scenario incompleta. ${detail} Aggiungi map.geojson o usa codici Natural Earth validi.`);
    }

    const worldId = shortId();
    const worldData = {
      id: worldId,
      // Identità del salvataggio: titolo del preset + data di generazione, così
      // due mondi dello stesso preset restano distinti. L'etichetta mostrata
      // (senza data) è una proiezione di lettura, non questo record.
      name: generatedWorldName(preset.name),
      description: preset.description || preset.base_prompt?.substring(0, 200) || '',
      startDate: worldState.date,
      // Лор пакета (lore.md) дополняет базовый промпт мира
      basePrompt: preset.base_prompt + (preset.lore ? '\n\n' + preset.lore : ''),
      historicalAccuracy: preset.historical_accuracy ?? 0.8,
      // Этап 5: кастомные правила симуляции пресета (rules.md) едут с миром
      simulationRules: preset.simulation_rules ?? null,
      // M01 passo 4 (MAT18): impronta del catalogo con cui il mondo è stato generato
      catalogFingerprint: simulationOptions?.catalogFingerprint ?? null,
      // M03: riferimento server-side immutabile per il preflight, non body client.
      templateId,
      scenarioRevisionId: binding.revisionId,
      // Переопределённые промпты ИИ пресета (секция "prompts") едут с миром
      prompts: preset.prompts ? JSON.stringify(preset.prompts) : null,
    };

    // Convert regionsObj to array and use createWithRegions (which wraps in transaction)
    // Prefix region IDs with worldId to ensure global uniqueness (since id is PRIMARY KEY)
    // Borders are computed from actual geometry (turf) once, here — the NPC
    // expansion logic depends on them to only spread into adjacent regions.
    const templateCodes = Object.keys(regionsObj);
    const countryBorders = computeBorders(
      Object.fromEntries(
        templateCodes
          .filter(code => geojsonFeatures[code])
          .map(code => [code, geojsonFeatures[code].geometry ?? geojsonFeatures[code]])
      )
    );
    // I mondi provinciali derivano i confini dall'adiacenza tra le province
    // membri, a ogni livello. Due gruppi sono confinanti se almeno una
    // provincia di A confina con una di B: nessuna adiacenza inventata.
    const provinceGroups = Object.values(provinceGroupsByCountry).flat();
    const provinceBorders = provinceGroups.length > 0
      ? deriveGroupBorders(provinceGroups, getProvinceAdjacency())
      : {};
    const bordersMap: Record<string, string[]> = { ...countryBorders, ...provinceBorders };

    // B2 — Testimonianza d'apertura: preset, data e versione del registro con
    // cui questo mondo è nato. Non copia i nomi (restano nel registro) e non
    // crea colonne nuove: vive nella `metadata` di regione già esistente. Solo
    // un mondo che la porta può essere letto con i nomi canonici; i mondi
    // precedenti — anche con lo stesso preset — restano com'erano.
    const openingIdentity = mapPlan.identity
      ? openingIdentityMetadata({
        presetId: templateId,
        asOf: mapPlan.identity.asOf,
        schemaVersion: mapPlan.identity.schemaVersion,
      })
      : null;

    const regionsArray = Object.entries(regionsObj).map(([code, region]) => ({
      id: `${worldId}_${code}`,
      worldId,
      name: region.name,
      geojson: region.geojson,
      color: region.color,
      owner: region.owner,
      population: region.population,
      gdp: region.gdp,
      militaryPower: region.militaryPower,
      flag: region.flag,
      // Этап 4: маркеры на карте (столица), иначе addRegion их не увидит
      objects: region.objects ?? [],
      // B2: la metadata esistente conserva la testimonianza d'apertura (e i
      // campi già prodotti dal generatore). Nessuna identità per gli altri preset.
      metadata: openingIdentity ? { ...(region.metadata || {}), ...openingIdentity } : undefined,
      // GameSession keys regions by full id — store borders in the same id space
      borders: (bordersMap[code] ?? []).map(c => `${worldId}_${c}`),
    }));

    worldRepository.createWithRegions(worldData, regionsArray);

    // Persist diplomatic relationships from Balance Agent allies/enemies
    const relEntries: { from: string; to: string; type: 'ally' | 'hostile' }[] = [];
    for (const [code, state] of worldState.countries) {
      for (const allyCode of state.allies || []) {
        relEntries.push({ from: code, to: allyCode, type: 'ally' });
      }
      for (const enemyCode of state.enemies || []) {
        relEntries.push({ from: code, to: enemyCode, type: 'hostile' });
      }
    }
    if (relEntries.length > 0) {
      relationshipRepository.initForWorld(worldId, relEntries);
    }

    // Fase finale per la UI: bordi + persistenza (rapida ma non istantanea)
    setWorldGenProgress(
      jobId,
      worldState.countries.size,
      worldState.countries.size,
      'Definizione della geografia…'
    );

    return {
      templateId,
      worldId,
      date: worldState.date,
      // Il client caricherà la mappa una sola volta da GET /games/:id.
      // Prima duplicavamo qui l'intero GeoJSON (fino a 942 province), causando
      // un download e un JSON.parse superflui durante la schermata di attesa.
      countries: {},
      regions: {},
      // Serve al client soltanto la regione iniziale del paese selezionato,
      // non la tabella di oltre mille ID dell'intero mondo.
      regionIds: {
        [playerCountryCode]: `${worldId}_${homeRegionByCountry[playerCountryCode] || playerCountryCode}`,
      },
      playerCountryCode,
      // B1 — hook per B2: la stessa identità con cui è nato il mondo (data,
      // sorgente, codici ritirati, territori non giocabili). Non è schema DB.
      ...(mapPlan.metadata ? { map_registry: mapPlan.metadata } : {}),
    };
  } catch (e: any) {
    console.error('[Generate World] Error:', e);
    throw e;
  }
}

worldsRouter.post('/generate', async (req, res) => {
  const { templateId } = req.body;
  const suppliedCode = typeof req.body.playerCountryCode === 'string' ? req.body.playerCountryCode.trim() : '';

  if (!templateId || !suppliedCode) {
    res.status(400).json({ error: 'templateId and playerCountryCode are required' });
    return;
  }

  // Этап 5: пресет-пакет (data/presets/<id>/) или легаси-шаблон
  // (data/templates/<id>.json). loadPreset валидирует id через PRESET_ID_RE,
  // поэтому path traversal исключён без resolveInside.
  let binding: ScenarioPackageBinding;
  let preset: PresetPackage;
  try {
    const found = resolveCatalogPackage(templateId);
    const loaded = boundScenarioPreset(found);
    if (!found || !loaded) {
      res.status(404).json({ code: 'scenario_unavailable', error: 'Scenario non presente o archiviato.' });
      return;
    }
    binding = found;
    preset = loaded;
  } catch (e) {
    res.status(503).json({ code: 'scenario_revision_unavailable', error: 'Versione dello scenario non disponibile.' });
    return;
  }

  // B1 — piano unico di scenario (sorgente + proiezione + politie). Si costruisce
  // PRIMA di creare il job: una voce ritirata/non giocabile non deve mai
  // arrivare al modello né alla cache di bilanciamento.
  let mapPlan: ScenarioMapPlan;
  try {
    mapPlan = buildScenarioMapPlan(preset, binding.directory);
  } catch (e: any) {
    console.warn('[Generate World] piano cartografico non disponibile:', e);
    if (e instanceof ScenarioMapIdentityError || requiresScenarioIdentity(preset)) {
      res.status(503).json({ code: 'scenario_identity_unavailable', error: 'Il registro storico dello scenario non è disponibile.' });
    } else {
      res.status(500).json({ error: 'Impossibile preparare la mappa dello scenario.' });
    }
    return;
  }
  const playerCountryCode = mapPlan.identity ? suppliedCode.toUpperCase() : suppliedCode;
  if (mapPlan.identity) {
    const code = playerCountryCode;
    const asOf = mapPlan.identity.asOf;
    const belongsTo = mapPlan.retired[code];
    if (belongsTo) {
      const targetName = mapPlan.polities.find(polity => polity.code === belongsTo)?.name ?? belongsTo;
      res.status(400).json({
        error: `La nazione scelta (${code}) non esiste il ${asOf}: le sue province appartengono a ${targetName} (${belongsTo}).`,
        code: 'historic_merge',
        belongs_to: belongsTo,
      });
      return;
    }
    if (mapPlan.nonPlayableCodes.includes(code)) {
      const entity = mapPlan.identity.entities[code];
      res.status(400).json({
        error: `La nazione scelta (${code}) non è giocabile il ${asOf}${entity?.name ? `: ${entity.name}` : ''}. Il territorio resta sulla mappa, ma non è uno Stato selezionabile.`,
        code: 'not_playable',
        as_of: asOf,
      });
      return;
    }
    if (!mapPlan.polities.some(polity => polity.code === code)) {
      res.status(400).json({
        error: `La nazione scelta (${code}) non è presente nella mappa del preset ${templateId}.`,
        code: 'unknown_polity',
      });
      return;
    }
  }

  try {
    binding = ensureOriginalScenarioRevision(binding);
  } catch (e) {
    console.error('[Generate World] revisione non congelata:', e);
    res.status(503).json({ code: 'scenario_revision_unavailable', error: 'Impossibile conservare la versione dello scenario.' });
    return;
  }

  // Retrocompatibilità: { sync: true } ripristina la vecchia esecuzione
  // dentro la richiesta (utile per script/curl; NON usarla dietro tunnel).
  if (req.body.sync === true) {
    const job = createWorldGenJob();
    try {
      const result = await runWorldGeneration(job.id, templateId, preset, playerCountryCode, mapPlan, binding);
      updateWorldGenJob(job.id, { status: 'completed', result });
      res.json(result);
    } catch (e: any) {
      updateWorldGenJob(job.id, { status: 'failed', error: e?.message });
      res.status(500).json({ error: 'Failed to generate world: ' + e.message });
    }
    return;
  }

  const job = createWorldGenJob();
  // Risposta immediata: la richiesta HTTP dura pochi millisecondi, il
  // timeout del tunnel non è più raggiungibile.
  res.status(202).json({ jobId: job.id, status: job.status });

  // Fire and forget: gli errori finiscono sul job e vengono letti via polling.
  void runWorldGeneration(job.id, templateId, preset, playerCountryCode, mapPlan, binding)
    .then(result => updateWorldGenJob(job.id, { status: 'completed', result }))
    .catch(e => {
      console.error('[Generate World] Job error:', e);
      updateWorldGenJob(job.id, { status: 'failed', error: e?.message ?? String(e) });
    });
});

// Stato/progresso del job di generazione. Quando status="completed" il
// campo `result` contiene lo stesso payload della vecchia risposta sincrona.
worldsRouter.get('/jobs/:jobId', (req, res) => {
  const job = getWorldGenJob(req.params.jobId);
  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }
  res.json(job);
});

worldsRouter.post('/', (req, res) => {
  const { name, description, startDate, basePrompt, historicalAccuracy = 0.8 } = req.body;

  const world = {
    id: shortId(),
    name,
    description,
    startDate: startDate || '1951-01-01',
    basePrompt: basePrompt || 'Storia alternativa',
    historicalAccuracy,
  };

  worldRepository.create(world);
  res.json({ id: world.id, name: world.name });
});

worldsRouter.get('/:id', (req, res) => {
  const world = worldRepository.findById(req.params.id);
  if (!world) {
    res.status(404).json({ error: 'World not found' });
    return;
  }
  res.json({
    id: world.id,
    name: world.name,
    description: world.description,
    startDate: world.start_date,
    basePrompt: world.base_prompt,
    historicalAccuracy: world.historical_accuracy,
    createdAt: world.created_at,
    updatedAt: world.updated_at,
    regions: world.regions.reduce((acc: any, r: any) => { acc[r.id] = r; return acc; }, {}),
  });
});

worldsRouter.patch('/:id/prompt', (req, res) => {
  const world = worldRepository.findById(req.params.id);
  if (!world) {
    res.status(404).json({ error: 'World not found' });
    return;
  }

  const { basePrompt } = req.body;
  if (typeof basePrompt !== 'string') {
    res.status(400).json({ error: 'basePrompt must be a string' });
    return;
  }

  worldRepository.update(req.params.id, { basePrompt });
  getLLMRouter().clearCache(); // Invalidate cached narrations when world prompt changes
  res.json({ success: true, basePrompt });
});

worldsRouter.post('/:id/regions', (req, res) => {
  const world = worldRepository.findById(req.params.id);
  if (!world) {
    res.status(404).json({ error: 'World not found' });
    return;
  }

  const { id, name, svgPath, color = '#888888' } = req.body;

  worldRepository.addRegion({
    id,
    worldId: req.params.id,
    name,
    svgPath,
    color,
  });
  res.json({ id, name });
});

worldsRouter.post('/from-map', (req, res) => {
  const { mapId, name, description, startDate, basePrompt, historicalAccuracy, initialOwners } = req.body;
  console.log('[DEBUG] from-map request, mapId:', mapId, 'name:', name);

  const mapRepository = require('../repositories').mapRepository;
  const map = mapRepository.findById(mapId);
  if (!map) {
    console.log('[DEBUG] Map not found in DB, checking all maps...');
    const allMaps = mapRepository.findAll?.() || [];
    console.log('[DEBUG] Available maps:', allMaps);
    res.status(404).json({ error: 'Map not found', mapId });
    return;
  }
  console.log('[DEBUG] Map found:', map.name);

  const worldId = shortId();

  const ownerMap = new Map<string, string>();
  if (initialOwners && Array.isArray(initialOwners)) {
    for (const owner of initialOwners) {
      ownerMap.set(owner.id, owner.owner);
    }
  }

  const regions = map.regions.map((r: any, index: number) => {
    const owner = ownerMap.get(r.id) || 'neutral';
    const regionId = `${worldId}_r${index}_${shortId()}`;

    let militaryPower = 100;
    let population = 1000000;
    let gdp = 100;

    if (owner === 'player') {
      militaryPower = 150;
      population = 1500000;
      gdp = 150;
    } else if (owner.startsWith('ai-')) {
      militaryPower = 80 + Math.floor(Math.random() * 80);
      population = 800000 + Math.floor(Math.random() * 400000);
      gdp = 80 + Math.floor(Math.random() * 80);
    }

    const geojson = svgPathToGeoJSON(r.path, { width: map.width || 2000, height: map.height || 1500 });

    return {
      id: regionId,
      name: r.name,
      svgPath: r.path,
      geojson: geojson ? JSON.stringify(geojson) : undefined,
      color: r.color,
      owner,
      population,
      gdp,
      militaryPower,
      // Кодов стран на кастомной карте нет — столицы не сидируем, объекты пустые
      objects: [],
    };
  });

  // Borders from converted SVG geometry — same NPC-expansion dependency as in /generate
  const bordersById = computeBorders(
    Object.fromEntries(
      regions
        .filter((r: any) => r.geojson)
        .map((r: any) => {
          try {
            const gj = JSON.parse(r.geojson);
            return [r.id, gj.geometry ?? gj];
          } catch {
            return null;
          }
        })
        .filter((entry: [string, any] | null): entry is [string, any] => entry !== null)
    )
  );
  for (const r of regions) {
    (r as any).borders = bordersById[r.id] ?? [];
  }

  worldRepository.createWithRegions({
    id: worldId,
    name: name || map.name,
    description: description || '',
    startDate: startDate || '1951-01-01',
    basePrompt: basePrompt || 'Storia alternativa',
    historicalAccuracy: historicalAccuracy ?? 0.8,
  }, regions);

  res.json({
    world_id: worldId,
    name: name || map.name,
    regions_count: regions.length,
    regions: regions.map((r: any) => ({
      id: r.id,
      name: r.name,
      color: r.color,
      owner: r.owner,
    })),
  });
});
