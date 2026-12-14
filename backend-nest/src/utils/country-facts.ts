/** Fatti nazionali di riferimento (stime nominali 2024, miliardi USD).
 * Servono a dare una scala leggibile alle statistiche provinciali: il motore
 * conserva e fa evolvere gli indici di produzione, questo registro evita che
 * il PIL mostrato dipenda dal numero arbitrario di province di una mappa. */

/** Popolazione residente reale (World Bank, ultimo anno disponibile). */
export const POPULATION_2024: Record<string, number> = {
  ABW: 107995,
  AFG: 42647492,
  AGO: 37885849,
  ALB: 2377128,
  AND: 81938,
  ARE: 10986400,
  ARG: 45696159,
  ARM: 3033500,
  ASM: 46765,
  ATG: 93772,
  AUS: 27194286,
  AUT: 9177982,
  AZE: 10202830,
  BDI: 14047786,
  BEL: 11858610,
  BEN: 14462724,
  BFA: 23548781,
  BGD: 173562364,
  BGR: 6441421,
  BHR: 1588670,
  BHS: 401283,
  BIH: 3164253,
  BLR: 9132629,
  BLZ: 417072,
  BMU: 64636,
  BOL: 12413315,
  BRA: 211998573,
  BRB: 282467,
  BRN: 462721,
  BTN: 791524,
  BWA: 2521139,
  CAF: 5330690,
  CAN: 41262329,
  CHE: 9005582,
  CHL: 19764771,
  CHN: 1408975000,
  CIV: 31934230,
  CMR: 29123744,
  COD: 109276265,
  COG: 6332961,
  COL: 52886363,
  COM: 866628,
  CPV: 524877,
  CRI: 5129910,
  CUB: 10979783,
  CUW: 155967,
  CYM: 74457,
  CYP: 1358282,
  CZE: 10905028,
  DEU: 83516593,
  DJI: 1168722,
  DMA: 66205,
  DNK: 5976992,
  DOM: 11427557,
  DZA: 46814308,
  ECU: 18135478,
  EGY: 116538258,
  ERI: 3535603,
  ESP: 48848840,
  EST: 1372341,
  ETH: 132059767,
  FIN: 5619911,
  FJI: 928784,
  FRA: 68551653,
  FRO: 54640,
  FSM: 113160,
  GAB: 2538952,
  GBR: 69281000,
  GEO: 3812518,
  GHA: 34427414,
  GIN: 14754785,
  GMB: 2759988,
  GNB: 2201352,
  GNQ: 1892516,
  GRC: 10405134,
  GRD: 117207,
  GRL: 56836,
  GTM: 18406359,
  GUM: 167777,
  GUY: 831087,
  HKG: 7524100,
  HND: 10825703,
  HRV: 3866200,
  HTI: 11772557,
  HUN: 9562065,
  IDN: 283487931,
  IMN: 84160,
  IND: 1450935791,
  IRL: 5395790,
  IRN: 91567738,
  IRQ: 46042015,
  ISL: 386506,
  ISR: 10002200,
  ITA: 58952704,
  JAM: 2839175,
  JOR: 11552876,
  JPN: 123975371,
  KAZ: 20592571,
  KEN: 56432944,
  KGZ: 7221868,
  KHM: 17638801,
  KIR: 134518,
  KNA: 46843,
  KOR: 51751065,
  KOS: 1594353,
  KWT: 4897263,
  LAO: 7769819,
  LBN: 5805962,
  LBR: 5612817,
  LBY: 7381023,
  LCA: 179744,
  LIE: 40450,
  LKA: 21916000,
  LSO: 2337423,
  LTU: 2888278,
  LUX: 677012,
  LVA: 1866124,
  MAF: 26129,
  MAR: 38081173,
  MDA: 2402306,
  MDG: 31964956,
  MEX: 130861007,
  MHL: 37548,
  MKD: 1824359,
  MLI: 24478595,
  MLT: 568847,
  MMR: 54500091,
  MNE: 623525,
  MNG: 3524788,
  MNP: 44278,
  MOZ: 34631766,
  MRT: 5169395,
  MUS: 1245779,
  MWI: 21655286,
  MYS: 35557673,
  NAM: 3030131,
  NCL: 292639,
  NER: 27032412,
  NGA: 232679478,
  NIC: 6916140,
  NLD: 17993485,
  NOR: 5572279,
  NPL: 29651054,
  NRU: 11947,
  NZL: 5290000,
  OMN: 5281538,
  PAK: 251269164,
  PAN: 4515577,
  PER: 34217848,
  PHL: 115843670,
  PLW: 17695,
  PNG: 10576502,
  POL: 36559233,
  PRI: 3202521,
  PRK: 26498823,
  PRT: 10694681,
  PRY: 6929153,
  PSE: 5289152,
  PYF: 281807,
  QAT: 2857822,
  ROU: 19051804,
  RUS: 143669648,
  RWA: 14256567,
  SAU: 35300280,
  SDN: 50448963,
  SDS: 11943408,
  SEN: 18501984,
  SGP: 6036860,
  SLB: 819198,
  SLE: 8642022,
  SLV: 6338193,
  SMR: 33977,
  SOL: 819198,
  SOM: 19009151,
  SRB: 6586476,
  STP: 235536,
  SUR: 634431,
  SVK: 5422069,
  SVN: 2127400,
  SWE: 10569709,
  SWZ: 1242822,
  SXM: 43350,
  SYC: 121354,
  SYR: 24672760,
  TCD: 20299123,
  TGO: 8406558,
  THA: 71668011,
  TJK: 10590927,
  TKM: 7494498,
  TLS: 1400638,
  TON: 104175,
  TTO: 1368333,
  TUN: 12277109,
  TUR: 85518661,
  TWN: 23400000,
  TZA: 68560157,
  UGA: 50015092,
  UKR: 37860221,
  URY: 3386588,
  USA: 340003797,
  UZB: 36361859,
  VCT: 100616,
  VEN: 28405543,
  VGB: 39471,
  VIR: 104377,
  VNM: 100987686,
  VUT: 327777,
  WSM: 218019,
  YEM: 40583164,
  ZAF: 64007187,
  ZMB: 21314956,
  ZWE: 16634373,
};

