/**
* World Story — mappa di gioco su MapLibre GL
 * =======================================
* Il componente ha mantenuto il nome storico MapboxMapView (usato in App.tsx),
* ma internamente funziona su MapLibre GL — senza token.
 * 
 * Look realistico (riferimento: Schermata 2026-09-03): basemap satellitare
 * World Imagery di Esri (gratuito, senza chiave) con colori smorzati; sopra,
 * le regioni della partita sono disegnate semitrasparenti così il terreno
 * (oceano blu scuro, verdi, deserti, montagne) resta visibile — stile HOI4/mod.
* Confini, etichette, oggetti e marker vengono disegnati
* solo dai dati della partita (region.geojson).
 *
 * Supporta: riempimenti delle regioni, confini, etichette nomi (MAIUSCOLO), selezione, hover,
 * tooltip con statistiche, evidenziazione delle regioni modificate, marker degli oggetti,
* navigazione da tastiera (+/-/0/frecce).
 */

import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { syncScarLayers, type TemporalScar } from './TemporalScarLayer';
import maplibregl from 'maplibre-gl';
import type { StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Region } from '../../types';
import type { MapObject } from '../../types';
import type { MilitaryUnitPayload, WarFrontPayload } from '../../services/api';
import { MapTools } from './MapTools';
import { regionIdsForFocus, type MapRegionFocusRequest } from './mapFocus';
import { MapLegend } from '../Shell/MapLegend';
import { MilitaryStateOverlay } from './MilitaryStateOverlay';
import { buildMilitaryMapModel, deployedOnMap, visibleMapObject } from './militaryMapModel';
import { occupationPattern, RegionFeatureIndex, diffRegionFeatures, objectIconFor, objectIsVisibleForLayer, objectQualifiesAtZoom, regionLabelVisible, fixedCityCoordinate, resolveMapObjectCoordinate, DEFAULT_MAP_FILTERS, EMPTY_IDS, INFRASTRUCTURE_OBJECT_TYPES, STRATEGIC_OBJECT_TYPES, type MapLayer, type MapFilters, type MapSearchEntry } from './mapModel';
import {
  DIPLOMACY_COLORS,
  DIPLOMACY_LABELS,
  buildThematicMapModel,
  economyColorForBucket,
  mapLayerPresentation,
  thematicFillExpression,
  thematicUnavailableMessage,
  type CanonicalFacilitySite,
  type ResourceSiteCandidate,
  type ThematicMapModel,
} from './thematicMapModel';
import './map.css';
import type { FeedItem } from '../Game/EventFeed';
import { TacticalOverlay } from './TacticalOverlay';
import { MarkerMotion } from './MarkerMotion';
import { createMilitarySymbol } from './militarySymbol';
import { MILITARY_TYPES } from './tacticalModel';
import { buildThematicAssetMarkers, markerAriaLabel, markerSlotOffset } from './thematicAssetMarkers';
import { markerObjectGlyphScale, markerZoomProfile } from './markerPresentation';
import { buildObjectInspector, objectChangeEvidence } from './mapObjectPresentation';
import { isMapWork } from './workPresentation';
import { isLabelFullyInsideMap, isMicrostateLabelHidden, layoutMapLabels, MAP_CONTROL_OBSTACLES, mapCityLabelBudget, mapLabelPadding, type MapLabelCandidate, type MapLabelRect } from './mapLabelLayout';
import { displayPlaceName, displayPolityName } from '../../utils/displayNames';
import { formatDecimal } from '../../utils/format';

const EMPTY_EVENTS: FeedItem[] = [];

// I territori aggiornati nell'ultima sessione sopravvivono al rimontaggio
// della mappa (cambio modulo su mobile, ricarica della scheda): senza questa
// memoria la vista «Modifiche» partiva vuota e le icone dei cambiamenti
// sembravano sparire proprio dopo un refresh su telefono.
const RECENT_CHANGES_KEY = 'ws-recent-changed-regions';
function readRecentChangedRegions(scope: string): string[] {
  try {
    const raw = sessionStorage.getItem(`${RECENT_CHANGES_KEY}:${scope}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string').slice(0, 20)
      : [];
  } catch { return []; }
}
function writeRecentChangedRegions(scope: string, ids: string[]): void {
  try { sessionStorage.setItem(`${RECENT_CHANGES_KEY}:${scope}`, JSON.stringify(ids.slice(0, 20))); }
  catch { /* memoria volatile: la mappa funziona comunque */ }
}

// Il punto canonico di città e capitali vive in `mapModel` (`fixedCityCoordinate`):
// renderer e ricerca leggono lo **stesso** registro geografico, senza duplicati.

// Corrispondenza ISO 3166-1 alpha-3 → alpha-2 per flagcdn.com
const ISO3_TO_ISO2: Record<string, string> = {
  USA: 'us', RUS: 'ru', CHN: 'cn', GBR: 'gb', FRA: 'fr',
  DEU: 'de', JPN: 'jp', IND: 'in', BRA: 'br', CAN: 'ca',
  ITA: 'it', ESP: 'es', MEX: 'mx', AUS: 'au', KOR: 'kr',
  SAU: 'sa', TUR: 'tr', POL: 'pl', NLD: 'nl', BEL: 'be',
  SWE: 'se', NOR: 'no', DNK: 'dk', FIN: 'fi', AUT: 'at',
  CHE: 'ch', PRT: 'pt', GRC: 'gr', CZE: 'cz', HUN: 'hu',
  ROU: 'ro', BGR: 'bg', UKR: 'ua', BLR: 'by', SRB: 'rs',
  HRV: 'hr', BIH: 'ba', SVN: 'si', SVK: 'sk', MKD: 'mk',
  MNE: 'me', ALB: 'al', MDA: 'md', LTU: 'lt', LVA: 'lv', EST: 'ee',
  KAZ: 'kz', KGZ: 'kg', TJK: 'tj', TKM: 'tm', UZB: 'uz',
  AZE: 'az', GEO: 'ge', ARM: 'am', MNG: 'mn', NPL: 'np',
  PAK: 'pk', BGD: 'bd', LKA: 'lk', MMR: 'mm', KHM: 'kh',
  LAO: 'la', VNM: 'vn', THA: 'th', IDN: 'id', MYS: 'my',
  PHL: 'ph', SGP: 'sg', BRN: 'bn', TWN: 'tw', PRK: 'kp',
  IRN: 'ir', IRQ: 'iq', SYR: 'sy', ISR: 'il', JOR: 'jo',
  LBN: 'lb', KWT: 'kw', BHR: 'bh', QAT: 'qa', ARE: 'ae',
  OMN: 'om', YEM: 'ye', AFG: 'af', EGY: 'eg', LBY: 'ly',
  DZA: 'dz', MAR: 'ma', TUN: 'tn', SDN: 'sd', SDS: 'ss',
  ETH: 'et', ERI: 'er', DJI: 'dj', SOM: 'so', KEN: 'ke',
  UGA: 'ug', TZA: 'tz', RWA: 'rw', BDI: 'bi', COD: 'cd',
  COG: 'cg', CAF: 'cf', CMR: 'cm', TCD: 'td', NER: 'ne',
  NGA: 'ng', BEN: 'bj', TGO: 'tg', GHA: 'gh', CIV: 'ci',
  LBR: 'lr', SLE: 'sl', GIN: 'gn', GNB: 'gw', SEN: 'sn',
  GMB: 'gm', MRT: 'mr', MLI: 'ml', BFA: 'bf', CPV: 'cv',
  STP: 'st', GNQ: 'gq', GAB: 'ga', AGO: 'ao', ZMB: 'zm',
  ZWE: 'zw', MOZ: 'mz', MWI: 'mw', ZAF: 'za', NAM: 'na',
  BWA: 'bw', LSO: 'ls', SWZ: 'sz', MDG: 'mg', MUS: 'mu',
  SYC: 'sc', COM: 'km', ARG: 'ar', CHL: 'cl', COL: 'co',
  PER: 'pe', VEN: 've', ECU: 'ec', BOL: 'bo', PRY: 'py',
  URY: 'uy', GUY: 'gy', SUR: 'sr', GTM: 'gt', BLZ: 'bz',
  HND: 'hn', SLV: 'sv', NIC: 'ni', CRI: 'cr', PAN: 'pa',
  CUB: 'cu', HTI: 'ht', DOM: 'do', JAM: 'jm', TTO: 'tt',
  BHS: 'bs', BRB: 'bb', PRI: 'pr', GRD: 'gd', LCA: 'lc',
  VCT: 'vc', KNA: 'kn', ATG: 'ag', DMA: 'dm', GRL: 'gl',
  ISL: 'is', IRL: 'ie', LUX: 'lu', MLT: 'mt', CYP: 'cy',
  AND: 'ad', MCO: 'mc', SMR: 'sm', LIE: 'li', FJI: 'fj',
  PNG: 'pg', SLB: 'sb', VUT: 'vu', WSM: 'ws', TON: 'to',
  NZL: 'nz', KIR: 'ki', NRU: 'nr', PLW: 'pw', MHL: 'mh',
  FSM: 'fm', TLS: 'tl', GUM: 'gu', MNP: 'mp', ASM: 'as',
  NCL: 'nc', PYF: 'pf', COK: 'ck', NIU: 'nu', PCN: 'pn',
  WLF: 'wf', ABW: 'aw', CUW: 'cw', SXM: 'sx', MAF: 'mf',
  BLM: 'bl', BMU: 'bm', CYM: 'ky', TCA: 'tc', VGB: 'vg',
  VIR: 'vi', AIA: 'ai', MSR: 'ms', FLK: 'fk', SHN: 'sh',
  SGS: 'gs', IOT: 'io', SAH: 'eh', ATA: 'aq', ATF: 'tf',
  FRO: 'fo', GGY: 'gg', JEY: 'je', IMN: 'im', HKG: 'hk',
  PSE: 'ps', KOS: 'xk', ALD: 'ax', CYN: 'cy', SPM: 'pm',
};

// Le bandiere emoji servono solo per i codici davvero mappati: così un codice
// sconosciuto non stampa tre lettere al posto della bandiera.
const hasFlagCode = (code: string): boolean =>
  !!code && Object.prototype.hasOwnProperty.call(ISO3_TO_ISO2, code.toUpperCase());

// Conversione ISO 3166-1 alpha-3 in emoji-bandiera
const codeToEmoji = (code: string): string => {
  if (!code || code.length !== 3) return '';
  const toAlpha2 = ISO3_TO_ISO2[code];
  if (!toAlpha2) return code;
  return toAlpha2.toUpperCase().split('').map(c =>
    String.fromCodePoint(127397 + c.charCodeAt(0))
  ).join('');
};

// URL PNG della bandiera su flagcdn.com dal codice paese a 3 lettere
const getFlagUrl = (code3: string, size: number = 40): string | null => {
  const code2 = ISO3_TO_ISO2[code3];
  if (!code2) return null;
  return `https://flagcdn.com/w${size}/${code2}.png`;
};

interface MapboxMapViewProps {
  regions: Region[];
  selectedRegionId?: string;
  onRegionClick?: (regionId: string) => void;
  /** MAP P4 — l'overlay emette ID canonici, il contesto vive in GameScreen. */
  onUnitClick?: (unitId: string) => void;
  onFrontClick?: (frontId: string) => void;
  focusRegionRequest?: MapRegionFocusRequest | null;
  /** L'inquadratura resta, nessuna regione viene evidenziata (passo senza luogo). */
  focusHighlight?: boolean;
  onRegionHover?: (regionId: string | null) => void;
  changedRegionIds?: string[];
  /** G4-C: cicatrici temporali — confini precedenti appena mutati. */
  temporalScars?: TemporalScar[];
  showFlags?: boolean;
  playerCountryCode?: string;
  showMinimap?: boolean;
  activeLayer?: MapLayer;
  onLayerChange?: (layer: MapLayer) => void;
  filters?: MapFilters;
  onFiltersChange?: (filters: Partial<MapFilters>) => void;
  events?: FeedItem[];
  currentDate?: string;
  /** MAP P2 — stato militare persistente attuale (player + NPC). */
  militaryUnits?: MilitaryUnitPayload[];
  militaryFronts?: WarFrontPayload[];
  militaryStateLoading?: boolean;
  militaryStateError?: string | null;
  /** MAP P3 — relazioni canoniche `player → altro → tipo` per il layer Diplomazia. */
  relationships?: Record<string, Record<string, string>> | null;
  /**
   * MAP P5 — candidati risorsa pubblicati dal motore. Solo quelli con `regionId`
   * canonico diventano siti: la mappa e il dossier tematico usano gli stessi.
   */
  resourceCandidates?: readonly ResourceSiteCandidate[];
  /**
   * MAP P6 — impianti canonici mondiali dal catalogo di scenario: stessa fonte
   * per il layer Infrastrutture e per il dossier tematico.
   */
  worldFacilities?: readonly CanonicalFacilitySite[];
  /**
   * MAP P6 — la sorgente canonica non è disponibile: il layer Risorse deve
   * dirlo esplicitamente invece di mostrare un mondo vecchio.
   */
  resourcesUnavailableReason?: string | null;
}


/** Contenuto sicuro per i popup degli oggetti importati da preset/salvataggi. */
const createObjectPopupContent = (
  obj: MapObject & { regionName?: string },
  displayName?: string,
  regionName?: string,
  currentDate?: string,
): HTMLDivElement => {
  const content = document.createElement('div');
  content.style.cssText = 'color:#e8e8ee;padding:4px;background:#141420;min-width:190px;';

  // Lo **stesso** modello del marker: nome, regione e stato non possono
  // divergere fra etichetta accessibile e popup.
  const inspector = buildObjectInspector(obj, {
    displayName: displayName || obj.name,
    regionName: regionName || obj.regionName || '',
    currentDate,
  });
  const ownerCode = obj.owner ? String(obj.owner).toUpperCase() : '';
  const ownerFlag = hasFlagCode(ownerCode) ? `${codeToEmoji(ownerCode)} ` : '';

  const title = document.createElement('strong');
  title.style.cssText = 'display:block;font-size:13px;line-height:1.35;overflow-wrap:anywhere;';
  title.textContent = `${ownerFlag}${inspector.name}`;
  content.append(title);

  // Tipo leggibile (mai `construction_site → factory`), regione che pubblica
  // l'oggetto e — solo per le città — la popolazione nota. Il codice ISO resta
  // nell'attributo/identità, non accanto al nome nella UI.
  const meta = document.createElement('div');
  meta.style.cssText = 'color:#b7c0c8;font-size:11px;line-height:1.45;margin-top:3px;overflow-wrap:anywhere;';
  meta.textContent = [
    inspector.typeLabel,
    inspector.plannedLabel ? `previsto: ${inspector.plannedLabel}` : '',
    inspector.regionName,
    obj.pop ? `${formatDecimal(obj.pop, 1)}M ab.` : '',
  ].filter(Boolean).join(' · ');
  content.append(meta);

  if (inspector.state) {
    const state = document.createElement('div');
    state.style.cssText = 'margin-top:6px;font-size:12px;font-weight:600;line-height:1.45;overflow-wrap:anywhere;';
    state.textContent = `Stato: ${inspector.state}`;
    content.append(state);
  }

  for (const row of inspector.rows) {
    const line = document.createElement('div');
    line.style.cssText = 'font-size:12px;line-height:1.5;margin-top:4px;overflow-wrap:anywhere;';
    line.textContent = `${row.label}: ${row.value}`;
    content.append(line);
  }

  if (MILITARY_TYPES.has(obj.type) && obj.metadata?.movedDate) {
    const movement = document.createElement('div');
    movement.style.cssText = 'margin-top:8px;border-top:1px solid #496071;padding-top:8px;font-size:12px;line-height:1.5;';
    movement.textContent = `Ultimo spostamento: ${obj.metadata.previousRegionName || 'origine registrata'} → posizione attuale · ${obj.metadata.movedDate}`;
    content.append(movement);
  }
  return content;
};

// Tile satellitari (World Imagery di Esri — gratuite, senza API key).
// Danno alla mappa l'aspetto realistico del riferimento: oceano blu scuro,
// terre con colori naturali (veri toni di verde/deserto/montagna).
const SATELLITE_TILES_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

// Stile base: satellite reale + sfondo scuro di riserva (se le tile non caricate —
// es. offline — la mappa resta usabile con lo sfondo scuro e le regioni). 
// Le regioni della partita sono disegnate SEMITRASPARENTI sopra il satellite,
// così il terreno resta visibile sotto i colori politici (stile HOI4/mod moderni).
const OFFLINE_STYLE: StyleSpecification = {
  version: 8,
  name: 'world-story-satellite',
  sources: {
    satellite: {
      type: 'raster',
      tiles: [SATELLITE_TILES_URL],
      tileSize: 256,
      maxzoom: 19,
      attribution: 'Immagini © Esri, Maxar, Earthstar Geographics',
    },
  },
  layers: [
    {
      id: 'background',
      type: 'background',
      paint: { 'background-color': '#0d1117' },
    },
    {
      id: 'satellite',
      type: 'raster',
      source: 'satellite',
      paint: {
        'raster-saturation': -0.15,
        'raster-contrast': 0.08,
        'raster-brightness-max': 0.8,
        'raster-fade-duration': 300,
      },
    },
  ],
};

const REGIONS_SOURCE_ID = 'regions';
const FILL_LAYER_ID = 'regions-fill';
const LINE_LAYER_ID = 'regions-line';
const OCCUPATION_LAYER_ID = 'regions-occupation';

// A seamless, transparent eight-pixel tile per occupying color. The layer
// reuses province geometry and is never a separate click target.
function ensureOccupationPattern(map: maplibregl.Map, color: string) {
  const name = occupationPattern(color);
  if (map.hasImage(name)) return;
  const rgb = parseInt(name.slice(-6), 16);
  const data = new Uint8Array(8 * 8 * 4);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    if ((x + y) % 8 < 3) data.set([rgb >> 16, (rgb >> 8) & 255, rgb & 255, 230], (y * 8 + x) * 4);
  }
  map.addImage(name, { width: 8, height: 8, data });
}
const GRATICULE_SOURCE_ID = 'graticule';
const GRATICULE_LAYER_ID = 'graticule-line';

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const EMPTY_UNITS: MilitaryUnitPayload[] = [];
const EMPTY_FRONTS: WarFrontPayload[] = [];
const EMPTY_RESOURCE_CANDIDATES: readonly ResourceSiteCandidate[] = [];
const EMPTY_WORLD_FACILITIES: readonly CanonicalFacilitySite[] = [];

// Griglia di coordinate (in gradi) come geojson proprio — senza sorgenti esterne
const buildGraticule = (): GeoJSON.FeatureCollection => {
  const features: GeoJSON.Feature[] = [];
  const STEP = 30;
  for (let lng = -180; lng <= 180; lng += STEP) {
    features.push({
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates: [[lng, -85], [lng, 85]] },
    });
  }
  for (let lat = -60; lat <= 60; lat += STEP) {
    features.push({
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates: [[-180, lat], [180, lat]] },
    });
  }
  return { type: 'FeatureCollection', features };
};

