/**
 * World Story — nomi di presentazione (Task C, P2 Italia 2000)
 * ===========================================================
 * La mappa e la diplomazia leggono nomi che arrivano dal dataset (Pax, preset,
 * salvataggi) e dal registro dei paesi. Alcuni sono in inglese o sono refusi.
 * Qui si traducono **solo le etichette che il giocatore legge**: ISO, `name`,
 * coordinate canoniche, ID e chiavi di ricerca restano quelli del motore.
 *
 * Regole deliberatamente strette:
 *  - corrispondenza esatta (dopo `trim` e minuscole), mai fuzzy;
 *  - per i luoghi serve il paese ISO: «Rome» in `USA` resta la città americana,
 *    non diventa Roma;
 *  - per le politie il codice deve essere coerente con l'alias: un nome
 *    storico curato («Regno d'Italia», «Repubblica Francese») non viene toccato;
 *  - «Togoland» è un nome storico autoriale, non un refuso da correggere.
 */

const PLACE_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  // Città italiane scritte in inglese nel dataset Pax, più i refusi noti.
  ITA: Object.freeze({
    rome: 'Roma',
    turin: 'Torino',
    milan: 'Milano',
    florence: 'Firenze',
    naples: 'Napoli',
    venice: 'Venezia',
    genoa: 'Genova',
    geona: 'Genova',
    udin: 'Udine',
    udine: 'Udine',
    'udine/udin': 'Udine',
    'maniago/mania': 'Maniago',
  }),
  // Refusi di provincia del mondo Pax moderno (nessun nome storico qui).
  GNB: Object.freeze({
    'guinea bissue': 'Guinea-Bissau',
    'guinea bissau': 'Guinea-Bissau',
  }),
  SLE: Object.freeze({
    'sierre leone': 'Sierra Leone',
    'sierra leone': 'Sierra Leone',
  }),
});

interface PolityAlias { it: string; iso: string }

const POLITY_ALIASES: Readonly<Record<string, PolityAlias>> = Object.freeze({
  'united states': { it: 'Stati Uniti', iso: 'USA' },
  'united states of america': { it: "Stati Uniti d'America", iso: 'USA' },
  'united kingdom': { it: 'Regno Unito', iso: 'GBR' },
  'great britain': { it: 'Regno Unito', iso: 'GBR' },
  france: { it: 'Francia', iso: 'FRA' },
  germany: { it: 'Germania', iso: 'DEU' },
  italy: { it: 'Italia', iso: 'ITA' },
  spain: { it: 'Spagna', iso: 'ESP' },
  portugal: { it: 'Portogallo', iso: 'PRT' },
  netherlands: { it: 'Paesi Bassi', iso: 'NLD' },
  belgium: { it: 'Belgio', iso: 'BEL' },
  switzerland: { it: 'Svizzera', iso: 'CHE' },
  austria: { it: 'Austria', iso: 'AUT' },
  poland: { it: 'Polonia', iso: 'POL' },
  czechia: { it: 'Cechia', iso: 'CZE' },
  'czech republic': { it: 'Cechia', iso: 'CZE' },
  slovakia: { it: 'Slovacchia', iso: 'SVK' },
  hungary: { it: 'Ungheria', iso: 'HUN' },
  romania: { it: 'Romania', iso: 'ROU' },
  bulgaria: { it: 'Bulgaria', iso: 'BGR' },
  greece: { it: 'Grecia', iso: 'GRC' },
  turkey: { it: 'Turchia', iso: 'TUR' },
  russia: { it: 'Russia', iso: 'RUS' },
  ukraine: { it: 'Ucraina', iso: 'UKR' },
  belarus: { it: 'Bielorussia', iso: 'BLR' },
  sweden: { it: 'Svezia', iso: 'SWE' },
  norway: { it: 'Norvegia', iso: 'NOR' },
  denmark: { it: 'Danimarca', iso: 'DNK' },
  finland: { it: 'Finlandia', iso: 'FIN' },
  ireland: { it: 'Irlanda', iso: 'IRL' },
  japan: { it: 'Giappone', iso: 'JPN' },
  china: { it: 'Cina', iso: 'CHN' },
  india: { it: 'India', iso: 'IND' },
  brazil: { it: 'Brasile', iso: 'BRA' },
  canada: { it: 'Canada', iso: 'CAN' },
  mexico: { it: 'Messico', iso: 'MEX' },
  australia: { it: 'Australia', iso: 'AUS' },
  'south korea': { it: 'Corea del Sud', iso: 'KOR' },
  'north korea': { it: 'Corea del Nord', iso: 'PRK' },
  'saudi arabia': { it: 'Arabia Saudita', iso: 'SAU' },
  iran: { it: 'Iran', iso: 'IRN' },
  iraq: { it: 'Iraq', iso: 'IRQ' },
  israel: { it: 'Israele', iso: 'ISR' },
  egypt: { it: 'Egitto', iso: 'EGY' },
  'south africa': { it: 'Sudafrica', iso: 'ZAF' },
  nigeria: { it: 'Nigeria', iso: 'NGA' },
  kenya: { it: 'Kenya', iso: 'KEN' },
  argentina: { it: 'Argentina', iso: 'ARG' },
  'new zealand': { it: 'Nuova Zelanda', iso: 'NZL' },
  'guinea bissue': { it: 'Guinea-Bissau', iso: 'GNB' },
  'guinea-bissau': { it: 'Guinea-Bissau', iso: 'GNB' },
  'sierre leone': { it: 'Sierra Leone', iso: 'SLE' },
  'sierra leone': { it: 'Sierra Leone', iso: 'SLE' },
});

const normalize = (value: string): string => value.trim().toLowerCase();
const countryKey = (country?: string | null): string => (country || '').trim().toUpperCase();

/** Nome di luogo da mostrare; sconosciuto o senza paese ⇒ invariato. */
export function displayPlaceName(name: string, country?: string | null): string {
  const aliases = PLACE_ALIASES[countryKey(country)];
  if (!aliases) return name;
  return aliases[normalize(name)] ?? name;
}

/**
 * Nome di polity da mostrare. L'alias ha effetto solo se il codice polity
 * coincide con quello atteso: nessuna traduzione dedotta dal solo testo.
 */
export function displayPolityName(name: string, polityId?: string | null): string {
  const alias = POLITY_ALIASES[normalize(name)];
  if (!alias) return name;
  const id = countryKey(polityId);
  return id && id === alias.iso ? alias.it : name;
}
