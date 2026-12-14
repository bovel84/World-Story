import { afterEach, describe, expect, it } from 'vitest';
import { useGameStore } from './gameStore';
import type { World } from '../types';

afterEach(() => useGameStore.getState().reset());

describe('World snapshots from the real API', () => {
  it('indexes array snapshots by canonical ID so subsequent checkpoints can find the province', () => {
    const region = { id: 'world-uige', name: 'Uíge', owner: 'AGO', objects: [] };
    const wire = { id: 'world', regions: [region] };
    useGameStore.getState().setCurrentWorld(wire as unknown as World);
    const loaded = useGameStore.getState().currentWorld!;
    expect(Array.isArray(loaded.regions)).toBe(false);
    expect(loaded.regions['world-uige']).toBe(region);
    expect(loaded.regions['0']).toBeUndefined();
    expect(wire.regions).toEqual([region]);
    const delta = { id: region.id, owner: 'COG', color: '#ff4400', objects: [{ id: 'unit', type: 'mobilization', name: 'Eroi', lat: -7, lng: 15 }] };
    useGameStore.getState().setCurrentWorld({ ...loaded, regions: { ...loaded.regions, [delta.id]: { ...loaded.regions[delta.id], ...delta } } });
    expect(useGameStore.getState().currentWorld!.regions[region.id]).toMatchObject(delta);
  });

  it('occupation retains the sovereign flag, annexation replaces it even without another owner change', () => {
    const store = useGameStore.getState();
    const world = { id: 'm', polityNames: { AUT: 'Austria', ITA: 'Italia' } };
    const occupied = { id: 'x', owner: 'ITA', flag: 'AUT', occupation: { sovereignId: 'AUT', sovereignColor: '#112233' } };
    store.setCurrentWorld({ ...world, regions: [occupied] } as unknown as World);
    expect(useGameStore.getState().currentWorld!.regions.x.flag).toBe('AUT');
    store.setCurrentWorld({ ...world, regions: [{ ...occupied, occupation: null }] } as unknown as World);
    expect(useGameStore.getState().currentWorld!.regions.x).toMatchObject({ flag: 'ITA', polityName: 'Italia' });
  });

  it('applies authoritative polity names at the store boundary, including owner changes', () => {
    const beograd = { id: 'BEOGRAD', name: 'Belgrado', owner: 'SRB', polityName: 'Serbia' };
    useGameStore.getState().setCurrentWorld({
      id: 'world',
      regions: [beograd],
      polityNames: { SRB: 'Repubblica Federale di Jugoslavia', HRV: 'Repubblica di Croazia' },
    } as unknown as World);

    const loaded = useGameStore.getState().currentWorld!;
    expect(loaded.regions.BEOGRAD).toMatchObject({
      name: 'Belgrado',
      owner: 'SRB',
      polityName: 'Repubblica Federale di Jugoslavia',
    });

    useGameStore.getState().setCurrentWorld({
      ...loaded,
      regions: { ...loaded.regions, BEOGRAD: { ...loaded.regions.BEOGRAD, owner: 'HRV' } },
    });
    expect(useGameStore.getState().currentWorld!.regions.BEOGRAD.polityName).toBe('Repubblica di Croazia');
  });

  it('does not lend an old owner name to an unregistered new authority in a checkpoint', () => {
    useGameStore.getState().setCurrentWorld({
      id: 'world', regions: [{ id: 'region', name: 'Sirmia', owner: 'SRB' }],
      polityNames: { SRB: 'Repubblica Federale di Jugoslavia' },
    } as unknown as World);
    const opened = useGameStore.getState().currentWorld!;
    useGameStore.getState().setCurrentWorld({
      ...opened, regions: { region: { ...opened.regions.region, owner: 'LGN' } },
    });
    const checkpoint = useGameStore.getState().currentWorld!;
    expect(checkpoint.regions.region.polityName).toBeUndefined();
    useGameStore.getState().setCurrentWorld({
      ...checkpoint, regions: { region: { ...checkpoint.regions.region, polityName: 'Lega del Nord' } },
    });
    expect(useGameStore.getState().currentWorld!.regions.region.polityName).toBe('Lega del Nord');
  });

  it('keeps already indexed worlds stable and accepts clearing the session', () => {
    const world = { id: 'world', regions: {} } as World;
    useGameStore.getState().setCurrentWorld(world);
    expect(useGameStore.getState().currentWorld).toBe(world);
    useGameStore.getState().setCurrentWorld(null);
    expect(useGameStore.getState().currentWorld).toBeNull();
  });
});
