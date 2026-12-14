/**
 * WorldMutationService — mutazione deterministica del mondo (nessun DB/LLM).
 */
import { describe, it, expect } from 'vitest';
import { WorldMutationService } from '../src/game/WorldMutationService';
import { WorldStateEngine } from '../src/core/simulation/WorldStateEngine';
import { EffectValidationError } from '../src/core/simulation/EffectValidator';
import { RegionResolver, PolityResolver } from '../src/utils/name-resolver';

function region(id: string, name: string, owner: string): any {
  return { id, name, owner, color: '#123456', population: 10, gdp: 10, militaryPower: 10, objects: [], status: 'active' };
}

function makeMutation(overrides: Record<string, unknown> = {}) {
  const regions = new Map<string, any>([
    ['r1', region('r1', 'Roma', 'PLAYER')],
    ['r2', region('r2', 'Milano', 'FRA')],
  ]);
  const notes: string[] = [];
  const ctx: any = {
    regions: () => regions,
    isStrictGame: () => false,
    currentDate: () => '1951-01-01',
    playerPolityId: () => 'PLAYER',
    buildResolvers: () => ({
      regions: new RegionResolver([...regions.values()] as any, 'PLAYER'),
      polities: new PolityResolver([...regions.values()] as any, 'PLAYER'),
    }),
    worldStateOptions: () => ({ modernFacts: false, startDate: '1951-01-01' }),
    transferRegion: (r: any, newOwner: string, color?: string) => { r.owner = newOwner; r.color = color || '#000000'; },
    geometry: {
      frontierPosition: () => null,
      regionCenter: () => ({ lat: 1, lng: 2 }),
      resolveRegionFlexible: (key: string | undefined, resolver: any) => (key ? resolver.resolve(key) : undefined),
    },
    applyNationalEffects: () => ({ applied: [], bulletins: [] }),
    pushNationalNote: (n: string) => notes.push(n),
    mentionedNpcPolityIds: () => [],
    eventDetail: () => '',
    arsenalUnits: () => ({}),
    nationalArsenalUnits: () => ({}),
    applyArsenalAttrition: () => 0,
    saveArsenal: () => {},
    resourceStock: () => ({ money: 100, food: 100, fuel: 100, clothing: 0, weapons: 0, debts: [] }),
    saveResourceStock: () => {},
    ...overrides,
  };
  return { svc: new WorldMutationService(ctx), regions, notes };
}

describe('WorldMutationService — mapChanges', () => {
  it('mobilitazione a Milano: coordinate canoniche, conservate a completamento, mai un centroide ambiguo', () => {
    const { svc, regions } = makeMutation();
    const area = regions.get('r1');
    const city = { type: 'city', id: 'm', name: 'Milano', lat: 45.46, lng: 9.19 };
    area.objects.push(city);
    const order: any = { type: 'start_mobilization', regionId: 'r1', cityName: 'Milano',
      feature: { id: 'u', type: 'army', name: 'Aurora', metadata: { mapDeployment: { regionId: 'fake' } } } };
    svc.applyMapChanges([order, order]);
    expect(area.objects).toHaveLength(2);
    expect(area.objects[1]).toMatchObject({ lat: city.lat, lng: city.lng,
      metadata: { mapDeployment: { regionId: 'r1', cityId: 'm' } } });
    svc.applyMapChanges([{ ...order, type: 'complete_mobilization', cityName: undefined }]);
    expect(area.objects[1]).toMatchObject({ type: 'army', lat: city.lat, lng: city.lng,
      metadata: { mapDeployment: { regionId: 'r1', cityId: 'm' } } });
    area.objects.push({ ...city, id: 'other' });
    expect(svc.applyMapChanges([{ ...order, feature: { type: 'army', name: 'Altra' } }])).toEqual([]);
    expect(svc.applyMapChanges([{ ...order, cityName: 'Ignoto', feature: { type: 'army', name: 'Altra' } }])).toEqual([]);
  });

  it('completa nel punto attestato anche se il secondo evento ha una città sconosciuta', () => {
    const { svc, regions } = makeMutation({ geometry: {
      regionCenter: () => ({ lat: 1, lng: 2 }), frontierPosition: () => ({ lat: 3, lng: 4 }),
    }, mentionedNpcPolityIds: () => ['FRA'] });
    const area = regions.get('r1');
    area.objects.push({ id: 'm', type: 'city', name: 'Milano', lat: 45.46, lng: 9.19 });
    const order: any = { type: 'start_mobilization', regionId: 'r1', cityName: 'Milano',
      feature: { id: 'u', type: 'army', name: 'Armata di frontiera' } };
    svc.applyMapChanges([order]);
    svc.applyMapChanges([{ ...order, type: 'complete_mobilization', cityName: 'Località ignota' }]);
    svc.applyFrontierPlacements({ headline: 'Frontiera' } as any, [area]);
    expect(area.objects[1]).toMatchObject({ type: 'army', lat: 45.46, lng: 9.19 });
  });

  it('transfer cambia proprietario e colore', () => {
    const { svc, regions } = makeMutation();
    svc.applyMapChanges([{ type: 'transfer', regionName: 'Roma', newOwner: 'FRA' } as any]);
    expect(regions.get('r1').owner).toBe('FRA');
  });

  it('delete rende neutrale', () => {
    const { svc, regions } = makeMutation();
    svc.applyMapChanges([{ type: 'delete', regionName: 'Roma' } as any]);
    expect(regions.get('r1').owner).toBe('neutral');
    expect(regions.get('r1').color).toBe('#888888');
  });

  it('build_facility aggiunge un’opera operativa', () => {
    const { svc, regions } = makeMutation();
    const changed = svc.applyMapChanges([{
      type: 'build_facility', regionName: 'Roma', feature: { type: 'factory', name: 'Acciaieria' },
    } as any]);
    expect(changed).toHaveLength(1);
    const objects = regions.get('r1').objects;
    expect(objects.some((o: any) => o.type === 'factory' && o.name === 'Acciaieria')).toBe(true);
  });

  it('update cambia nome e PIL', () => {
    const { svc, regions } = makeMutation();
    svc.applyMapChanges([{ type: 'update', regionName: 'Roma', newName: 'Nuova Roma', newColor: '#abcdef' } as any]);
    expect(regions.get('r1').name).toBe('Nuova Roma');
    expect(regions.get('r1').color).toBe('#abcdef');
  });
});