/** PIL nominale reale in miliardi USD (World Bank, ultimo anno disponibile; TWN/PRK/ERI stime FMI). */
export const GDP_BN_2024: Record<string, number> = {
  ABW: 4.2,
  AFG: 17.8,
  AGO: 103.1,
  ALB: 27.0,
  AND: 4.0,
  ARE: 552.3,
  ARG: 638.4,
  ARM: 26.0,
  ASM: 0.9,
  ATG: 2.2,
  AUS: 1757.0,
  AUT: 534.8,
  AZE: 74.4,
  BDI: 3.0,
  BEL: 671.0,
  BEN: 21.5,
  BFA: 23.1,
  BGD: 450.1,
  BGR: 113.3,
  BHR: 47.2,
  BHS: 15.8,
  BIH: 29.7,
  BLR: 78.6,
  BLZ: 3.2,
  BMU: 9.2,
  BOL: 54.9,
  BRA: 2185.8,
  BRB: 7.6,
  BRN: 15.3,
  BTN: 3.3,
  BWA: 19.3,
  CAF: 2.8,
  CAN: 2270.1,
  CHE: 969.9,
  CHL: 329.3,
  CHN: 18729.7,
  CIV: 87.1,
  CMR: 53.3,
  COD: 75.7,
  COG: 15.7,
  COL: 420.5,
  COM: 1.6,
  CPV: 2.7,
  CRI: 96.7,
  CUB: 107.4,
  CUW: 3.6,
  CYM: 7.8,
  CYP: 37.6,
  CZE: 347.1,
  DEU: 4685.6,
  DJI: 4.2,
  DMA: 0.7,
  DNK: 424.5,
  DOM: 124.3,
  DZA: 269.3,
  ECU: 123.8,
  EGY: 389.1,
  ERI: 2.6,
  ESP: 1725.7,
  EST: 43.1,
  ETH: 149.7,
  FIN: 298.7,
  FJI: 6.0,
  FRA: 3160.4,
  FRO: 4.1,
  FSM: 0.5,
  GAB: 20.9,
  GBR: 3695.5,
  GEO: 34.2,
  GHA: 83.3,
  GIN: 25.0,
  GMB: 2.4,
  GNB: 2.2,
  GNQ: 13.3,
  GRC: 256.2,
  GRD: 1.4,
  GRL: 3.3,
  GTM: 113.2,
  GUM: 6.9,
  GUY: 24.7,
  HKG: 408.4,
  HND: 37.0,
  HRV: 93.0,
  HTI: 24.3,
  HUN: 222.8,
  IDN: 1396.3,
  IMN: 7.6,
  IND: 3760.8,
  IRL: 609.2,
  IRN: 475.3,
  IRQ: 279.6,
  ISL: 33.2,
  ISR: 542.3,
  ITA: 2383.4,
  JAM: 22.0,
  JOR: 58.6,
  JPN: 4190.0,
  KAZ: 291.5,
  KEN: 120.4,
  KGZ: 18.2,
  KHM: 46.4,
  KIR: 0.3,
  KNA: 1.1,
  KOR: 1875.4,
  KOS: 11.2,
  KWT: 160.9,
  LAO: 16.5,
  LBN: 26.0,
  LBR: 4.8,
  LBY: 48.5,
  LCA: 2.6,
  LIE: 8.9,
  LKA: 99.6,
  LSO: 2.4,
  LTU: 85.5,
  LUX: 93.3,
  LVA: 44.0,
  MAF: 0.6,
  MAR: 160.6,
  MDA: 18.2,
  MDG: 17.6,
  MEX: 1830.5,
  MHL: 0.3,
  MKD: 17.0,
  MLI: 26.8,
  MLT: 25.0,
  MMR: 74.1,
  MNE: 8.3,
  MNG: 23.8,
  MNP: 1.1,
  MOZ: 22.8,
  MRT: 10.9,
  MUS: 14.9,
  MWI: 11.3,
  MYS: 422.2,
  NAM: 13.6,
  NCL: 8.5,
  NER: 19.7,
  NGA: 252.3,
  NIC: 19.7,
  NLD: 1213.9,
  NOR: 500.9,
  NPL: 43.3,
  NRU: 0.2,
  NZL: 261.5,
  OMN: 107.1,
  PAK: 371.7,
  PAN: 86.5,
  PER: 291.8,
  PHL: 461.7,
  PLW: 0.3,
  PNG: 30.8,
  POL: 917.8,
  PRI: 126.0,
  PRK: 28.0,
  PRT: 313.7,
  PRY: 44.7,
  PSE: 16.0,
  PYF: 6.3,
  QAT: 216.3,
  ROU: 382.6,
  RUS: 2186.5,
  RWA: 15.1,
  SAU: 1254.1,
  SDN: 49.7,
  SDS: 12.0,
  SEN: 32.2,
  SGP: 572.9,
  SLB: 1.6,
  SLE: 7.0,
  SLV: 34.9,
  SMR: 2.0,
  SOL: 1.6,
  SOM: 12.0,
  SRB: 90.1,
  STP: 0.8,
  SUR: 4.4,
  SVK: 140.9,
  SVN: 73.0,
  SWE: 604.8,
  SWZ: 4.9,
  SXM: 1.8,
  SYC: 2.2,
  SYR: 23.7,
  TCD: 19.9,
  TGO: 10.6,
  THA: 529.4,
  TJK: 14.4,
  TKM: 44.2,
  TLS: 1.9,
  TON: 0.6,
  TTO: 25.6,
  TUN: 51.4,
  TUR: 1359.1,
  TWN: 795.0,
  TZA: 79.2,
  UGA: 53.9,
  UKR: 190.8,
  URY: 82.3,
  USA: 29298.0,
  UZB: 121.4,
  VCT: 1.2,
  VEN: 120.6,
  VIR: 4.7,
  VNM: 476.3,
  VUT: 1.3,
  WSM: 1.2,
  YEM: 21.6,
  ZAF: 401.1,
  ZMB: 25.3,
  ZWE: 41.5,
};

