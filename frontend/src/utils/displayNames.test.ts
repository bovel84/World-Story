import { describe, expect, it } from 'vitest';
import { displayPlaceName, displayPolityName } from './displayNames';

describe('display names — presentazione, mai identità', () => {
  it('traduce solo le città italiane richieste, con evidenza ISO', () => {
    expect(displayPlaceName('Rome', 'ITA')).toBe('Roma');
    expect(displayPlaceName('Turin', 'ITA')).toBe('Torino');
    expect(displayPlaceName('Milan', 'ITA')).toBe('Milano');
    expect(displayPlaceName('Florence', 'ITA')).toBe('Firenze');
    expect(displayPlaceName('Naples', 'ITA')).toBe('Napoli');
    expect(displayPlaceName('Venice', 'ITA')).toBe('Venezia');
    expect(displayPlaceName('Genoa', 'ITA')).toBe('Genova');
    expect(displayPlaceName('Geona', 'ITA')).toBe('Genova');
    expect(displayPlaceName('Udine/Udin', 'ITA')).toBe('Udine');
    expect(displayPlaceName('Roma', 'ITA')).toBe('Roma');
  });

  it('non chiama Roma una città americana omonima', () => {
    expect(displayPlaceName('Rome', 'USA')).toBe('Rome');
    expect(displayPlaceName('Rome', 'FRA')).toBe('Rome');
    expect(displayPlaceName('Rome')).toBe('Rome');
  });

  it('corregge i refusi di provincia solo con il paese giusto', () => {
    expect(displayPlaceName('Guinea Bissue', 'GNB')).toBe('Guinea-Bissau');
    expect(displayPlaceName('Sierre Leone', 'SLE')).toBe('Sierra Leone');
    expect(displayPlaceName('Guinea Bissue', 'SLE')).toBe('Guinea Bissue');
  });

  it('preserva i nomi storici autoriali: Togoland non è un refuso da sostituire', () => {
    expect(displayPlaceName('Togoland', 'TGO')).toBe('Togoland');
  });

  it('traduce i nomi inglesi principali solo se il codice polity è coerente', () => {
    expect(displayPolityName('France', 'FRA')).toBe('Francia');
    expect(displayPolityName('Germany', 'DEU')).toBe('Germania');
    expect(displayPolityName('United Kingdom', 'GBR')).toBe('Regno Unito');
    expect(displayPolityName('United States of America', 'USA')).toBe("Stati Uniti d'America");
    expect(displayPolityName('Sierre Leone', 'SLE')).toBe('Sierra Leone');
    expect(displayPolityName('Guinea Bissue', 'GNB')).toBe('Guinea-Bissau');
  });

  it('non sovrascrive un nome storico autoriale né un nome senza evidenza ISO', () => {
    expect(displayPolityName('Repubblica Francese', 'FRA')).toBe('Repubblica Francese');
    expect(displayPolityName('Regno d’Italia', 'ITA')).toBe('Regno d’Italia');
    expect(displayPolityName('France', 'DEU')).toBe('France');
    expect(displayPolityName('France')).toBe('France');
    // Il codice polity non è un nome: non viene inventato o tradotto.
    expect(displayPolityName('ITA', 'ITA')).toBe('ITA');
  });
});

/**
 * Audit 2026-12-12 — evidencze dai file realmente mostrati:
 *  - `backend-nest/data/presets/pax_modern_provinces/preset.json` (etichette
 *    Natural Earth delle 224 politie: «Dem. Rep. Congo», «S. Sudan», …);
 *  - `backend-nest/data/geojson/countries.geojson` (`nameEn` = le stesse
 *    etichette, usate dal tooltip della mappa di selezione);
 *  - `backend-nest/data/countries.json` (nomi inglesi del registro ISO usati
 *    come `polityName` dei mondi provinciali);
 *  - `backend-nest/data/geojson/capitals.json` + `cities.json` (nome inglese
 *    della capitale e nome italiano della stessa città, stesse coordinate);
 *  - `backend-nest/data/presets/pax_modern_provinces/map.geojson` (nomi delle
 *    province effettivamente etichettate sulla mappa).
 */