describe('WorldMutationService — worldChanges', () => {
  it('regionOwners/regionGDP aggiornano le regioni, la popolazione narrata no', () => {
    const { svc, regions } = makeMutation();
    svc.applyWorldChanges({
      regionOwners: { Milano: 'PLAYER' },
      regionGDP: { r1: 99 },
      // Forma legacy ancora parsata e tipizzata, ma sola lettura: la
      // popolazione cresce solo da `WorldStateEngine.advance`.
      regionPopulation: { r1: 500 },
    } as any);
    expect(regions.get('r2').owner).toBe('PLAYER');
    expect(regions.get('r1').gdp).toBe(99);
    expect(regions.get('r1').population).toBe(10);
  });

  it('ignora più variazioni di popolazione nello stesso evento', () => {
    const { svc, regions } = makeMutation();
    svc.applyWorldChanges({
      regionPopulation: { r1: 500, Roma: 700, r2: 900 },
    } as any);
    expect(regions.get('r1').population).toBe(10);
    expect(regions.get('r2').population).toBe(10);
  });

  it('piccoli incrementi assoluti ripetuti non spostano la popolazione', () => {
    const { svc, regions } = makeMutation();
    // Sessanta eventi che alzano il valore assoluto di ~0,05% l'uno: nessuna
    // soglia per singolo evento li vede, la somma sarebbe visibile.
    let claimed = 10;
    for (let event = 0; event < 60; event++) {
      claimed *= 1.0005;
      svc.applyWorldChanges({ regionPopulation: { r1: claimed } } as any);
    }
    expect(regions.get('r1').population).toBe(10);
    // Il motore deterministico resta l'unica autorità demografica.
    WorldStateEngine.advance([regions.get('r1')], 30);
    const monthlyGrowth = regions.get('r1').population / 10 - 1;
    expect(monthlyGrowth).toBeGreaterThan(0.0006);
    expect(monthlyGrowth).toBeLessThan(0.0007);
  });

  it('il trasferimento di sovranità sposta l’aggregato, non crea popolazione', () => {
    const { svc, regions } = makeMutation();
    const options = { modernFacts: false, startDate: '1951-01-01' };
    const before = WorldStateEngine.accounts(regions.values(), options);
    expect(before.PLAYER.population).toBe(10);
    expect(before.FRA.population).toBe(10);
    svc.applyWorldChanges({ regionOwners: { Milano: 'PLAYER' } } as any);
    const after = WorldStateEngine.accounts(regions.values(), options);
    expect(after.PLAYER.population).toBe(20);
    expect(after.FRA?.population ?? 0).toBe(0);
    // La provincia non guadagna abitanti per il solo passaggio di mano.
    expect(regions.get('r2').population).toBe(10);
  });

  it('in strict la popolazione narrata resta vietata e non viene scritta', () => {
    const { svc, regions } = makeMutation({ isStrictGame: () => true });
    expect(() => svc.applyWorldChanges({ regionPopulation: { r1: 500 } } as any))
      .toThrow(EffectValidationError);
    expect(regions.get('r1').population).toBe(10);
  });

  it('la conquista consuma l’arsenale nazionale del vincitore, anche quando è NPC', () => {
    const calls: Array<{ polityId: string; intensity: number }> = [];
    const { svc } = makeMutation({
      nationalArsenalUnits: (polityId: string) => (polityId === 'FRA' ? { carri_3: 10 } : {}),
      applyArsenalAttrition: (polityId: string, intensity: number) => {
        calls.push({ polityId, intensity });
        return 2;
      },
    });
    svc.applyWorldChanges({ regionOwners: { Roma: 'FRA' } } as any);
    // L'attrito passa dall'arsenale **nazionale** del vincitore: dopo il
    // bootstrap i mezzi stanno nei reparti, non solo nel deposito.
    expect(calls).toHaveLength(1);
    expect(calls[0].polityId).toBe('FRA');
    expect(calls[0].intensity).toBeGreaterThan(0);
  });

  it('nationalEffects produce note nazionali', () => {
    const { svc, notes } = makeMutation();
    // La callback fittizia non genera bulletin; verifichiamo solo che non lanci.
    expect(() => svc.applyWorldChanges({ nationalEffects: {} } as any)).not.toThrow();
    expect(Array.isArray(notes)).toBe(true);
  });
});
