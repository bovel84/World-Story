import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { MilitaryUnitPayload } from '../../services/api';
import type { Region } from '../../types';
import { buildMapContextIndex } from '../Map/mapContext';
import { buildThematicMapModel } from '../Map/thematicMapModel';
import { ProvinceInspector } from './ProvinceInspector';

const region = (id: string, name: string, borders: string[]): Region => ({
  id,
  name,
  owner: 'ITA',
  flag: 'ITA',
  polityName: 'Italy',
  color: '#315f87',
  population: 100,
  gdp: 10,
  militaryPower: 1,
  objects: [],
  borders,
  status: 'active',
  metadata: {},
} as Region);

const regions = [
  region('ITA1', 'Rome', ['TOS']),
  region('TOS', 'Florence', ['ITA1']),
];
const index = buildMapContextIndex({ regions, units: [], fronts: [] });
const thematicModel = buildThematicMapModel({
  regions,
  relationships: null,
  playerPolityId: 'ITA',
  resourceCandidates: [],
  worldFacilities: [],
});

const baseProps = {
  index,
  allRegions: regions,
  playerPolityId: 'ITA',
  snapshotKey: 'snapshot',
  activeLayer: 'political' as const,
  thematicModel,
  onClose: () => {},
  onSelectRegion: () => {},
  onSelectUnit: () => {},
  onSelectFront: () => {},
  onFocusRegion: () => {},
};

const unit: MilitaryUnitPayload = {
  id: 'ita-alpha', polityId: 'ITA', armyId: 'army-ita', name: 'I Armata',
  personnel: 1000, equipment: {}, monthlyNeeds: { fuel: 1, weapons: 1, food: 1 },
  readiness: 0.8, status: 'operational', regionId: 'ITA1', regionName: 'Rome',
  updatedDate: '1951-01-01', legacyDerived: false, order: 'defend', frontId: null,
};

describe('ProvinceInspector — nomi localizzati coerenti', () => {
  it('usa lo stesso nome localizzato nel titolo e nei confini', () => {
    const html = renderToStaticMarkup(<ProvinceInspector {...baseProps}
      context={{ kind: 'region', region: regions[0] }} />);
    expect(html).toContain('>Roma<');
    expect(html).toContain('>Firenze<');
    expect(html).not.toContain('>Rome<');
    expect(html).not.toContain('>Florence<');
  });

  it('localizza la provincia anche nella posizione di un reparto', () => {
    const html = renderToStaticMarkup(<ProvinceInspector {...baseProps}
      context={{ kind: 'unit', unit }} />);
    expect(html).toContain('Posizione');
    expect(html).toContain('>Roma<');
    expect(html).not.toContain('>Rome<');
  });

  it('localizza la destinazione del trasferimento tramite la regione canonica', () => {
    const moving: MilitaryUnitPayload = {
      ...unit,
      movement: {
        path: ['ITA1', 'TOS'], targetRegionId: 'TOS', targetRegionName: 'Florence',
        startedDate: '1951-01-01', pathIndex: 0, daysPerHop: 7, remainingDaysToNextHop: 3,
        totalHops: 1, estimatedArrivalDate: '1951-01-08', motorized: true,
      },
    };
    const html = renderToStaticMarkup(<ProvinceInspector {...baseProps}
      context={{ kind: 'unit', unit: moving }} />);
    expect(html).toContain('Destinazione');
    expect(html).toContain('>Firenze<');
    expect(html).not.toContain('>Florence<');
  });
});
