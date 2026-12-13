/**
 * World Story — modello della mappa di scelta del paese (C)
 * =======================================================
 * La geometria viene dalla mappa geografica (codici moderni, etichette
 * Natural Earth in russo/inglese). I **nomi** vengono dal server
 * (`template.countries`) appena disponibili. Per uno scenario con registro
 * storico, un codice moderno ritirato (MNE, KOS, SDS…) non è una nuova
 * nazione: la sua geometria appartiene all'owner storico e il tooltip mostra
 * quel nome. Fuori da quel template non esistono sinonimi globali.
 */
import { displayPolityName } from '../../utils/displayNames';

export interface SelectMapCountryProperties {
  code?: string | null;
  /** Nome interno della mappa standard (spesso in russo): mai mostrato. */
  name?: string | null;
  /** Etichetta internazionale, usata solo come ripiego legacy. */
  nameEn?: string | null;
}

export interface SelectMapCountryOptions {
  availableCodes: readonly string[];
  selectedCode?: string | null;
  allowAll?: boolean;
  /** Nomi canonici del server: codice polity → nome visibile. */
  countryNames?: Record<string, string> | null;
  /** Codici moderni ritirati, dal solo `map_registry` di questo template. */
  retiredCodes?: Record<string, string> | null;
}

export interface SelectMapCountryView {
  /** Codice della feature geografica (la geometria non cambia). */
  sourceCode: string;
  /** Codice della polity a cui la geometria appartiene oggi. */
  polityCode: string;
  name: string;
  selectable: boolean;
  selected: boolean;
}

const clean = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const codeKey = (value: unknown): string => clean(value).toUpperCase();

function lookup(map: Record<string, string> | null | undefined, code: string): string {
  if (!map || !code) return '';
  return clean(map[code]) || clean(map[code.toUpperCase()]);
}

export function resolveSelectMapCountry(
  properties: SelectMapCountryProperties,
  options: SelectMapCountryOptions,
): SelectMapCountryView {
  const sourceCode = codeKey(properties.code);
  const mapped = lookup(options.retiredCodes, sourceCode);
  const polityCode = mapped || sourceCode;
  const available = new Set(options.availableCodes.map(codeKey).filter(Boolean));
  // Un codice ritirato non può mai prendere il nome canonico del codice moderno:
  // quella chiave descrive una nazione che nel mondo proiettato non esiste.
  const serverName = lookup(options.countryNames, polityCode)
    || (mapped && mapped !== sourceCode ? '' : lookup(options.countryNames, sourceCode));

  let name = serverName;
  if (!name) {
    if (mapped && mapped !== sourceCode) {
      // Un codice ritirato non torna mai al nome moderno: meglio il codice
      // della polity storica che una nazione che nel 2000 non esisteva.
      name = polityCode;
    } else {
      const international = clean(properties.nameEn);
      name = international ? displayPolityName(international, sourceCode) : sourceCode;
    }
  }

  return {
    sourceCode,
    polityCode,
    name,
    selectable: options.allowAll === true || available.has(polityCode),
    selected: !!options.selectedCode && codeKey(options.selectedCode) === polityCode,
  };
}