describe('display names — varianti moderne dei paesi', () => {
  it('traduce le etichette abbreviate Natural Earth del preset Pax', () => {
    expect(displayPolityName('Dem. Rep. Congo', 'COD')).toBe('Repubblica Democratica del Congo');
    expect(displayPolityName('S. Sudan', 'SDS')).toBe('Sud Sudan');
    expect(displayPolityName('Bosnia and Herz.', 'BIH')).toBe('Bosnia ed Erzegovina');
    expect(displayPolityName('Central African Rep.', 'CAF')).toBe('Repubblica Centrafricana');
    expect(displayPolityName('Eq. Guinea', 'GNQ')).toBe('Guinea Equatoriale');
    expect(displayPolityName('Cabo Verde', 'CPV')).toBe('Capo Verde');
    expect(displayPolityName('Timor-Leste', 'TLS')).toBe('Timor Est');
    expect(displayPolityName('N. Cyprus', 'CYN')).toBe('Cipro Nord');
    expect(displayPolityName('W. Sahara', 'SAH')).toBe('Sahara Occidentale');
    expect(displayPolityName('Cook Is.', 'COK')).toBe('Isole Cook');
    expect(displayPolityName('Falkland Is.', 'FLK')).toBe('Isole Falkland');
    expect(displayPolityName('Marshall Is.', 'MHL')).toBe('Isole Marshall');
    expect(displayPolityName('N. Mariana Is.', 'MNP')).toBe('Isole Marianne Settentrionali');
    expect(displayPolityName('Solomon Is.', 'SLB')).toBe('Isole Salomone');
    expect(displayPolityName('Saint Lucia', 'LCA')).toBe('Santa Lucia');
    expect(displayPolityName('Antigua and Barb.', 'ATG')).toBe('Antigua e Barbuda');
    expect(displayPolityName('St. Vin. and Gren.', 'VCT')).toBe('Saint Vincent e Grenadine');
    expect(displayPolityName('American Samoa', 'ASM')).toBe('Samoa Americane');
    expect(displayPolityName('Greenland', 'GRL')).toBe('Groenlandia');
    expect(displayPolityName('New Caledonia', 'NCL')).toBe('Nuova Caledonia');
    expect(displayPolityName('Fr. Polynesia', 'PYF')).toBe('Polinesia Francese');
    expect(displayPolityName('Luxembourg', 'LUX')).toBe('Lussemburgo');
    expect(displayPolityName('Vatican', 'VAT')).toBe('Città del Vaticano');
    expect(displayPolityName('Antarctica', 'ATA')).toBe('Antartide');
  });

  it('copre i nomi inglesi del registro ISO con il codice giusto', () => {
    expect(displayPolityName('Ivory Coast', 'CIV')).toBe("Costa d'Avorio");
    expect(displayPolityName('DR Congo', 'COD')).toBe('Repubblica Democratica del Congo');
    expect(displayPolityName('Republic of Congo', 'COG')).toBe('Repubblica del Congo');
    expect(displayPolityName('Central African Republic', 'CAF')).toBe('Repubblica Centrafricana');
    expect(displayPolityName('Equatorial Guinea', 'GNQ')).toBe('Guinea Equatoriale');
    expect(displayPolityName('South Sudan', 'SSD')).toBe('Sud Sudan');
    expect(displayPolityName('East Timor', 'TLS')).toBe('Timor Est');
    expect(displayPolityName('Solomon Islands', 'SLB')).toBe('Isole Salomone');
    expect(displayPolityName('Bosnia and Herzegovina', 'BIH')).toBe('Bosnia ed Erzegovina');
    expect(displayPolityName('North Macedonia', 'MKD')).toBe('Macedonia del Nord');
    expect(displayPolityName('Cyprus', 'CYP')).toBe('Cipro');
    expect(displayPolityName('Israel', 'ISR')).toBe('Israele');
    expect(displayPolityName('Iceland', 'ISL')).toBe('Islanda');
    expect(displayPolityName('Croatia', 'HRV')).toBe('Croazia');
    expect(displayPolityName('Lithuania', 'LTU')).toBe('Lituania');
    expect(displayPolityName('Latvia', 'LVA')).toBe('Lettonia');
    expect(displayPolityName('Azerbaijan', 'AZE')).toBe('Azerbaigian');
    expect(displayPolityName('Philippines', 'PHL')).toBe('Filippine');
    expect(displayPolityName('Thailand', 'THA')).toBe('Thailandia');
    expect(displayPolityName('Cambodia', 'KHM')).toBe('Cambogia');
    expect(displayPolityName('Morocco', 'MAR')).toBe('Marocco');
    expect(displayPolityName('Ethiopia', 'ETH')).toBe('Etiopia');
    expect(displayPolityName('Cameroon', 'CMR')).toBe('Camerun');
    expect(displayPolityName('Mozambique', 'MOZ')).toBe('Mozambico');
    expect(displayPolityName('Libya', 'LBY')).toBe('Libia');
    expect(displayPolityName('Maldives', 'MDV')).toBe('Maldive');
    expect(displayPolityName('Bahrain', 'BHR')).toBe('Bahrein');
    expect(displayPolityName('Macau', 'MAC')).toBe('Macao');
    expect(displayPolityName('United Arab Emirates', 'ARE')).toBe('Emirati Arabi Uniti');
    expect(displayPolityName('Trinidad and Tobago', 'TTO')).toBe('Trinidad e Tobago');
    expect(displayPolityName('Jordan', 'JOR')).toBe('Giordania');
    expect(displayPolityName('Palestine', 'PSE')).toBe('Palestina');
  });

  it('normalizza apostrofi tipografici e spazi ripetuti senza cambiare identità', () => {
    expect(displayPolityName('Côte d’Ivoire', 'CIV')).toBe("Costa d'Avorio");
    expect(displayPolityName('Côte d\'Ivoire', 'CIV')).toBe("Costa d'Avorio");
    expect(displayPolityName('  South   Sudan  ', 'SSD')).toBe('Sud Sudan');
  });

  it('lascia stare nomi già italiani e toponimi moderni senza alias comprovato', () => {
    expect(displayPolityName('eSwatini', 'SWZ')).toBe('eSwatini');
    expect(displayPolityName('Kosovo', 'KOS')).toBe('Kosovo');
    expect(displayPolityName('Somaliland', 'SOL')).toBe('Somaliland');
    expect(displayPolityName('Montenegro', 'MNE')).toBe('Montenegro');
    expect(displayPolityName('Micronesia', 'FSM')).toBe('Micronesia');
    // «Congo» da solo resta com'è: l'abbreviazione non dice quale Congo sia.
    expect(displayPolityName('Congo', 'COG')).toBe('Congo');
    // Un'etichetta pax vale solo per il codice Natural Earth che la produce.
    expect(displayPolityName('S. Sudan', 'SSD')).toBe('S. Sudan');
    expect(displayPolityName('Dem. Rep. Congo', 'COG')).toBe('Dem. Rep. Congo');
  });
});

