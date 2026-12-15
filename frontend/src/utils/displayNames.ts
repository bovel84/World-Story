/**
 * World Story — nomi di presentazione (Task A: nomi mostrati di paesi e luoghi)
 * ===========================================================
 * La mappa e la diplomazia leggono nomi che arrivano dai dataset (Pax, preset,
 * salvataggi) e dal registro dei paesi. Alcuni sono in inglese, in un'altra
 * lingua o sono refusi. Qui si traducono **solo le etichette che il giocatore
 * legge**: ISO, `name`, coordinate canoniche, ID e chiavi di ricerca restano
 * quelli del motore.
 *
 * Regole deliberate (verificate una per una sui file sorgente):
 *  - corrispondenza esatta (dopo normalizzazione di apostrofi e spazi), mai
 *    fuzzy;
 *  - ogni alias di polity vale solo se il codice accompagnato nella sorgente è
 *    quello dell'alias: «Georgia» sotto `USA` resta lo stato americano;
 *  - ogni alias di luogo vale solo per il paese indicato: «Rome» in `USA`
 *    resta la città americana, non diventa Roma;
 *  - i nomi storici o autoriali («Regno d'Italia», «Repubblica Francese»,
 *    «Togoland») e i toponimi storicamente datati o le traslitterazioni
 *    moderne («Nur-Sultan», «Kyiv») non vengono riscritti.
 */

interface PolityAlias { it: string; iso: string }

const normalize = (value: string): string => value
  // Apostrofo tipografico e ASCII sono lo stesso nome («Côte d’Ivoire»).
  .replace(/[\u2018\u2019]/g, "'")
  // Spazi ripetuti sono refusi di formattazione («Washington,  D.C.»).
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();

const countryKey = (country?: string | null): string => (country ?? '').trim().toUpperCase();

/**
 * Nome inglese → nome italiano, valido **solo** per il codice indicato.
 * Due famiglie di codici convivono nelle sorgenti e restano distinte:
 *  - ISO 3166-1 alpha-3 di `data/countries.json` (usato come `polityName`
 *    nei mondi provinciali) e di `data/geojson/capitals.json`;
 *  - codici Natural Earth della mappa Pax (`preset.json` e
 *    `data/geojson/countries.geojson`: es. `SDS` per il Sud Sudan).
 */
