import { describe, expect, it } from 'vitest';
import { countryLabelOnSelectMap } from './WorldSelectMap';

/**
 * Audit 2026-12-12 — `data/geojson/countries.geojson` porta `name` nella lingua
 * interna della mappa standard (russo: «Италия», «Южный Судан») e `nameEn` con
 * l'etichetta internazionale che il tooltip deve mostrare. Il codice della
 * feature è l'evidenza che lega l'alias al paese giusto.
 */
describe('WorldSelectMap — etichetta del tooltip', () => {
  it('usa il nome internazionale, mai quello interno della mappa', () => {
    expect(countryLabelOnSelectMap({ code: 'ITA', name: 'Италия', nameEn: 'Italy' })).toBe('Italia');
    expect(countryLabelOnSelectMap({ code: 'DEU', name: 'Германия', nameEn: 'Germany' })).toBe('Germania');
    expect(countryLabelOnSelectMap({ code: 'SDS', name: 'Южный Судан', nameEn: 'S. Sudan' })).toBe('Sud Sudan');
    expect(countryLabelOnSelectMap({ code: 'SLB', name: 'Соломоновы Острова', nameEn: 'Solomon Is.' })).toBe('Isole Salomone');
  });

  it('traduce solo con il codice della stessa feature', () => {
    // «Italy» con il codice della Germania non è l'Italia.
    expect(countryLabelOnSelectMap({ code: 'DEU', name: 'Германия', nameEn: 'Italy' })).toBe('Italy');
  });

  it('senza nome internazionale mostra il codice, mai il nome interno', () => {
    expect(countryLabelOnSelectMap({ code: 'ITA', name: 'Италия' })).toBe('ITA');
    expect(countryLabelOnSelectMap({ code: 'SDS', name: 'Южный Судан' })).toBe('SDS');
    expect(countryLabelOnSelectMap({ code: 'SDS', name: '' })).toBe('SDS');
  });
});
