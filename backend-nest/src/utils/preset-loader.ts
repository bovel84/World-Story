/**
 * World Story — Preset Loader (Этап 5)
 * =================================
 * Пресет-пакет = каталог data/presets/<id>/:
 *   preset.json   — обязательные: id, name, description, start_date,
 *                   country_codes[], base_prompt; опциональные:
 *                   historical_accuracy, countries[{code,name,color}],
 *                   country_colors{code: "#RRGGBB"} (кураторская палитра карты),
 *                   prompts{"<механика>": "<текст промпта>"} — переопределение
 *                   дефолтных промптов ИИ (simulation/jump, converter,
 *                   advisor; плейсхолдеры ${VAR} / {{VAR}}),
 *                   author, version
 *
 * MAP-COMPLETE: `country_codes` больше НЕ список «играбельных наций». Мир
 * рождается из ВСЕХ сущностей карты; `country_codes` — рекомендованные нации
 * (историческое имя/цвет в `countries`, данные от модели), остальные получают
 * детерминированный базлайн. Валидация `country_codes` сохранена для
 * обратной совместимости.
 *   rules.md      — кастомные правила симуляции (→ HISTORICAL_PRESET_SIMULATION_RULES)
 *   lore.md       — расширенный лор мира (→ WORLD_BEFORE_ROUND_ONE_TEXT)
 *   map.geojson   — кастомная геометрия (FeatureCollection, properties.code)
 *   flags/        — <CODE>.svg|png флаги
 *
 * Легаси-шаблоны data/templates/*.json продолжают работать (source: 'legacy').
 * Пресет с тем же id выигрывает у легаси-шаблона.
 */

import fs from 'fs';
import path from 'path';
import { isMapDetail, isMapGrouping, normalizeMapDetail, normalizeMapGrouping, type MapDetail } from './map-detail';
import { isNativeMapId, normalizeMapBase, type NativeMapId } from './native-maps';
import { parseStorylinesFile, type StorylinesFile } from '../scenario/storylines';

export const PRESETS_DIR = path.join(process.cwd(), 'data', 'presets');
export const LEGACY_TEMPLATES_DIR = path.join(process.cwd(), 'data', 'templates');

export interface PresetCountry {
  code: string;
  name: string;
  color: string;
}

export interface PresetPackage {
  id: string;
  name: string;
  description: string;
  start_date: string;
  /**
   * MAP-COMPLETE: non è più l'elenco delle «nazioni giocabili». Tutte le
   * entità della mappa esistono comunque; questi codici sono le nazioni
   * CONSIGLIATE (nome/colore storico in `countries`, dati dal modello).
   */
  country_codes: string[];
  base_prompt: string;
  historical_accuracy?: number;
  /**
   * Кастомные страны (имена/цвета), перекрывают data/countries.json.
   * MAP-COMPLETE: valgono per i codici elencati; le altre politie della mappa
   * usano registro/nome della feature e un baseline deterministico.
   */
  countries?: PresetCountry[];
  /** Кураторская палитра карты: код страны → приглушённый цвет (#RRGGBB) */
  country_colors?: Record<string, string>;
  /** Переопределённые промпты ИИ пресета: механика → текст шаблона с ${VAR} */
  prompts?: Record<string, string>;
  /** rules.md — правила симуляции */
  simulation_rules?: string;
  /** lore.md — расширенный лор */
  lore?: string;
  /**
   * storylines.json — i filoni storici del mondo (standard H01).
   * Opzionale: un preset senza il file resta valido e si comporta come prima.
   * I filoni danno **significato e trigger**, mai numeri, e vivono per partita.
   */
  storylines?: StorylinesFile;
  /** Livello di dettaglio della mappa: nations | grouped | full (opzionale). */
  map_detail?: MapDetail;
  /** Proprietà GeoJSON usata per il raggruppamento in `grouped` (opzionale). */
  map_grouping?: string;
  /** Mappa nativa di riferimento usata se il preset non ha un map.geojson proprio. */
  map_base?: NativeMapId;
  /** Registro storico richiesto dal preset. Il nome è fisso nel pacchetto. */
  map_identity?: 'map-identity.json';
  /**
   * Studio scenari: `alternative` dichiara esplicitamente una variante senza
   * la proiezione storica del preset originale (nessun registro richiesto).
   */
  identity_variant?: 'alternative';
  has_custom_map: boolean;
  flags: string[];
  author?: string;
  version?: string;
  source: 'preset' | 'legacy';
  /**
   * P01 — vero per le fixture tecniche: preset che esistono per i test (o per lo
   * sviluppo) e **non** sono mondi giocabili. Restano caricabili con
   * `loadPreset` — i test ne hanno bisogno — ma `listPresets` non li offre al
   * giocatore, perché non rappresentano alcun periodo storico e non sono a
   * province complete.
   *
   * Il marcatore sta nel `preset.json` (`"fixture": true`), non in una lista di
   * id scritta nel codice: aggiungere una fixture non richiede di toccare il
   * motore, e toglierla non lascia un id orfano in un elenco.
   */
  fixture?: boolean;
}

