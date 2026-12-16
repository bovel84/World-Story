/**
 * Bandiere emoji — un solo punto di verità.
 * Regola: si mostra una bandiera solo quando il codice è nella mappa dei codici
 * ISO noti (o il nome è un paese noto); per Vaticano e San Marino, che nella
 * mappa possono arrivare con il codice dell'Italia, vale il nome del luogo.
 * Per tutto il resto nessuna bandiera: mai un segnaposto o tre lettere.
 */
export const ISO3_TO_ISO2: Readonly<Record<string, string>> = Object.freeze({
  USA: 'us', RUS: 'ru', CHN: 'cn', GBR: 'gb', FRA: 'fr',
  DEU: 'de', JPN: 'jp', IND: 'in', BRA: 'br', CAN: 'ca',
  ITA: 'it', ESP: 'es', MEX: 'mx', AUS: 'au', KOR: 'kr',
  SAU: 'sa', TUR: 'tr', POL: 'pl', NLD: 'nl', BEL: 'be',
  SWE: 'se', NOR: 'no', DNK: 'dk', FIN: 'fi', AUT: 'at',
  CHE: 'ch', PRT: 'pt', GRC: 'gr', CZE: 'cz', HUN: 'hu',
  ROU: 'ro', BGR: 'bg', UKR: 'ua', BLR: 'by', SRB: 'rs',
  HRV: 'hr', BIH: 'ba', SVN: 'si', SVK: 'sk', MKD: 'mk',
  MNE: 'me', ALB: 'al', MDA: 'md', LTU: 'lt', LVA: 'lv', EST: 'ee',
  KAZ: 'kz', KGZ: 'kg', TJK: 'tj', TKM: 'tm', UZB: 'uz',
  AZE: 'az', GEO: 'ge', ARM: 'am', MNG: 'mn', NPL: 'np',
  PAK: 'pk', BGD: 'bd', LKA: 'lk', MMR: 'mm', KHM: 'kh',
  LAO: 'la', VNM: 'vn', THA: 'th', IDN: 'id', MYS: 'my',
  PHL: 'ph', SGP: 'sg', BRN: 'bn', TWN: 'tw', PRK: 'kp',
  IRN: 'ir', IRQ: 'iq', SYR: 'sy', ISR: 'il', JOR: 'jo',
  LBN: 'lb', KWT: 'kw', BHR: 'bh', QAT: 'qa', ARE: 'ae',
  OMN: 'om', YEM: 'ye', AFG: 'af', EGY: 'eg', LBY: 'ly',
  DZA: 'dz', MAR: 'ma', TUN: 'tn', SDN: 'sd', SDS: 'ss',
  ETH: 'et', ERI: 'er', DJI: 'dj', SOM: 'so', KEN: 'ke',
  UGA: 'ug', TZA: 'tz', RWA: 'rw', BDI: 'bi', COD: 'cd',
  COG: 'cg', CAF: 'cf', CMR: 'cm', TCD: 'td', NER: 'ne',
  NGA: 'ng', BEN: 'bj', TGO: 'tg', GHA: 'gh', CIV: 'ci',
  LBR: 'lr', SLE: 'sl', GIN: 'gn', GNB: 'gw', SEN: 'sn',
  GMB: 'gm', MRT: 'mr', MLI: 'ml', BFA: 'bf', CPV: 'cv',
  STP: 'st', GNQ: 'gq', GAB: 'ga', AGO: 'ao', ZMB: 'zm',
  ZWE: 'zw', MOZ: 'mz', MWI: 'mw', ZAF: 'za', NAM: 'na',
  BWA: 'bw', LSO: 'ls', SWZ: 'sz', MDG: 'mg', MUS: 'mu',
  SYC: 'sc', COM: 'km', ARG: 'ar', CHL: 'cl', COL: 'co',
  PER: 'pe', VEN: 've', ECU: 'ec', BOL: 'bo', PRY: 'py',
  URY: 'uy', GUY: 'gy', SUR: 'sr', GTM: 'gt', BLZ: 'bz',
  HND: 'hn', SLV: 'sv', NIC: 'ni', CRI: 'cr', PAN: 'pa',
  CUB: 'cu', HTI: 'ht', DOM: 'do', JAM: 'jm', TTO: 'tt',
  BHS: 'bs', BRB: 'bb', PRI: 'pr', GRD: 'gd', LCA: 'lc',
  VCT: 'vc', KNA: 'kn', ATG: 'ag', DMA: 'dm', GRL: 'gl',
  ISL: 'is', IRL: 'ie', LUX: 'lu', MLT: 'mt', CYP: 'cy',
  AND: 'ad', MCO: 'mc', SMR: 'sm', LIE: 'li', VAT: 'va', FJI: 'fj',
  PNG: 'pg', SLB: 'sb', VUT: 'vu', WSM: 'ws', TON: 'to',
  NZL: 'nz', KIR: 'ki', NRU: 'nr', PLW: 'pw', MHL: 'mh',
  FSM: 'fm', TLS: 'tl', GUM: 'gu', MNP: 'mp', ASM: 'as',
  NCL: 'nc', PYF: 'pf', COK: 'ck', NIU: 'nu', PCN: 'pn',
  WLF: 'wf', ABW: 'aw', CUW: 'cw', SXM: 'sx', MAF: 'mf',
  BLM: 'bl', BMU: 'bm', CYM: 'ky', TCA: 'tc', VGB: 'vg',
  VIR: 'vi', AIA: 'ai', MSR: 'ms', FLK: 'fk', SHN: 'sh',
  SGS: 'gs', IOT: 'io', SAH: 'eh', ATA: 'aq', ATF: 'tf',
  FRO: 'fo', GGY: 'gg', JEY: 'je', IMN: 'im', HKG: 'hk',
  PSE: 'ps', KOS: 'xk', ALD: 'ax', CYN: 'cy', SPM: 'pm',
});

