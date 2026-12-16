import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Country, WorldTemplate } from '../../types';
import { CountrySelector, countryDisplayName, countryMatchesQuery } from './CountrySelector';

/**
 * Audit 2026-12-12 — la schermata di scelta paese mostra `template.countries`,
 * cioè le etichette Natural Earth del preset (`pax_modern_provinces/preset.json`:
 * «Dem. Rep. Congo», «S. Sudan», …) oppure i nomi storici già in italiano.
 */
const country = (code: string, name: string): Country => ({ code, name, color: '#334455' });

const template = (countries: Country[]): WorldTemplate => ({
  id: 'pax_modern_provinces',
  name: 'Mondo Pax — Province complete',
  description: 'Scenario moderno.',
  country_codes: ['ITA'],
  base_prompt: '',
  start_date: '2026-01-01',
  historical_accuracy: 0.9,
  countries,
});

const render = (countries: Country[]): string => renderToStaticMarkup(
  <CountrySelector
    template={template(countries)}
    onSelect={() => {}}
    onBack={() => {}}
    difficulty="normal"
  />,
);

const countries = [
  country('ITA', 'Italy'),
  country('COD', 'Dem. Rep. Congo'),
  country('SDS', 'S. Sudan'),
  country('BIH', 'Bosnia and Herz.'),
  country('ARE', 'United Arab Emirates'),
];

describe('CountrySelector — nomi dei paesi in italiano', () => {
  it('mostra i nomi italiani al posto delle etichette inglesi della mappa', () => {
    const html = render(countries);
    expect(html).toContain('Italia');
    expect(html).toContain('Repubblica Democratica del Congo');
    expect(html).toContain('Sud Sudan');
    expect(html).toContain('Bosnia ed Erzegovina');
    expect(html).toContain('Emirati Arabi Uniti');
    expect(html).not.toContain('>Dem. Rep. Congo<');
    expect(html).not.toContain('>S. Sudan<');
    expect(html).not.toContain('>Bosnia and Herz.<');
    expect(html).not.toContain('>United Arab Emirates<');
  });

  it('non mostra il codice ISO accanto al nome (resta solo come attributo tecnico)', () => {
    const html = render(countries);
    expect(html).not.toContain('>COD<');
    expect(html).not.toContain('>SDS<');
    expect(html).toContain('data-country-code="COD"');
    expect(html).toContain('data-country-code="SDS"');
  });

  it('non riscrive i nomi storici curati dal preset', () => {
    const html = render([
      country('ITA', 'Regno d’Italia'),
      country('FRA', 'Repubblica Francese'),
      country('SDS', 'S. Sudan'),
    ]);
    expect(html).toContain('Regno d’Italia');
    expect(html).toContain('Repubblica Francese');
    expect(html).toContain('Sud Sudan');
  });
});

describe('CountrySelector — ricerca sui nomi visibili', () => {
  it('trova il paese anche cercando il nome italiano o il nome grezzo', () => {
    const sudan = country('SDS', 'S. Sudan');
    expect(countryDisplayName(sudan)).toBe('Sud Sudan');
    expect(countryMatchesQuery(sudan, 'sud sudan')).toBe(true);
    expect(countryMatchesQuery(sudan, 's. sudan')).toBe(true);
    expect(countryMatchesQuery(sudan, 'SDS')).toBe(true);
  });

  it('non inventa corrispondenze per altri paesi', () => {
    const congo = country('COG', 'Congo');
    expect(countryDisplayName(congo)).toBe('Congo');
    expect(countryMatchesQuery(congo, 'repubblica democratica')).toBe(false);
    expect(countryMatchesQuery(congo, '')).toBe(true);
  });
});

describe('CountrySelector — ricerca insensibile ad accenti, apostrofi e punteggiatura', () => {
  it('trova il nome visibile ignorando accenti e apostrofi', () => {
    const sao = country('STP', 'São Tomé and Principe');
    expect(countryDisplayName(sao)).toBe('São Tomé e Príncipe');
    expect(countryMatchesQuery(sao, 'sao tome e principe')).toBe(true);
    expect(countryMatchesQuery(sao, 'SAO TOME')).toBe(true);

    const ivorian = country('CIV', "Côte d'Ivoire");
    expect(countryDisplayName(ivorian)).toBe("Costa d'Avorio");
    expect(countryMatchesQuery(ivorian, 'costa d avorio')).toBe(true);
    expect(countryMatchesQuery(ivorian, 'costa d’avorio')).toBe(true);
    expect(countryMatchesQuery(ivorian, 'cote divoire')).toBe(true);
  });

  it('trova il nome grezzo ignorando punteggiatura e maiuscole', () => {
    const sudan = country('SDS', 'S. Sudan');
    expect(countryMatchesQuery(sudan, 's sudan')).toBe(true);
    expect(countryMatchesQuery(sudan, 'ssudan')).toBe(true);
    expect(countryMatchesQuery(country('BIH', 'Bosnia and Herz.'), 'bosnia and herz')).toBe(true);
  });

  it('attraversa anche le lettere che NFD non scompone', () => {
    const faroe = country('FRO', 'Faeroe Is.');
    expect(countryDisplayName(faroe)).toBe('Isole Fær Øer');
    expect(countryMatchesQuery(faroe, 'faer oer')).toBe(true);
    expect(countryMatchesQuery(faroe, 'isole faer oer')).toBe(true);
  });

  it('non riscrive i nomi mostrati: l’identità visibile resta quella verificata', () => {
    const html = render([country('STP', 'São Tomé and Principe'), country('CIV', "Côte d'Ivoire")]);
    expect(html).toContain('São Tomé e Príncipe');
    // React serializza l'apostrofo come entità: il nome resta quello verificato.
    expect(html).toContain('Costa d&#x27;Avorio');
  });

  it('un termine fatto di sola punteggiatura non filtra nulla', () => {
    expect(countryMatchesQuery(country('ITA', 'Italy'), '…')).toBe(true);
  });
});

describe('CountrySelector — bandiere senza segnaposto', () => {
  it('mostra la bandiera dell’Italia e non il cerchio colorato', () => {
    const html = render([country('ITA', 'Italy'), country('SMR', 'San Marino')]);
    // Bandiere come immagini (non emoji), per i codici noti.
    expect(html).toContain('https://flagcdn.com/w40/it.png');
    expect(html).toContain('https://flagcdn.com/w40/sm.png');
    expect(html).not.toContain('🇮🇹');
    expect(html).not.toContain('country-color');
    expect(html).not.toContain('background-color:#334455');
  });

  it('per un codice sconosciuto non inventa una bandiera né un rettangolo', () => {
    const html = render([country('ZZZ', 'Paese ignoto')]);
    expect(html).toContain('Paese ignoto');
    expect(html).not.toContain('country-flag');
    expect(html).not.toContain('country-color');
  });
});
