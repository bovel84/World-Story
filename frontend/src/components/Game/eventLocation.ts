import type { Region } from '../../types';
import { displayPlaceName, displayPolityName } from '../../utils/displayNames';

/** Camera hints from canonical geography only. No geocoder or model call. */
export interface EventLocation {
  label: string;
  regionIds: string[];
  center?: [number, number];
}

/** The published event as read: nothing is inferred beyond these fields. */
export interface EventLocationEvent {
  headline: string;
  detail?: string | null;
  /**
   * B1/B2 contract — canonical regions attributed to **this** event by the
   * engine. Optional and additive: a legacy event simply does not have it.
   * Never a whole lot or a guessed place: absent means «unknown».
   */
  regionIds?: readonly string[] | null;
}

type Places = Map<string, EventLocation | null>;
export interface EventLocationIndex {
  places: Places;
  countries: Places;
  maxWords: number;
  /** Canonical identity of every region in the current world (structured refs). */
  regionsById: ReadonlyMap<string, Region>;
}
const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '')
  .toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function buildEventLocationIndex(regions: readonly Region[]): EventLocationIndex {
  const places: Places = new Map();
  const countries: Places = new Map();
  const regionsById = new Map(regions.map(region => [region.id, region]));
  let maxWords = 1;
  // Raw and visible variants are both searchable; the location object is shared
  // so the camera identity never depends on which spelling the prose used.
  const register = (map: Places, key: string, location: EventLocation | null) => {
    if (key.length < 3) return;
    maxWords = Math.max(maxWords, key.split(' ').length);
    if (location === null) { map.set(key, null); return; }
    if (!map.has(key)) { map.set(key, location); return; }
    const previous = map.get(key);
    // Homonymous towns/provinces must not silently pick an arbitrary country.
    if (!previous || previous.regionIds[0] !== location.regionIds[0]) map.set(key, null);
  };
  const addPlace = (name: string, region: Region, center?: [number, number]) => {
    const country = region.flag || region.owner;
    const location: EventLocation = {
      label: displayPlaceName(name, country), regionIds: [region.id], ...(center ? { center } : {}),
    };
    register(places, normalize(name), location);
    const visible = normalize(location.label);
    if (visible !== normalize(name)) register(places, visible, location);
  };
  for (const region of regions) {
    if (!region.polityName || normalize(region.name) !== normalize(region.polityName)) {
      addPlace(region.name, region);
    }
    for (const object of region.objects ?? []) {
      if (!['city', 'capital', 'port'].includes(object.type)) continue;
      const center: [number, number] | undefined = Number.isFinite(object.lng) && Number.isFinite(object.lat)
        && Math.abs(object.lng!) <= 180 && Math.abs(object.lat!) <= 90 ? [object.lng!, object.lat!] : undefined;
      addPlace(object.name, region, center);
    }
  }
  // Countries are aggregated per canonical polity name: the same country must
  // never focus a silent subset, and a conflicting owner disables the name.
  const countryLocations = new Map<string, EventLocation | null>();
  const countryOwners = new Map<string, string>();
  for (const region of regions) {
    if (!region.polityName || !region.owner || region.owner === 'neutral') continue;
    const key = normalize(region.polityName);
    const merged = countryLocations.get(key);
    // Already conflicting: the name stays disabled, no later region resurrects it.
    if (merged === null) continue;
    if (countryOwners.has(key) && countryOwners.get(key) !== region.owner) {
      countryLocations.set(key, null);
      continue;
    }
    countryOwners.set(key, region.owner);
    if (merged) merged.regionIds.push(region.id);
    else countryLocations.set(key, { label: displayPolityName(region.polityName, region.owner), regionIds: [region.id] });
  }
  for (const [key, location] of countryLocations) {
    register(countries, key, location);
    if (location) {
      const visible = normalize(location.label);
      if (visible !== key) register(countries, visible, location);
    }
  }
  return { places, countries, maxWords, regionsById };
}

interface PlaceMatch { location: EventLocation | null; located: boolean }

/** Every longest-name match, with a locative marker when the prose has one. */
function collectMatches(text: string, index: EventLocationIndex, kind: 'places' | 'countries'): PlaceMatch[] {
  const map = index[kind];
  const other = kind === 'places' ? index.countries : index.places;
  const words = normalize(text).split(' ').filter(Boolean);
  const matches: PlaceMatch[] = [];
  for (let i = 0; i < words.length; i++) {
    // Longest name wins: South Sudan must never resolve to Sudan.
    for (let length = Math.min(index.maxWords, words.length - i); length > 0; length--) {
      const key = words.slice(i, i + length).join(' ');
      if (!map.has(key) && !other.has(key)) continue;
      if (map.has(key)) {
        const location = map.get(key) ?? null;
        const prefix = words.slice(Math.max(0, i - 4), i).join(' ');
        const located = /(?:^| )(?:a|ad|in|nel|nella|nelle|nei|negli|sul|sulla|presso|verso|lungo|regione di|provincia di|citta di|territorio di|confine con)$/.test(prefix);
        // `null` is the homonym marker: an exact name with no single owner.
        matches.push({ location, located });
      }
      i += length - 1;
      break;
    }
  }
  return matches;
}

