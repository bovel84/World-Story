/**
 * MAP — presentazione compatta dei marker (policy pura)
 * ====================================================
 * A vista mondo il territorio deve restare leggibile: i glifi dei reparti,
 * dei fronti, delle città/opere e degli asset economici si riducono, mentre
 * l'area di tocco, l'ancora geografica, l'identità e i contenuti non cambiano.
 *
 * Il dettaglio riappare avvicinandosi. Le soglie sono finite e documentate:
 *  - fino a zoom 3 → `compact` (impronta panoramica ridotta);
 *  - da zoom 5 in poi → `near` (impronta storica, mai superiore);
 *  - in mezzo → `detail`, interpolazione lineare.
 *
 * Questa è **solo presentazione**: nessun dato di gioco, nessun salvataggio,
 * nessuna coordinata. Le scale sono limitate superiormente all'impronta che i
 * marker avevano prima di questa modifica (1× per unità/fronti/asset, 1.4× per
 * gli oggetti MapLibre, che era già il loro tetto).
 */
export const COMPACT_MAX_ZOOM = 3;
export const NEAR_MIN_ZOOM = 5;

/** 31×23 → ~20.8×15.4: entra nel limite panoramico 21×17. */
const COMPACT_UNIT_GLYPH_SCALE = 0.67;
/** 54×44 → 27×22: entra nel limite panoramico 28×23. */
const COMPACT_FRONT_GLYPH_SCALE = 0.5;
/** Fattore sugli oggetti MapLibre (città/capitali/opere/unità legacy). */
const COMPACT_OBJECT_SCALE_FACTOR = 0.72;
/** 18×18 (24×24 su puntatore coarse) → ~13×13. */
const COMPACT_ASSET_GLYPH_SCALE = 0.72;
/** Tetto storico dello scaling oggetti: il dettaglio non lo supera. */
const MAX_OBJECT_SCALE = 1.4;

export type MarkerProfileId = 'compact' | 'detail' | 'near';

export interface MarkerZoomProfile {
  id: MarkerProfileId;
  compact: boolean;
  /** Scala del glifo dei reparti persistenti (l'hitbox resta 44×44). */
  unitGlyphScale: number;
  /** Scala della faccia dipinta dei fronti (il bottone resta ≥44 px). */
  frontGlyphScale: number;
  /** Scala del badge di overflow (+N). */
  overflowGlyphScale: number;
  /** Fattore compatto applicato agli oggetti MapLibre. */
  objectScaleFactor: number;
  /** Scala del glifo degli asset tematici (hitbox invariata). */
  assetGlyphScale: number;
}

function finiteZoom(zoom: number): number {
  return Number.isFinite(zoom) ? zoom : 0;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** 0 nella vista panoramica, 1 dal dettaglio ravvicinato. */
function detailProgress(zoom: number): number {
  return clamp01((finiteZoom(zoom) - COMPACT_MAX_ZOOM) / (NEAR_MIN_ZOOM - COMPACT_MAX_ZOOM));
}

function lerp(from: number, to: number, progress: number): number {
  return from + (to - from) * progress;
}

export function markerProfileId(zoom: number): MarkerProfileId {
  const safe = finiteZoom(zoom);
  if (safe <= COMPACT_MAX_ZOOM) return 'compact';
  if (safe >= NEAR_MIN_ZOOM) return 'near';
  return 'detail';
}

export function militaryUnitGlyphScale(zoom: number): number {
  return lerp(COMPACT_UNIT_GLYPH_SCALE, 1, detailProgress(zoom));
}

export function militaryFrontGlyphScale(zoom: number): number {
  return lerp(COMPACT_FRONT_GLYPH_SCALE, 1, detailProgress(zoom));
}

export function markerObjectScaleFactor(zoom: number): number {
  return lerp(COMPACT_OBJECT_SCALE_FACTOR, 1, detailProgress(zoom));
}

/**
 * Scala totale degli oggetti MapLibre: conserva lo scaling storico
 * `min(1.4, 0.72 + zoom × 0.11)`, ridotto dal fattore compatto solo a vista
 * panoramica. Da zoom 5 il valore coincide con quello precedente.
 */
export function markerObjectGlyphScale(zoom: number): number {
  const safe = finiteZoom(zoom);
  return Math.min(MAX_OBJECT_SCALE, 0.72 + safe * 0.11) * markerObjectScaleFactor(safe);
}

export function thematicAssetGlyphScale(zoom: number): number {
  return lerp(COMPACT_ASSET_GLYPH_SCALE, 1, detailProgress(zoom));
}

export function markerZoomProfile(zoom: number): MarkerZoomProfile {
  const id = markerProfileId(zoom);
  return {
    id,
    compact: id === 'compact',
    unitGlyphScale: militaryUnitGlyphScale(zoom),
    frontGlyphScale: militaryFrontGlyphScale(zoom),
    overflowGlyphScale: militaryUnitGlyphScale(zoom),
    objectScaleFactor: markerObjectScaleFactor(zoom),
    assetGlyphScale: thematicAssetGlyphScale(zoom),
  };
}
