/**
 * P1 Forze — E2: la vista legge la riconciliazione, non la inventa.
 *
 * Fixture Italia-like: 10 armate da 22.416 uomini, 5.840 equipaggi, 43 scafi in
 * 6 flotte, 75 impianti (44 fabbriche + 25 cantieri + 6 centri di ricerca),
 * 524 linee libere. Le asserzioni colpiscono il testo che finisce a schermo.
 */
import { describe, expect, it } from 'vitest';
import type { OperatingPicturePayload, OperatingReconciliationPayload } from '../../services/api';
import { forzeReadout, reconciliationOf } from './forzeReconciliation';

const reconciliation: OperatingReconciliationPayload = {
  source: 'persistent',
  counts: {
    formations: 10,
    armies: 10,
    units: 2,
    fronts: 0,
    fleets: 6,
    ships: 43,
    facilities: 75,
    factories: 44,
    shipyards: 25,
    researchCenters: 6,
    mines: 1,
    constructions: 1,
  },
  personnel: {
    total: 230_000,
    land: 224_160,
    crews: 5_840,
    unattributed: 0,
    armies: 10,
    units: 2,
    unitPersonnel: 0,
  },
  spend: { total: 1.91, land: 1.86, navy: 0.05, unattributed: 0 },
  readiness: { weightedPct: 70, doctrinePct: 80, unitsCounted: 2, personnelCounted: 15_000 },
  industry: {
    totalLines: 524,
    usedLines: 0,
    freeLines: 524,
    utilizationPct: 0,
    // Un'industria inattiva non ha domanda: nessuna linea usata e nessuna
    // linea di manutenzione. La domanda reale è la fixture `demandPicture`.
    maintenanceLines: 0,
    blocked: false,
    saturated: false,
    basis: '75 impianti censiti',
  },
  naval: {
    ships: 43,
    fleets: 6,
    maintenanceShips: 7,
    underConstruction: 2,
    maintenanceLines: 0,
  },
  notes: ['Gli equipaggi navali sono uno stock separato dal personale di terra.'],
};

const picture: OperatingPicturePayload = {
  objects: [],
  chains: [],
  counts: {},
  conventions: [],
  reconciliation,
};

/** 12 linee di manutenzione concorrono alla domanda: usate 12, libere 512. */
const demandPicture: OperatingPicturePayload = {
  ...picture,
  reconciliation: {
    ...reconciliation,
    industry: {
      ...reconciliation.industry,
      usedLines: 12,
      freeLines: 512,
      utilizationPct: 2.3,
      maintenanceLines: 12,
    },
    naval: { ...reconciliation.naval, maintenanceLines: 12 },
  },
};

const lines = (block: { lines: Array<{ label: string; value: string }> }) =>
  block.lines.map(line => `${line.label}: ${line.value}`).join(' | ');