const POLITY_ALIASES: Readonly<Record<string, PolityAlias>> = Object.freeze({
  // Registro ISO (`data/countries.json`) e nomi principali.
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
  poland: { it: 'Polonia', iso: 'POL' },
  'czech republic': { it: 'Cechia', iso: 'CZE' },
  czechia: { it: 'Cechia', iso: 'CZE' },
  slovakia: { it: 'Slovacchia', iso: 'SVK' },
  hungary: { it: 'Ungheria', iso: 'HUN' },
  greece: { it: 'Grecia', iso: 'GRC' },
  turkey: { it: 'Turchia', iso: 'TUR' },
  cyprus: { it: 'Cipro', iso: 'CYP' },
  'n. cyprus': { it: 'Cipro Nord', iso: 'CYN' },
  ukraine: { it: 'Ucraina', iso: 'UKR' },
  belarus: { it: 'Bielorussia', iso: 'BLR' },
  croatia: { it: 'Croazia', iso: 'HRV' },
  'bosnia and herzegovina': { it: 'Bosnia ed Erzegovina', iso: 'BIH' },
  'bosnia and herz.': { it: 'Bosnia ed Erzegovina', iso: 'BIH' },
  'north macedonia': { it: 'Macedonia del Nord', iso: 'MKD' },
  lithuania: { it: 'Lituania', iso: 'LTU' },
  latvia: { it: 'Lettonia', iso: 'LVA' },
  iceland: { it: 'Islanda', iso: 'ISL' },
  denmark: { it: 'Danimarca', iso: 'DNK' },
  norway: { it: 'Norvegia', iso: 'NOR' },
  sweden: { it: 'Svezia', iso: 'SWE' },
  finland: { it: 'Finlandia', iso: 'FIN' },
  ireland: { it: 'Irlanda', iso: 'IRL' },
  luxembourg: { it: 'Lussemburgo', iso: 'LUX' },
  azerbaijan: { it: 'Azerbaigian', iso: 'AZE' },
  egypt: { it: 'Egitto', iso: 'EGY' },
  libya: { it: 'Libia', iso: 'LBY' },
  morocco: { it: 'Marocco', iso: 'MAR' },
  ethiopia: { it: 'Etiopia', iso: 'ETH' },
  cameroon: { it: 'Camerun', iso: 'CMR' },
  mozambique: { it: 'Mozambico', iso: 'MOZ' },
  'ivory coast': { it: "Costa d'Avorio", iso: 'CIV' },
  'côte d\'ivoire': { it: "Costa d'Avorio", iso: 'CIV' },
  'dr congo': { it: 'Repubblica Democratica del Congo', iso: 'COD' },
  'dem. rep. congo': { it: 'Repubblica Democratica del Congo', iso: 'COD' },
  'republic of congo': { it: 'Repubblica del Congo', iso: 'COG' },
  'central african republic': { it: 'Repubblica Centrafricana', iso: 'CAF' },
  'central african rep.': { it: 'Repubblica Centrafricana', iso: 'CAF' },
  'equatorial guinea': { it: 'Guinea Equatoriale', iso: 'GNQ' },
  'eq. guinea': { it: 'Guinea Equatoriale', iso: 'GNQ' },
  'south sudan': { it: 'Sud Sudan', iso: 'SSD' },
  // La mappa Pax usa il codice Natural Earth `SDS`, non l'ISO `SSD`.
  's. sudan': { it: 'Sud Sudan', iso: 'SDS' },
  'sierre leone': { it: 'Sierra Leone', iso: 'SLE' },
  'guinea bissue': { it: 'Guinea-Bissau', iso: 'GNB' },
  'dominican republic': { it: 'Repubblica Dominicana', iso: 'DOM' },
  'dominican rep.': { it: 'Repubblica Dominicana', iso: 'DOM' },
  'east timor': { it: 'Timor Est', iso: 'TLS' },
  'timor-leste': { it: 'Timor Est', iso: 'TLS' },
  'cabo verde': { it: 'Capo Verde', iso: 'CPV' },
  'são tomé and principe': { it: 'São Tomé e Príncipe', iso: 'STP' },
  'solomon islands': { it: 'Isole Salomone', iso: 'SLB' },
  'solomon is.': { it: 'Isole Salomone', iso: 'SLB' },
  'trinidad and tobago': { it: 'Trinidad e Tobago', iso: 'TTO' },
  'united arab emirates': { it: 'Emirati Arabi Uniti', iso: 'ARE' },
  bahrain: { it: 'Bahrein', iso: 'BHR' },
  jordan: { it: 'Giordania', iso: 'JOR' },
  lebanon: { it: 'Libano', iso: 'LBN' },
  syria: { it: 'Siria', iso: 'SYR' },
  israel: { it: 'Israele', iso: 'ISR' },
  palestine: { it: 'Palestina', iso: 'PSE' },
  'saudi arabia': { it: 'Arabia Saudita', iso: 'SAU' },
  'south korea': { it: 'Corea del Sud', iso: 'KOR' },
  'north korea': { it: 'Corea del Nord', iso: 'PRK' },
  japan: { it: 'Giappone', iso: 'JPN' },
  china: { it: 'Cina', iso: 'CHN' },
  thailand: { it: 'Thailandia', iso: 'THA' },
  cambodia: { it: 'Cambogia', iso: 'KHM' },
  philippines: { it: 'Filippine', iso: 'PHL' },
  maldives: { it: 'Maldive', iso: 'MDV' },
  macau: { it: 'Macao', iso: 'MAC' },
  brazil: { it: 'Brasile', iso: 'BRA' },
  mexico: { it: 'Messico', iso: 'MEX' },
  'new zealand': { it: 'Nuova Zelanda', iso: 'NZL' },
  'south africa': { it: 'Sudafrica', iso: 'ZAF' },
  vatican: { it: 'Città del Vaticano', iso: 'VAT' },
  // Etichette abbreviate Natural Earth (`pax_modern_provinces/preset.json`,
  // riusate da `data/geojson/countries.geojson` come `nameEn`).
  greenland: { it: 'Groenlandia', iso: 'GRL' },
  'new caledonia': { it: 'Nuova Caledonia', iso: 'NCL' },
  'fr. polynesia': { it: 'Polinesia Francese', iso: 'PYF' },
  'cook is.': { it: 'Isole Cook', iso: 'COK' },
  'faeroe is.': { it: 'Isole Fær Øer', iso: 'FRO' },
  'falkland is.': { it: 'Isole Falkland', iso: 'FLK' },
  'marshall is.': { it: 'Isole Marshall', iso: 'MHL' },
  'pitcairn is.': { it: 'Isole Pitcairn', iso: 'PCN' },
  'n. mariana is.': { it: 'Isole Marianne Settentrionali', iso: 'MNP' },
  'american samoa': { it: 'Samoa Americane', iso: 'ASM' },
  'st. kitts and nevis': { it: 'Saint Kitts e Nevis', iso: 'KNA' },
  'st. vin. and gren.': { it: 'Saint Vincent e Grenadine', iso: 'VCT' },
  'st. pierre and miquelon': { it: 'Saint-Pierre e Miquelon', iso: 'SPM' },
  'wallis and futuna is.': { it: 'Wallis e Futuna', iso: 'WLF' },
  'antigua and barb.': { it: 'Antigua e Barbuda', iso: 'ATG' },
  'saint lucia': { it: 'Santa Lucia', iso: 'LCA' },
  'saint helena': { it: "Sant'Elena", iso: 'SHN' },
  'w. sahara': { it: 'Sahara Occidentale', iso: 'SAH' },
  's. geo. and the is.': { it: 'Georgia del Sud e Isole Sandwich Australi', iso: 'SGS' },
  'fr. s. antarctic lands': { it: 'Terre Australi e Antartiche Francesi', iso: 'ATF' },
  'br. indian ocean ter.': { it: "Territorio Britannico dell'Oceano Indiano", iso: 'IOT' },
  'isle of man': { it: 'Isola di Man', iso: 'IMN' },
  antarctica: { it: 'Antartide', iso: 'ATA' },
  yugoslavia: { it: 'Jugoslavia', iso: 'YUG' },
});

