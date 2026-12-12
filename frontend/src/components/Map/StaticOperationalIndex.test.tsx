import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Region } from '../../types';
import type { MilitaryUnitPayload } from '../../services/api';
import type { CanonicalFacilitySite } from './thematicMapModel';
import { staticOperationalEntries, StaticOperationalIndex } from './StaticOperationalIndex';

const regions = [
  { id: 'gulu', name: 'Gulu', owner: 'UGA', objects: [
    { id: 'plant-1', type: 'factory', name: 'Zuccherificio' },
    { id: 'port-1', type: 'port', name: 'Porto sul lago' },
  ] },
  { id: 'ituri', name: 'Ituri', owner: 'COD', objects: [] },
] as unknown as Region[];
const unit = (id: string, polityId: string, regionId: string, status = 'operational') =>
  ({ id, name: id, polityId, regionId, status } as MilitaryUnitPayload);
const facility = (id: string, regionId: string, polityId: string, operational: boolean | undefined = false): CanonicalFacilitySite =>
  ({ id, regionId, polityId, typeName: 'Zuccherificio', typeId: 'sugar', operational });

describe('Fallback map — canonical operational state', () => {
  it('shows the player army deployed abroad, but not foreign units or destroyed formations', () => {
    const rows = staticOperationalEntries(regions, [
      unit('UPDF Ituri', 'UGA', 'ituri'), unit('Rwanda army', 'RWA', 'ituri'),
      unit('destroyed', 'UGA', 'gulu', 'destroyed'),
    ], [], 'UGA');
    expect(rows).toEqual([
      { id: 'UPDF Ituri', name: 'UPDF Ituri', kind: 'unit', regionId: 'ituri',
        regionName: 'Ituri', status: 'operational' },
      { id: 'plant-1', name: 'Zuccherificio', kind: 'infrastructure',
        regionId: 'gulu', regionName: 'Gulu', status: 'Opera esistente', detail: 'Fabbrica' },
      { id: 'port-1', name: 'Porto sul lago', kind: 'infrastructure',
        regionId: 'gulu', regionName: 'Gulu', status: 'Opera esistente', detail: 'Porto' },
    ]);
  });

  it('keeps status and location from canonical facilities, without double counting map objects', () => {
    const rows = staticOperationalEntries(regions, [], [
      facility('plant-1', 'gulu', 'UGA'),
      facility('foreign-plant', 'ituri', 'COD'),
    ], 'UGA');
    expect(rows.find(row => row.id === 'plant-1')).toMatchObject({
      kind: 'facility', regionId: 'gulu', status: 'non operativo',
    });
    expect(rows.filter(row => row.name === 'Zuccherificio')).toHaveLength(1);
    expect(rows.some(row => row.id === 'foreign-plant')).toBe(false);
  });

  it('un bool assente non inventa un impianto fermo', () => {
    const rows = staticOperationalEntries(regions, [], [
      { ...facility('plant-unknown', 'gulu', 'UGA'), operational: undefined },
    ], 'UGA');
    expect(rows[0].status).toBe('stato operativo non pubblicato');
  });

  it('spiega l’opera: cantiere, tipo previsto, fase e completamento oggetto-specifico', () => {
    const withWorks = [{
      id: 'gulu', name: 'Gulu', owner: 'UGA', objects: [
        {
          id: 'site-1', type: 'construction_site', name: 'Nuovo porto',
          metadata: { plannedType: 'port', status: 'under_construction', phase: 'foundations', startedDate: '2026-11-20' },
        },
        {
          id: 'done-1', type: 'factory', name: 'Zuccherificio nuovo',
          metadata: { status: 'operational', completedDate: '2026-12-01' },
        },
      ],
    }] as unknown as Region[];
    const rows = staticOperationalEntries(withWorks, [], [], 'UGA');
    expect(rows.find(row => row.id === 'site-1')).toMatchObject({
      kind: 'infrastructure', status: 'Cantiere aperto', detail: 'previsto: Porto · fase: Fondazioni',
    });
    expect(rows.find(row => row.id === 'done-1')).toMatchObject({
      kind: 'infrastructure', status: 'Completata il 1 dic 2026', detail: 'Fabbrica',
    });
  });

  it('include le opere `ft_*` del motore e applica la stessa regola sulla data futura', () => {
    const works = [{
      id: 'gulu', name: 'Gulu', owner: 'UGA', objects: [{
        id: 'road-1', type: 'ft_road', name: 'Strada provinciale',
        metadata: { status: 'operational', completedDate: '2026-12-01' },
      }],
    }] as unknown as Region[];
    // La data del gioco è ancora prima: la data futura non prova un
    // completamento già avvenuto.
    const before = staticOperationalEntries(works, [], [], 'UGA', '2026-06-01');
    expect(before.find(row => row.id === 'road-1')).toMatchObject({
      kind: 'infrastructure', status: 'Opera esistente e operativa', detail: 'Strada',
    });
    // Dopo la data, lo stesso oggetto è completato anche nel ripiego statico.
    const after = staticOperationalEntries(works, [], [], 'UGA', '2027-01-01');
    expect(after.find(row => row.id === 'road-1')).toMatchObject({
      kind: 'infrastructure', status: 'Completata il 1 dic 2026', detail: 'Strada',
    });
  });

  it('include le installazioni strategiche e non stampa codici tecnici', () => {
    const strategic = [{
      id: 'gulu', name: 'Gulu', owner: 'UGA', objects: [
        { id: 'base-1', type: 'ft_airbase', name: 'Base aerea del Nord' },
        { id: 'fort-1', type: 'ft_fortification', name: '' },
        { id: 'barracks-1', type: 'ft_barracks', name: 'Caserma Cavour' },
      ],
    }] as unknown as Region[];
    const rows = staticOperationalEntries(strategic, [], [], 'UGA');
    expect(rows.find(row => row.id === 'base-1')).toMatchObject({
      kind: 'infrastructure', name: 'Base aerea del Nord', detail: 'Base aerea',
    });
    // Nome assente: la presentazione del catalogo, mai `ft_fortification`.
    expect(rows.find(row => row.id === 'fort-1')).toMatchObject({
      name: 'Fortificazione', detail: 'Fortificazione',
    });
    expect(rows.map(row => row.name)).not.toContain('ft_fortification');
    expect(rows.find(row => row.id === 'barracks-1')?.detail).toBe('Caserma');
  });

  it('renders real regional drilldowns and no fake marker if the snapshot is empty', () => {
    const rows = staticOperationalEntries(regions, [unit('UPDF Ituri', 'UGA', 'ituri')], [], 'UGA');
    const html = renderToStaticMarkup(<StaticOperationalIndex entries={rows} onRegionClick={() => {}} onUnitClick={() => {}} />);
    expect(html).toContain('Situazione operativa');
    expect(html).toContain('Ituri · operational');
    expect(html).toContain('Zuccherificio');
    expect(renderToStaticMarkup(<StaticOperationalIndex entries={[]} />)).toBe('');
  });
});