/** Debito pubblico lordo delle amministrazioni pubbliche, % del PIL (FMI WEO 2024). */
export const DEBT_TO_GDP_2024: Record<string, number> = {
  ABW: 68.6,
  AFG: 8.9,
  AGO: 57.1,
  ALB: 54.5,
  AND: 32.9,
  ARE: 34.9,
  ARG: 84.7,
  ARM: 50.0,
  ATG: 71.8,
  AUS: 50.6,
  AUT: 79.2,
  AZE: 21.6,
  BDI: 53.1,
  BEL: 103.9,
  BEN: 60.5,
  BFA: 57.2,
  BGD: 41.0,
  BGR: 23.8,
  BHR: 133.7,
  BHS: 73.8,
  BIH: 29.4,
  BLR: 38.7,
  BLZ: 65.4,
  BOL: 83.2,
  BRA: 87.0,
  BRB: 98.9,
  BRN: 1.6,
  BTN: 108.7,
  BWA: 33.2,
  CAF: 59.9,
  CAN: 110.0,
  CHE: 40.5,
  CHL: 41.7,
  CHN: 90.4,
  CIV: 59.5,
  CMR: 43.4,
  COD: 15.8,
  COG: 98.0,
  COL: 61.0,
  COM: 30.0,
  CPV: 112.8,
  CRI: 58.9,
  CYP: 62.8,
  CZE: 43.3,
  DEU: 62.2,
  DJI: 34.0,
  DMA: 108.2,
  DNK: 30.5,
  DOM: 58.8,
  DZA: 48.1,
  ECU: 54.1,
  EGY: 90.9,
  ESP: 101.6,
  EST: 23.5,
  ETH: 33.4,
  FIN: 82.4,
  FJI: 79.1,
  FRA: 113.2,
  FSM: 10.4,
  GAB: 70.9,
  GBR: 99.9,
  GEO: 35.7,
  GHA: 70.3,
  GIN: 48.3,
  GMB: 78.5,
  GNB: 82.4,
  GNQ: 36.4,
  GRC: 155.4,
  GRD: 75.1,
  GTM: 26.3,
  GUY: 24.3,
  HKG: 9.2,
  HND: 41.5,
  HRV: 57.4,
  HTI: 15.5,
  HUN: 73.5,
  IDN: 40.2,
  IND: 84.8,
  IRL: 38.3,
  IRN: 31.2,
  IRQ: 45.2,
  ISL: 60.4,
  ISR: 67.7,
  ITA: 134.7,
  JAM: 62.5,
  JOR: 82.1,
  JPN: 214.5,
  KAZ: 24.4,
  KEN: 67.3,
  KGZ: 36.2,
  KHM: 26.1,
  KIR: 8.9,
  KNA: 58.1,
  KOR: 49.7,
  KOS: 17.9,
  KWT: 2.9,
  LAO: 94.7,
  LBN: 157.9,
  LBR: 56.4,
  LCA: 76.7,
  LIE: 0.5,
  LKA: 100.8,
  LSO: 52.8,
  LTU: 38.0,
  LUX: 26.3,
  LVA: 46.2,
  MAR: 67.7,
  MDA: 38.8,
  MDG: 49.8,
  MEX: 59.1,
  MHL: 14.2,
  MKD: 52.9,
  MLI: 44.0,
  MLT: 46.0,
  MMR: 50.6,
  MNE: 60.8,
  MNG: 44.1,
  MOZ: 91.4,
  MRT: 45.1,
  MUS: 86.1,
  MWI: 87.6,
  MYS: 69.8,
  NAM: 69.8,
  NER: 47.7,
  NGA: 39.3,
  NIC: 37.9,
  NLD: 43.7,
  NOR: 52.8,
  NPL: 48.3,
  NRU: 16.9,
  NZL: 51.4,
  OMN: 35.5,
  PAK: 70.2,
  PAN: 57.8,
  PER: 32.1,
  PHL: 56.6,
  PLW: 66.3,
  PNG: 53.3,
  POL: 55.1,
  PRI: 16.9,
  PRT: 93.5,
  PRY: 44.6,
  PSE: 56.1,
  QAT: 41.3,
  ROU: 57.5,
  RUS: 14.8,
  RWA: 63.4,
  SAU: 25.9,
  SDN: 262.6,
  SDS: 53.4,
  SEN: 132.4,
  SGP: 166.0,
  SLB: 26.1,
  SLE: 46.7,
  SLV: 87.4,
  SMR: 62.9,
  SOL: 26.1,
  SRB: 44.1,
  STP: 65.2,
  SUR: 88.0,
  SVK: 59.7,
  SVN: 66.6,
  SWE: 33.9,
  SWZ: 40.1,
  SYC: 56.1,
  TCD: 31.4,
  TGO: 66.2,
  THA: 62.9,
  TJK: 24.9,
  TKM: 4.1,
  TLS: 14.4,
  TON: 31.9,
  TTO: 81.8,
  TUN: 85.7,
  TUR: 23.6,
  TWN: 26.8,
  TZA: 49.9,
  UGA: 51.8,
  UKR: 89.7,
  URY: 67.6,
  USA: 122.3,
  UZB: 30.9,
  VCT: 102.8,
  VEN: 169.1,
  VNM: 31.2,
  VUT: 39.1,
  WSM: 25.2,
  ZAF: 76.0,
  ZMB: 125.2,
  ZWE: 70.4,
};

