/**
 * World Story — Country Selector Component
 * =====================================
 * Scelta del paese dopo la selezione del template.
* Fase 4: layout a due colonne — a sinistra la mappa del mondo (WorldSelectMap),
 * a destra l'elenco compatto dei paesi. Il clic seleziona il paese,
 * il pulsante «Gioca» conferma la scelta (onSelect).
* Se /api/geo/countries non è disponibile — fallback sulla vecchia griglia country-grid.
 */

import React, { useMemo, useState } from 'react';
import type { WorldTemplate, Country } from '../../types';
import { displayPolityName } from '../../utils/displayNames';
import { FlagIcon } from './FlagIcon';
import { flagImageUrlFor } from '../../utils/flagEmoji';
import { formatDateNumeric } from '../../utils/format';
import { WorldSelectMap } from './WorldSelectMap';

/**
 * Etichetta di presentazione di una politia: il preset Pax porta le etichette
 * Natural Earth in inglese («Dem. Rep. Congo»), gli altri preset i nomi
 * storici già in italiano (che nessun alias tocca). Il codice ISO resta
 * l'identità tecnica (attributi/ricerca), ma non accompagna più il nome a schermo.
 */
export const countryDisplayName = (country: Pick<Country, 'code' | 'name'>): string =>
  displayPolityName(country.name, country.code);

const MONTHS_IT = [
  'gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno',
  'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre',
];

const formatScenarioDate = (iso: string): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) return iso;
  const [, year, month, day] = match;
  const monthName = MONTHS_IT[Number(month) - 1];
  return monthName ? `${Number(day)} ${monthName} ${year}` : iso;
};

export interface CountrySelectionModel {
  countries: Country[];
  selectableCountries: Country[];
  selectableCodes: string[];
  recommendedCodes: Set<string>;
  nonPlayable: Array<{ code: string; name: string }>;
  countryNames: Record<string, string>;
  retiredCodes: Record<string, string>;
  asOf: string | null;
}

/**
 * Legge il template di uno scenario datato senza duplicare la verità nel JSX.
 * `map_registry` è opzionale: senza registro il percorso legacy resta identico
 * (nessuna esclusione, nessun sinonimo, nessuna nota).
 */
export function buildCountrySelectionModel(template: WorldTemplate): CountrySelectionModel {
  const countries = template.countries ?? [];
  const registry = template.map_registry ?? null;
  const nonPlayableCodes = new Set(
    (registry?.non_playable_codes ?? []).map(code => String(code).trim().toUpperCase()).filter(Boolean),
  );
  const selectableCountries = nonPlayableCodes.size
    ? countries.filter(country => !nonPlayableCodes.has(String(country.code).trim().toUpperCase()))
    : countries;
  const selectableCodeSet = new Set(
    selectableCountries.map(country => String(country.code).trim().toUpperCase()).filter(Boolean),
  );
  const recommendedSource = template.recommended_codes ?? template.country_codes ?? [];
  const recommendedCodes = new Set(
    recommendedSource
      .map(code => String(code).trim().toUpperCase())
      .filter(code => code && !nonPlayableCodes.has(code))
      // In uno scenario con registro una raccomandazione deve essere anche una
      // voce selezionabile: un codice ritirato o assente non gonfia il conteggio.
      // Senza registro il percorso legacy resta identico.
      .filter(code => !registry || selectableCodeSet.has(code)),
  );
  const nonPlayable = countries
    .filter(country => nonPlayableCodes.has(String(country.code).trim().toUpperCase()))
    .map(country => ({ code: country.code, name: countryDisplayName(country) }));
  const countryNames = Object.fromEntries(
    countries.map(country => [String(country.code).trim().toUpperCase(), countryDisplayName(country)]),
  );
  const retiredCodes = Object.fromEntries(
    Object.entries(registry?.retired_codes ?? {})
      .map(([from, to]) => [String(from).trim().toUpperCase(), String(to).trim().toUpperCase()])
      .filter(([from, to]) => from && to),
  );

  return {
    countries,
    selectableCountries,
    selectableCodes: selectableCountries.map(country => country.code),
    recommendedCodes,
    nonPlayable,
    countryNames,
    retiredCodes,
    asOf: registry?.as_of ?? null,
  };
}

/**
 * Chiave di ricerca: accenti, apostrofi e punteggiatura non contano, così
 * «costa d avorio», «costa d’avorio» e «Costa d'Avorio» sono lo stesso termine.
 * Serve **solo** a filtrare: il nome mostrato resta quello verificato da
 * `countryDisplayName` (nessuna riscrittura visibile).
 */
// Lettere che NFD non scompone (`ø`, `æ`, `ß`…) e che la ricerca deve comunque
// attraversare: «Faeroe» trova «Isole Fær Øer».
const FOLDED_LETTERS: Readonly<Record<string, string>> = Object.freeze({
  æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', ł: 'l', ß: 'ss', þ: 'th', ı: 'i',
});

