import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Country, WorldTemplate } from '../../types';
import {
  CountrySelector,
  buildCountrySelectionModel,
  countryMatchesQuery,
  countryDisplayName,
} from './CountrySelector';

/**
 * C — selezione di uno scenario datato (millennium_dawn, 2000-01-01).
 *
 * `countries` pubblica TUTTE le politie proiettate, `map_registry` dichiara
 * quali non sono selezionabili e quali codici moderni sono ritirati. La UI deve
 *  - escludere i non selezionabili da elenco, ricerca, mappa e raccomandazioni;
 *  - dirlo in una nota accessibile, senza farli sparire in silenzio;
 *  - non aggiungere i codici ritirati come nuove nazioni.
 */

const country = (code: string, name: string): Country => ({ code, name, color: '#334455' });

const countries: Country[] = [
  country('ITA', 'Repubblica Italiana'),
  country('ARE', 'Emirati Arabi Uniti'),
  country('SRB', 'Repubblica Federale di Jugoslavia'),
  country('SWZ', 'Swaziland'),
  country('TLS', 'Timor Est (Amministrazione transitoria delle Nazioni Unite)'),
];

const millenniumTemplate = (overrides: Partial<WorldTemplate> = {}): WorldTemplate => ({
  id: 'millennium_dawn',
  name: 'Millennium Dawn',
  description: 'Scenario al 1° gennaio 2000.',
  country_codes: ['ITA', 'ARE', 'SRB', 'SWZ', 'TLS'],
  recommended_codes: ['ITA', 'ARE', 'SRB', 'SWZ', 'TLS'],
  base_prompt: '',
  start_date: '2000-01-01',
  historical_accuracy: 0.9,
  countries,
  map_registry: {
    schema_version: 1,
    as_of: '2000-01-01',
    map_source: 'pax_modern_provinces',
    polity_count: countries.length,
    playable_count: countries.length - 1,
    non_playable_codes: ['TLS'],
    retired_codes: { KOS: 'SRB', MNE: 'SRB', SDS: 'SDN', SSD: 'SDN', CUW: 'ANT', SXM: 'ANT', MAF: 'FRA' },
    registry: 'data/presets/millennium_dawn/map-identity.json',
  },
  ...overrides,
});

const render = (template: WorldTemplate = millenniumTemplate()): string => renderToStaticMarkup(
  <CountrySelector template={template} onSelect={() => {}} onBack={() => {}} difficulty="normal" />,
);

describe('CountrySelector — modello di selezione datato', () => {
  it('esclude il territorio non selezionabile da elenco, ricerca e raccomandazioni', () => {
    const model = buildCountrySelectionModel(millenniumTemplate());

    expect(model.selectableCodes).not.toContain('TLS');
    expect(model.selectableCountries.map(item => item.code)).not.toContain('TLS');
    expect(model.recommendedCodes.has('TLS')).toBe(false);
    expect(model.selectableCountries.filter(item => countryMatchesQuery(item, 'timor'))).toEqual([]);
    expect(model.nonPlayable.map(item => item.code)).toEqual(['TLS']);
  });

  it('non trasforma i codici ritirati in nuove nazioni selezionabili', () => {
    const model = buildCountrySelectionModel(millenniumTemplate({
      recommended_codes: ['ITA', 'MNE'],
    }));

    expect(model.selectableCodes).not.toContain('MNE');
    expect(model.selectableCodes).not.toContain('KOS');
    expect(model.recommendedCodes.has('MNE')).toBe(false);
    expect(model.retiredCodes.MNE).toBe('SRB');
  });

  it('espone i nomi canonici del server per la mappa, senza riscriverli', () => {
    const model = buildCountrySelectionModel(millenniumTemplate());

    expect(model.countryNames.SRB).toBe('Repubblica Federale di Jugoslavia');
    expect(model.countryNames.ARE).toBe('Emirati Arabi Uniti');
    expect(model.countryNames.TLS).toBe('Timor Est (Amministrazione transitoria delle Nazioni Unite)');
    expect(countryDisplayName(model.selectableCountries.find(item => item.code === 'SWZ')!)).toBe('Swaziland');
  });

  it('un template senza registro mantiene il percorso legacy: tutti selezionabili e nessuna nota', () => {
    const legacy = millenniumTemplate();
    delete (legacy as Partial<WorldTemplate>).map_registry;
    delete (legacy as Partial<WorldTemplate>).recommended_codes;
    const model = buildCountrySelectionModel(legacy);

    expect(model.selectableCodes).toContain('TLS');
    expect(model.nonPlayable).toEqual([]);
    expect(model.retiredCodes).toEqual({});
    expect(render(legacy)).not.toContain('data-non-playable-note');
  });
});

describe('CountrySelector — resa della transizione non selezionabile', () => {
  it('mostra tre nomi canonici del server e nessuna voce TLS/MNE nell’elenco', () => {
    const html = render();

    expect(html).toContain('Emirati Arabi Uniti');
    expect(html).toContain('Repubblica Federale di Jugoslavia');
    expect(html).toContain('Swaziland');
    expect(html).not.toContain('data-country-code="TLS"');
    expect(html).not.toContain('data-country-code="MNE"');
    expect(html).not.toContain('>Montenegro<');
  });

  it('dichiara in una nota accessibile che TLS resta sulla mappa ma non è selezionabile', () => {
    const html = render();

    expect(html).toContain('data-non-playable-note');
    expect(html).toContain('role="note"');
    expect(html).toContain('data-non-playable="TLS"');
    expect(html).toContain('Timor Est (Amministrazione transitoria delle Nazioni Unite)');
    expect(html).toContain('2000');
    expect(html).toContain('territorio resta sulla mappa');
  });

  it('la mappa riceve i nomi canonici e i codici ritirati solo da questo template', () => {
    const model = buildCountrySelectionModel(millenniumTemplate());
    expect(model.countryNames.SRB).toBe('Repubblica Federale di Jugoslavia');
    expect(model.retiredCodes).toMatchObject({ KOS: 'SRB', MNE: 'SRB' });
  });
});