const GOVERNMENTS: Record<string, string> = {
  PSE: 'Autorità nazionale palestinese', USA: 'Repubblica federale presidenziale',
  DEU: 'Repubblica federale parlamentare', AUT: 'Repubblica federale parlamentare',
  CHE: 'Repubblica federale direttoriale', RUS: 'Repubblica federale semipresidenziale',
  BRA: 'Repubblica federale presidenziale', IND: 'Repubblica federale parlamentare',
  PAK: 'Repubblica federale parlamentare', MEX: 'Repubblica federale presidenziale',
  CAN: 'Monarchia costituzionale federale', AUS: 'Monarchia costituzionale federale',
  BEL: 'Monarchia costituzionale federale', ARE: 'Federazione di monarchie ereditarie',
  GBR: 'Monarchia parlamentare', ESP: 'Monarchia parlamentare', JPN: 'Monarchia costituzionale parlamentare',
  NLD: 'Monarchia costituzionale parlamentare', DNK: 'Monarchia costituzionale parlamentare',
  NOR: 'Monarchia costituzionale parlamentare', SWE: 'Monarchia costituzionale parlamentare',
  THA: 'Monarchia costituzionale', MYS: 'Monarchia costituzionale federale', JOR: 'Monarchia costituzionale',
  MAR: 'Monarchia costituzionale', SAU: 'Monarchia assoluta', OMN: 'Monarchia assoluta',
  QAT: 'Monarchia assoluta', BHR: 'Monarchia costituzionale', BRN: 'Monarchia assoluta',
  CHN: 'Repubblica popolare a partito unico', VNM: 'Repubblica socialista a partito unico',
  LAO: 'Repubblica popolare a partito unico', PRK: 'Stato socialista a partito unico',
  CUB: 'Repubblica socialista a partito unico', FRA: 'Repubblica semipresidenziale',
  ITA: 'Repubblica parlamentare', KOR: 'Repubblica presidenziale', IDN: 'Repubblica presidenziale',
  TUR: 'Repubblica presidenziale', ISR: 'Repubblica parlamentare', IRL: 'Repubblica parlamentare',
  NZL: 'Monarchia costituzionale parlamentare', ZAF: 'Repubblica parlamentare',
};