const searchKey = (value: string): string => value
  .normalize('NFD')
  .replace(/\p{M}+/gu, '')
  .toLowerCase()
  .replace(/[æœøđðłßþı]/g, letter => FOLDED_LETTERS[letter])
  .replace(/[^\p{L}\p{N}]+/gu, '');

/** La ricerca accetta il nome mostrato, il nome grezzo del dataset e il codice. */
export const countryMatchesQuery = (country: Pick<Country, 'code' | 'name'>, query: string): boolean => {
  const term = searchKey(query);
  if (!term) return true;
  return [countryDisplayName(country), country.name, country.code]
    .some(value => searchKey(value).includes(term));
};

interface CountrySelectorProps {
  template: WorldTemplate;
  onSelect: (countryCode: string) => void;
  onBack: () => void;
  difficulty: string;
}

export const CountrySelector: React.FC<CountrySelectorProps> = ({ template, onSelect, onBack, difficulty }) => {
  // MAP-COMPLETE: `countries` è TUTTE le politie della mappa (non più solo le
  // «nazioni giocabili»). `country_codes`/`recommended_codes` sono le
  // CONSIGLIATE. Per gli scenari datati `map_registry` esclude i territori non
  // selezionabili e mappa i soli codici moderni ritirati di questo template.
  const model = useMemo(() => buildCountrySelectionModel(template), [template]);
  const { selectableCountries, recommendedCodes, countryNames, retiredCodes } = model;
  // Paese selezionato (ma non ancora confermato)
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  // false → i dati geografici non sono caricati, mostriamo la griglia fallback senza mappa
  const [mapAvailable, setMapAvailable] = useState(true);
  // Ricerca paesi
  const [search, setSearch] = useState('');

  // Codici paese del template — cliccabili sulla mappa (i non selezionabili no).
  const availableCodes = model.selectableCodes;

  // Paesi filtrati dalla ricerca — le nazioni consigliate restano in cima
  // (ordine stabile: prima chi ha un ruolo storico nello scenario).
  const filteredCountries = useMemo(() => {
    const base = search.trim()
      ? selectableCountries.filter(c => countryMatchesQuery(c, search))
      : selectableCountries;
    return [...base].sort((a, b) => {
      const ra = recommendedCodes.has(a.code.toUpperCase()) ? 0 : 1;
      const rb = recommendedCodes.has(b.code.toUpperCase()) ? 0 : 1;
      if (ra !== rb) return ra - rb;
      return countryDisplayName(a).localeCompare(countryDisplayName(b), 'it');
    });
  }, [selectableCountries, search, recommendedCodes]);

  // Testo descrizione difficoltà
  const difficultyLabel: Record<string, { label: string; effect: string }> = {
    story: { label: 'Storia (molto facile)', effect: 'IA più narrativa, vincoli morbidi, economia generosa' },
    easy: { label: 'Facile', effect: 'Vincoli realistici attenuati, recupero rapido' },
    normal: { label: 'Normale', effect: 'Equilibrio storico, conseguenze piene' },
    hard: { label: 'Difficile', effect: 'Vincoli stringenti, IA aggressiva, risorse scarse' },
    very_hard: { label: 'Molto difficile', effect: 'Simulazione rigorosa, margine d\'errore minimo' },
  };
  const diff = difficultyLabel[difficulty] || { label: difficulty, effect: '—' };

  // Dossier strategico per il paese selezionato
  const selectedCountry = selectableCountries.find((c) => c.code === selectedCode) ?? null;

  /** Conferma della scelta — solo dopo il clic su "Gioca" */
  const confirmSelection = () => {
    if (selectedCode) onSelect(selectedCode);
  };

  return (
    <div className="country-selector">
      <div className="selector-header">
        <button className="btn-back" onClick={onBack}>← Indietro</button>
        <h2>Scegli il paese: {template.name}</h2>
      </div>

      <div className="template-info">
        <div className="start-date">Inizio simulazione · {formatDateNumeric(template.start_date, template.start_date)}</div>
        <div className="map-completeness">
          Mappa completa: <strong>{selectableCountries.length}</strong> entità selezionabili
          {model.nonPlayable.length > 0 && <> · <strong>{model.nonPlayable.length}</strong> {model.nonPlayable.length === 1 ? 'territorio non selezionabile' : 'territori non selezionabili'}</>}
          {recommendedCodes.size > 0 && <> · <strong>{recommendedCodes.size}</strong> consigliate (★)</>}
        </div>
        <details className="template-lore">
          <summary>Contesto dello scenario</summary>
          <p>{template.description}</p>
        </details>
      </div>

      {model.nonPlayable.length > 0 && (
        <div
          className="country-transition-note"
          role="note"
          aria-label="Territori non selezionabili"
          data-non-playable-note
        >
          <strong>
            Non selezionabili{model.asOf ? ` al ${formatScenarioDate(model.asOf)}` : ''}:
          </strong>{' '}
          {model.nonPlayable.map(({ code, name }, index) => (
            <span key={code} data-non-playable={code}>
              {name}{index < model.nonPlayable.length - 1 ? '; ' : ''}
            </span>
          ))}
          {' '}il territorio resta sulla mappa, ma non è uno Stato selezionabile in questo scenario.
        </div>
      )}

      {mapAvailable ? (
/* Modalità principale: mappa del mondo + elenco compatto */
        <div className="country-selector-layout">
          <div className="country-selector-map">
            <WorldSelectMap
              availableCodes={availableCodes}
              selectedCode={selectedCode}
              onSelect={setSelectedCode}
              countryNames={countryNames}
              retiredCodes={retiredCodes}
              onError={() => setMapAvailable(false)}
            />
            <div className="world-select-legend" aria-hidden="true">
              <span className="legend-item"><i className="legend-swatch selected" /> Selezionato</span>
              <span className="legend-item"><i className="legend-swatch available" /> Disponibile</span>
              <span className="legend-item"><i className="legend-swatch disabled" /> Non disponibile</span>
            </div>
          </div>
          <div className="country-list">
            <input
              className="country-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cerca paese…"
              aria-label="Cerca paese per nome o codice"
            />
            {filteredCountries.map((country) => {
              return (
                <button
                  key={country.code}
                  type="button"
                  data-country-code={country.code}
                  data-selectable="true"
                  className={`country-list-item${selectedCode === country.code ? ' selected' : ''}${recommendedCodes.has(country.code.toUpperCase()) ? ' recommended' : ''}`}
                  onClick={() => setSelectedCode(country.code)}
                  aria-pressed={selectedCode === country.code}
                >
                  {flagImageUrlFor(country.code, country.name) && <span className="country-flag" aria-hidden="true"><FlagIcon code={country.code} name={country.name} /></span>}
                  <div className="country-name">{countryDisplayName(country)}</div>
                  {recommendedCodes.has(country.code.toUpperCase()) && (
                    <span className="country-recommended" title="Nazione consigliata per questo scenario">★</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
/* Fallback: vecchia griglia di card senza mappa */
        <div className="country-grid">
          {filteredCountries.map((country) => {
            return (
              <button
                key={country.code}
                type="button"
                data-country-code={country.code}
                data-selectable="true"
                className={`country-card${selectedCode === country.code ? ' selected' : ''}${recommendedCodes.has(country.code.toUpperCase()) ? ' recommended' : ''}`}
                onClick={() => setSelectedCode(country.code)}
                aria-pressed={selectedCode === country.code}
              >
                {flagImageUrlFor(country.code, country.name) && <span className="country-flag" aria-hidden="true"><FlagIcon code={country.code} name={country.name} /></span>}
                <div className="country-name">{countryDisplayName(country)}</div>
                {recommendedCodes.has(country.code.toUpperCase()) && (
                  <span className="country-recommended" title="Nazione consigliata per questo scenario">★</span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Pannello di conferma: dossier paese + difficoltà */}
      {selectedCountry && (
        <div className="country-dossier" role="region" aria-label="Dossier paese">
          <div className="country-dossier-header">
            {flagImageUrlFor(selectedCountry.code, selectedCountry.name) && (
              <span className="country-dossier-flag" aria-hidden="true">
                <FlagIcon code={selectedCountry.code} name={selectedCountry.name} className="flag-icon--lg" />
              </span>
            )}
            <div>
              <div className="country-dossier-name">{countryDisplayName(selectedCountry)}</div>
              {recommendedCodes.has(selectedCountry.code.toUpperCase()) && (
                <div className="country-dossier-code">
                  <span className="country-recommended" title="Nazione consigliata per questo scenario">★ consigliata</span>
                </div>
              )}
            </div>
          </div>
          <div className="country-dossier-meta">
            <span>Posizione: <strong>potenza regionale</strong></span>
            <span>Difficoltà: <strong>{diff.label}</strong></span>
          </div>
          <p className="country-dossier-effect">{diff.effect}</p>
          <p className="country-dossier-strengths">
            <strong>Punti di forza:</strong> industria, posizione strategica, alleanze potenziali
          </p>
          <p className="country-dossier-challenges">
            <strong>Sfide iniziali:</strong> energia, debito, pressioni regionali
          </p>
        </div>
      )}
      <div className="country-confirm-bar">
        <span className="country-confirm-label">
          {selectedCountry
            ? `Selezionato: ${countryDisplayName(selectedCountry)}`
            : 'Scegli un paese sulla mappa o nell\'elenco'}
        </span>
        <button
          className="btn-play"
          disabled={!selectedCode}
          onClick={confirmSelection}
        >
          {selectedCountry ? 'Avvia come ' + countryDisplayName(selectedCountry) : 'Gioca'}
        </button>
      </div>
    </div>
  );
};

export default CountrySelector;