export const PRESET_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;

function readOptionalText(dir: string, file: string): string | undefined {
  const p = path.join(dir, file);
  try {
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf-8').trim();
  } catch { /* игнорируем — опциональный файл */ }
  return undefined;
}

/**
 * Filoni del preset (standard H01). Il file è **opzionale**: assente → nessun
 * filone, nessun errore (retrocompatibilità H-I7). Se invece il file **esiste**
 * ma è malformato, l'errore è **bloccante**: un filone sbagliato non deve
 * degradare in silenzio in un mondo senza trama. La lettura di `preset.json`
 * avviene già dentro un try/catch che scarta il preset rotto, quindi un errore
 * qui è coerente con la disciplina del loader.
 */
function readOptionalStorylines(dir: string): StorylinesFile | undefined {
  const p = path.join(dir, 'storylines.json');
  if (!fs.existsSync(p)) return undefined;
  const raw = JSON.parse(fs.readFileSync(p, 'utf-8'));
  return parseStorylinesFile(raw, path.basename(p));
}

function listFlags(dir: string): string[] {
  const flagsDir = path.join(dir, 'flags');
  try {
    if (fs.existsSync(flagsDir)) {
      return fs.readdirSync(flagsDir).filter(f => /\.(svg|png)$/i.test(f));
    }
  } catch { /* нет флагов — не ошибка */ }
  return [];
}