const HIGH_INCOME = new Set([
  'AND','AUS','AUT','BEL','BHR','BRN','CAN','CHE','CHL','CYP','CZE','DEU','DNK','ESP','EST','FIN','FRA','GBR','GRC','HKG','HRV','IRL','ISL','ISR','ITA','JPN','KOR','KWT','LUX','LVA','MLT','NLD','NOR','NZL','OMN','POL','PRT','QAT','SAU','SGP','SVK','SVN','SWE','TWN','ARE','USA','URY',
]);
const LOWER_INCOME = new Set([
  'AFG','BDI','BEN','BFA','CAF','COD','ERI','ETH','GMB','GIN','GNB','HTI','LBR','MDG','MLI','MOZ','MWI','NER','PRK','RWA','SDN','SLE','SOM','SSD','SYR','TCD','TGO','UGA','YEM',
]);

/**
 * Stati senza sbocco al mare (codici polity). Una provincia costiera di un
 * lago, di un mare interno o di un fiume non è una costa marittima: la mappa
 * può marcare `Coastal`/`Ocean` anche il litorale dei Grandi Laghi o del lago
 * Vittoria, quindi il solo `surface_type` non basta a inferire porti e marina.
 * L'elenco è un fatto geografico generale (non uno special-case per paese):
 * gli eventuali porti/oggetti espliciti del preset restano autoritativi.
 */
export const LANDLOCKED_POLITIES = new Set([
  'AFG','AND','ARM','AUT','AZE','BDI','BFA','BLR','BOL','BTN','BWA','CAF','CHE','CZE','ETH','HUN','KAZ','KGZ','LAO','LIE','LSO','LUX','MDA','MKD','MLI','MNG','MWI','NER','NPL','PAR','RWA','SMR','SRB','SSD','SVK','SWZ','TCD','TJK','TKM','UGA','UZB','VAT','ZMB','ZWE',
]);

/** Vero se la polity non ha accesso al mare nella geografia reale. */
export function isLandlockedPolity(polityId: string): boolean {
  return LANDLOCKED_POLITIES.has(polityId);
}

const ITALIAN_POLITY_NAMES: Record<string, string> = {
  PSE: 'Palestina', USA: 'Stati Uniti', GBR: 'Regno Unito', DEU: 'Germania',
  FRA: 'Francia', ITA: 'Italia', RUS: 'Russia', CHN: 'Cina', JPN: 'Giappone',
  KOR: 'Corea del Sud', PRK: 'Corea del Nord', ARE: 'Emirati Arabi Uniti',
  SAU: 'Arabia Saudita', CHE: 'Svizzera', NLD: 'Paesi Bassi', CZE: 'Cechia',
  POL: 'Polonia', ISR: 'Israele', UKR: 'Ucraina', TUR: 'Turchia', IND: 'India',
  BRA: 'Brasile', CAN: 'Canada', ESP: 'Spagna', PRT: 'Portogallo', GRC: 'Grecia',
  CYP: 'Cipro', LUX: 'Lussemburgo', MLT: 'Malta',
  EGY: 'Egitto', IRN: 'Iran', IRQ: 'Iraq', SYR: 'Siria', LBN: 'Libano', JOR: 'Giordania',
};

export function governmentForPolity(polityId: string): string {
  return Object.prototype.hasOwnProperty.call(GOVERNMENTS, polityId) ? GOVERNMENTS[polityId] : 'Forma di governo non registrata';
}

export function polityDisplayNameIt(polityId: string, fallback?: string): string {
  return Object.prototype.hasOwnProperty.call(ITALIAN_POLITY_NAMES, polityId) ? ITALIAN_POLITY_NAMES[polityId] : fallback || polityId;
}

/**
 * Alias con cui una politia può essere nominata in un testo: codice stato, nome
 * del registro e nome italiano curato. È l'unica fonte usata sia dal resolver
 * dei nomi sia dal ReactionContext, così il riconoscimento delle politie
 * nominate non può divergere fra i due percorsi.
 */
export function polityNameAliases(polityId: string, registeredName?: string): string[] {
  return [...new Set([
    polityId,
    registeredName,
    polityDisplayNameIt(polityId, registeredName),
  ].filter((name): name is string => typeof name === 'string' && name.trim().length > 0))];
}

/**
 * Popolazione di riferimento reale (2024, ultimo anno disponibile). Usata per
 * ancorare la base di partenza di una nazione moderna a un fatto verificabile:
 * il modello non deve inventare abitanti che poi falsano PIL, bilancio e tesoreria.
 */
export function referencePopulation(polityId: string): number | null {
  return Object.prototype.hasOwnProperty.call(POPULATION_2024, polityId) ? POPULATION_2024[polityId] : null;
}

/** PIL nominale reale pubblicato (miliardi USD) o `null` se non disponibile. */
export function referenceGdpUsdBillions(polityId: string): number | null {
  return Object.prototype.hasOwnProperty.call(GDP_BN_2024, polityId) ? GDP_BN_2024[polityId] : null;
}

/**
 * Debito pubblico lordo delle amministrazioni pubbliche in % del PIL.
 * È un fatto pubblicato (FMI WEO 2024): una nazione non nasce senza debito, e
 * nemmeno con un debito inventato. Per i territori senza serie si usa un valore
 * prudente e dichiarato, mai zero.
 */