describe('E2 — uomini e spesa si chiudono a schermo', () => {
  it('mostra 230.000 = 224.160 terra + 5.840 equipaggi', () => {
    const readout = forzeReadout(picture)!;
    expect(readout.personnel.headline).toContain('230.000');
    expect(readout.personnel.headline).toContain('224.160');
    expect(readout.personnel.headline).toContain('5.840');
    expect(lines(readout.personnel)).toContain('Reparti di terra: 224.160');
    expect(lines(readout.personnel)).toContain('Equipaggi navali: 5.840');
    expect(readout.personnel.unattributed).toBeNull();
  });

  it('mostra 1,910 = 1,860 reparti + 0,050 marina', () => {
    const readout = forzeReadout(picture)!;
    expect(readout.spend.headline).toContain('1,910 mld');
    expect(readout.spend.headline).toContain('1,860 mld');
    expect(readout.spend.headline).toContain('0,050 mld');
    expect(readout.spend.unattributed).toBeNull();
  });

  it('dichiara il residuo invece di spalmarlo', () => {
    const readout = forzeReadout({
      ...picture,
      reconciliation: { ...reconciliation, personnel: { ...reconciliation.personnel, land: 201_744, unattributed: 22_416 } },
    })!;
    expect(readout.personnel.headline).toContain('22.416 non attribuiti');
    expect(readout.personnel.unattributed?.label).toBe('Non attribuito');
    expect(readout.personnel.unattributed?.tone).toBe('warning');
  });

  it('in legacy non inventa equipaggi né spesa navale', () => {
    const legacy = forzeReadout({
      ...picture,
      reconciliation: {
        ...reconciliation,
        source: 'derived',
        personnel: { ...reconciliation.personnel, total: 224_160, land: 224_160, crews: null },
        spend: { total: 1.86, land: 1.86, navy: null, unattributed: 0 },
      },
    })!;
    expect(legacy.personnel.headline).not.toContain('5.840');
    expect(lines(legacy.personnel)).toContain('Equipaggi navali: non separati');
    expect(legacy.spend.headline).not.toContain('0,050');
    expect(lines(legacy.spend)).toContain('Marina: non separata');
    expect(legacy.personnel.legacy).toBe(true);
  });

  it('un residuo negativo si legge con il meno: mai «+ −»', () => {
    const readout = forzeReadout({
      ...picture,
      reconciliation: {
        ...reconciliation,
        spend: { total: 1.86, land: 1.86, navy: 0.05, unattributed: -0.05 },
      },
    })!;
    expect(readout.spend.headline).not.toContain('+ −');
    expect(readout.spend.headline).not.toContain('+ -');
    expect(readout.spend.headline).toContain('− 0,050 mld');
    expect(readout.spend.unattributed?.value).toBe('−0,050 mld');
  });

  it('anche il residuo uomini negativo usa il meno tipografico', () => {
    const readout = forzeReadout({
      ...picture,
      reconciliation: {
        ...reconciliation,
        personnel: { ...reconciliation.personnel, total: 224_160, land: 230_000, unattributed: -5_840 },
      },
    })!;
    expect(readout.personnel.headline).not.toContain('+ −');
    expect(readout.personnel.headline).not.toContain('+ -');
    expect(readout.personnel.headline).toContain('− 5.840');
    expect(readout.personnel.unattributed?.value).toBe('−5.840');
  });

  it('un residuo che si legge «0,000» non è presentato come un numero', () => {
    const readout = forzeReadout({
      ...picture,
      reconciliation: {
        ...reconciliation,
        spend: { ...reconciliation.spend, unattributed: 0.0004 },
      },
    })!;
    expect(readout.spend.unattributed).toBeNull();
    expect(readout.spend.headline).not.toContain('0,000 mld non attribuiti');
    expect(lines(readout.spend)).not.toContain('Non attribuito');
  });
});

describe('E2 — prontezza osservabile distinta dalla dottrina', () => {
  it('mostra 70,0% ponderato contro 80,0% di dottrina e spiega la differenza', () => {
    const readout = forzeReadout(picture)!.readiness;
    expect(readout.headline).toContain('70,0%');
    expect(readout.headline).toContain('80,0%');
    expect(readout.headline).toContain('dottrina');
    expect(readout.observedPct).toBe(70);
    expect(readout.doctrinePct).toBe(80);
    expect(readout.gapPct).toBe(-10);
    expect(lines(readout)).toContain('Differenza: −10,0%');
    expect(readout.lines.find(line => line.label === 'Differenza')?.note).toMatch(/non è un errore/);
  });

  it('senza reparti osservabili non inventa una percentuale', () => {
    const readout = forzeReadout({
      ...picture,
      reconciliation: {
        ...reconciliation,
        readiness: { weightedPct: null, doctrinePct: 80, unitsCounted: 0, personnelCounted: 0 },
      },
    })!;
    expect(readout.readiness.headline).toContain('non calcolabile');
    expect(readout.readiness.observedPct).toBeNull();
    expect(lines(readout.readiness)).toContain('Reparti osservati: non calcolabile');
  });
});

