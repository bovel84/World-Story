/**
 * R5 — La forma di governo dichiarata dal preset.
 *
 * Rimisura 2026-12-08 (NGA): il bollettino diceva «Forma di governo non
 * registrata» mentre il catalogo del preset la dichiara
 * (`simulation/polities.json`, `governmentFormAtStart`, obbligatorio nel
 * formato `SimulationCatalog`). La scheda paese non può ignorare un dato che
 * il mondo ha già: legge il preset, e solo per ciò che il preset non dichiara
 * resta il registro statico.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';

const DB = path.join(os.tmpdir(), `preset-governments-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = DB;
process.env.JWT_SECRET ??= 'test-secret';

import { presetGovernments } from '../src/game/PresetGovernments';

let worldRepository: typeof import('../src/repositories/world.repository')['worldRepository'];
beforeAll(async () => {
  const database = await import('../src/database');
  database.initDatabase();
  worldRepository = (await import('../src/repositories/world.repository')).worldRepository;
});

describe('R5 — forme di governo del preset', () => {
  it('indicizza `governmentFormAtStart` per codice polity', () => {
    const forms = presetGovernments('millennium_dawn');
    expect(forms.NGA).toBe('repubblica presidenziale federale');
    expect(forms.DEU).toBe('repubblica federale parlamentare');
    expect(forms.RUS).toBe('repubblica federale presidenziale');
  });

  it('senza preset (o con un preset ignoto) non inventa nulla', () => {
    expect(presetGovernments(null)).toEqual({});
    expect(presetGovernments('preset_che_non_esiste')).toEqual({});
  });
});

describe('R5 — il mondo si ricorda del suo preset', () => {
  it('il template del mondo porta alle forme dichiarate dal suo catalogo', () => {
    worldRepository.createWithRegions(
      { id: 'md-gov', name: 'Millennium Dawn', startDate: '2000-01-01', templateId: 'millennium_dawn' },
      [{ id: 'lagos', name: 'Lagos', color: '#112233', owner: 'NGA', population: 1_000_000, gdp: 10, militaryPower: 1, objects: [] }],
    );
    // La catena è quella vera: id del mondo → template → catalogo del preset.
    expect(worldRepository.getTemplateId('md-gov')).toBe('millennium_dawn');
    expect(presetGovernments(worldRepository.getTemplateId('md-gov')).NGA).toBe('repubblica presidenziale federale');
  });
});
