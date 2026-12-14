/**
 * World Story — nomi autorevoli del mondo (C)
 * ==========================================
 * B2 pubblica, per i mondi nuovi, `world.polityNames` (codice polity → nome
 * canonico) e un `polityName` per regione. La chiave di lettura è però
 * **l'owner effettivo** della regione: dopo un cambio di proprietario (HTTP,
 * SSE, restore) il nome deve seguire l'owner nuovo, non restare quello vecchio
 * scritto nella regione.
 *
 * Questo modulo è il confine unico: normalizza la forma delle regioni (array o
 * record) e applica la mappa autorevole. Non tocca il nome locale della
 * provincia, non riscrive prosa e — se `polityNames` manca — lascia intatto il
 * percorso legacy, riferimento compreso.
 */
import type { Region, World } from '../types';

const clean = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const sameRecord = (a: Record<string, string> | undefined, b: Record<string, string> | undefined): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every(key => b[key] === a[key]);
};

/** Tiene solo le voci stringa non vuote: una mappa malformata non inventa nomi. */
export function sanitizePolityNames(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const names: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const code = clean(key);
    const name = clean(value);
    if (code && name) names[code] = name;
  }
  return Object.keys(names).length > 0 ? names : undefined;
}

/**
 * Nome canonico per un owner. Oltre alla chiave esatta accetta la forma
 * maiuscola (i codici polity sono ISO/Natural Earth in maiuscolo), ma non
 * costruisce sinonimi: se la mappa non conosce l'owner, restituisce `undefined`.
 */
export function authoritativePolityName(
  polityNames: Record<string, string> | null | undefined,
  owner: string | null | undefined,
): string | undefined {
  const code = clean(owner);
  if (!polityNames || !code) return undefined;
  const direct = clean(polityNames[code]);
  if (direct) return direct;
  const upper = clean(polityNames[code.toUpperCase()]);
  return upper || undefined;
}

/**
 * Unisce i nomi del mondo con quelli pubblicati da una risposta strutturata
 * (es. `GET /relationships`). Il server vince; il mondo riempie solo le voci
 * che il server non ha pubblicato. Senza nessuna delle due fonti: `null`, così
 * il chiamante legacy continua a dichiarare l'assenza invece di inventare.
 */
export function combinePolityNames(
  worldPolityNames: Record<string, string> | null | undefined,
  serverNames?: Record<string, string> | null,
): Record<string, string> | null {
  const world = sanitizePolityNames(worldPolityNames);
  const server = sanitizePolityNames(serverNames);
  if (!world && !server) return null;
  return { ...(world ?? {}), ...(server ?? {}) };
}

/** Applica il nome autorevole alla regione; senza nome lascia la regione intatta. */
export function withAuthoritativePolityName(
  region: Region,
  polityNames: Record<string, string> | null | undefined,
): Region {
  const name = authoritativePolityName(polityNames, region.owner);
  if (!name || region.polityName === name) return region;
  return { ...region, polityName: name };
}

/**
 * Normalizza un mondo letto da HTTP/SSE/salvataggio:
 *  - `regions` array → record per ID (come già faceva lo store);
 *  - per ogni regione, `polityName` = nome autorevole dell'owner, se noto;
 *  - `polityNames` ripulito dalle voci non valide;
 *  - se non c'è nulla da cambiare restituisce lo **stesso** oggetto.
 */
export function normalizeGameWorld(world: World, previous?: World | null): World;
export function normalizeGameWorld(world: null, previous?: World | null): null;
export function normalizeGameWorld(world: undefined, previous?: World | null): undefined;
export function normalizeGameWorld(world: World | null | undefined, previous?: World | null): World | null | undefined;
export function normalizeGameWorld(world: World | null | undefined, previous?: World | null): World | null | undefined {
  if (!world) return world;

  const polityNames = sanitizePolityNames(world.polityNames);
  const rawRegions = world.regions as unknown;
  const isArray = Array.isArray(rawRegions);
  const sourceRegions: Region[] = isArray
    ? rawRegions as Region[]
    : rawRegions && typeof rawRegions === 'object'
      ? Object.values(rawRegions as Record<string, Region>)
      : [];

  let nextRegions: World['regions'] | null = isArray
    ? {}
    : rawRegions && typeof rawRegions === 'object'
      ? world.regions
      : null;
  let regionsChanged = isArray;

  for (const region of sourceRegions) {
    if (!region || typeof region !== 'object') continue;
    const before = previous?.id === world.id ? previous.regions[region.id] : undefined;
    const stale = before && before.owner !== region.owner
      && region.polityName === before.polityName && !authoritativePolityName(polityNames, region.owner);
    // I delta parziali riusano il vecchio oggetto e possono conservare il
    // nome dell'ex proprietario. Non lo prestiamo ad autorità sconosciute.
    const sovereign = region.occupation?.sovereignId ?? region.owner;
    const previously = before?.occupation?.sovereignId ?? before?.owner;
    const changedFlag = before && previously !== sovereign && region.flag === before.flag;
    const name = region.occupation && (authoritativePolityName(polityNames, sovereign)
      || region.occupation.sovereignName
      || (previously === sovereign && (before?.occupation?.sovereignName || before?.polityName)));
    let normalized = withAuthoritativePolityName(stale ? { ...region, polityName: undefined } : region, polityNames);
    if (changedFlag) normalized = { ...normalized, flag: sovereign === 'neutral' ? undefined : sovereign };
    if (name && region.occupation && name !== region.occupation.sovereignName) {
      normalized = { ...normalized, occupation: { ...region.occupation, sovereignName: name } };
    }
    if (isArray) {
      if (region.id) nextRegions![region.id] = normalized;
      continue;
    }
    if (normalized !== region) {
      if (!regionsChanged) {
        nextRegions = { ...(rawRegions as Record<string, Region>) };
        regionsChanged = true;
      }
      nextRegions![region.id] = normalized;
    }
  }

  const polityNamesChanged = !sameRecord(world.polityNames, polityNames);
  if (!regionsChanged && !polityNamesChanged) return world;

  return {
    ...world,
    ...(polityNames ? { polityNames } : { polityNames: undefined }),
    ...(nextRegions ? { regions: nextRegions } : {}),
  };
}