describe('display names — refusi ed esonimi delle località mostrate', () => {
  it('corregge i refusi comprovati degli asset geografici', () => {
    // map.geojson pax: provincia «Shenzen» (il registro città ha Shenzhen).
    expect(displayPlaceName('Shenzen', 'CHN')).toBe('Shenzhen');
    // cities.json: «Pnomh Penh» e la variante corretta hanno le stesse coordinate.
    expect(displayPlaceName('Pnomh Penh', 'KHM')).toBe('Phnom Penh');
    // map.geojson pax: «Sana a» (apostrofo perso) vs cities.json «Sana'a».
    expect(displayPlaceName('Sana a', 'YEM')).toBe("Sana'a");
    // capitals.json: «Sanaa» senza apostrofo — stessa città, stessa grafia italiana.
    expect(displayPlaceName('Sanaa', 'YEM')).toBe("Sana'a");
    // capitals.json: «Washington,  D.C.» con doppio spazio.
    expect(displayPlaceName('Washington,  D.C.', 'USA')).toBe('Washington');
    // cities.json: «Dubaï» (grafia francese) per Dubai.
    expect(displayPlaceName('Dubaï', 'ARE')).toBe('Dubai');
  });

  it('traduce gli esonimi inglesi delle capitali, con il paese giusto', () => {
    expect(displayPlaceName('Paris', 'FRA')).toBe('Parigi');
    expect(displayPlaceName('London', 'GBR')).toBe('Londra');
    expect(displayPlaceName('Moscow', 'RUS')).toBe('Mosca');
    expect(displayPlaceName('København', 'DNK')).toBe('Copenaghen');
    expect(displayPlaceName('Khartoum', 'SDN')).toBe('Khartum');
    expect(displayPlaceName('Riyadh', 'SAU')).toBe('Riyad');
    expect(displayPlaceName('Mexico City', 'MEX')).toBe('Città del Messico');
    // La capitale non usa il nome dello Stato: «Panama» da solo deve restare
    // il paese nel ripiego testuale di eventLocation.
    expect(displayPlaceName('Panama City', 'PAN')).toBe('Città di Panama');
    expect(displayPlaceName('Panama City', 'PAN')).not.toBe(displayPolityName('Panama', 'PAN'));
    expect(displayPlaceName('Guatemala City', 'GTM')).toBe('Città del Guatemala');
    expect(displayPlaceName('Vatican City', 'VAT')).toBe('Città del Vaticano');
  });

  it('traduce le province italiane arrivate in inglese dalla mappa Pax', () => {
    expect(displayPlaceName('Padua', 'ITA')).toBe('Padova');
    expect(displayPlaceName('Mantua', 'ITA')).toBe('Mantova');
    expect(displayPlaceName('Syracuse', 'ITA')).toBe('Siracusa');
    expect(displayPlaceName('Vatican', 'ITA')).toBe('Vaticano');
  });

  it('non riscrive nomi storici o varianti moderne legittime', () => {
    // Nur-Sultan è il nome 2019-2022 della capitale kazaka: non è un refuso.
    expect(displayPlaceName('Nur-Sultan', 'KAZ')).toBe('Nur-Sultan');
    // Kyiv è la traslitterazione moderna: non va retrodatata a Kiev.
    expect(displayPlaceName('Kyiv', 'UKR')).toBe('Kyiv');
  });

  it('non applica esonimi a omonimi di altri paesi', () => {
    expect(displayPlaceName('Paris', 'USA')).toBe('Paris');
    expect(displayPlaceName('London', 'CAN')).toBe('London');
    expect(displayPlaceName('Moscow', 'USA')).toBe('Moscow');
    // Sierre (CHE) è una città svizzera, non un refuso di Sierra Leone.
    expect(displayPlaceName('Sierre', 'CHE')).toBe('Sierre');
    expect(displayPlaceName('Shenzen', 'DEU')).toBe('Shenzen');
  });
});

