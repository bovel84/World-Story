import { describe, expect, it } from 'vitest';
import type { Region, World } from '../../types';
import { normalizeGameWorld } from '../../services/gameWorld';
import { buildEventLocationIndex, resolveEventLocation } from './eventLocation';

/**
 * C — il feed (eventLocation) legge i nomi autorevoli del mondo, non il
 * `polityName` stale della regione. Le chiavi restano l'owner/i region ID: il
 * testo di una notizia non viene riscritto.
 */
const region = (over: Partial<Region> & Pick<Region, 'id' | 'name' | 'owner'>): Region => ({
  color: '#777777',
  population: 0,
  gdp: 0,
  militaryPower: 0,
  objects: [],
  borders: [],
  status: 'active' as Region['status'],
  metadata: {},
  ...over,
});

describe('eventLocation — nomi del mondo autorevoli', () => {
  it('il nome del paese nel feed è quello di world.polityNames, non la grafia stale della regione', () => {
    const normalized = normalizeGameWorld({
      id: 'world',
      name: 'Mondo',
      regions: {
        BEOGRAD: region({ id: 'BEOGRAD', name: 'Belgrado', owner: 'SRB', polityName: 'Serbia' }),
        PODGORICA: region({ id: 'PODGORICA', name: 'Podgorica', owner: 'SRB', polityName: 'Serbia' }),
      },
      polityNames: { SRB: 'Repubblica Federale di Jugoslavia' },
    } as World);

    const index = buildEventLocationIndex(Object.values(normalized.regions));
    const country = resolveEventLocation({ headline: 'La Repubblica Federale di Jugoslavia apre i colloqui' }, index);
    expect(country?.regionIds.sort()).toEqual(['BEOGRAD', 'PODGORICA']);
    expect(country?.label).toBe('Repubblica Federale di Jugoslavia');
    // La vecchia grafia non resta indicizzata come paese parallelo.
    expect(resolveEventLocation({ headline: 'La Serbia apre i colloqui' }, index)).toBeNull();
  });

  it('un evento attribuito a una provincia resta la provincia, non il nome del paese', () => {
    const normalized = normalizeGameWorld({
      id: 'world',
      name: 'Mondo',
      regions: {
        BEOGRAD: region({ id: 'BEOGRAD', name: 'Belgrado', owner: 'SRB', polityName: 'Serbia' }),
      },
      polityNames: { SRB: 'Repubblica Federale di Jugoslavia' },
    } as World);

    const index = buildEventLocationIndex(Object.values(normalized.regions));
    expect(resolveEventLocation({ headline: 'Piano nazionale', regionIds: ['BEOGRAD'] }, index))
      .toEqual({ label: 'Belgrado', regionIds: ['BEOGRAD'] });
  });
});
