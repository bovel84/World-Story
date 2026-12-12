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