// Attraversamento ricorsivo di tutte le coordinate della geometria (Polygon e MultiPolygon)
const eachPosition = (geometry: GeoJSON.Geometry, cb: (pos: GeoJSON.Position) => void): void => {
  const walk = (coords: unknown): void => {
    if (!Array.isArray(coords)) return;
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      cb(coords as GeoJSON.Position);
      return;
    }
    coords.forEach(walk);
  };
  walk('coordinates' in geometry ? geometry.coordinates : undefined);
};

// Anelli esterni dei poligoni (per l'etichetta prendiamo il più grande)
const getOuterRings = (geometry: GeoJSON.Geometry): GeoJSON.Position[][] => {
  if (geometry.type === 'Polygon') {
    return geometry.coordinates[0] ? [geometry.coordinates[0]] : [];
  }
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates.map(poly => poly[0]).filter(Boolean);
  }
  return [];
};

// Area dell'anello con la formula del laccio (per scegliere il poligono principale)
const ringArea = (ring: GeoJSON.Position[]): number => {
  let area = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return Math.abs(area / 2);
};

// Centroid dell'anello (pesato; in caso degenere — media dei vertici)
const ringCentroid = (ring: GeoJSON.Position[]): [number, number] => {
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[i + 1];
    const f = x0 * y1 - x1 * y0;
    twiceArea += f;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  }
  if (Math.abs(twiceArea) < 1e-12) {
    const sum = ring.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1]], [0, 0]);
    return [sum[0] / ring.length, sum[1] / ring.length];
  }
  return [cx / (3 * twiceArea), cy / (3 * twiceArea)];
};

// Punto etichetta della regione: centroid dell'anello esterno più grande
const getLabelPoint = (geometry: GeoJSON.Geometry): [number, number] | null => {
  const rings = getOuterRings(geometry);
  if (rings.length === 0) return null;
  const mainRing = rings.reduce((best, ring) => (ringArea(ring) > ringArea(best) ? ring : best));
  return ringCentroid(mainRing);
};

// Area in gradi² del poligono più grande (per la visibilità delle etichette
// nei mondi provinciali: le province piccole non affollano la vista mondo)
const areaCache = new WeakMap<GeoJSON.Geometry, number>();
const geometryAreaDeg2Client = (geometry: GeoJSON.Geometry): number => {
  const cached = areaCache.get(geometry);
  if (cached !== undefined) return cached;
  const rings = getOuterRings(geometry);
  let max = 0;
  for (const ring of rings) max = Math.max(max, Math.abs(ringArea(ring)));
  areaCache.set(geometry, max);
  return max;
};

// Limite Web Mercator in latitudine (oltre ±85° la proiezione non è definita)
const MAX_MERCATOR_LAT = 85;

// Clampa le coordinate nell'intervallo valido della mappa.
// Senza questo fitBounds/setLngLat lanciano «Invalid LngLat latitude value»,
// se la geometria tocca i poli (Antartide −90°) + il padding va oltre il limite.
const clampLngLat = (p: [number, number]): [number, number] => {
  let [lng, lat] = p;
  if (!isFinite(lng)) lng = 0;
  if (!isFinite(lat)) lat = 0;
  lng = Math.max(-180, Math.min(180, lng));
  lat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
  return [lng, lat];
};

