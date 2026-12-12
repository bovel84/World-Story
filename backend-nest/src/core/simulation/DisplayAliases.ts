/**
 * World Story — alias di **presentazione** per Forze (Task E)
 * ==========================================================
 * Il dataset della mappa e gli identificativi di partita restano la fonte
 * canonica: qui si traducono soltanto le etichette che il giocatore legge.
 *
 * Regole:
 *  - match esatto, senza distinzione di maiuscole, dopo `trim()`;
 *  - un nome non conosciuto torna **com'è** (mai inventare una traduzione);
 *  - nessun ID, nessun `regionId`, nessun salvataggio viene toccato: gli alias
 *    si applicano solo alla proiezione di lettura.
 */

/** Sedi scritte in inglese o refusi noti del dataset → forma italiana. */
export const PLACE_DISPLAY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  turin: 'Torino',
  rome: 'Roma',
  florence: 'Firenze',
  genoa: 'Genova',
  geona: 'Genova',
  milan: 'Milano',
  naples: 'Napoli',
  venice: 'Venezia',
  udin: 'Udine',
  udine: 'Udine',
  'udine/udin': 'Udine',
  'maniago/mania': 'Maniago',
});

/** Risorse naturali note: id o etichetta inglese → etichetta italiana. */
export const RESOURCE_DISPLAY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  oil: 'Petrolio',
  gas: 'Gas naturale',
  coal: 'Carbone',
  iron: 'Ferro',
  copper: 'Rame',
  bauxite: 'Bauxite',
  uranium: 'Uranio',
  gold: 'Oro',
  diamonds: 'Diamanti',
  lithium: 'Litio',
  rare_earths: 'Terre rare',
  timber: 'Legname',
  fertile_land: 'Terra fertile',
  fisheries: 'Pesca',
  water: 'Acqua dolce',
});

const key = (value: string): string => value.trim().toLowerCase().replace(/[\s-]+/g, '_');

/**
 * La sede ha un alias di presentazione conosciuto? (per l'ordinamento del seed)
 * Riconosce sia la forma inglese/refuso (`Rome`, `Geona`) sia la forma
 * italiana canonica (`Roma`, `Genova`): entrambe sono la stessa sede.
 */
export function hasPlaceAlias(name?: string | null): boolean {
  if (name == null) return false;
  if (PLACE_DISPLAY_ALIASES[key(name)] !== undefined) return true;
  const normalized = name.trim().toLowerCase();
  return Object.values(PLACE_DISPLAY_ALIASES).some(alias => alias.toLowerCase() === normalized);
}

/** Nome di sede da mostrare; `null` resta `null`, l'ignoto resta intatto. */
export function displayPlaceName(name?: string | null): string | null {
  if (name == null) return null;
  const trimmed = name.trim();
  if (trimmed === '') return name;
  return PLACE_DISPLAY_ALIASES[key(trimmed)] ?? trimmed;
}

/** Nome di risorsa da mostrare; accetta id (`oil`), maiuscole (`OIL`) e l'italiano. */
export function displayResourceName(name?: string | null): string | null {
  if (name == null) return null;
  const trimmed = name.trim();
  if (trimmed === '') return name;
  const alias = RESOURCE_DISPLAY_ALIASES[key(trimmed)];
  if (alias) return alias;
  const italian = Object.values(RESOURCE_DISPLAY_ALIASES)
    .find(label => label.toLowerCase() === trimmed.toLowerCase());
  return italian ?? trimmed;
}