// Opere e luoghi del Vaticano arrivati in inglese dagli asset Pax. Sono nomi
// unici dello Stato pontificio: valgono sia per VAT sia per la provincia
// «Vatican» che la mappa cataloga sotto ITA.
const VATICAN_PLACES: Readonly<Record<string, string>> = Object.freeze({
  'vatican city': 'Città del Vaticano',
  'apostolic palace': 'Palazzo Apostolico',
  'pontifical academy of sciences': 'Pontificia Accademia delle Scienze',
  "saint peter's square": 'Piazza San Pietro',
  'vatican city state court': 'Tribunale dello Stato della Città del Vaticano',
  "saint peter's basilica": 'Basilica di San Pietro',
  "saint charles's palace": 'Palazzo di San Carlo',
  'vatican city heliport': 'Eliporto della Città del Vaticano',
  'vatican city train station': 'Stazione ferroviaria della Città del Vaticano',
  'vatican museums': 'Musei Vaticani',
  'vatican city main entrance': 'Ingresso principale della Città del Vaticano',
  'church of st. stephen of the abyssinians': 'Chiesa di Santo Stefano degli Abissini',
  'vatican city sacristy': 'Sagrestia della Città del Vaticano',
  'the house of saint martha': 'Casa di Santa Marta',
  'vatican gardens': 'Giardini Vaticani',
});

/**
 * Località per paese. Le chiavi sono i nomi **così come compaiono** negli
 * asset mostrati sulla mappa:
 *  - `map.geojson` Pax (province e etichette di regione): «Padua», «Geona»;
 *  - `data/geojson/capitals.json` (segnaposto capitale): «Paris», «København»;
 *  - `data/geojson/cities.json` (città): refusi come «Pnomh Penh».
 * Il nome italiano di un esonimo è comprovato da `cities.json`: stessa città,
 * stesse coordinate, nome italiano (es. Paris/Parigi, London/Londra).
 */
