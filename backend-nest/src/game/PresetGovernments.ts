/**
 * R5 — La forma di governo che il preset dichiara.
 *
 * Il formato `SimulationCatalog` rende `governmentFormAtStart` obbligatorio per
 * ogni polity (`scenario/loader.ts`, §4.3): quando il mondo viene da un preset,
 * quella forma ESISTE già e non può essere ignorata in favore di un registro
 * statico incompleto (che per es. non conosce NGA, ma la dichiarazione del
 * mondo sì).
 *
 * La lettura è del solo `simulation/polities.json` (niente validazione completa
 * del catalogo: qui serve un indice, non un report), è memoizzata per template
 * perché il file non cambia a runtime, e fallisce in modo chiuso: un preset
 * assente o illeggibile restituisce un indice vuoto e la scheda paese ricade
 * sul registro statico.
 */
import fs from 'fs';
import path from 'path';
import { PRESETS_DIR } from '../utils/preset-loader';

const EMPTY: Readonly<Record<string, string>> = Object.freeze({});
const cache = new Map<string, Readonly<Record<string, string>>>();

/** Solo un id di preset vero: nessun percorso costruito da un valore arbitrario. */
const PRESET_ID = /^[A-Za-z0-9_-]+$/;

export function presetGovernments(templateId: string | null | undefined, directory?: string): Readonly<Record<string, string>> {
  if (!templateId || !PRESET_ID.test(templateId)) return EMPTY;
  const key = directory ?? templateId;
  const cached = cache.get(key);
  if (cached) return cached;
  let forms: Readonly<Record<string, string>> = EMPTY;
  try {
    const file = path.join(directory ?? path.join(PRESETS_DIR, templateId), 'simulation', 'polities.json');
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rows = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { polities?: unknown })?.polities) ? (parsed as { polities: unknown[] }).polities : [];
    const found: Record<string, string> = {};
    for (const row of rows as Array<{ id?: unknown; governmentFormAtStart?: unknown }>) {
      const id = typeof row?.id === 'string' ? row.id.trim() : '';
      const form = typeof row?.governmentFormAtStart === 'string' ? row.governmentFormAtStart.trim() : '';
      if (id && form) found[id] = form;
    }
    forms = Object.freeze(found);
  } catch {
    forms = EMPTY;
  }
  cache.set(key, forms);
  return forms;
}
