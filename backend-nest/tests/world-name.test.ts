/**
 * Task D — il nome del mondo è una data civile, non la data di generazione.
 *
 * Il generatore appende `new Date().toLocaleDateString()` al titolo del preset:
 * un salvataggio del 2000 mostra «Millennium Dawn — 2000 - 12/11/2026». Quel
 * nome resta l'identità del salvataggio (due mondi dello stesso preset non
 * collidono); il nome di presentazione si ricava dal titolo del preset, con
 * l'evidenza del `template_id`, e solo con il suffisso esatto di una data.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generatedWorldName, resolveLegacyPresetName, worldDisplayName } from '../src/utils/world-name';

const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
const PRESET = 'Millennium Dawn — 2000';

describe('Task D — nome del mondo senza data di generazione', () => {
  it('riconosce il suffisso legacy esatto e restituisce il titolo del preset', () => {
    expect(worldDisplayName(`${PRESET} - 12/11/2026`, PRESET)).toBe(PRESET);
    expect(worldDisplayName(`${PRESET} - 11/12/2026`, PRESET)).toBe(PRESET);
    expect(worldDisplayName(`${PRESET} - 1/2/2026`, PRESET)).toBe(PRESET);
  });

  it('conserva un nome personalizzato anche se finisce con una data', () => {
    expect(worldDisplayName(`La mia Italia - 12/11/2026`, PRESET)).toBe('La mia Italia - 12/11/2026');
    // Stesso prefisso ma non è il suffisso esatto del generatore.
    expect(worldDisplayName(`${PRESET} - colpo di stato`, PRESET)).toBe(`${PRESET} - colpo di stato`);
    expect(worldDisplayName(`${PRESET} - 12/11/2026 (notte)`, PRESET)).toBe(`${PRESET} - 12/11/2026 (notte)`);
  });

  it('riconosce il titolo del preset senza dipendere dalle maiuscole', () => {
    // Il nome è una prova, non un testo da riscrivere: il confronto è
    // case-insensitive, ma l'etichetta restituita è quella canonica del preset.
    expect(worldDisplayName(`millennium dawn — 2000 - 12/11/2026`, PRESET)).toBe(PRESET);
    expect(worldDisplayName(`${PRESET.toUpperCase()} - 1/2/2026`, PRESET)).toBe(PRESET);
    expect(worldDisplayName(`MILLENNIUM DAWN — 2000 - colpo di stato`, PRESET)).toBe(`MILLENNIUM DAWN — 2000 - colpo di stato`);
  });

  it('senza evidenza del preset non tocca nulla', () => {
    expect(worldDisplayName(`${PRESET} - 12/11/2026`, null)).toBe(`${PRESET} - 12/11/2026`);
    expect(worldDisplayName(`${PRESET} - 12/11/2026`, '')).toBe(`${PRESET} - 12/11/2026`);
    expect(worldDisplayName('Mondo personalizzato', PRESET)).toBe('Mondo personalizzato');
    expect(worldDisplayName('', PRESET)).toBe('');
  });

  it('il nome persistito resta distinto per ogni generazione; la presentazione mostra il preset', () => {
    // `worlds.name` è l'identità del salvataggio: conserva la data di
    // generazione, così due mondi dello stesso preset restano distinguibili
    // nella scelta del salvataggio. Solo l'etichetta mostrata la nasconde.
    const november = generatedWorldName(PRESET, new Date(2026, 10, 12));
    const december = generatedWorldName(PRESET, new Date(2026, 11, 11));
    expect(november).not.toBe(december);
    expect(november.startsWith(`${PRESET} - `)).toBe(true);
    expect(worldDisplayName(`${PRESET} - 12/11/2026`, PRESET)).toBe(PRESET);
    expect(worldDisplayName(november, PRESET)).toBe(PRESET);
  });

  /**
   * Task D2 — Per i mondi legacy senza `template_id` l'unica prova lecita è il
   * catalogo built-in, e solo se il nome generato combacia con **un** preset.
   * Un nome personalizzato identico al preset non si riscrive e un catalogo
   * ambiguo non si indovina.
   */
  describe('template_id null → catalogo built-in, solo con prova unica', () => {
    const CATALOG = [PRESET, 'Europa 1914'];

    it('riconosce il nome generato quando un solo preset combacia', () => {
      expect(resolveLegacyPresetName(`${PRESET} - 12/11/2026`, CATALOG)).toBe(PRESET);
      expect(resolveLegacyPresetName(`europa 1914 - 1/2/2026`, CATALOG)).toBe('Europa 1914');
    });

    it('lascia intatto ciò che non è un nome generato dal catalogo', () => {
      // Il nome esatto del preset può essere un mondo personalizzato: nessun suffisso data, nessuna prova.
      expect(resolveLegacyPresetName(PRESET, CATALOG)).toBeNull();
      expect(resolveLegacyPresetName('La mia Italia - 12/11/2026', CATALOG)).toBeNull();
      expect(resolveLegacyPresetName(`${PRESET} - colpo di stato`, CATALOG)).toBeNull();
      expect(resolveLegacyPresetName(`${PRESET} - 12/11/2026`, [])).toBeNull();
    });

    it('tratta lo stesso nome in grafie diverse come una sola prova', () => {
      expect(resolveLegacyPresetName(`${PRESET} - 12/11/2026`, [PRESET, `${PRESET} `])).toBe(PRESET);
      // Vince la grafia che combacia davvero, non l'ordine del catalogo.
      expect(resolveLegacyPresetName(`${PRESET} - 12/11/2026`, ['MILLENNIUM DAWN — 2000', PRESET])).toBe(PRESET);
      expect(resolveLegacyPresetName(`${PRESET} - 12/11/2026`, [PRESET, 'millennium dawn — 2000'])).toBe(PRESET);
    });

    it('lo stato usa il catalogo built-in solo quando il template_id manca', () => {
      const source = read('../src/routes/games/state.routes.ts');
      expect(source).toContain("import { listPlayablePresets");
      expect(source).toContain('resolveLegacyPresetName');
      expect(source).toContain('templateId ? presetTitle(game.world.id, templateId) : legacyPresetTitle(game.world.name)');
    });
  });
});
