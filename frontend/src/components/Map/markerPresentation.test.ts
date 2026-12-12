/**
 * MAP — presentazione compatta dei marker
 * =======================================
 * La vista panoramica deve mostrare glifi piccoli, ma l'area di tocco e
 * l'identità dei marker non cambiano. Questa policy è pura: nessun DOM, nessun
 * MapLibre. Le soglie sono finite (compatto fino a zoom 3, dettaglio da 5) e
 * ogni scala è monotona e limitata: il dettaglio non supera mai l'impronta
 * precedente (1× per unità/fronti/asset, 1.4× per gli oggetti, il tetto che
 * esisteva già).
 */
import { describe, expect, it } from 'vitest';
import {
  COMPACT_MAX_ZOOM,
  NEAR_MIN_ZOOM,
  markerObjectGlyphScale,
  markerObjectScaleFactor,
  markerProfileId,
  markerZoomProfile,
  militaryFrontGlyphScale,
  militaryUnitGlyphScale,
  thematicAssetGlyphScale,
} from './markerPresentation';

const ZOOMS = [1, 1.8, 2.05, 2.45, 3, 3.2, 3.4, 4, 4.6, 5, 5.2, 6.5, 8, 12];

describe('markerPresentation — profili di zoom', () => {
  it('resta compatto fino a zoom 3 e passa al dettaglio da zoom 5', () => {
    expect(COMPACT_MAX_ZOOM).toBe(3);
    expect(NEAR_MIN_ZOOM).toBe(5);
    expect(markerProfileId(1.2)).toBe('compact');
    expect(markerProfileId(2.05)).toBe('compact');
    expect(markerProfileId(2.45)).toBe('compact');
    expect(markerProfileId(3)).toBe('compact');
    expect(markerProfileId(3.4)).toBe('detail');
    expect(markerProfileId(5)).toBe('near');
    expect(markerProfileId(5.2)).toBe('near');
  });

  it('un valore non finito non produce NaN: ricade sul profilo compatto', () => {
    expect(markerProfileId(Number.NaN)).toBe('compact');
    expect(markerZoomProfile(Number.NaN).unitGlyphScale).toBe(markerZoomProfile(0).unitGlyphScale);
  });
});

describe('markerPresentation — scale dei glifi', () => {
  it('a vista panoramica il glifo unità è ~21×17 sui 31×23 esistenti', () => {
    const scale = militaryUnitGlyphScale(2.05);
    expect(scale).toBeCloseTo(0.67, 2);
    expect(31 * scale).toBeLessThanOrEqual(21);
    expect(23 * scale).toBeLessThanOrEqual(17);
    expect(militaryUnitGlyphScale(2.45)).toBeCloseTo(0.67, 2);
  });

  it('a vista panoramica la faccia del fronte è ~27×22 sui 54×44 esistenti', () => {
    const scale = militaryFrontGlyphScale(2.05);
    expect(scale).toBeCloseTo(0.5, 2);
    expect(54 * scale).toBeLessThanOrEqual(28);
    expect(44 * scale).toBeLessThanOrEqual(23);
    expect(militaryFrontGlyphScale(2.45)).toBeCloseTo(0.5, 2);
  });

  it('da zoom 5 il dettaglio arriva al massimo all’impronta precedente, mai oltre', () => {
    for (const zoom of [5, 5.2, 8, 12]) {
      expect(militaryUnitGlyphScale(zoom)).toBe(1);
      expect(militaryFrontGlyphScale(zoom)).toBe(1);
      expect(thematicAssetGlyphScale(zoom)).toBe(1);
    }
  });

  it('tra 3 e 5 le scale crescono in modo monotono e restano limitate', () => {
    for (let index = 1; index < ZOOMS.length; index += 1) {
      const previous = ZOOMS[index - 1];
      const current = ZOOMS[index];
      expect(militaryUnitGlyphScale(current)).toBeGreaterThanOrEqual(militaryUnitGlyphScale(previous));
      expect(militaryFrontGlyphScale(current)).toBeGreaterThanOrEqual(militaryFrontGlyphScale(previous));
      expect(markerObjectGlyphScale(current)).toBeGreaterThanOrEqual(markerObjectGlyphScale(previous));
      expect(thematicAssetGlyphScale(current)).toBeGreaterThanOrEqual(thematicAssetGlyphScale(previous));
    }
    for (const zoom of ZOOMS) {
      expect(militaryUnitGlyphScale(zoom)).toBeLessThanOrEqual(1);
      expect(militaryFrontGlyphScale(zoom)).toBeLessThanOrEqual(1);
      expect(thematicAssetGlyphScale(zoom)).toBeLessThanOrEqual(1);
      expect(markerObjectGlyphScale(zoom)).toBeLessThanOrEqual(1.4);
    }
  });

  it('gli oggetti MapLibre riducono il glifo a vista mondo senza cambiare il tetto 1.4×', () => {
    // Base storica: min(1.4, 0.72 + zoom × 0.11); il fattore compatto riduce
    // solo la vista panoramica di 0.72, il dettaglio resta identico.
    expect(markerObjectScaleFactor(2.05)).toBeCloseTo(0.72, 2);
    expect(markerObjectScaleFactor(5)).toBe(1);
    expect(markerObjectGlyphScale(2.05)).toBeCloseTo((0.72 + 2.05 * 0.11) * 0.72, 5);
    expect(markerObjectGlyphScale(2.05)).toBeLessThan(0.72);
    expect(markerObjectGlyphScale(5)).toBeCloseTo(0.72 + 5 * 0.11, 5);
    expect(markerObjectGlyphScale(8)).toBe(1.4);
    expect(markerObjectGlyphScale(12)).toBe(1.4);
  });
});