describe('E2 — conteggi reali e impianti', () => {
  it('mostra reparti, armate, scafi, flotte e la scomposizione degli impianti', () => {
    const readout = forzeReadout(picture)!.counts;
    expect(readout.headline).toContain('10 reparti');
    expect(readout.headline).toContain('43 scafi');
    expect(readout.headline).toContain('75 impianti');
    const text = lines(readout);
    expect(text).toContain('Reparti e armate: 10 reparti in 10 armate');
    expect(text).toContain('Scafi e flotte: 43 scafi in 6 flotte');
    expect(text).toContain('75 impianti = 44 fabbriche + 25 cantieri + 6 centri di ricerca');
  });

  it('non fa coincidere contenitori e reparti', () => {
    const readout = forzeReadout(picture)!.counts;
    expect(readout.formations).toBe(10);
    expect(readout.containers).toBe(10);
    expect(readout.lines[0].note).toMatch(/contenitori e reparti non sono lo stesso numero/);
  });
});

describe('E2 — industria e manutenzione spiegate', () => {
  it('524 linee libere non diventano «industria al 0%»', () => {
    const readout = forzeReadout(picture)!.industry;
    expect(readout.headline).toContain('524 linee libere su 524');
    expect(readout.headline).toContain('industria inattiva, non spenta');
    expect(readout.headline).not.toContain('0%');
    expect(readout.explanation).toMatch(/non è un guasto/);
    expect(lines(readout)).toContain('Linee totali: 524');
    expect(lines(readout)).toContain('Linee usate: 0');
    // Inattiva ≠ in manutenzione: senza domanda non ci sono linee da mostrare.
    expect(readout.lines.some(line => line.label === 'Linee di manutenzione')).toBe(false);
  });

  it('spiega l’industria satura senza allarmismo', () => {
    const readout = forzeReadout({
      ...picture,
      reconciliation: {
        ...reconciliation,
        industry: { ...reconciliation.industry, usedLines: 500, freeLines: 24, utilizationPct: 95.4, saturated: true },
      },
    })!.industry;
    expect(readout.headline).toContain('500 linee usate su 524');
    expect(readout.explanation).toMatch(/satura/);
  });

  it('tiene separate le linee di manutenzione dalle navi', () => {
    const readout = forzeReadout(demandPicture)!;
    expect(readout.naval.headline).toContain('43 scafi in 6 flotte');
    expect(readout.naval.headline).toContain('7 scafi in manutenzione');
    const text = lines(readout.naval);
    expect(text).toContain('Scafi in manutenzione: 7');
    expect(text).toContain('Linee di manutenzione: 12');
    expect(readout.naval.lines.find(line => line.label === 'Linee di manutenzione')?.note)
      .toMatch(/non è il numero di navi/);
  });

  it('dice che la manutenzione concorre alle linee usate, non a una riserva', () => {
    const readout = forzeReadout(demandPicture)!.industry;
    expect(readout.headline).toContain('12 linee usate su 524');
    expect(lines(readout)).toContain('Linee usate: 12');
    expect(lines(readout)).toContain('Linee libere: 512');
    const note = readout.lines.find(line => line.label === 'Linee di manutenzione')?.note ?? '';
    expect(note).toMatch(/usate/);
    expect(note).toMatch(/satura/);
    expect(note).toMatch(/non è il numero di navi/);
  });

  it('in legacy non deduce gli scafi dalle linee', () => {
    const readout = forzeReadout({
      ...picture,
      reconciliation: { ...reconciliation, naval: { ...reconciliation.naval, maintenanceShips: null } },
    })!;
    expect(readout.naval.headline).not.toContain('manutenzione');
    expect(lines(readout.naval)).toContain('Scafi in manutenzione: non pubblicati');
    expect(readout.naval.lines.find(line => line.label === 'Scafi in manutenzione')?.note)
      .toMatch(/non si deduce/);
  });
});

describe('E2 — payload vecchio e note', () => {
  it('senza riconciliazione non mostra una scheda inventata', () => {
    expect(reconciliationOf(null)).toBeNull();
    expect(forzeReadout(null)).toBeNull();
    expect(forzeReadout({ objects: [], chains: [], counts: {}, conventions: [] })).toBeNull();
  });

  it('porta a schermo le note di lettura del motore', () => {
    expect(forzeReadout(picture)!.notes).toEqual(reconciliation.notes);
  });
});