export function referenceDebtToGdpPct(polityId: string, fallbackPct = 50): number {
  return Object.prototype.hasOwnProperty.call(DEBT_TO_GDP_2024, polityId)
    ? DEBT_TO_GDP_2024[polityId]
    : Math.max(0, fallbackPct);
}

/** Anno valido da YYYY o YYYY-MM-DD; date mancanti/malformate non autorizzano riferimenti. */
function referenceDateYear(startDate?: string | null): number | null {
  if (typeof startDate !== 'string' || !/^\d{4}(?:-\d{2}-\d{2})?$/.test(startDate)) return null;
  const year = Number(startDate.slice(0, 4));
  if (year <= 0) return null;
  if (startDate.length === 10) {
    const month = Number(startDate.slice(5, 7));
    const day = Number(startDate.slice(8, 10));
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12 || day < 1 || day > days[month - 1]) return null;
  }
  return year;
}

/** Il registro 2024 è utilizzabile solo per scenari del 2024, mai come default dal 1990. */
export function hasModernReferenceFacts(startDate: string | undefined | null): boolean {
  return referenceDateYear(startDate) === 2024;
}

/**
 * PIL nominale storico in miliardi di USD correnti, per anno di partenza e
 * paese. Valori approssimati da fonti storiche (Maddison, World Bank): bastano
 * a dare una scala plausibile — il gioco non ha bisogno del centesimo, ma di non
 * applicare i trilioni 2024 a un mondo del 1951. Le nazioni non elencate
 * ripiegano sul reddito pro capite dell'epoca (sotto).
 */
export const HISTORICAL_GDP_BY_YEAR: Record<number, Record<string, number>> = {
  // 1815 — fine delle guerre napoleoniche. Valori in miliardi di dollari
  // **correnti dell'epoca**: sono cifre piccole perché il mondo intero produceva
  // pochi miliardi, non perché le economie fossero minuscole. La sterlina del
  // 1815 vale circa 60-80 dollari di oggi, quindi il confronto con il 1939 va
  // fatto sull'ordine di grandezza, non sul numero assoluto.
  1815: {
    GBR: 0.4, FRA: 0.35, RUS: 0.3, DEU: 0.25, AUT: 0.12,
    USA: 0.5, CHN: 0.6, IND: 0.4, JPN: 0.08,
    ESP: 0.1, ITA: 0.1, TUR: 0.08, PRT: 0.04, SWE: 0.03,
    NLD: 0.03, DNK: 0.02, NOR: 0.015, POL: 0.05, CHE: 0.012,
  },
  // 1914 — vigilia della Grande Guerra, economia già industrializzata.
  1914: {
    USA: 36, DEU: 12, GBR: 11, CHN: 8.5, IND: 6.5, RUS: 7.5, FRA: 6.5,
    ITA: 3.2, JPN: 2, CAN: 2, AUT: 2.5, ESP: 1.2, BRA: 0.9, ARG: 1.2,
    AUS: 1.3, NLD: 1.1, BEL: 1.4, SWE: 0.9, CHE: 0.9, TUR: 0.5,
    POL: 1, UKR: 2.5, CZE: 1.2, ROU: 0.8, ZAF: 0.5, MEX: 0.6,
    EGY: 0.5, IRN: 0.3, NOR: 0.4, DNK: 0.5, FIN: 0.4, HUN: 1,
    GRC: 0.3, PRT: 0.3, BGR: 0.2, SRB: 0.2, HRV: 0.4, ALB: 0.05,
    MNE: 0.02, PHL: 0.3, IDN: 0.6, THA: 0.2, IRQ: 0.05,
  },
  // 1989 — l'anno della caduta del Muro. Il mondo valeva circa un quarto del 2024.
  1989: {
    USA: 5657, JPN: 3050, DEU: 1394, FRA: 1027, ITA: 930, GBR: 926,
    CAN: 566, ESP: 411, RUS: 507, BRA: 458, CHN: 459, IND: 301,
    NLD: 320, KOR: 283, AUS: 300, SWE: 217, CHE: 208, BEL: 164,
    AUT: 133, FIN: 119, DNK: 116, NOR: 103, GRC: 82, PRT: 60,
    POL: 67, TUR: 107, ZAF: 96, EGY: 46, MEX: 222, ARG: 76,
    CZE: 60, HUN: 30, ROU: 42, BGR: 22, SRB: 50, HRV: 25,
    UKR: 80, BLR: 25, LTU: 10, LVA: 8, EST: 6, SVK: 15, SVN: 13,
  },
  // 2000 — Millennium Dawn. Valori correnti dell'anno, non del 2024.
  2000: {
    USA: 10252, JPN: 4966, DEU: 1946, GBR: 1662, FRA: 1369, CHN: 1211,
    ITA: 1146, CAN: 744, ESP: 598, MEX: 707, BRA: 655, IND: 468,
    KOR: 576, NLD: 417, AUS: 415, RUS: 260, TUR: 274, SWE: 262,
    CHE: 279, BEL: 238, AUT: 197, POL: 172, NOR: 171, DNK: 164,
    IDN: 165, TWN: 331, GRC: 132, FIN: 126, PRT: 118, IRL: 100,
    SAU: 189, IRN: 102, EGY: 100, ZAF: 132, ARG: 284, CZE: 62,
    HUN: 47, ROU: 37, BGR: 13, UKR: 32, SRB: 10, HRV: 22,
    SVK: 29, SVN: 20, LTU: 12, LVA: 8, EST: 6, ISR: 132,
    PHL: 81, THA: 126, MYS: 94, SGP: 96, VNM: 31, NGA: 46,
    // Stima storica arrotondata: World Bank WDI NY.GDP.MKTP.CD, BIH, 2000 (~5.5 mld).
    // https://data.worldbank.org/indicator/NY.GDP.MKTP.CD?locations=BA
    BIH: 5.5,
  },
  1939: {
    USA: 92, DEU: 45, RUS: 55, GBR: 27, CHN: 30, IND: 25, FRA: 15, JPN: 7, ITA: 9,
    CAN: 6, BRA: 6, ARG: 5, AUS: 4, ESP: 4, POL: 5, NLD: 4, BEL: 3, SWE: 4, CHE: 3,
    TUR: 3, UKR: 10, CZE: 3, ROU: 3, ZAF: 4, MEX: 2, EGY: 2, IRN: 2, NOR: 2,
    DNK: 2, FIN: 2, AUT: 2, HUN: 2, GRC: 1.5, PRT: 1.5, BGR: 1.5, SRB: 1.5,
    HRV: 1.5, PHL: 2, IDN: 2, THA: 1, IRQ: 1,
  },
  1951: {
    USA: 346, RUS: 75, GBR: 40, CHN: 30, IND: 22, CAN: 21, FRA: 20, DEU: 18,
    JPN: 15, AUS: 14, ITA: 12, ARG: 12, UKR: 12, BRA: 8, MEX: 8, POL: 8, SWE: 8,
    ESP: 6, NLD: 6, CZE: 6, BEL: 6, CHE: 5, ZAF: 5, TUR: 5, KAZ: 4, ROU: 4,
    IDN: 4, EGY: 3, IRN: 3, PAK: 3, NOR: 3, DNK: 3, FIN: 3, AUT: 3, NGA: 2,
    KOR: 2, GRC: 2, PRT: 2, SAU: 1.5, KEN: 1,
  },
};