const NAME_TO_ISO3: Readonly<Record<string, string>> = Object.freeze({
  francia: 'FRA', france: 'FRA', germania: 'DEU', germany: 'DEU',
  italia: 'ITA', italy: 'ITA', spagna: 'ESP', spain: 'ESP',
  'regno unito': 'GBR', 'united kingdom': 'GBR', russia: 'RUS',
  'stati uniti': 'USA', 'united states': 'USA', cina: 'CHN', china: 'CHN',
  giappone: 'JPN', japan: 'JPN', turchia: 'TUR', turkey: 'TUR',
  'san marino': 'SMR', 'città del vaticano': 'VAT', 'citta del vaticano': 'VAT',
  vaticano: 'VAT', vatican: 'VAT', 'vatican city': 'VAT',
});

const normalize = (value: string): string => value
  .replace(/[\u2018\u2019]/g, "'")
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();

const emojiFromAlpha2 = (alpha2: string): string =>
  alpha2.toUpperCase().split('').map(char => String.fromCodePoint(127397 + char.charCodeAt(0))).join('');

const flagForIso3 = (iso3: string): string => {
  const alpha2 = ISO3_TO_ISO2[iso3];
  return alpha2 ? emojiFromAlpha2(alpha2) : '';
};

/** Vero solo per i codici presenti nella mappa ISO (mai lettere al posto della bandiera). */
export function hasFlagCode(code?: string | null): boolean {
  const iso3 = String(code || '').trim().toUpperCase();
  return Boolean(iso3) && Object.prototype.hasOwnProperty.call(ISO3_TO_ISO2, iso3);
}

/**
 * Bandiera per un codice paese o (in mancanza) per un nome noto.
 * Il nome del luogo corregge i casi in cui la mappa usa il codice dell'Italia
 * per una provincia che è uno Stato: Vaticano e San Marino.
 */
/** Codice ISO2 (minuscolo) per la bandiera, o '' se il paese non è noto. */
export function flagIso2For(code?: string | null, placeName?: string | null): string {
  const place = normalize(String(placeName || ''));
  const rawCode = String(code || '').trim();
  const iso3 = (rawCode.length === 3 ? rawCode : NAME_TO_ISO3[normalize(rawCode)] || '').toUpperCase();
  if ((place === 'vatican' || place === 'vaticano' || place === 'città del vaticano' || place === 'citta del vaticano')
    && (!iso3 || iso3 === 'ITA' || iso3 === 'VAT')) return ISO3_TO_ISO2.VAT;
  if ((place === 'san marino' || place === 'città di san marino' || place === 'citta di san marino')
    && (!iso3 || iso3 === 'ITA' || iso3 === 'SMR')) return ISO3_TO_ISO2.SMR;
  return (iso3 && ISO3_TO_ISO2[iso3]) || '';
}

/** URL immagine della bandiera (flagcdn) per ISO noti; stringa vuota altrimenti. */
export function flagImageUrlFor(code?: string | null, placeName?: string | null, width = 40): string {
  const iso2 = flagIso2For(code, placeName);
  return iso2 ? `https://flagcdn.com/w${width}/${iso2}.png` : '';
}

export function flagEmojiFor(code?: string | null, placeName?: string | null): string {
  const place = normalize(String(placeName || ''));
  const rawCode = String(code || '').trim();
  const iso3 = (rawCode.length === 3 ? rawCode : NAME_TO_ISO3[normalize(rawCode)] || '').toUpperCase();
  // La provincia «Vatican» della mappa Pax arriva con owner ITA: la sua bandiera è quella del Vaticano.
  if ((place === 'vatican' || place === 'vaticano' || place === 'città del vaticano' || place === 'citta del vaticano')
    && (!iso3 || iso3 === 'ITA' || iso3 === 'VAT')) return flagForIso3('VAT');
  if ((place === 'san marino' || place === 'città di san marino' || place === 'citta di san marino')
    && (!iso3 || iso3 === 'ITA' || iso3 === 'SMR')) return flagForIso3('SMR');
  if (iso3) return flagForIso3(iso3);
  const named = NAME_TO_ISO3[normalize(rawCode)];
  return named ? flagForIso3(named) : '';
}