describe('display names — luoghi del Vaticano', () => {
  it('traduce i POI inglesi del Vaticano con il codice dello Stato o della provincia italiana', () => {
    expect(displayPlaceName('Apostolic Palace', 'VAT')).toBe('Palazzo Apostolico');
    expect(displayPlaceName("Saint Peter's Basilica", 'VAT')).toBe('Basilica di San Pietro');
    expect(displayPlaceName('Apostolic Palace', 'ITA')).toBe('Palazzo Apostolico');
    expect(displayPlaceName("Saint Peter's Square", 'ITA')).toBe('Piazza San Pietro');
    expect(displayPlaceName('Vatican Museums', 'ITA')).toBe('Musei Vaticani');
  });

  it('non tocca nomi sconosciuti o di altri paesi', () => {
    expect(displayPlaceName('Apostolic Palace', 'FRA')).toBe('Apostolic Palace');
    expect(displayPlaceName('Palazzo Nuovo', 'ITA')).toBe('Palazzo Nuovo');
  });
});

describe('display names — altre capitali inglesi note', () => {
  it('traduce Kuwait City e Port-of-Spain con il paese giusto', () => {
    expect(displayPlaceName('Kuwait City', 'KWT')).toBe('Città del Kuwait');
    expect(displayPlaceName('Port-of-Spain', 'TTO')).toBe('Porto di Spagna');
    expect(displayPlaceName('Kuwait City', 'SAU')).toBe('Kuwait City');
  });
});