/**
 * TODO(dossier-live): fallback deterministico legacy. La baseline canonica del
 * Turno 0 è ora `CountryInitialProfile`, persistito una volta per nazione/data.
 * Queste tabelle restano solo per i percorsi che non hanno un profilo (giochi
 * legacy, dati di preset/mappa mancanti): non aggiungere nuove nazioni qui —
 * la fonte d'autorità è il profilo iniziale.
 *
 * Stime storiche arrotondate della popolazione (non valori verificati al bootstrap).
 * World Bank WDI SP.POP.TOTL, anno 2000: BIH ~3.75 milioni, USA ~282.2 milioni.
 * https://data.worldbank.org/indicator/SP.POP.TOTL?locations=BA-US
 * Si usano solo nell'anno registrato: niente estrapolazione dalla popolazione 2024.
 */
export const HISTORICAL_POPULATION_BY_YEAR: Record<number, Record<string, number>> = {
  2000: { BIH: 3_750_000, USA: 282_200_000 },
};

/**
 * Stime storiche arrotondate del debito pubblico lordo / PIL (%).
 * USA 2000 ~55%, ordine di grandezza della serie FMI WEO GGXWDG_NGDP.
 * https://www.imf.org/en/Publications/WEO/weo-database
 * Non è una verifica live. BIH 2000 non è registrata: non sostituire una serie
 * mancante con il rapporto 2024 né confondere debito estero con debito pubblico.
 */
export const HISTORICAL_DEBT_TO_GDP_BY_YEAR: Record<number, Record<string, number>> = {
  2000: { USA: 55 },
};

function historicalReferenceValue(
  table: Record<number, Record<string, number>>,
  year: number | null,
  polityId: string,
): number | null {
  const row = year === null ? undefined : table[year];
  return row && Object.prototype.hasOwnProperty.call(row, polityId) ? row[polityId] : null;
}

/** Popolazione dell'anno esatto, oppure null. I valori storici sono stime, non fatti 2024. */
export function referencePopulationForDate(polityId: string, startDate?: string | null): number | null {
  if (hasModernReferenceFacts(startDate)) return referencePopulation(polityId);
  return historicalReferenceValue(HISTORICAL_POPULATION_BY_YEAR, referenceDateYear(startDate), polityId);
}

/** Debito/PIL dell'anno esatto, oppure null (nessun fallback implicito né debito zero). */
export function referenceDebtToGdpPctForDate(polityId: string, startDate?: string | null): number | null {
  if (hasModernReferenceFacts(startDate)) {
    return Object.prototype.hasOwnProperty.call(DEBT_TO_GDP_2024, polityId) ? DEBT_TO_GDP_2024[polityId] : null;
  }
  return historicalReferenceValue(HISTORICAL_DEBT_TO_GDP_BY_YEAR, referenceDateYear(startDate), polityId);
}

