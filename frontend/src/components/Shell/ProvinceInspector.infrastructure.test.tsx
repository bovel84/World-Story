/**
 * Opere nel dossier del territorio — presentazione onesta
 * ======================================================
 * Il layer Infrastrutture non deve stampare codici tecnici (`facilityTypeId`,
 * `factory`, `ft_airbase`) e non deve trasformare il silenzio del catalogo sullo
 * stato di esercizio in un «non operativo». Lo stato ignoto è un gruppo
 * separato: né «Operative» né «Non operative».
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { MapObject, Region } from '../../types';
import type { CanonicalFacilitySite } from '../Map/thematicMapModel';
import { buildMapContextIndex } from '../Map/mapContext';
import { buildThematicMapModel } from '../Map/thematicMapModel';
import { ProvinceInspector } from './ProvinceInspector';

const object = (id: string, type: string, name: string, metadata: Record<string, unknown> = {}): MapObject =>
  ({ id, type, name, owner: 'ITA', metadata });

const region = (objects: MapObject[]): Region => ({
  id: 'ROM', name: 'Roma', owner: 'ITA', flag: 'ITA', polityName: 'Italia', color: '#315f87',
  population: 1_000_000, gdp: 500, militaryPower: 1, objects, borders: [], status: 'active', metadata: {},
} as Region);

const FACILITIES: CanonicalFacilitySite[] = [
  { id: 'fac-ignoto', regionId: 'ROM', typeId: 'ft_refinery', typeName: 'Raffineria', operational: undefined,
    ownerActorId: 'act-1', ownerActorName: 'Raffinazione di Stato', controllerActorId: 'act-1', polityId: 'ITA' },
  { id: 'fac-fermo', regionId: 'ROM', typeId: 'ft_foundry', typeName: 'Altoforno', operational: false,
    ownerActorId: 'act-2', ownerActorName: 'Acciaierie del Nord', controllerActorId: 'act-2', polityId: 'ITA' },
];

const render = (objects: MapObject[]) => {
  const world = [region(objects)];
  const model = buildThematicMapModel({
    regions: world, relationships: { ITA: {} }, playerPolityId: 'ITA',
    resourceCandidates: [], worldFacilities: FACILITIES,
  });
  const index = buildMapContextIndex({ regions: world, units: [], fronts: [] });
  return renderToStaticMarkup(<ProvinceInspector
    context={{ kind: 'region', region: world[0] }}
    index={index}
    allRegions={world}
    playerPolityId="ITA"
    snapshotKey="snapshot"
    activeLayer="infrastructure"
    thematicModel={model}
    onClose={() => {}}
    onSelectRegion={() => {}}
    onSelectUnit={() => {}}
    onSelectFront={() => {}}
    onFocusRegion={() => {}}
  />);
};

describe('ProvinceInspector — opere del territorio', () => {
  it('lo stato canonico non pubblicato non diventa «non operativo» e ha un gruppo proprio', () => {
    const html = render([]);
    expect(html).toContain('stato operativo non pubblicato');
    expect(html).toContain('Stato non pubblicato');
    expect(html).toContain('data-infrastructure-item="fac-ignoto"');
    expect(html).toContain('data-infrastructure-state="unknownState"');
    // Solo l'impianto dichiarato fermo usa «non operativo».
    expect(html.split('non operativo').length - 1).toBe(1);
    expect(html).toContain('data-infrastructure-item="fac-fermo"');
    expect(html).toContain('data-infrastructure-state="inactive"');
  });

  it('non stampa id tecnici né il tipo grezzo del territorio', () => {
    const html = render([
      object('fac-1', 'factory', 'Acciaierie'),
      object('base-1', 'ft_airbase', 'Base aerea del Nord'),
      object('fort-1', 'ft_fortification', 'Vallo alpino'),
      object('barracks-1', 'ft_barracks', 'Caserma Cavour'),
      object('site-1', 'construction', 'Cantiere storico', { phase: 'structure' }),
    ]);
    expect(html).toContain('Fabbrica');
    expect(html).toContain('Base aerea');
    expect(html).toContain('Fortificazione');
    expect(html).toContain('Caserma');
    expect(html).not.toContain('ft_refinery');
    expect(html).not.toContain('ft_airbase');
    expect(html).not.toContain('ft_fortification');
    expect(html).not.toContain('ft_barracks');
    expect(html).not.toMatch(/>factory</);
    // Le tre famiglie strategiche restano riconoscibili come installazioni.
    expect(html.split('installazione strategica').length - 1).toBe(3);
    expect(html).toContain('data-infrastructure-state="strategic"');
  });

  it('anche il cantiere legacy `construction` finisce nel gruppo «In costruzione»', () => {
    const html = render([object('site-1', 'construction', 'Cantiere storico', { phase: 'structure' })]);
    expect(html).toContain('In costruzione');
    expect(html).toContain('data-infrastructure-item="site-1"');
    expect(html).toContain('data-infrastructure-kind="construction"');
    expect(html).toContain('data-infrastructure-state="underConstruction"');
    expect(html.split('data-infrastructure-item="site-1"').length - 1).toBe(1);
  });
});