/** `undefined` = this tier has no match, keep looking; `null` = two different
 *  placed scenes with equal standing, so no camera target exists. */
function pickScene(matches: readonly PlaceMatch[]): EventLocation | null | undefined {
  if (!matches.length) return undefined;
  if (matches.some(match => match.location === null)) return null;
  const located = matches.filter((match): match is { location: EventLocation; located: boolean } => match.location !== null);
  const regionSets = new Set(located.map(match => [...match.location.regionIds].sort().join('|')));
  if (regionSets.size > 1) return null;
  return located[0].location;
}

function findLegacyPlace(headline: string, lead: string, index: EventLocationIndex): EventLocation | null {
  const headlinePlaces = collectMatches(headline, index, 'places');
  const leadPlaces = collectMatches(lead, index, 'places');
  const headlineCountries = collectMatches(headline, index, 'countries');
  const leadCountries = collectMatches(lead, index, 'countries');

  // 1. Un luogo con marcatore locativo è la scena, anche quando il titolo apre
  //    con un attore straniero. Titolo e occhiello contano insieme: due scene
  //    esplicite diverse sono un'ambiguità, non una preferenza di riga.
  const locatedPlace = pickScene([...headlinePlaces, ...leadPlaces].filter(match => match.located));
  if (locatedPlace !== undefined) return locatedPlace;
  // 2. Un paese con marcatore è una scena dichiarata: vince sull'attore senza
  //    marcatore («Parigi annuncia novità in Italia» è in Italia).
  const locatedCountry = pickScene([...headlineCountries, ...leadCountries].filter(match => match.located));
  if (locatedCountry !== undefined) return locatedCountry;
  // 3. Senza marcatore la riga principale ha la precedenza; due luoghi nella
  //    stessa riga restano ambigui.
  const headlinePlace = pickScene(headlinePlaces);
  if (headlinePlace !== undefined) return headlinePlace;
  const leadPlace = pickScene(leadPlaces);
  if (leadPlace !== undefined) return leadPlace;
  const headlineCountry = pickScene(headlineCountries);
  if (headlineCountry !== undefined) return headlineCountry;
  return pickScene(leadCountries) ?? null;
}

/** Same visible labels as the rest of the map, never a raw engine spelling. */
function attributedLabel(regionIds: readonly string[], index: EventLocationIndex): string {
  const regions = regionIds.map(id => index.regionsById.get(id)!);
  const first = regions[0];
  const country = first.flag || first.owner;
  if (regions.length === 1) return displayPlaceName(first.name, country);
  const samePolity = regions.every(region => region.owner === first.owner
    && (region.polityName ?? '') === (first.polityName ?? ''));
  if (samePolity && first.polityName) return displayPolityName(first.polityName, first.owner);
  return displayPlaceName(first.name, country);
}

/**
 * Resolve the scene of **one** disclosed event.
 *
 * Priority: canonical `regionIds` published for this event (all-or-nothing,
 * validated against the current world), then an exact and unambiguous legacy
 * place in the prose. No actor inference, no whole-lot attribution, no
 * coordinates invented from text.
 *
 * An explicit `regionIds` field is a declaration of the engine: a missing list
 * (`undefined`/`null`) means «no proof for this event», while an empty or
 * malformed list means «no valid attribution» and must fail closed. The backend
 * omits the field for legacy events, so the prose fallback stays available
 * exactly where it is legitimate.
 */
export function resolveEventLocation(
  event: EventLocationEvent | null | undefined,
  index: EventLocationIndex,
): EventLocation | null {
  if (!event) return null;
  const attributed = event.regionIds;
  if (attributed !== undefined && attributed !== null) {
    // All-or-nothing at runtime too: one non-canonical element means the whole
    // attribution is untrustworthy, never a silently reduced territory.
    if (!Array.isArray(attributed) || !attributed.length) return null;
    if (!attributed.every(id => typeof id === 'string' && id.length > 0)) return null;
    const regionIds = [...new Set(attributed)];
    if (regionIds.some(id => !index.regionsById.has(id))) return null;
    // La scena del titolo (città/provincia esplicita) vince sugli effetti
    // altrove: l'evento «Baghdad sfida…» può mobilitare Washington, ma la
    // mappa e il chip devono restare a Baghdad. Solo un luogo, non un attore
    // Paese, e solo quando la scena non è già compresa nell'attribuzione.
    const headlinePlace = pickScene(collectMatches(event.headline ?? '', index, 'places'));
    if (headlinePlace && !headlinePlace.regionIds.some(id => regionIds.includes(id))) {
      return headlinePlace;
    }
    return { label: attributedLabel(regionIds, index), regionIds };
  }
  const lead = event.detail?.split(/[.!?\n]/, 1)[0] ?? '';
  return findLegacyPlace(event.headline, lead, index);
}