/**
 * PIL di riferimento dell'anno esatto, oppure null: 2024 solo nel 2024.
 * Le osservazioni precedenti restano nel fallback `historicalNominalGdpUsdBillions`,
 * ma NON vincolano la stima LLM di un anno privo di osservazioni.
 */
export function referenceGdpUsdBillionsForDate(polityId: string, startDate?: string | null): number | null {
  if (hasModernReferenceFacts(startDate)) return referenceGdpUsdBillions(polityId);
  return historicalReferenceValue(HISTORICAL_GDP_BY_YEAR, referenceDateYear(startDate), polityId);
}

/** Reddito pro capite di ripiego (USD correnti) per le nazioni non in tabella. */
export const HISTORICAL_GDP_PER_CAPITA_BY_YEAR: Record<number, number> = {
  // Reddito pro capite di ripiego per le nazioni non elencate nella riga
  // dell'anno. Valori in dollari correnti dell'epoca.
  1815: 3,
  1914: 40,
  1939: 220,
  1951: 350,
  1989: 2_400,
  2000: 3_500,
};

/** Ancora di ultima istanza: un punto dell'indice di mappa vale un miliardo. */
export const HISTORICAL_GDP_INDEX_TO_BILLIONS = 1;

/** Ultimo anno storico disponibile non successivo a startDate (nessun dato futuro). */
export function historicalGdpYear(startDate?: string | null): number | null {
  const year = referenceDateYear(startDate);
  if (year === null) return null;
  let best: number | null = null;
  for (const candidate of Object.keys(HISTORICAL_GDP_BY_YEAR).map(Number)) {
    if (candidate <= year && (best === null || candidate > best)) best = candidate;
  }
  return best;
}

/**
 * PIL nominale di un mondo storico. Ordine di lettura:
 * 1. **tabella di conversione** per anno e paese (valore assoluto storico);
 * 2. popolazione della mappa × reddito pro capite dell'epoca (ripiego);
 * 3. indice di PIL della mappa × ancora storica (ultima istanza).
 * Deterministico; non tocca mai i fatti 2024.
 */
export function historicalNominalGdpUsdBillions(
  polityId: string,
  population = 0,
  options: { gdpIndex?: number; startDate?: string | null } = {},
): number {
  const year = historicalGdpYear(options.startDate);
  const tableValue = historicalReferenceValue(HISTORICAL_GDP_BY_YEAR, year, polityId);
  if (typeof tableValue === 'number' && tableValue > 0) return tableValue;
  const residents = Number.isFinite(Number(population)) ? Math.max(0, Number(population)) : 0;
  if (residents > 0) {
    const perCapita = year != null ? (HISTORICAL_GDP_PER_CAPITA_BY_YEAR[year] ?? 300) : 300;
    return Math.max(1, Math.round((residents * perCapita / 1_000_000_000) * 10) / 10);
  }
  const index = Number.isFinite(Number(options.gdpIndex)) ? Math.max(0, Number(options.gdpIndex)) : 0;
  return Math.max(1, Math.round(index * HISTORICAL_GDP_INDEX_TO_BILLIONS * 10) / 10);
}

/**
 * PIL nominale di una polity in miliardi USD.
 *
 * Una startDate esplicita fuori dal 2024 esclude i fatti 2024 anche se il
 * chiamante passa modernFacts: true. modernFacts: false li esclude sempre.
 * Si legge invece il PIL storico (con ripiego su popolazione e indice di mappa).
 *
 * Senza startDate si mantiene il comportamento legacy del registro 2024;
 * i nuovi bootstrap devono sempre passare startDate o usare i selettori ForDate.
 * Con i riferimenti 2024 abilitati:
 * 1. Se il paese ha una serie reale pubblicata, si usa quella: è un fatto, non
 *    una stima, e non dipende dalla popolazione (spesso approssimata) della mappa.
 * 2. Altrimenti si stima dai residenti — di riferimento quando noti, altrimenti
 *    quelli della mappa — per classe di reddito. Restano fuori solo i micro
 *    territori senza serie statistica.
 */
export function estimatedNominalGdpUsdBillions(
  polityId: string,
  population: number,
  options: { modernFacts?: boolean; gdpIndex?: number; startDate?: string | null } = {},
): number {
  const modernFacts = options.modernFacts !== false
    && (options.startDate === undefined || hasModernReferenceFacts(options.startDate));
  if (!modernFacts) {
    return historicalNominalGdpUsdBillions(polityId, population, {
      gdpIndex: options.gdpIndex,
      startDate: options.startDate,
    });
  }
  const known = referenceGdpUsdBillions(polityId);
  if (known !== null) return known;
  const residents = referencePopulation(polityId) ?? population;
  const incomePerCapita = HIGH_INCOME.has(polityId) ? 32_000 : LOWER_INCOME.has(polityId) ? 2_000 : 9_500;
  return Math.max(1, Math.round((residents * incomePerCapita / 1_000_000_000) * 10) / 10);
}