const PLACE_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  ITA: Object.freeze({
    ...VATICAN_PLACES,
    rome: 'Roma',
    turin: 'Torino',
    milan: 'Milano',
    florence: 'Firenze',
    naples: 'Napoli',
    venice: 'Venezia',
    genoa: 'Genova',
    geona: 'Genova',
    udine: 'Udine',
    udin: 'Udine',
    'udine/udin': 'Udine',
    'maniago/mania': 'Maniago',
    maniago: 'Maniago',
    // Altre province italiane etichettate in inglese da `map.geojson` Pax.
    padua: 'Padova',
    mantua: 'Mantova',
    syracuse: 'Siracusa',
    vatican: 'Vaticano',
  }),
  // Refusi di provincia del mondo Pax moderno (nessun nome storico qui).
  // `map.geojson` scrive «Guinea Bissue» (GNB) e «Sierre Leone» (SLE).
  GNB: Object.freeze({
    'guinea bissue': 'Guinea-Bissau',
    'guinea bissau': 'Guinea-Bissau',
  }),
  SLE: Object.freeze({
    'sierre leone': 'Sierra Leone',
    'sierra leone': 'Sierra Leone',
  }),
  // Refusi comprovati: il nome canonico esiste negli stessi asset.
  CHN: Object.freeze({ beijing: 'Pechino', shenzen: 'Shenzhen' }),
  KHM: Object.freeze({ 'pnomh penh': 'Phnom Penh' }),
  // Entrambe le grafie presenti negli asset sono la stessa città: map.geojson
  // pax scrive «Sana a», capitals.json «Sanaa»; cities.json dà «Sana'a».
  YEM: Object.freeze({ 'sana a': "Sana'a", sanaa: "Sana'a" }),
  USA: Object.freeze({ 'washington, d.c.': 'Washington' }),
  ARE: Object.freeze({ 'dubaï': 'Dubai' }),
  GTM: Object.freeze({ 'guatemala city': 'Città del Guatemala' }),
  VAT: VATICAN_PLACES,
  // Esonimi inglesi delle capitali (capitals.json ↔ cities.json).
  ARM: Object.freeze({ yerevan: 'Erevan' }),
  BEL: Object.freeze({ brussels: 'Bruxelles' }),
  CHL: Object.freeze({ santiago: 'Santiago del Cile' }),
  CUB: Object.freeze({ havana: "L'Avana" }),
  CZE: Object.freeze({ prague: 'Praga' }),
  DEU: Object.freeze({ berlin: 'Berlino' }),
  DNK: Object.freeze({ 'københavn': 'Copenaghen' }),
  DZA: Object.freeze({ algiers: 'Algeri' }),
  EGY: Object.freeze({ cairo: 'Il Cairo' }),
  ETH: Object.freeze({ 'addis ababa': 'Addis Abeba' }),
  FRA: Object.freeze({ paris: 'Parigi' }),
  GBR: Object.freeze({ london: 'Londra' }),
  GRC: Object.freeze({ athens: 'Atene' }),
  HRV: Object.freeze({ zagreb: 'Zagabria' }),
  IDN: Object.freeze({ jakarta: 'Giacarta' }),
  IND: Object.freeze({ 'new delhi': 'Nuova Delhi' }),
  IRL: Object.freeze({ dublin: 'Dublino' }),
  IRN: Object.freeze({ tehran: 'Teheran' }),
  ISR: Object.freeze({ jerusalem: 'Gerusalemme' }),
  KOR: Object.freeze({ seoul: 'Seul' }),
  KWT: Object.freeze({ 'kuwait city': 'Città del Kuwait' }),
  MEX: Object.freeze({ 'mexico city': 'Città del Messico' }),
  // «Città di Panama»: «Panama» da solo è il paese e non deve collidere con
  // l'alias della località nel ripiego testuale di eventLocation.
  PAN: Object.freeze({ 'panama city': 'Città di Panama' }),
  POL: Object.freeze({ warsaw: 'Varsavia' }),
  PRT: Object.freeze({ lisbon: 'Lisbona' }),
  ROU: Object.freeze({ bucharest: 'Bucarest' }),
  RUS: Object.freeze({ moscow: 'Mosca' }),
  SAU: Object.freeze({ riyadh: 'Riyad' }),
  SDN: Object.freeze({ khartoum: 'Khartum' }),
  SRB: Object.freeze({ belgrade: 'Belgrado' }),
  SVN: Object.freeze({ ljubljana: 'Lubiana' }),
  SWE: Object.freeze({ stockholm: 'Stoccolma' }),
  SYR: Object.freeze({ damascus: 'Damasco' }),
  TTO: Object.freeze({ 'port-of-spain': 'Porto di Spagna' }),
  TUN: Object.freeze({ tunis: 'Tunisi' }),
});

/** Nome di presentazione di una polity: l'ISO/ID non cambia mai. */
export function displayPolityName(name: string, polityId?: string | null): string {
  const raw = (name ?? '').trim();
  if (!raw) return raw;
  const alias = POLITY_ALIASES[normalize(raw)];
  if (!alias) return raw;
  // Senza l'evidenza del codice l'alias non si applica: lo stesso nome può
  // essere un omonimo o un'entità storica di un altro paese.
  return countryKey(polityId) === alias.iso ? alias.it : raw;
}

/** Nome di presentazione di una località; il paese è la chiave dell'alias. */
export function displayPlaceName(name: string, country?: string | null): string {
  const raw = (name ?? '').trim();
  if (!raw) return raw;
  const aliases = PLACE_ALIASES[countryKey(country)];
  if (!aliases) return raw;
  return aliases[normalize(raw)] ?? raw;
}