/** Валидация содержимого preset.json. Бросает Error с понятным сообщением. */
export function validatePresetJson(raw: any, context = 'preset.json'): Omit<PresetPackage, 'has_custom_map' | 'flags' | 'source'> {
  if (!raw || typeof raw !== 'object') throw new Error(`${context}: non è un oggetto`);
  if (typeof raw.id !== 'string' || !PRESET_ID_RE.test(raw.id)) {
    throw new Error(`${context}: il campo id è obbligatorio e deve rispettare ${PRESET_ID_RE}`);
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) throw new Error(`${context}: il campo name è obbligatorio`);
  if (!Array.isArray(raw.country_codes) || raw.country_codes.length === 0) {
    throw new Error(`${context}: country_codes deve essere un array di codici non vuoto`);
  }
  for (const c of raw.country_codes) {
    if (typeof c !== 'string' || !/^[A-Z]{3}$/.test(c)) {
      throw new Error(`${context}: codice nazione non valido "${c}" (serve ISO_A3, es. USA)`);
    }
  }
  if (typeof raw.base_prompt !== 'string' || !raw.base_prompt.trim()) {
    throw new Error(`${context}: il campo base_prompt è obbligatorio`);
  }
  if (raw.countries !== undefined) {
    if (!Array.isArray(raw.countries)) throw new Error(`${context}: countries deve essere un array`);
    for (const c of raw.countries) {
      if (!c || typeof c.code !== 'string' || typeof c.name !== 'string') {
        throw new Error(`${context}: ogni elemento di countries richiede {code, name, color?}`);
      }
    }
  }
  if (raw.country_colors !== undefined) {
    if (!raw.country_colors || typeof raw.country_colors !== 'object' || Array.isArray(raw.country_colors)) {
      throw new Error(`${context}: country_colors deve essere un oggetto { "USA": "#RRGGBB" }`);
    }
    for (const [code, color] of Object.entries(raw.country_colors)) {
      if (!/^[A-Z]{3}$/.test(code)) {
        throw new Error(`${context}: country_colors — codice nazione non valido "${code}" (serve ISO_A3)`);
      }
      if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) {
        throw new Error(`${context}: country_colors["${code}"] deve essere un colore tipo "#RRGGBB"`);
      }
    }
  }
  if (raw.prompts !== undefined) {
    if (!raw.prompts || typeof raw.prompts !== 'object' || Array.isArray(raw.prompts)) {
      throw new Error(`${context}: prompts deve essere un oggetto { "<meccanica>": "<testo del prompt>" }`);
    }
    for (const [mechanic, text] of Object.entries(raw.prompts)) {
      if (typeof text !== 'string' || !text.trim()) {
        throw new Error(`${context}: prompts["${mechanic}"] deve essere una stringa non vuota`);
      }
    }
  }
  if (raw.map_detail !== undefined && !isMapDetail(raw.map_detail)) {
    throw new Error(`${context}: map_detail deve essere "nations", "grouped" o "full"`);
  }
  const grouping = typeof raw.map_grouping === 'string' ? raw.map_grouping.trim() : raw.map_grouping;
  if (grouping !== undefined && grouping !== '' && !isMapGrouping(grouping)) {
    throw new Error(`${context}: map_grouping deve essere il nome di una proprietà GeoJSON (lettere, cifre, _ . -)`);
  }
  // Whitelist rigida: solo le mappe native note. Un id libero sarebbe un path
  // traversal (il file verrebbe risolto dal nome), quindi va rifiutato.
  const mapBase = typeof raw.map_base === 'string' ? raw.map_base.trim() : raw.map_base;
  if (mapBase !== undefined && mapBase !== '' && !isNativeMapId(mapBase)) {
    throw new Error(`${context}: map_base non è una mappa nativa valida (standard, modern_world_provinces, pax_modern_provinces)`);
  }
  if (raw.map_identity !== undefined && raw.map_identity !== 'map-identity.json') {
    throw new Error(`${context}: map_identity deve essere "map-identity.json"`);
  }
  if (raw.identity_variant !== undefined && raw.identity_variant !== 'alternative') {
    throw new Error(`${context}: identity_variant ammette solo "alternative"`);
  }
  if (raw.identity_variant === 'alternative' && raw.map_identity !== undefined) {
    throw new Error(`${context}: una variante alternativa non può dichiarare il registro storico`);
  }
  return {
    id: raw.id,
    name: raw.name,
    description: typeof raw.description === 'string' ? raw.description : '',
    start_date: typeof raw.start_date === 'string' ? raw.start_date : '1951-01-01',
    country_codes: raw.country_codes,
    base_prompt: raw.base_prompt,
    historical_accuracy: typeof raw.historical_accuracy === 'number' ? raw.historical_accuracy : undefined,
    countries: raw.countries,
    country_colors: raw.country_colors,
    prompts: raw.prompts,
    map_detail: normalizeMapDetail(raw.map_detail),
    fixture: raw.fixture === true,
    map_grouping: normalizeMapGrouping(grouping),
    map_base: normalizeMapBase(mapBase),
    ...(raw.map_identity ? { map_identity: 'map-identity.json' as const } : {}),
    ...(raw.identity_variant === 'alternative' ? { identity_variant: 'alternative' as const } : {}),
    author: typeof raw.author === 'string' ? raw.author : undefined,
    version: typeof raw.version === 'string' ? raw.version : undefined,
  };
}

export function loadPresetFromDirectory(dir: string): PresetPackage | null {
  const presetPath = path.join(dir, 'preset.json');
  if (!fs.existsSync(presetPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(presetPath, 'utf-8'));
    const base = validatePresetJson(raw, presetPath);
    return {
      ...base,
      simulation_rules: readOptionalText(dir, 'rules.md'),
      lore: readOptionalText(dir, 'lore.md'),
      storylines: readOptionalStorylines(dir),
      has_custom_map: fs.existsSync(path.join(dir, 'map.geojson')),
      flags: listFlags(dir),
      source: 'preset',
    };
  } catch (e: any) {
    console.warn('[PresetLoader] Пропускаю битый пресет', dir, '-', e.message);
    return null;
  }
}