export const MapboxMapView: React.FC<MapboxMapViewProps> = ({
  regions,
  selectedRegionId,
  onRegionClick,
  onUnitClick,
  onFrontClick,
  focusRegionRequest,
  focusHighlight = true,
  onRegionHover,
  changedRegionIds = EMPTY_IDS,
  temporalScars = [],
  showFlags = false,
  playerCountryCode,
  // Prop mantenuto per compatibilità API; la minimappa in modalità offline non è usata
  showMinimap = true,
  activeLayer = 'political',
  onLayerChange,
  filters = DEFAULT_MAP_FILTERS,
  onFiltersChange,
  events = EMPTY_EVENTS,
  currentDate,
  militaryUnits = EMPTY_UNITS,
  militaryFronts = EMPTY_FRONTS,
  militaryStateLoading = false,
  militaryStateError = null,
  relationships = null,
  resourceCandidates = EMPTY_RESOURCE_CANDIDATES,
  worldFacilities = EMPTY_WORLD_FACILITIES,
  resourcesUnavailableReason = null,
}) => {
  const mapContainer = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const objectMarkers = useRef<maplibregl.Marker[]>([]);
  type ObjectMarkerEntry = { signature: string; marker: maplibregl.Marker; el: HTMLButtonElement; baseWidth: number; baseHeight: number; label: HTMLDivElement | null };
  const objectEntries = useRef(new Map<string, ObjectMarkerEntry>());
  const labelEntries = useRef(new Map<string, { signature: string; geometry: GeoJSON.Geometry; area: number; marker: maplibregl.Marker }>());
  const labelMarkers = useRef<maplibregl.Marker[]>([]);
  const countryLabelMarkers = useRef<maplibregl.Marker[]>([]);
  /** MAP P6.1 — marker degli asset economici canonici (giacimenti/impianti). */
  const assetMarkers = useRef<maplibregl.Marker[]>([]);
  // Etichette oggetti (città/costruzioni): mostrate solo da zoom 3.5 —
  // nei mondi provinciali ci sono centinaia di marker e a vista mondo
  // il testo affollerebbe la mappa
  const objectLabelEls = useRef<HTMLDivElement[]>([]);
  // Dimensioni base dei marker oggetti (per lo scaling con lo zoom)
  const objectBaseSizes = useRef<{ el: HTMLButtonElement; baseWidth: number; baseHeight: number; label: HTMLDivElement | null; marker: maplibregl.Marker }[]>([]);
  // Info area per etichette regioni: id → area (gradi²) — le province piccole
  // mostrano il nome solo da zoom 3.2, le grandi sempre
  const regionAreas = useRef<Record<string, number>>({});
  const fittedInitialView = useRef(false);
  const appliedFocusRequest = useRef<MapRegionFocusRequest | null>(null);
  const featureIndex = useRef(new RegionFeatureIndex());
  const sentFeatures = useRef(new Map<string, GeoJSON.Feature>());
  const features = useMemo(() => featureIndex.current.build(regions, playerCountryCode), [regions, playerCountryCode]);
  const featuresRef = useRef(features);
  featuresRef.current = features;
  const [recentRegionIds, setRecentRegionIds] = useState<string[]>(() => readRecentChangedRegions(playerCountryCode || 'local'));
  const highlightedIds = activeLayer === 'changes' ? recentRegionIds : changedRegionIds;
  const previousHighlights = useRef(new Set<string>());
  const [sourceRevision, setSourceRevision] = useState(0);
  const [markerViewportRevision, setMarkerViewportRevision] = useState(0);
  const updateVisibilityRef = useRef<() => void>(() => {});
  const markerMotion = useRef<MarkerMotion | null>(null);
  if (!markerMotion.current) markerMotion.current = new MarkerMotion(() => updateVisibilityRef.current());
  const reducedMotion = useRef(false);
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => {
      reducedMotion.current = preference.matches;
      if (preference.matches || document.hidden) markerMotion.current?.finish();
    };
    update();
    preference.addEventListener('change', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      preference.removeEventListener('change', update);
      document.removeEventListener('visibilitychange', update);
      markerMotion.current?.dispose();
    };
  }, []);
  const regionsById = useMemo(() => new Map(regions.map(region => [region.id, region])), [regions]);

  // MAP P2 — read model derivato dello stato militare persistente. La mappa
  // resta un read model: nessuno stato militare parallelo vive qui.
  const militaryModel = useMemo(() => buildMilitaryMapModel({
    regions, units: militaryUnits.filter(deployedOnMap), fronts: militaryFronts,
  }), [regions, militaryUnits, militaryFronts]);
  // MAP P3 — read model tematico puro: economia, diplomazia, infrastrutture,
  // risorse. Costruito solo da stato canonico, mai persistito.
  const thematic = useMemo<ThematicMapModel>(() => buildThematicMapModel({
    regions, relationships, playerPolityId: playerCountryCode, resourceCandidates, worldFacilities,
    ...(resourcesUnavailableReason ? { resourcesUnavailableReason } : {}),
  }), [regions, relationships, playerCountryCode, resourceCandidates, worldFacilities, resourcesUnavailableReason]);
  /**
   * MAP P6.1 — i marker degli asset canonici derivano dal **modello tematico**
   * (stessa fonte di tooltip e dossier) e solo dal layer attivo: su ogni altro
   * layer la lista è vuota. La geografia è `regionId`; la coordinata è solo
   * l'anchor di rendering della regione (mai un'affermazione puntuale).
   */
  const assetMarkerModel = useMemo(() => buildThematicAssetMarkers({
    activeLayer,
    resourceSites: thematic.resources.sites,
    infrastructureByRegion: thematic.infrastructure.byRegion,
    regionIds: new Set(regions.map(region => region.id)),
  }), [activeLayer, thematic, regions]);

  const layerPresentation = mapLayerPresentation(activeLayer);
  const thematicMessage = thematicUnavailableMessage(activeLayer, thematic);
  const infrastructureLayerTypes = useMemo(
    () => new Set<string>([...INFRASTRUCTURE_OBJECT_TYPES, ...STRATEGIC_OBJECT_TYPES]),
    [],
  );
  // Un reparto persistente sostituisce il vecchio marker aggregato con lo
  // stesso id; se non esiste un equivalente, il marker legacy resta visibile.
  const persistentMilitaryIds = useMemo(
    () => new Set(militaryUnits.flatMap(unit => [unit.id, unit.armyId])),
    [militaryUnits],
  );

  useEffect(() => {
    if (!changedRegionIds.length) return;
    const scope = playerCountryCode || 'local';
    setRecentRegionIds(previous => {
      const next = [...new Set([...changedRegionIds, ...previous])].slice(0, 20);
      writeRecentChangedRegions(scope, next);
      return next;
    });
  }, [changedRegionIds, playerCountryCode]);
  const [mapLoaded, setMapLoaded] = useState(false);
  const [hoveredRegionId, setHoveredRegionId] = useState<string | null>(null);
  const [hoverPoint, setHoverPoint] = useState<{ x: number; y: number } | null>(null);
  const hoveredRegion = hoveredRegionId ? regionsById.get(hoveredRegionId) : undefined;
  const tooltipInfo = hoveredRegion && hoverPoint ? {
    ...hoverPoint, regionId: hoveredRegion.id,
    name: displayPlaceName(hoveredRegion.name, hoveredRegion.flag || hoveredRegion.owner),
    owner: hoveredRegion.owner === 'neutral'
      ? null
      : displayPolityName(hoveredRegion.polityName || hoveredRegion.owner, hoveredRegion.owner),
    population: hoveredRegion.population, gdp: hoveredRegion.gdp, militaryPower: hoveredRegion.militaryPower,
  } : null;
  // Contenuto del tooltip per layer: solo valori già derivati dai read model.
  const tooltipThematic = tooltipInfo ? {
    economy: thematic.economy.byRegion[tooltipInfo.regionId],
    diplomacy: thematic.diplomacy.byRegion[tooltipInfo.regionId] ?? 'unknown' as const,
    infrastructure: thematic.infrastructure.byRegion[tooltipInfo.regionId] ?? [],
    resources: thematic.resources.byRegion[tooltipInfo.regionId] ?? [],
    military: {
      units: militaryModel.unitsByRegion[tooltipInfo.regionId]?.length ?? 0,
      moving: militaryModel.unitsByRegion[tooltipInfo.regionId]?.filter(unit => unit.movement).length ?? 0,
      front: militaryModel.fronts.find(front => front.regionIds.includes(tooltipInfo.regionId))?.name ?? null,
    },
  } : null;

  // Valori aggiornati per i gestori della mappa (registrati una volta sola)
  const onRegionClickRef = useRef(onRegionClick);
  onRegionClickRef.current = onRegionClick;
  const onRegionHoverRef = useRef(onRegionHover);
  onRegionHoverRef.current = onRegionHover;

  // Limiti della mappa dalle regioni (attraversamento di tutte le coordinate, incluso MultiPolygon)
  const getBounds = useCallback((): [[number, number], [number, number]] => {
    let minLng = Infinity, maxLng = -Infinity;
    let minLat = Infinity, maxLat = -Infinity;

    featuresRef.current.forEach(feature => {
      eachPosition(feature.geometry, (pos) => {
        minLng = Math.min(minLng, pos[0]);
        maxLng = Math.max(maxLng, pos[0]);
        minLat = Math.min(minLat, pos[1]);
        maxLat = Math.max(maxLat, pos[1]);
      });
    });

    if (!isFinite(minLng)) {
      return [[-180, -85], [180, 85]];
    }

    // Margine dai bordi
    const padding = 0.1;
    const lngPad = (maxLng - minLng) * padding;
    const latPad = (maxLat - minLat) * padding;

    // Clamp: il padding non deve portare i limiti oltre la proiezione (Antartide −90°)
    return [
      clampLngLat([minLng - lngPad, minLat - latPad]),
      clampLngLat([maxLng + lngPad, maxLat + latPad])
    ];
  }, []);

  // Funzioni di zoom per tastiera e pulsanti
  const zoomIn = useCallback(() => {
    map.current?.zoomIn({ duration: 300 });
  }, []);

  const zoomOut = useCallback(() => {
    map.current?.zoomOut({ duration: 300 });
  }, []);

  const resetView = useCallback(() => {
    map.current?.fitBounds(getBounds(), { padding: 50, duration: 500 });
  }, [getBounds]);

  const focusRegions = useCallback((ids: string[], duration = 500, request?: MapRegionFocusRequest) => {
    const bounds = new maplibregl.LngLatBounds();
    if (request?.center) bounds.extend(clampLngLat(request.center));
    else ids.forEach(id => {
      const feature = featuresRef.current.get(id);
      if (feature) eachPosition(feature.geometry, position => bounds.extend(clampLngLat([position[0], position[1]])));
    });
    const height = map.current?.getContainer().clientHeight ?? 600;
    const eventReading = request?.presentation === 'event';
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!bounds.isEmpty()) map.current?.fitBounds(bounds, {
      padding: eventReading ? { top: Math.min(110, height * .15), bottom: height * .54, left: 35, right: 35 }
        : { top: 110, bottom: 70, left: 50, right: 50 },
      maxZoom: 6, duration: reducedMotion ? 0 : duration,
    });
  }, []);

  const locate = useCallback((entry: MapSearchEntry) => {
    onRegionClickRef.current?.(entry.regionId);
    if (entry.point) map.current?.flyTo({ center: entry.point, zoom: 5, duration: 500 });
    else focusRegions([entry.regionId]);
  }, [focusRegions]);

  // Navigazione da tastiera: + / - / 0 / frecce
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!map.current || document.activeElement !== mapContainer.current) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      switch (e.key) {
        case '+':
        case '=':
          e.preventDefault();
          zoomIn();
          break;
        case '-':
          e.preventDefault();
          zoomOut();
          break;
        case '0':
          e.preventDefault();
          resetView();
          break;
        case 'ArrowUp':
          e.preventDefault();
          map.current.panBy([0, -100], { duration: 200 });
          break;
        case 'ArrowDown':
          e.preventDefault();
          map.current.panBy([0, 100], { duration: 200 });
          break;
        case 'ArrowLeft':
          e.preventDefault();
          map.current.panBy([-100, 0], { duration: 200 });
          break;
        case 'ArrowRight':
          e.preventDefault();
          map.current.panBy([100, 0], { duration: 200 });
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [zoomIn, zoomOut, resetView]);

  // Inizializzazione della mappa (una volta sola)
  useEffect(() => {
    if (!mapContainer.current || map.current) return;

    map.current = new maplibregl.Map({
      container: mapContainer.current,
      style: OFFLINE_STYLE,
      center: [0, 20],
      zoom: 1,
      attributionControl: false,
      keyboard: false, // One keyboard handler, scoped to the focused surface.
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      // Il mondo si scorre in ogni direzione, anche oltre l'antimeridiano: la
      // mappa non è mai chiusa a est/ovest e il pan non si blocca sul bordo.
      renderWorldCopies: true,
      locale: { 'NavigationControl.ZoomIn': 'Ingrandisci', 'NavigationControl.ZoomOut': 'Riduci', 'Map.Title': 'Mappa del mondo' },
    });
    map.current.getCanvas().tabIndex = -1;
    map.current.touchZoomRotate.disableRotation();
    const resizeObserver = new ResizeObserver(() => map.current?.resize());
    resizeObserver.observe(mapContainer.current);

    // Pulsanti zoom/bussola di MapLibre
    map.current.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.current.addControl(new maplibregl.ScaleControl({ unit: 'metric', maxWidth: 100 }), 'bottom-right');

    // Game layers do not wait for external satellite tiles (slow/offline networks).
    map.current.on('style.load', () => {
      if (!map.current) return;
      const m = map.current;

      // Griglia di coordinate sotto le regioni
      m.addSource(GRATICULE_SOURCE_ID, { type: 'geojson', data: buildGraticule() });
      m.addLayer({
        id: GRATICULE_LAYER_ID,
        type: 'line',
        source: GRATICULE_SOURCE_ID,
        paint: {
          'line-color': '#1c2333',
          'line-width': 1,
        },
      });

      // Sorgente e layer delle regioni (i dati arriveranno dopo via setData)
      m.addSource(REGIONS_SOURCE_ID, { type: 'geojson', data: EMPTY_FC });

      // Riempimento delle regioni
      m.addLayer({
        id: FILL_LAYER_ID,
        type: 'fill',
        source: REGIONS_SOURCE_ID,
        paint: {
          // Selection changes the outline, never the political identity.
          'fill-color': ['get', 'color'],
          'fill-opacity': [
            'case',
            ['boolean', ['feature-state', 'selected'], false], 0.7,
            ['boolean', ['feature-state', 'focused'], false], 0.7,
            ['boolean', ['feature-state', 'hovered'], false], 0.65,
            // Riempimento semitrasparente: il terreno satellitare resta visibile
            // sotto il colore politico (look realistico del riferimento).
            0.52
          ],
        },
      });

      m.addLayer({
        id: OCCUPATION_LAYER_ID, type: 'fill', source: REGIONS_SOURCE_ID,
        filter: ['==', ['get', 'occupied'], true],
        paint: { 'fill-pattern': ['get', 'occupationPattern'] },
      });

      // Confini delle regioni
      m.addLayer({
        id: LINE_LAYER_ID,
        type: 'line',
        source: REGIONS_SOURCE_ID,
        paint: {
          'line-color': [
            'case',
            ['boolean', ['feature-state', 'selected'], false], '#ffffff',
            ['boolean', ['feature-state', 'focused'], false], '#ffffff',
            // Evidenziazione delle regioni modificate nel turno
            ['boolean', ['feature-state', 'changed'], false], '#edc36c',
            ['boolean', ['feature-state', 'hovered'], false], '#d3e4ee',
            // Confine scuro sottile — su un fondale satellitare si legge meglio
            // un tratto nero semi-scuro che il vecchio grigio piatto
            '#141414'
          ],
          'line-width': [
            'case',
            ['boolean', ['feature-state', 'selected'], false], 3,
            ['boolean', ['feature-state', 'focused'], false], 3,
            ['boolean', ['feature-state', 'changed'], false], 3,
            1.6
          ],
          'line-opacity': 0.85,
        },
      });

      // Clic sulla regione. Solo un tocco su un'**opera** appartiene all'opera:
      // il popup nativo di MapLibre continua ad aprirsi (l'evento arriva alla
      // mappa), ma la provincia sottostante non apre la scrivania che a
      // 390 px coprirebbe mappa e popup. Città, reparti e capitali conservano
      // l'interazione precedente (popup + selezione del territorio).
      m.on('click', FILL_LAYER_ID, (e) => {
        const target = e.originalEvent?.target;
        if (target instanceof Element && target.closest('[data-object-work="true"]')) return;
        const id = e.features?.[0]?.properties?.id;
        if (id && onRegionClickRef.current) {
          onRegionClickRef.current(id);
        }
      });

      // Hover: cursore + stato locale + tooltip
      m.on('mouseenter', FILL_LAYER_ID, () => {
        if (map.current) {
          map.current.getCanvas().style.cursor = 'pointer';
        }
      });

      m.on('mouseleave', FILL_LAYER_ID, () => {
        if (map.current) {
          map.current.getCanvas().style.cursor = '';
        }
        setHoveredRegionId(null);
        setHoverPoint(null);
        onRegionHoverRef.current?.(null);
      });

      m.on('mousemove', FILL_LAYER_ID, (e) => {
        const props = e.features?.[0]?.properties;
        const id = props?.id || null;
        setHoveredRegionId(prev => (prev === id ? prev : id));
        if (onRegionHoverRef.current) {
          onRegionHoverRef.current(id);
        }
        // Content is derived from live props, including while the pointer is still.
        setHoverPoint(id ? { x: e.point.x, y: e.point.y } : null);
      });

      setMapLoaded(true);
    });

    return () => {
      if (map.current) {
        resizeObserver.disconnect();
        markerMotion.current?.dispose();
        objectEntries.current.forEach(entry => entry.marker.remove());
        labelEntries.current.forEach(entry => entry.marker.remove());
        objectEntries.current.clear();
        labelEntries.current.clear();
        map.current.remove();
        map.current = null;
        fittedInitialView.current = false;
        appliedFocusRequest.current = null;
        sentFeatures.current = new Map();
        previousHighlights.current.clear();
        setMapLoaded(false);
      }
    };
  }, []);

  // Only committed data changes reach the GeoJSON worker. Interaction uses
  // feature-state, so hovering never reparses/reuploads thousands of borders.
  useEffect(() => {
    if (!map.current || !mapLoaded) return;
    const m = map.current;
    const source = m.getSource(REGIONS_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    const diff = diffRegionFeatures(sentFeatures.current, features);
    if (diff) {
      for (const region of regions) if (region.occupation) ensureOccupationPattern(m, region.color);
      for (const id of diff.remove || []) m.removeFeatureState({ source: REGIONS_SOURCE_ID, id });
      source.updateData(diff);
      sentFeatures.current = features;
      setSourceRevision(revision => revision + 1);
    }
    // Fit once per mounted world, never after an in-game addition/deletion.
    if (features.size && !fittedInitialView.current) {
      fittedInitialView.current = true;
      const playerIds = regions.filter(region => region.owner === (playerCountryCode || 'player')).map(region => region.id);
      if (playerIds.length) focusRegions(playerIds, 0);
      else m.fitBounds(getBounds(), { padding: 50, duration: 0 });
    }
  }, [features, mapLoaded, getBounds, focusRegions, playerCountryCode]);

  // Run AFTER initial-world fitting, including when the main map remounts on
  // mobile. Selection remains independent; focus never writes political color.
  useEffect(() => {
    if (!mapLoaded || !focusRegionRequest || appliedFocusRequest.current === focusRegionRequest) return;
    const ids = regionIdsForFocus(focusRegionRequest, featuresRef.current);
    if (!ids.length) return; // Retry once canonical geometries reach the source.
    focusRegions(ids, focusRegionRequest.presentation === 'event' ? 700 : 500, focusRegionRequest);
    appliedFocusRequest.current = focusRegionRequest;
  }, [focusRegionRequest, mapLoaded, focusRegions, sourceRevision]);

  useEffect(() => {
    if (!map.current || !mapLoaded) return;
    const m = map.current;
    // Una pagina senza luogo conserva la camera ma spegne l'evidenziazione del
    // passo precedente (il cleanup dell'effetto precedente la rimuove).
    const ids = focusHighlight ? regionIdsForFocus(focusRegionRequest, featuresRef.current) : [];
    ids.forEach(id => m.setFeatureState({ source: REGIONS_SOURCE_ID, id }, { focused: true }));
    return () => {
      if (map.current !== m) return;
      ids.filter(id => featuresRef.current.has(id)).forEach(id => m.setFeatureState({ source: REGIONS_SOURCE_ID, id }, { focused: false }));
    };
  }, [focusRegionRequest, focusHighlight, mapLoaded, sourceRevision]);

  useEffect(() => {
    if (!map.current || !mapLoaded) return;
    const m = map.current;
    const refreshCityViewport = () => setMarkerViewportRevision(revision => revision + 1);
    m.on('moveend', refreshCityViewport);
    m.on('resize', refreshCityViewport);
    return () => { m.off('moveend', refreshCityViewport); m.off('resize', refreshCityViewport); };
  }, [mapLoaded]);

  useEffect(() => {
    if (!map.current || !mapLoaded || !selectedRegionId || !features.has(selectedRegionId)) return;
    const m = map.current;
    const target = { source: REGIONS_SOURCE_ID, id: selectedRegionId };
    m.setFeatureState(target, { selected: true });
    return () => { if (map.current === m && featuresRef.current.has(selectedRegionId)) m.setFeatureState(target, { selected: false }); };
  }, [selectedRegionId, mapLoaded, sourceRevision]);

  useEffect(() => {
    if (!map.current || !mapLoaded || !hoveredRegionId || !features.has(hoveredRegionId)) return;
    const m = map.current;
    const target = { source: REGIONS_SOURCE_ID, id: hoveredRegionId };
    m.setFeatureState(target, { hovered: true });
    return () => { if (map.current === m && featuresRef.current.has(hoveredRegionId)) m.setFeatureState(target, { hovered: false }); };
  }, [hoveredRegionId, mapLoaded, sourceRevision]);

  useEffect(() => {
    if (!map.current || !mapLoaded) return;
    const next = new Set(highlightedIds.filter(id => features.has(id)));
    for (const id of previousHighlights.current) {
      if (!next.has(id) && features.has(id)) map.current.setFeatureState({ source: REGIONS_SOURCE_ID, id }, { changed: false });
    }
    for (const id of next) map.current.setFeatureState({ source: REGIONS_SOURCE_ID, id }, { changed: true });
    previousHighlights.current = next;
  }, [highlightedIds, mapLoaded, sourceRevision]);

  useEffect(() => {
    if (!map.current || !mapLoaded) return;
    map.current.setPaintProperty(FILL_LAYER_ID, 'fill-opacity', [
      'case',
      ['boolean', ['feature-state', 'selected'], false], 0.7,
      ['boolean', ['feature-state', 'focused'], false], 0.7,
      ['boolean', ['feature-state', 'hovered'], false], 0.6,
      ...(activeLayer === 'changes' ? [['boolean', ['feature-state', 'changed'], false], 0.72] : []),
      mapLayerPresentation(activeLayer).politicalFillOpacity,
    ]);
  }, [activeLayer, mapLoaded]);

  // MAP P3 — riempimento coropletico tematico. Riusa la source `regions`:
  // nessuna geometria duplicata, nessun remount, nessun fitBounds. Il colore
  // tematico arriva dal feature-state, calcolato dal read model puro.
  useEffect(() => {
    if (!map.current || !mapLoaded) return;
    const presentation = mapLayerPresentation(activeLayer);
    const fillColor = presentation.thematic === 'none'
      ? ['get', 'color']
      // La selezione NON cambia il significato del layer: il riempimento resta
      // tematico anche quando la feature è selezionata (l'outline di
      // `regions-line` comunica la selezione).
      : thematicFillExpression();
    map.current.setPaintProperty(FILL_LAYER_ID, 'fill-color', fillColor as never);
    map.current.setLayoutProperty(OCCUPATION_LAYER_ID, 'visibility', presentation.thematic === 'none' ? 'visible' : 'none');
  }, [activeLayer, mapLoaded, sourceRevision]);

  // I valori tematici vivono in feature-state: uno switch di layer aggiorna
  // solo paint e stato, mai la geometria delle regioni.
  useEffect(() => {
    if (!map.current || !mapLoaded) return;
    const m = map.current;
    const presentation = mapLayerPresentation(activeLayer);
    if (presentation.thematic === 'none') return;
    for (const region of regions) {
      if (!features.has(region.id)) continue;
      const target = { source: REGIONS_SOURCE_ID, id: region.id };
      if (presentation.thematic === 'economy') {
        const value = thematic.economy.byRegion[region.id];
        m.setFeatureState(target, {
          hasThematic: Boolean(value),
          thematicColor: value ? economyColorForBucket(value.bucket) : null,
        });
      } else {
        const status = thematic.diplomacy.byRegion[region.id] ?? 'unknown';
        m.setFeatureState(target, { hasThematic: true, thematicColor: DIPLOMACY_COLORS[status] });
      }
    }
  }, [activeLayer, mapLoaded, sourceRevision, thematic, regions, features]);

  // G4-C — cicatrici temporali: tratteggio e riempimento del vecchio padrone
  // sulle regioni appena cambiate. Layer non interattivi, sotto i controlli.
  useEffect(() => {
    if (!map.current || !mapLoaded) return;
    syncScarLayers(map.current as any, temporalScars, regions);
  }, [temporalScars, regions, mapLoaded]);

  // Etichette delle regioni — marker HTML: lo stile offline senza glifi non supporta
  // layer symbol con text-field, quindi le etichette le disegniamo con elementi DOM
  // (pointer-events: none — non interferiscono con clic e hover sulle regioni).
  // Nei mondi provinciali (centinaia di regioni) il nome della provincia appare
  // SOLO quando la provincia è selezionata con un clic: la mappa resta leggibile
  // a ogni zoom e l'identità visiva la tengono le etichette delle nazioni.
  useEffect(() => {
    if (!map.current || !mapLoaded) return;
    const m = map.current;

    // Reuse unchanged labels: statistic/asset updates do not rebuild the DOM.
    labelMarkers.current = [];
    regionAreas.current = {};
    const liveLabels = new Set<string>();

    regions.forEach(region => {
      if (!region.geojson) return;
      try {
        const geometry = features.get(region.id)?.geometry;
        if (!geometry) return;
        regionAreas.current[region.id] = geometryAreaDeg2Client(geometry);
        // Thousands of provincial labels were created only to be hidden.
        // A province speaks only when selected; country labels cover the rest.
        const isProvince = regions.length > 350 || Boolean(region.metadata?.pax_region_id);
        if (isProvince && region.id !== selectedRegionId) return;
        liveLabels.add(region.id);
        const signature = JSON.stringify([region.name, region.flag, showFlags, region.metadata?.pax_region_id]);
        const previous = labelEntries.current.get(region.id);
        if (previous?.signature === signature && previous.geometry === geometry) {
          labelMarkers.current.push(previous.marker);
          regionAreas.current[region.id] = previous.area;
          return;
        }
        const point = getLabelPoint(geometry);
        if (!point) return;
        regionAreas.current[region.id] = geometryAreaDeg2Client(geometry);
        previous?.marker.remove();
        const flagEmoji = region.flag ? codeToEmoji(region.flag) : '';
        const el = document.createElement('div');
        el.className = 'openpax-map-label';
        el.dataset.regionId = region.id;
        el.dataset.province = isProvince ? '1' : '0';
        el.style.cssText = `
          pointer-events: none;
          color: #ffffff;
          font-size: 13px;
          font-weight: 700;
          font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
          text-transform: uppercase;
          letter-spacing: 1.6px;
          text-shadow: -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000, 0 2px 6px rgba(0,0,0,0.8);
          white-space: nowrap;
          user-select: none;
        `;
        const regionLabel = displayPlaceName(region.name, region.flag || region.owner);
        el.textContent = showFlags && flagEmoji ? `${flagEmoji} ${regionLabel}` : regionLabel;

        const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat(clampLngLat(point))
          .addTo(m);
        el.setAttribute('aria-hidden', 'true');
        el.removeAttribute('tabindex');
        labelMarkers.current.push(marker);
        labelEntries.current.set(region.id, { signature, geometry, area: regionAreas.current[region.id], marker });
      } catch (e) { /* ignoriamo il geojson corrotto */ }
    });
    for (const [id, entry] of labelEntries.current) {
      if (!liveLabels.has(id)) { entry.marker.remove(); labelEntries.current.delete(id); }
    }
    updateVisibilityRef.current();
  }, [regions, mapLoaded, showFlags, selectedRegionId]);

  // Una sola etichetta per politia, sempre visibile a ogni zoom: le province
  // parlano solo quando sono selezionate, ma la lettura politica della mappa
  // è sempre immediata.
  useEffect(() => {
    if (!map.current || !mapLoaded) return;
    const m = map.current;
    countryLabelMarkers.current.forEach(marker => marker.remove());
    countryLabelMarkers.current = [];

    const byOwner = new Map<string, Region[]>();
    regions.forEach(region => {
      const sovereign = region.occupation?.sovereignId ?? region.owner;
      if (!sovereign || sovereign === 'neutral' || !features.has(region.id)) return;
      const list = byOwner.get(sovereign) || [];
      list.push(region);
      byOwner.set(sovereign, list);
    });
    byOwner.forEach((countryRegions, owner) => {
      const capitalRegion = countryRegions.find(region => region.objects?.some(object => object.type === 'capital'));
      const representative = capitalRegion || countryRegions.reduce((largest, region) => {
        const area = regionAreas.current[region.id] || 0;
        const largestArea = regionAreas.current[largest.id] || 0;
        return area > largestArea ? region : largest;
      }, countryRegions[0]);
      if (!representative) return;
      const capital = representative.objects?.find(object => object.type === 'capital');
      let point: [number, number] | null = capital && typeof capital.lng === 'number' && typeof capital.lat === 'number'
        ? [capital.lng, capital.lat]
        : null;
      if (!point) point = getLabelPoint(features.get(representative.id)!.geometry);
      if (!point) return;
      const label = document.createElement('div');
      label.className = 'openpax-country-label';
      label.dataset.owner = owner;
      // Regione-sede dell'etichetta: se l'utente la seleziona, il label della
      // politia lascia il posto al label della regione (stesso punto, stesso nome).
      label.dataset.repRegionId = representative.id;
      // Priorità cartografica per il decluttering a vista mondo.
      label.dataset.area = String(regionAreas.current[representative.id] || 0);
      // Superficie dell'intera politia: decide se è un microstato (San Marino,
      // Città del Vaticano, Monaco…), non la sola provincia-sede.
      label.dataset.polityArea = String(countryRegions.reduce((sum, region) => sum + (regionAreas.current[region.id] || 0), 0));
      const sovereignName = representative.occupation
        ? representative.occupation.sovereignName || countryRegions.find(region => !region.occupation)?.polityName
        : representative.polityName;
      label.textContent = displayPolityName(sovereignName || owner, owner);
      label.style.cssText = `
        pointer-events:none;color:#fff;font:800 11px/1.1 system-ui,-apple-system,"Segoe UI",sans-serif;
        letter-spacing:1.1px;text-transform:uppercase;white-space:nowrap;
        text-shadow:-1px -1px 0 #000,1px -1px 0 #000,-1px 1px 0 #000,1px 1px 0 #000,0 2px 5px #000;
      `;
      // Audit 15/12 — il nome del paese ancorato sulla capitale finiva sotto il
      // marcatore della capitale («REPUBBLI◯CA ITALIANA»): con una capitale
      // l'etichetta sta subito sopra il simbolo, mai sopra di esso.
      const onCapital = Boolean(capital && typeof capital.lng === 'number' && typeof capital.lat === 'number');
      countryLabelMarkers.current.push(new maplibregl.Marker(onCapital
        ? { element: label, anchor: 'bottom', offset: [0, -16] }
        : { element: label, anchor: 'center' })
        .setLngLat(clampLngLat(point)).addTo(m));
      label.setAttribute('aria-hidden', 'true');
      label.removeAttribute('tabindex');
    });
    return () => {
      countryLabelMarkers.current.forEach(marker => marker.remove());
      countryLabelMarkers.current = [];
    };
  }, [regions, mapLoaded]);

  /**
   * MAP P6.1 — overlay cartografico degli asset economici canonici.
   *
   * I marker nascono dal **modello tematico** (non dalla risposta API) e solo
   * per il layer attivo: `resources` → giacimenti, `infrastructure` → impianti
   * canonici, ogni altro layer → nessun marker.
   *
   * Anchor: il representative point della regione già usato dalle etichette
   * (`getLabelPoint`). È **solo un ancoraggio visivo**: la source of truth della
   * geografia resta `regionId`, e il marker dichiara «asset localizzato nella
   * regione X», non «asset in questo punto esatto». Gli asset della stessa
   * regione ricevono un offset in **pixel** deterministico (mai in gradi).
   *
   * Interazione: `<button>` reale (Enter/Space, focus visibile, `aria-label`)
   * che apre il **region context** esistente — nessuna nuova variante di
   * `MapContextSelection`.
   */
  useEffect(() => {
    if (!map.current || !mapLoaded) return;
    const m = map.current;
    assetMarkers.current.forEach(marker => marker.remove());
    assetMarkers.current = [];
    if (assetMarkerModel.length === 0) return;

    for (const asset of assetMarkerModel) {
      const feature = features.get(asset.regionId);
      if (!feature?.geometry) continue;
      const anchorPoint = getLabelPoint(feature.geometry);
      if (!anchorPoint) continue;
      const region = regionsById.get(asset.regionId);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `openpax-map-asset openpax-map-asset-${asset.kind}`;
      button.dataset.mapAssetMarker = asset.id;
      button.dataset.mapAssetKind = asset.kind;
      button.dataset.regionId = asset.regionId;
      button.dataset.assetSlot = String(asset.slot);
      if (asset.kind === 'resource') button.dataset.mapResourceMarker = asset.id;
      else button.dataset.mapFacilityMarker = asset.id;
      button.setAttribute('aria-label', markerAriaLabel(asset, region
        ? displayPlaceName(region.name, region.flag || region.owner)
        : asset.regionId));
      // Il glifo dipinto vive in uno <span>: a vista mondo si riduce, mentre il
      // <button> conserva l'area di tocco e l'ancora esistenti.
      const glyph = document.createElement('span');
      glyph.className = 'openpax-map-asset-glyph';
      glyph.setAttribute('aria-hidden', 'true');
      glyph.textContent = asset.glyph;
      button.appendChild(glyph);
      button.addEventListener('click', event => {
        event.stopPropagation();
        onRegionClickRef.current?.(asset.regionId);
      });
      const [dx, dy] = markerSlotOffset(asset.slot);
      assetMarkers.current.push(new maplibregl.Marker({ element: button, anchor: 'center', offset: [dx, dy] })
        .setLngLat(clampLngLat(anchorPoint)).addTo(m));
    }

    // Il refresh tematico ricrea i marker con la fotografia nuova mentre camera
    // e layer restano fermi: applichiamo subito il profilo corrente con lo
    // stesso ciclo di `updateVisibility` (nessun osservatore aggiuntivo,
    // nessuna mossa di camera). Al primo mount il ref è ancora il noop e ci
    // pensa lo `schedule()` dell'effetto di visibilità, eseguito subito dopo.
    updateVisibilityRef.current();

    return () => {
      assetMarkers.current.forEach(marker => marker.remove());
      assetMarkers.current = [];
    };
  }, [assetMarkerModel, features, regionsById, mapLoaded]);

  // Visibilità in base allo zoom: le province parlano solo da selezionate,
  // le regioni nazionali seguono la gerarchia per zoom, gli oggetti
  // (città grandi/costruzioni) da zoom 3.5
  useEffect(() => {
    if (!map.current || !mapLoaded) return;
    const m = map.current;

    const updateVisibility = () => {
      const zoom = m.getZoom();
      const canvas = m.getCanvas();
      const mapRect = mapContainer.current?.getBoundingClientRect();
      const mapBounds = mapRect
        ? { left: mapRect.left, top: mapRect.top, right: mapRect.right, bottom: mapRect.bottom }
        : null;
      // Viewport stretto (mobile): lo stesso teatro ha meno pixel, quindi lo
      // zoom numerico resta più basso e unità/opere sparirebbero. Il bias alza
      // virtualmente la soglia; i cambiamenti recenti sono forzati in vista.
      const compact = canvas.clientWidth < 640;
      const zoomBias = compact ? 0.9 : 0;
      const changedRegionsOnLayer = activeLayer === 'changes' ? new Set(recentRegionIds) : null;
      // Elementi fuori camera non partecipano a layout/paint: essenziale nei
      // mondi provinciali su mobile, dove migliaia di marker saturano il DOM.
      const isInViewport = (point: maplibregl.LngLat) => {
        const projected = m.project(point);
        return projected.x >= -40 && projected.x <= canvas.clientWidth + 40
          && projected.y >= -40 && projected.y <= canvas.clientHeight + 40;
      };
      // Scaling dei marker oggetti con lo zoom: a vista mondo (zoom basso) i
      // marker restano minuscoli e crescono piano avvicinandosi, con un tetto
      // basso (1.4×) per non coprire il territorio. A vista panoramica la
      // policy compatta riduce ancora il glifo; da zoom 5 torna l'impronta
      // storica, mai superata.
      const profile = markerZoomProfile(zoom);
      const scale = markerObjectGlyphScale(zoom);
      const assetScale = profile.assetGlyphScale;
      objectBaseSizes.current.forEach(({ el, baseWidth, baseHeight, label, marker }) => {
        const width = Math.max(5, Math.round(baseWidth * scale));
        const height = Math.max(5, Math.round(baseHeight * scale));
        el.style.width = `${width}px`;
        el.style.height = `${height}px`;
        el.style.fontSize = `${Math.max(7, Math.round(8 * scale))}px`;
        el.dataset.markerProfile = profile.id;
        el.style.setProperty('--object-ornament-scale', String(profile.objectScaleFactor));
        // La bandierina dell'unità è un ornamento: si riduce col glifo, senza
        // aggiungere un secondo passaggio sul DOM.
        const type = el.dataset.objectType;
        const pop = Number(el.dataset.population || 0);
        // A vista mondo non mostriamo nemmeno i puntini: centinaia di città
        // trasformano il globo in rumore visivo. Capitali da 2.0, grandi città
        // da 2.6, tutte le altre da 3.2; unità, porti e opere seguono
        // objectMinZoom così entrano per gradi invece che tutti insieme.
        // Nel layer «Modifiche» gli oggetti dei territori appena aggiornati
        // (unità, cantieri, fortificazioni) restano visibili a ogni zoom: sono
        // il motivo per cui il giocatore apre quella vista.
        const changedHere = !!changedRegionsOnLayer && type !== 'city' && changedRegionsOnLayer.has(el.dataset.regionId || '');
        // MAP P3 — il layer Infrastrutture tiene le opere visibili anche a
        // vista mondo; un reparto puro non compare mai come infrastruttura.
        const infraHere = layerPresentation.emphasizeInfrastructure
          && infrastructureLayerTypes.has(type || '')
          && zoom + zoomBias >= layerPresentation.infrastructureMinZoom;
        const qualifies = changedHere || infraHere || objectQualifiesAtZoom(type || 'city', zoom, pop, zoomBias);
        const showMarker = objectIsVisibleForLayer(type || '', filters, activeLayer) && isInViewport(marker.getLngLat()) && qualifies;
        el.style.display = showMarker ? 'flex' : 'none';
        if (label) {
          label.style.top = `${height + 2}px`;
          label.style.fontSize = `${Math.max(8, Math.round(9 * scale))}px`;
        }
      });
      // ── Etichette: un'unica decisione su rettangoli proiettati ──────────
      // Paesi, regioni e città non vivono più in liste separate. Ogni etichetta
      // è una candidata con priorità; reparti e fronti sono ostacoli dipinti
      // (non il bottone da 44px). La politica vive in `mapLabelLayout`, così è
      // testabile senza WebGL e non tocca hitbox, ancore o dati.
      const toLabelRect = (rect: { left: number; top: number; width: number; height: number }): MapLabelRect => ({
        left: rect.left, top: rect.top, right: rect.left + rect.width, bottom: rect.top + rect.height,
      });
      const selectedOwner = regions.find(region => region.id === selectedRegionId)?.owner;
      const labelCandidates: MapLabelCandidate[] = [];
      const regionEls = new Map<string, HTMLElement>();
      let shownRegionLabels = 0;

      // Fase 1 — decisione e scrittura: un'etichetta nascosta non ha un box
      // misurabile, quindi va riportata a `display: ''` PRIMA di leggerne il
      // rettangolo. Altrimenti una provincia spenta a vista mondo non
      // riapparirebbe mai né con lo zoom né con la selezione.
      type RegionMeasurement = { id: string; el: HTMLElement; area: number; selected: boolean; hovered: boolean };
      const regionMeasurements: RegionMeasurement[] = [];
      labelMarkers.current.forEach((marker) => {
        const el = marker.getElement();
        if (!el) return;
        const regionId = el.dataset.regionId || '';
        const area = regionAreas.current[regionId] ?? 0;
        // Le province Pax mostrano il nome SOLO quando sono selezionate con un
        // clic: a ogni altro livello di zoom la mappa resta pulita, altrimenti
        // paesi con molte province diventano un muro di testo illeggibile.
        const isProvince = el.dataset.province === '1';
        const selected = regionId === selectedRegionId;
        const hovered = regionId === hoveredRegionId;
        const decision = regionLabelVisible({
          isProvince, selected, hovered, zoom, area, shown: shownRegionLabels,
        });
        const visible = decision.visible && isInViewport(marker.getLngLat());
        if (!visible) { el.style.display = 'none'; return; }
        if (decision.countsTowardBudget) shownRegionLabels += 1;
        el.style.display = '';
        regionMeasurements.push({ id: `region:${regionId}`, el, area, selected, hovered });
      });

      // Fase 2 — lettura: tutti i display sono già stati scritti, quindi il
      // browser non alterna read/write per ogni etichetta.
      for (const { id, el, area, selected, hovered } of regionMeasurements) {
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height || !mapBounds || !isLabelFullyInsideMap(toLabelRect(rect), mapBounds)) {
          el.style.display = 'none';
          continue;
        }
        regionEls.set(id, el);
        labelCandidates.push({
          id,
          priority: selected ? 9000 : hovered ? 8500 : 300 + Math.min(999, Math.round(area)),
          rect: toLabelRect(rect),
          countsTowardBudget: false,
        });
      }

      // Una sola etichetta politica per area non sovrapposta. Le macroaree
      // vincono a zoom basso; selezione e hover hanno sempre priorità.
      type CountryMeasurement = { id: string; el: HTMLElement; area: number; selected: boolean };
      const countryEls = new Map<string, HTMLElement>();
      const countryMeasurements: CountryMeasurement[] = [];
      countryLabelMarkers.current.forEach((marker, index) => {
        const el = marker.getElement();
        if (!el) return;
        const area = Number(el.dataset.area || 0);
        const selected = el.dataset.owner === selectedOwner;
        // Il nome della NAZIONE deve restare leggibile a ogni zoom: lo
        // nascondiamo solo se fuori camera o se la regione selezionata è
        // proprio la sede dell'etichetta (per non scrivere due volte lo
        // stesso nome nello stesso punto). `regionEls` è già la decisione
        // misurata, non uno stile lasciato dal frame precedente.
        const representativeVisible = regionEls.has(`region:${el.dataset.repRegionId || ''}`);
        // Prova del 13/12 — un microstato non scrive il proprio nome sopra il
        // paese che lo circonda finché non ci si avvicina (o lo si seleziona).
        const microstateHidden = !selected && isMicrostateLabelHidden(Number(el.dataset.polityArea || area), zoom);
        const visible = isInViewport(marker.getLngLat()) && !representativeVisible && !microstateHidden;
        if (!visible) { el.style.display = 'none'; return; }
        el.style.display = '';
        countryMeasurements.push({ id: `country:${el.dataset.owner || index}`, el, area, selected });
      });
      for (const { id, el, area, selected } of countryMeasurements) {
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height || !mapBounds || !isLabelFullyInsideMap(toLabelRect(rect), mapBounds)) {
          el.style.display = 'none';
          continue;
        }
        countryEls.set(id, el);
        labelCandidates.push({
          id,
          // Le nazioni restano sopra le regioni generiche; la selezione vince.
          priority: (selected ? 10_000 : 0) + 4500 + Math.min(500, Math.round(area)),
          rect: toLabelRect(rect),
          countsTowardBudget: false,
        });
      }

      // Città e capitali: stessa lista, priorità esplicita. Il budget vale solo
      // per loro, così i nomi nazionali/regionali non vengono sfrattati.
      type CityLabel = { el: HTMLDivElement; defaultTopPx: number; alternateTopPx: number };
      const cityEls = new Map<string, CityLabel>();
      objectLabelEls.current.forEach((el, index) => {
        const type = el.dataset.objectType;
        const pop = Number(el.dataset.population || 0);
        const primary = el.dataset.primary === 'true';
        const selected = !!el.dataset.labelRegionId && el.dataset.labelRegionId === selectedRegionId;
        const visible = (type === 'capital' && zoom >= 2.8
          || (pop >= 3 && zoom >= 3.0)
          || zoom >= 3.4) && el.parentElement?.style.display !== 'none';
        if (!visible) { el.style.opacity = '0'; return; }
        const host = el.parentElement as HTMLElement | null;
        if (!host || host.style.display === 'none') { el.style.opacity = '0'; return; }
        const r = el.getBoundingClientRect();
        const hr = host.getBoundingClientRect();
        if (r.width === 0 || !mapBounds || !isLabelFullyInsideMap(toLabelRect(r), mapBounds)) {
          el.style.opacity = '0';
          return;
        }
        const defaultTopPx = r.top - hr.top;
        const alternateTopPx = -r.height - 2;
        const id = `object:${index}`;
        cityEls.set(id, { el, defaultTopPx, alternateTopPx });
        labelCandidates.push({
          id,
          priority: selected ? 9200 : type === 'capital' ? 5000 : primary ? 4600 : pop >= 3 ? 3400 + Math.min(99, pop) : 1600 + Math.min(99, pop),
          rect: toLabelRect(r),
          alternates: (selected || type === 'capital' || primary) ? [{
            left: r.left, top: hr.top + alternateTopPx, right: r.right, bottom: hr.top + alternateTopPx + r.height,
          }] : undefined,
          countsTowardBudget: !selected,
        });
      });

      // Solo il pittogramma dipinto ostacola il testo: l'area di tocco da 44px
      // resta intatta e non viene né spostata né rimpicciolita. L'overlay
      // militare è un fratello del container MapLibre, quindi la ricerca parte
      // dalla radice della mappa: altrimenti i suoi glifi non sarebbero mai
      // ostacoli. Il nome esteso del fronte conta solo quando esce davvero
      // dalla faccia dipinta (in `compact` è nascosto e non ha box).
      const obstacles: MapLabelRect[] = [];
      // Prova del 13/12 — i controlli sopra la mappa (ricerca, scorciatoie,
      // zoom, legenda, scala, crediti) sono ostacoli: nessuna etichetta finisce
      // sotto «Modifiche» o «Livelli e legenda». Solo le aree dipinte contano.
      document.querySelectorAll<HTMLElement>(MAP_CONTROL_OBSTACLES).forEach(el => {
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height || !mapRect) return;
        if (rect.right < mapRect.left || rect.left > mapRect.right || rect.bottom < mapRect.top || rect.top > mapRect.bottom) return;
        obstacles.push(toLabelRect(rect));
      });
      const obstacleRoot = mapContainer.current?.parentElement ?? mapContainer.current;
      obstacleRoot?.querySelectorAll<HTMLElement>(
        '.openpax-map-object, .military-counter-visual, .military-overflow-visual, .military-front-visual, .military-front-name, .openpax-map-asset-glyph',
      ).forEach(el => {
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        if (el.classList.contains('military-front-name')) {
          const face = el.parentElement?.getBoundingClientRect();
          if (face && rect.left >= face.left && rect.right <= face.right
            && rect.top >= face.top && rect.bottom <= face.bottom) return;
        }
        obstacles.push(toLabelRect(rect));
      });

      const layout = layoutMapLabels({
        candidates: labelCandidates,
        obstacles,
        budget: mapCityLabelBudget(zoom, compact),
        padding: mapLabelPadding(zoom, compact),
      });

      regionEls.forEach((el, id) => {
        el.style.display = layout.accepted.has(id) ? '' : 'none';
      });
      countryEls.forEach((el, id) => {
        el.style.opacity = layout.accepted.has(id) ? '1' : '0';
      });
      cityEls.forEach(({ el, defaultTopPx, alternateTopPx }, id) => {
        const placed = layout.accepted.get(id);
        if (!placed) { el.style.opacity = '0'; return; }
        el.style.opacity = '1';
        el.style.top = `${placed.alternateIndex === 1 ? alternateTopPx : defaultTopPx}px`;
      });
      // Asset tematici: il <button> resta il bersaglio di tocco esistente
      // (18×18, 24×24 su puntatore coarse); solo il glifo dipinto si riduce.
      assetMarkers.current.forEach(marker => {
        const el = marker.getElement();
        el.dataset.markerProfile = profile.id;
        el.style.setProperty('--asset-glyph-scale', String(assetScale));
      });
    };

    let frame = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; updateVisibility(); });
    };
    updateVisibilityRef.current = schedule;
    m.on('move', schedule);
    m.on('resize', schedule);
    // Prova del 13/12 — dopo un ridimensionamento (scrivania aperta, rotazione)
    // le posizioni dei marker si assestano dopo il primo frame: senza un
    // secondo passaggio a mappa ferma due nomi accettati restavano sovrapposti.
    m.on('moveend', schedule);
    m.on('idle', schedule);
    schedule(); // Runs after all marker reconciliation effects, before paint.

    return () => {
      cancelAnimationFrame(frame);
      m.off('move', schedule);
      m.off('resize', schedule);
      m.off('moveend', schedule);
      m.off('idle', schedule);
      updateVisibilityRef.current = () => {};
    };
  }, [regions, mapLoaded, selectedRegionId, hoveredRegionId, filters, activeLayer, recentRegionIds, layerPresentation, infrastructureLayerTypes]);

  // Tutti gli oggetti di gioco di tutte le regioni (per i marker).
  // `regionOwner` permette di scegliere una città principale per ogni nazione:
  // capitale se presente, altrimenti città più popolosa.
  const allObjects = useMemo(() => {
    type RenderObject = MapObject & {
      regionId: string;
      regionName: string;
      regionColor: string;
      regionOwner: string;
      regionCountry: string;
      objectOwnerColor: string;
      objectOwnerCode: string;
      isPrimary: boolean;
      stackIndex: number;
      stackSize: number;
    };
    const result: RenderObject[] = [];
    const raw: Omit<RenderObject, 'isPrimary' | 'stackIndex' | 'stackSize'>[] = [];
    const ownerColors = new Map(regions
      .filter(region => region.owner && region.owner !== 'neutral')
      .map(region => [region.owner, region.color] as const));
    regions.forEach(region => {
      (region.objects || []).forEach((obj: MapObject) => {
        // MAP P2: il reparto persistente vince come stato operativo.
        if (!visibleMapObject(obj, region.id) || (MILITARY_TYPES.has(obj.type) && persistentMilitaryIds.has(obj.id))) return;
        raw.push({
          ...obj,
          regionId: region.id,
          regionName: region.name,
          regionColor: region.color,
          regionOwner: region.owner,
          regionCountry: String(region.flag || region.owner || '').toUpperCase(),
          objectOwnerColor: ownerColors.get(String(obj.owner || region.owner)) || region.color,
          objectOwnerCode: String(obj.owner || region.owner || '').toUpperCase(),
        });
      });
    });
    // Una stessa località può arrivare da un vecchio salvataggio come capitale
    // inglese e città italiana: il punto fisso la rende identificabile e la
    // capitale prevale, quindi il renderer crea un unico marker.
    const uniqueRaw: typeof raw = [];
    for (const obj of raw) {
      const fixed = fixedCityCoordinate(obj.type, obj.regionCountry, obj.name);
      const duplicateIndex = (obj.type === 'city' || obj.type === 'capital') && fixed
        ? uniqueRaw.findIndex(other => {
          if ((other.type !== 'city' && other.type !== 'capital') || other.regionCountry !== obj.regionCountry) return false;
          const otherFixed = fixedCityCoordinate(other.type, other.regionCountry, other.name);
          return !!otherFixed && Math.abs(otherFixed[0] - fixed[0]) < 0.08 && Math.abs(otherFixed[1] - fixed[1]) < 0.08;
        })
        : -1;
      if (duplicateIndex < 0) uniqueRaw.push(obj);
      else if (obj.type === 'capital' && uniqueRaw[duplicateIndex].type !== 'capital') uniqueRaw[duplicateIndex] = obj;
    }

    const primaryByOwner = new Map<string, string>();
    for (const obj of uniqueRaw) {
      if (obj.type !== 'capital' && obj.type !== 'city') continue;
      const currentId = primaryByOwner.get(obj.regionOwner);
      const current = raw.find(x => x.id === currentId);
      if (!current || obj.type === 'capital' || (current.type !== 'capital' && (obj.pop || 0) > (current.pop || 0))) {
        primaryByOwner.set(obj.regionOwner, obj.id);
      }
    }
    // Gli oggetti generati dal motore condividono spesso il centroide della
    // provincia. Conserviamo quel punto canonico ma assegniamo slot visuali:
    // i contatori non si coprono e restano tutti cliccabili a ogni zoom.
    const visibleRaw = uniqueRaw.filter(obj => obj.type !== 'capital');
    const stackKey = (obj: typeof visibleRaw[number]): string => {
      const point = resolveMapObjectCoordinate({
        type: obj.type, country: obj.regionCountry, name: obj.name, lng: obj.lng, lat: obj.lat,
      });
      if (point) return `${point[0].toFixed(4)}:${point[1].toFixed(4)}`;
      if (typeof obj.x === 'number' && typeof obj.y === 'number') return `svg:${obj.x.toFixed(2)}:${obj.y.toFixed(2)}`;
      return `unplaced:${obj.id}`;
    };
    const stackTotals = new Map<string, number>();
    const stackSeen = new Map<string, number>();
    visibleRaw.forEach(obj => stackTotals.set(stackKey(obj), (stackTotals.get(stackKey(obj)) || 0) + 1));
    for (const obj of visibleRaw) {
      const key = stackKey(obj);
      const stackIndex = stackSeen.get(key) || 0;
      stackSeen.set(key, stackIndex + 1);
      result.push({
        ...obj,
        isPrimary: primaryByOwner.get(obj.regionOwner) === obj.id,
        stackIndex,
        stackSize: stackTotals.get(key) || 1,
      });
    }
    return result;
  }, [regions, persistentMilitaryIds]);

  // Marker degli oggetti
  useEffect(() => {
    if (!map.current || !mapLoaded) return;
    const m = map.current;

    objectMarkers.current = [];
    objectLabelEls.current = [];
    objectBaseSizes.current = [];
    const liveObjects = new Set<string>();
    const zoom = m.getZoom();
    const canvas = m.getCanvas();
    let visibleCities = 0;

    allObjects.forEach(obj => {
      // Authority condivisa con la ricerca: registro canonico → lat/lng validi.
      // Il fallback x/y resta solo qui per i vecchi mondi SVG.
      let lngLat = resolveMapObjectCoordinate({
        type: obj.type, country: obj.regionCountry, name: obj.name, lng: obj.lng, lat: obj.lat,
      });
      if (!lngLat && obj.x !== undefined && obj.y !== undefined) {
        lngLat = [(obj.x / 2000) * 360 - 180, 90 - (obj.y / 1500) * 180];
      }
      if (!lngLat || !lngLat.every(Number.isFinite)) return;
      if (obj.type === 'city' || obj.type === 'capital') {
        const qualifies = filters.showCities && objectQualifiesAtZoom(obj.type, zoom, obj.pop || 0);
        if (!qualifies) return;
        const point = m.project(clampLngLat(lngLat));
        if (point.x < -40 || point.x > canvas.clientWidth + 40 || point.y < -40 || point.y > canvas.clientHeight + 40 || visibleCities >= 300) return;
        visibleCities++;
      }
      // Object IDs belong to the world, not the region: crossing a border
      // must keep the same marker and an already-open popup.
      const key = obj.id;
      liveObjects.add(key);
      // La recenza della decorazione dipende dalla data di gioco: la firma la
      // include, così un completamento che invecchia perde il ✓ anche se
      // l'oggetto non è cambiato.
      const signature = `${JSON.stringify(obj)}|${objectChangeEvidence(obj, currentDate)?.kind ?? ''}`;
      const previous = objectEntries.current.get(key);
      if (previous?.signature === signature) {
        objectMarkers.current.push(previous.marker);
        if (previous.label) objectLabelEls.current.push(previous.label);
        objectBaseSizes.current.push(previous);
        return;
      }

      const icon = objectIconFor(obj);
      const plannedType = typeof obj.metadata?.plannedType === 'string' ? obj.metadata.plannedType : '';
      const militaryTypes = new Set(['army', 'battalion', 'fleet', 'missile']);
      const isMobilizing = obj.type === 'mobilization';
      const isMilitary = militaryTypes.has(obj.type) || isMobilizing;
      const isInProgress = obj.type === 'construction_site' || obj.type === 'construction' || isMobilizing;
      const isSmallDot = obj.type === 'city';
      const isFacility = !isSmallDot && !isMilitary && obj.type !== 'capital';
      // Un marker è «opera» solo se il catalogo lo classifica come tale: la
      // guardia del click sulla provincia non deve inghiottire città o reparti.
      const isWorkObject = isFacility && isMapWork(obj.type);
      // Dimensioni base contenute: a vista mondo lo scaling le riduce ancora,
      // così le icone non coprono i confini e le etichette delle nazioni.
      const baseWidth = isMilitary ? 26 : obj.type === 'capital' ? 13 : isSmallDot ? 7 : 13;
      const baseHeight = isMilitary ? 20 : baseWidth;

      // Contatori in stile atlante operativo: unità rettangolari col bordo
      // della nazione, opere quadrate, cantieri tratteggiati. Il doppio bordo
      // mantiene leggibilità tanto sul satellite quanto sui colori politici.
      const el = previous?.el || document.createElement('button');
      el.type = 'button';
      el.replaceChildren();
      el.className = 'openpax-map-object';
      el.dataset.objectId = obj.id;
      const objectLabel = displayPlaceName(obj.name, obj.regionCountry);
      // Nome, regione e stato da un unico modello: il marker e il popup non
      // possono raccontare due versioni diverse dello stesso oggetto.
      const inspector = buildObjectInspector(obj, {
        displayName: objectLabel,
        regionName: displayPlaceName(obj.regionName, obj.regionCountry),
        currentDate,
      });
      el.setAttribute('aria-label', inspector.accessibleLabel);
      el.dataset.objectType = obj.type;
      el.dataset.military = String(isMilitary);
      el.dataset.objectWork = String(isWorkObject);
      el.dataset.regionId = obj.regionId;
      el.dataset.population = String(obj.pop || 0);
      el.dataset.objectStatus = String(obj.metadata?.status || '');
      // Stato leggibile e prova oggetto-specifica: `changedRegionIds` non entra
      // mai qui. Il cambio di una provincia non decora le opere che contiene.
      el.dataset.objectState = inspector.stateKind;
      el.dataset.objectEvidence = inspector.change?.kind ?? '';
      el.title = inspector.accessibleLabel;
      const isMine = !!playerCountryCode && obj.objectOwnerCode === playerCountryCode;
      const borderColor = isMilitary
        ? (isMine ? '#ffffff' : obj.objectOwnerColor)
        : 'rgba(12, 15, 20, 0.9)';
      // Le ombre decorano il contorno: seguono `--object-ornament-scale` così a
      // vista mondo non pesano come il glifo ridotto. A zoom 5 la variabile
      // vale 1 e i valori tornano identici a prima. Bordo e anello restano
      // dichiarati qui; l'anello si toglie solo in `compact` via CSS, perché
      // Chromium arrotonda comunque border/outline a pixel interi.
      el.style.cssText = `
        width: ${baseWidth}px;
        height: ${baseHeight}px;
        background: ${isMilitary ? `linear-gradient(165deg, ${icon.color}, #243542)` : icon.color};
        border: ${isInProgress ? '1.5px dashed' : isSmallDot ? '1px solid' : '1.5px solid'} ${borderColor};
        outline: ${isMine ? '2px solid #ffffff' : isSmallDot ? 'none' : '1px solid rgba(255, 255, 255, 0.55)'};
        border-radius: ${isSmallDot ? '50%' : isMilitary ? '2px' : isFacility ? '3px' : '50%'};
        display: flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        padding: 0;
        margin: 0;
        min-width: 0;
        min-height: 0;
        appearance: none;
        font-size: 8px;
        font-weight: 800;
        line-height: 1;
        color: ${isMilitary ? '#fff0d8' : '#11151b'};
        cursor: pointer;
        box-shadow: ${isMilitary
          ? `inset 0 calc(-2px * var(--object-ornament-scale, 1)) 0 ${obj.objectOwnerColor}${isMine ? ', 0 0 0 calc(2px * var(--object-ornament-scale, 1)) rgba(255,255,255,0.85)' : ''}, 0 calc(1px * var(--object-ornament-scale, 1)) calc(4px * var(--object-ornament-scale, 1)) rgba(0,0,0,0.55)`
          : '0 calc(1px * var(--object-ornament-scale, 1)) calc(4px * var(--object-ornament-scale, 1)) rgba(0,0,0,0.5)'};
        opacity: ${isInProgress ? '0.75' : '1'};
        position: absolute;
      `;
      if (isMilitary) {
        el.appendChild(createMilitarySymbol(isMobilizing ? plannedType : obj.type));
        const echelon = document.createElement('span');
        echelon.className = 'openpax-unit-echelon';
        echelon.textContent = isMobilizing ? '⋯' : obj.type === 'army' ? 'Ⅱ' : 'Ⅰ';
        el.appendChild(echelon);
      } else if (!isSmallDot) el.textContent = icon.label;

      // Decorazione «completata di recente»: solo con prova oggetto-specifica
      // (completedDate recente). È un ornamento assoluto: non sposta il marker,
      // non cambia l'hitbox e non consuma spazio nella vista panoramica.
      if (inspector.change?.kind === 'completed') {
        const completed = document.createElement('span');
        completed.className = 'openpax-object-completed';
        completed.textContent = '✓';
        completed.title = inspector.state;
        completed.setAttribute('aria-hidden', 'true');
        el.appendChild(completed);
      }

      // Bandiera dell'unità: distingue a colpo d'occhio le forze proprie da
      // quelle dell'avversario, che spesso hanno colori politici simili.
      if (isMilitary && hasFlagCode(obj.objectOwnerCode)) {
        const badge = document.createElement('span');
        badge.className = 'openpax-object-flag';
        badge.textContent = codeToEmoji(obj.objectOwnerCode);
        el.appendChild(badge);
      }

      // Tutte le città del registro hanno un'etichetta; la visibilità è
      // gerarchica (capitale/principale sempre, metropoli e altre per zoom).
      const showLabel = true;
      let label: HTMLDivElement | null = null;
      if (showLabel) {
        label = document.createElement('div');
        label.className = 'openpax-object-label';
        label.textContent = objectLabel;
        el.dataset.objectPlanned = plannedType;
        label.dataset.objectType = obj.type;
        label.dataset.objectLabelId = obj.id;
        label.dataset.labelRegionId = obj.regionId;
        label.dataset.population = String(obj.pop || 0);
        label.dataset.primary = String(obj.isPrimary);
        label.style.cssText = `
          position: absolute;
          left: 50%;
          top: ${baseHeight + 2}px;
          transform: translateX(-50%);
          color: #fff;
          font-size: 9px;
          font-weight: 600;
          font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
          text-shadow: 0 1px 3px rgba(0,0,0,0.95), -1px 0 2px rgba(0,0,0,0.85), 1px 0 2px rgba(0,0,0,0.85);
          letter-spacing: 0.3px;
          white-space: nowrap;
          pointer-events: none;
          user-select: none;
          opacity: 0;
          transition: opacity 0.25s;
        `;
        el.appendChild(label);
      }

      // Il primo oggetto resta sul centroide; gli altri formano anelli di
      // contatori in pixel, senza falsificare la posizione geografica salvata.
      const stackSlot = obj.stackIndex;
      const ring = stackSlot === 0 ? 0 : Math.floor((stackSlot - 1) / 8) + 1;
      const angle = stackSlot === 0 ? 0 : ((stackSlot - 1) % 8) * (Math.PI / 4);
      const radius = ring * 38;
      const offset: [number, number] = [Math.round(Math.cos(angle) * radius), Math.round(Math.sin(angle) * radius)];
      const marker = previous?.marker || new maplibregl.Marker({ element: el, anchor: 'center', offset });
      marker.setOffset(offset);
      const destination = clampLngLat(lngLat);
      if (previous && MILITARY_TYPES.has(obj.type) && !reducedMotion.current && !document.hidden) {
        markerMotion.current?.move(key, marker, destination);
      } else {
        markerMotion.current?.cancel(key);
        marker.setLngLat(destination);
      }
      if (previous) {
        // Keep the popup open and update its content as a unit moves/changes.
        marker.getPopup()?.setDOMContent(createObjectPopupContent(
          obj, objectLabel, displayPlaceName(obj.regionName, obj.regionCountry), currentDate));
      } else {
        marker.setPopup(new maplibregl.Popup({ offset: 12 }).setDOMContent(createObjectPopupContent(
          obj, objectLabel, displayPlaceName(obj.regionName, obj.regionCountry), currentDate))).addTo(m);
        // Tastiera: un bottone vero riceve già il focus con Tab. Gestiamo
        // Enter/Spazio noi e annulliamo il default, altrimenti il click
        // sintetico del bottone + il keypress di MapLibre aprirebbero e
        // chiuderebbero il popup nello stesso gesto.
        el.addEventListener('keydown', (event) => {
          // Un tasto tenuto premuto non deve aprire/chiudere il popup a raffica.
          if (event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return;
          event.preventDefault();
          event.stopPropagation();
          marker.togglePopup();
        });
      }
      const entry = { signature, el, baseWidth, baseHeight, label, marker, regionId: obj.regionId };
      objectEntries.current.set(key, entry);
      objectMarkers.current.push(marker);
      if (label) objectLabelEls.current.push(label);
      objectBaseSizes.current.push(entry);
    });

    for (const [key, entry] of objectEntries.current) {
      if (!liveObjects.has(key)) {
        markerMotion.current?.cancel(key);
        entry.marker.remove(); objectEntries.current.delete(key);
      }
    }
    updateVisibilityRef.current();
  }, [allObjects, mapLoaded, markerViewportRevision, filters, currentDate]);

  return (
    <div className="world-map" data-map-layer={activeLayer}
      data-economy-available={thematic.economy.available}
      data-diplomacy-available={thematic.diplomacy.available}
      data-resources-available={thematic.resources.available}>
      <MapTools regions={regions} recentRegionIds={recentRegionIds} ready={mapLoaded}
        hasPlayer={regions.some(region => region.owner === (playerCountryCode || 'player'))}
        onLocate={locate} onWorld={resetView}
        onPlayer={() => focusRegions(regions.filter(region => region.owner === (playerCountryCode || 'player')).map(region => region.id))} />
      {onLayerChange && <MapLegend regions={regions} selectedRegionId={selectedRegionId}
        activeLayer={activeLayer} onLayerChange={onLayerChange}
        filters={filters} onFiltersChange={onFiltersChange} thematic={thematic}
        className="map-floating-legend" />}
      <div
        ref={mapContainer}
        className="map-keyboard-surface"
        style={{ width: '100%', height: '100%' }}
        tabIndex={0}
        role="region"
        aria-label="Mappa del mondo. Usa più, meno, zero e le frecce per navigare quando la mappa ha il focus."
        onPointerDown={event => {
          if (event.target instanceof HTMLCanvasElement) mapContainer.current?.focus({ preventScroll: true });
        }}
      />
      {mapLoaded && map.current && <TacticalOverlay map={map.current} regions={regions} events={events}
        currentDate={currentDate} visible={filters.showUnits} playerId={playerCountryCode}
        onFocus={id => focusRegions([id])} />}
      {mapLoaded && map.current && <MilitaryStateOverlay map={map.current} regions={regions} model={militaryModel}
        visible={filters.showUnits} loading={militaryStateLoading} error={militaryStateError}
        playerPolityId={playerCountryCode} onFocusRegion={id => focusRegions([id])}
        onSelectUnit={onUnitClick} onSelectFront={onFrontClick} />}
      {/* MAP P3 — un layer supportato senza dati territoriali lo dice, invece di
          mostrare una heatmap vuota o inventare posizioni. */}
      {thematicMessage && <div className="map-thematic-notice" role="status" data-thematic-message>{thematicMessage}</div>}
      {!mapLoaded && (
        <div style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          color: '#d3e4ee',
          fontSize: '1.2rem',
        }}>
          Caricamento mappa…
        </div>
      )}

      {/* Tooltip della regione */}
      {tooltipInfo && (
        <div
          style={{
            position: 'absolute',
            left: Math.max(8, Math.min(tooltipInfo.x + 14, (mapContainer.current?.clientWidth || 320) - 248)),
            top: Math.max(8, Math.min(tooltipInfo.y + 14, (mapContainer.current?.clientHeight || 240) - 170)),
            width: 232,
            maxWidth: 'calc(100% - 16px)',
            overflowWrap: 'anywhere',
            background: 'rgba(20, 20, 30, 0.95)',
            border: '1px solid #444',
            borderRadius: '6px',
            padding: '10px 14px',
            color: '#fff',
            fontSize: '12px',
            pointerEvents: 'none',
            zIndex: 100,
            boxShadow: '0 4px 12px rgba(0,0,0,0.5)',
            minWidth: '140px',
          }}
        >
          <div style={{ fontWeight: 700, fontSize: '14px', marginBottom: '6px', color: '#d3e4ee' }}>
            {tooltipInfo.name}
          </div>
          {tooltipInfo.owner && (
            <div style={{ color: '#ccc', marginBottom: '6px' }}>Controllo: {tooltipInfo.owner}</div>
          )}
          {activeLayer === 'military' && tooltipThematic && <>
            <div style={{ color: '#c4cfd8' }}>Reparti: {tooltipThematic.military.units}</div>
            {tooltipThematic.military.moving > 0 && <div style={{ color: '#c4cfd8' }}>In trasferimento: {tooltipThematic.military.moving}</div>}
            {tooltipThematic.military.front && <div style={{ color: '#c4cfd8' }}>Fronte: {tooltipThematic.military.front}</div>}
          </>}
          {activeLayer === 'economy' && <>
            <div style={{ color: '#c4cfd8' }}>PIL: {tooltipThematic?.economy
              ? tooltipThematic.economy.gdp.toLocaleString('it-IT') : 'dato non disponibile'}</div>
            <div style={{ color: '#c4cfd8' }}>Popolazione: {tooltipInfo.population?.toLocaleString('it-IT')}</div>
          </>}
          {activeLayer === 'diplomacy' && tooltipThematic && (
            <div style={{ color: '#c4cfd8' }}>Rapporto: {DIPLOMACY_LABELS[tooltipThematic.diplomacy]}</div>
          )}
          {activeLayer === 'infrastructure' && tooltipThematic && (
            <div style={{ color: '#c4cfd8' }}>Opere: {tooltipThematic.infrastructure.length
              ? tooltipThematic.infrastructure.map(item => item.name).join(', ') : 'nessuna opera'}</div>
          )}
          {activeLayer === 'resources' && tooltipThematic && (
            <div style={{ color: '#c4cfd8' }}>Risorse: {tooltipThematic.resources.length
              ? tooltipThematic.resources.map(item => item.label).join(', ') : 'nessuna risorsa territorializzata'}</div>
          )}
          {(activeLayer === 'political' || activeLayer === 'changes' || activeLayer === 'terrain') && <>
            <div style={{ color: '#c4cfd8' }}>Popolazione: {tooltipInfo.population?.toLocaleString('it-IT')}</div>
            <div style={{ color: '#c4cfd8' }}>PIL: {tooltipInfo.gdp?.toLocaleString('it-IT')}</div>
            <div style={{ color: '#c4cfd8' }}>Forza militare: {tooltipInfo.militaryPower?.toLocaleString('it-IT')}</div>
          </>}
          <div style={{ color: '#c4cfd8', marginTop: 8 }}>Seleziona per aprire il dossier ↗</div>
        </div>
      )}

      {/* I controlli nativi MapLibre, in alto a destra, sono l'unica
          navigazione della mappa: evitiamo duplicati nascosti dal feed. */}
      {/* Attribuzione tile satellitari (richiesta dalla licenza Esri): superficie piena, testo scuro. */}
      <div className="map-attribution">
        Immagini © Esri, Maxar, Earthstar Geographics
      </div>
    </div>
  );
};
