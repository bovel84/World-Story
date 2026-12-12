/**
 * Task D — nome di presentazione di un mondo.
 *
 * Il generatore appende la data reale al titolo del preset
 * (`Millennium Dawn — 2000 - 12/11/2026`): quel nome resta l'identità del
 * salvataggio e distingue due mondi dello stesso preset. Qui si ricava solo
 * l'etichetta da mostrare, usando due prove esplicite — il titolo del preset
 * (dal `template_id`) e il suffisso esatto di una data. Un nome personalizzato
 * resta com'è.
 */

const LEGACY_DATE_SUFFIX = /^\s*-\s*\d{1,2}\/\d{1,2}\/\d{4}\s*$/;

/**
 * Nome persistito dal generatore. Non è un'etichetta: la data reale tiene
 * distinti i salvataggi dello stesso preset (scelta della partita da riprendere).
 */
export function generatedWorldName(presetName: string, generatedAt: Date = new Date()): string {
  return `${presetName} - ${generatedAt.toLocaleDateString()}`;
}

export function worldDisplayName(name: string | null | undefined, presetName: string | null | undefined): string {
  const display = String(name ?? '').trim();
  const preset = String(presetName ?? '').trim();
  if (!display || !preset) return display;
  // Il titolo del preset è una prova, non un testo da confrontare alla lettera:
  // un salvataggio legacy può aver conservato maiuscole diverse. L'etichetta
  // restituita resta però quella canonica del preset.
  const lowerDisplay = display.toLocaleLowerCase('it');
  const lowerPreset = preset.toLocaleLowerCase('it');
  if (lowerDisplay.slice(0, lowerPreset.length) !== lowerPreset) return display;
  if (display[preset.length] !== ' ') return display;
  return LEGACY_DATE_SUFFIX.test(display.slice(preset.length)) ? preset : display;
}

/**
 * Task D2 — Per un mondo legacy senza `template_id` l'unica prova lecita è il
 * catalogo built-in, e solo quando il nome generato combacia con **un** preset.
 *
 * - un nome identico al preset non basta: può essere un mondo personalizzato;
 * - un nome senza il suffisso data del generatore non basta;
 * - due nomi diversi che combaciano sono ambiguità: non si indovina.
 *
 * Quando non c'è una risposta unica si restituisce `null`: il chiamante lascia
 * `worlds.name` intatto (fallback deliberato, nessuna riscrittura del record).
 */
export function resolveLegacyPresetName(
  name: string | null | undefined,
  catalogPresetNames: readonly string[] | null | undefined,
): string | null {
  const display = String(name ?? '').trim();
  if (!display) return null;
  // Chiave case-insensitive: due grafie dello stesso nome sono una sola prova.
  const matches = new Map<string, { preset: string; exact: boolean }>();
  for (const raw of catalogPresetNames ?? []) {
    const preset = String(raw ?? '').trim();
    if (!preset || display === preset) continue;
    if (worldDisplayName(display, preset) !== preset) continue;
    const key = preset.toLocaleLowerCase('it');
    const exact = display.slice(0, preset.length) === preset;
    const previous = matches.get(key);
    // Se il catalogo contiene due grafie dello stesso nome, vince quella che
    // combacia davvero con le maiuscole del salvataggio.
    if (!previous || (exact && !previous.exact)) matches.set(key, { preset, exact });
  }
  if (matches.size !== 1) return null;
  return [...matches.values()][0].preset;
}