function loadLegacy(id: string): PresetPackage | null {
  const p = path.join(LEGACY_TEMPLATES_DIR, `${id}.json`);
  if (!fs.existsSync(p)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf-8'));
    let codes = raw.country_codes ?? [];
    // Легаси-формат: country_codes может быть строкой "['USA', ...]"
    if (typeof codes === 'string') {
      codes = codes.replace(/'/g, '"');
      codes = JSON.parse(codes);
    }
    const base = validatePresetJson({ ...raw, country_codes: codes }, p);
    return { ...base, has_custom_map: false, flags: [], source: 'legacy' };
  } catch (e: any) {
    console.warn('[PresetLoader] Пропускаю битый легаси-шаблон', p, '-', e.message);
    return null;
  }
}

/** Загрузить пресет по id: сначала пакет из data/presets, потом легаси. */
export function loadPreset(id: string): PresetPackage | null {
  if (!PRESET_ID_RE.test(id)) return null;
  const fromDir = loadPresetFromDirectory(path.join(PRESETS_DIR, id));
  if (fromDir) return fromDir;
  return loadLegacy(id);
}

/**
 * Elenco dei **mondi giocabili**: pacchetti + template legacy (il pacchetto vince
 * a parità di id).
 *
 * P01 — le **fixture tecniche** sono escluse: esistono per i test, non
 * rappresentano un periodo storico e non sono a province complete, quindi non
 * vanno offerte al giocatore. Restano caricabili con `loadPreset`, che è ciò che
 * serve ai test. Il marcatore vive nel `preset.json` (`"fixture": true`).
 */
export function listPlayablePresets(): PresetPackage[] {
  return listPresets().filter(preset => preset.fixture !== true);
}

/** Tutti i preset, fixture comprese: uso interno e test. */
export function listPresets(): PresetPackage[] {
  const byId = new Map<string, PresetPackage>();

  try {
    if (fs.existsSync(LEGACY_TEMPLATES_DIR)) {
      for (const f of fs.readdirSync(LEGACY_TEMPLATES_DIR)) {
        if (!f.endsWith('.json')) continue;
        const p = loadLegacy(f.slice(0, -5));
        if (p) byId.set(p.id, p);
      }
    }
  } catch (e) { console.warn('[PresetLoader] Ошибка чтения легаси-шаблонов:', e); }

  try {
    if (fs.existsSync(PRESETS_DIR)) {
      for (const entry of fs.readdirSync(PRESETS_DIR, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const p = loadPresetFromDirectory(path.join(PRESETS_DIR, entry.name));
        if (p) byId.set(p.id, p);
      }
    }
  } catch (e) { console.warn('[PresetLoader] Ошибка чтения пресетов:', e); }

  return Array.from(byId.values());
}

/** Кастомная карта пресета (map.geojson) или null. */
export function loadPresetMap(id: string, directory?: string): any | null {
  if (!PRESET_ID_RE.test(id)) return null;
  const p = path.join(directory ?? path.join(PRESETS_DIR, id), 'map.geojson');
  try {
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch (e: any) {
    console.warn('[PresetLoader] Битый map.geojson у пресета', id, '-', e.message);
  }
  return null;
}

/** Абсолютный путь к файлу флага пресета (для отдачи через sendFile). */
export function getPresetFlagPath(id: string, filename: string, directory?: string): string | null {
  if (!PRESET_ID_RE.test(id)) return null;
  // Защита от traversal: имя файла без каталогов
  const safe = path.basename(filename);
  if (!/^[A-Za-z0-9_-]+\.(svg|png)$/i.test(safe)) return null;
  const p = path.join(directory ?? path.join(PRESETS_DIR, id), 'flags', safe);
  return fs.existsSync(p) ? p : null;
}
