/**
 * P1 Forze — riconciliazione di lettura (Task E1).
 *
 * Il quadro operativo pubblica gli stessi oggetti di sempre; qui si verificano
 * le **proiezioni di lettura** che li rendono coerenti senza toccare lo stato:
 *
 *  - uomini: totale del motore = reparti di terra + equipaggi + eventuale resto
 *    non attribuito (Italia-like: 230.000 = 224.160 + 5.840);
 *  - spesa: totale = reparti + marina + resto (1,910 = 1,860 + 0,050);
 *  - prontezza osservabile dei reparti (ponderata per uomini) ≠ prontezza di
 *    dottrina pubblicata dal motore;
 *  - conteggi reali: reparti ≠ contenitori, 43 scafi ≠ 6 flotte, 75 impianti =
 *    44 fabbriche + cantieri + centri di ricerca;
 *  - linee di manutenzione ≠ navi in manutenzione;
 *  - nomi di risorse e sedi italiani in **presentazione**, senza toccare ID o
 *    dataset della mappa.
 *
 * SQLite non è usato: nessun DB live, nessuno stato di gioco. L'eventuale DB
 * di sviluppo del backend non viene aperto (nessuna import di `database`).
 */
import { describe, expect, it } from 'vitest';
import {
  displayPlaceName,
  displayResourceName,
} from '../src/core/simulation/DisplayAliases';
import {
  facilityGroupOf,
  operatingPicture,
  operatingReconciliation,
  type OperatingFact,
  type OperatingObject,
  type OperatingReconciliationInput,
} from '../src/core/simulation/OperationalObjects';
import {
  advanceConstructions,
  persistentObjects,
} from '../src/core/simulation/OperationalState';
import type { MilitaryManpower } from '../src/core/simulation/MilitaryDoctrine';
import type { MilitaryPersonnelState } from '../src/core/simulation/PersonnelStock';

const fact = (
  section: OperatingFact['section'], label: string, value: number | null, unit: OperatingFact['unit'],
  tone?: OperatingFact['tone'], text?: string,
): OperatingFact => ({ section, label, value, unit, tone: tone ?? 'neutral', text: text ?? null });

/** Valore numerico di un fatto pubblicato, o `null` se il fatto non esiste. */
const factOf = (object: OperatingObject | undefined, label: string): number | null => {
  const row = object?.facts.find(item => item.label === label);
  if (!row || row.value === null || row.value === undefined) return null;
  const value = Number(row.value);
  return Number.isFinite(value) ? value : null;
};

const object = (
  id: string, kind: OperatingObject['kind'], facts: OperatingFact[], extra: Partial<OperatingObject> = {},
): OperatingObject => ({
  id,
  kind,
  label: id,
  subtitle: null,
  status: 'operational',
  statusLabel: 'Operativa',
  parentId: null,
  regionId: null,
  regionName: null,
  facts,
  problems: [],
  actions: [],
  why: null,
  ...extra,
});

/** Dieci armate italiane: 22.416 uomini e 0,186 mld ciascuna. */
const armies = Array.from({ length: 10 }, (_, index) => object(`army-${index + 1}`, 'army', [
  fact('stato', 'Reparti', 1, 'numero'),
  fact('personale', 'Uomini', 22_416, 'numero'),
  fact('costi', "Spese dell'armata", 0.186, 'mld'),
], { parentId: 'force', regionName: 'Turin', regionId: `ITA-${index + 1}` }));

const force = object('force', 'force', [
  fact('personale', 'Uomini in armi', 230_000, 'numero'),
  fact('capacita', 'Prontezza', 80, 'pct'),
  fact('costi', 'Spesa militare', 1.91, 'mld'),
]);

/** Marina Italia-like: 43 scafi in 6 flotte, 5.840 uomini di equipaggio. */
const navy = object('navy', 'navy', [
  fact('stato', 'Navi in servizio', 43, 'numero'),
  fact('stato', 'In manutenzione', 12, 'numero'),
  fact('personale', 'Equipaggi', 5_840, 'numero'),
  fact('costi', 'Spesa della marina', 0.05, 'mld'),
]);

const fleets = Array.from({ length: 6 }, (_, index) => object(`fleet-${index + 1}`, 'fleet', [
  fact('stato', 'Navi', [8, 8, 8, 8, 6, 5][index], 'numero'),
  fact('personale', 'Equipaggi', [1_000, 1_000, 1_000, 1_000, 900, 940][index], 'numero'),
], { parentId: 'navy' }));

const ships = Array.from({ length: 43 }, (_, index) => object(`ship-${index + 1}`, 'ship', [], {
  parentId: `fleet-${(index % 6) + 1}`,
  status: index < 7 ? 'maintenance' : 'operational',
  statusLabel: index < 7 ? 'In manutenzione' : 'Operativa',
}));

/** 75 impianti: 44 fabbriche, 25 cantieri navali, 6 centri di ricerca. */
const facilities: OperatingObject[] = [
  ...Array.from({ length: 44 }, (_, index) => object(`factory-ITA-${index + 1}`, 'facility', [
    fact('stato', 'Linee di lavorazione', 10, 'numero'),
  ], { category: 'steel_mill', subtitle: 'Acciaieria' })),
  ...Array.from({ length: 25 }, (_, index) => object(`shipyard-ITA-${index + 1}`, 'facility', [
    fact('stato', 'Linee di lavorazione', 4, 'numero'),
  ], { category: 'shipyard', subtitle: 'Cantiere navale' })),
  ...Array.from({ length: 6 }, (_, index) => object(`research-ITA-${index + 1}`, 'facility', [
    fact('stato', 'Linee di ricerca', 6, 'numero'),
  ], { category: 'research_center', subtitle: 'Centro di ricerca' })),
];

const units = [
  object('unit-1', 'unit', [
    fact('stato', 'Uomini', 10_000, 'numero'),
    fact('capacita', 'Prontezza', 60, 'pct'),
  ], { parentId: 'army-1' }),
  object('unit-2', 'unit', [
    fact('stato', 'Uomini', 5_000, 'numero'),
    fact('capacita', 'Prontezza', 90, 'pct'),
  ], { parentId: 'army-1' }),
];

const objects: OperatingObject[] = [
  force, ...armies, navy, ...fleets, ...ships, ...facilities, ...units,
  object('mine-ITA-iron', 'mine', [fact('stato', 'Giacimento', 4, 'numero')]),
  object('construction-1', 'construction', [fact('stato', 'Avanzamento', 40, 'pct')]),
];

const manpower: MilitaryManpower = {
  population: 59_000_000,
  eligiblePopulation: 10_030_000,
  totalMilitaryPool: 10_030_000,
  // Overlay dello stock persistente: terra + equipaggi.
  activePersonnel: 230_000,
  reservePersonnel: 207_000,
  mobilizedPersonnel: 0,
  availableReserve: 207_000,
  formations: 10,
  mobilizedFormations: 0,
  menPerFormation: 22_416,
  mobilizationCap: 5_015_000,
  mobilizationHeadroom: 5_015_000,
  overMobilized: false,
};

const personnel: MilitaryPersonnelState = {
  activePersonnel: 224_160,
  trainedReserve: 207_000,
  mobilizedPersonnel: 0,
  shipCrew: 5_840,
  updatedDate: '2000-01-01',
};

/**
 * Industria davvero inattiva: nessuna domanda, quindi nessuna linea usata e
 * nessuna linea di manutenzione. Una capacity con `used: 0` e
 * `byKind.maintenance: 12` non può esistere: `industrialCapacityOf` calcola
 * `used = min(total, demand)` e `demand = somma di byKind`.
 */
const capacity = {
  total: 524,
  used: 0,
  free: 524,
  utilizationPct: 0,
  demand: 0,
  satisfactionPct: 100,
  overflowFactor: 1,
  saturated: false,
  blocked: false,
  allocations: [],
  byKind: { military_production: 0, project: 0, maintenance: 0 },
  defenceSharePct: 0,
  totalBasis: '75 impianti censiti',
};

/**
 * Domanda reale dei cantieri: 12 linee di manutenzione concorrono alla domanda
 * totale, quindi alle linee **usate**, e lasciano 512 linee libere.
 */
const capacityWithMaintenanceDemand = {
  total: 524,
  used: 12,
  free: 512,
  utilizationPct: 2.3,
  demand: 12,
  satisfactionPct: 100,
  overflowFactor: 1,
  saturated: false,
  blocked: false,
  allocations: [{
    id: 'maint-cantieri',
    kind: 'maintenance' as const,
    label: 'Manutenzione impianti',
    capacityDemand: 12,
    sector: 'Manutenzione impianti',
    basis: 'Obbligo di manutenzione dichiarato dal catalogo impianti.',
  }],
  byKind: { military_production: 0, project: 0, maintenance: 12 },
  defenceSharePct: 0,
  totalBasis: '75 impianti censiti',
};

const reconciliationInput = (overrides: Partial<OperatingReconciliationInput> = {}): OperatingReconciliationInput => ({
  objects,
  manpower,
  personnel,
  capacity,
  readinessPct: 80,
  shipsUnderConstruction: 2,
  ...overrides,
});

describe('Forze E1 — riconciliazione di personale e spesa', () => {
  it('chiude i conti: 230.000 = 224.160 terra + 5.840 equipaggi', () => {
    const result = operatingReconciliation(reconciliationInput());
    expect(result.source).toBe('persistent');
    expect(result.personnel.total).toBe(230_000);
    expect(result.personnel.land).toBe(224_160);
    expect(result.personnel.crews).toBe(5_840);
    expect(result.personnel.unattributed).toBe(0);
    expect(result.personnel.armies).toBe(10);
  });

  it('chiude la spesa: 1,910 = 1,860 reparti + 0,050 marina', () => {
    const result = operatingReconciliation(reconciliationInput());
    expect(result.spend.total).toBe(1.91);
    expect(result.spend.land).toBe(1.86);
    expect(result.spend.navy).toBe(0.05);
    expect(result.spend.unattributed).toBe(0);
  });

  it('dichiara il resto non attribuito invece di spalmarlo sui reparti', () => {
    const partial = objects.filter(item => item.kind !== 'army' || item.id !== 'army-10');
    const result = operatingReconciliation(reconciliationInput({ objects: partial }));
    // Nove armate su dieci: il decimo reparto non è nel quadro, il totale resta
    // quello del motore e la differenza è un residuo leggibile.
    expect(result.personnel.land).toBe(201_744);
    expect(result.personnel.unattributed).toBe(22_416);
    expect(result.spend.land).toBeCloseTo(1.674, 3);
  });

  it('in una partita legacy non inventa equipaggi né una marina separata', () => {
    const result = operatingReconciliation(reconciliationInput({
      personnel: null,
      manpower: { ...manpower, activePersonnel: 224_160 },
    }));
    expect(result.source).toBe('derived');
    expect(result.personnel.crews).toBeNull();
    expect(result.personnel.unattributed).toBe(0);
    expect(result.spend.navy).toBeNull();
    expect(result.notes.join(' ')).toMatch(/legacy/i);
  });
});

describe('Forze E1 — prontezza osservabile dei reparti', () => {
  it('pesa la prontezza per uomini e la tiene distinta dalla dottrina', () => {
    const result = operatingReconciliation(reconciliationInput());
    // (10.000 × 60 + 5.000 × 90) / 15.000 = 70.
    expect(result.readiness.weightedPct).toBe(70);
    expect(result.readiness.doctrinePct).toBe(80);
    expect(result.readiness.unitsCounted).toBe(2);
    expect(result.readiness.personnelCounted).toBe(15_000);
  });

  it('senza reparti con uomini la prontezza osservabile non esiste', () => {
    const empty = operatingReconciliation(reconciliationInput({ objects: [force, navy] }));
    expect(empty.readiness.weightedPct).toBeNull();
    expect(empty.readiness.unitsCounted).toBe(0);
    expect(empty.readiness.doctrinePct).toBe(80);
  });
});

describe('Forze E1 — conteggi reali e marina', () => {
  it('distingue reparti, contenitori, scafi e flotte', () => {
    const result = operatingReconciliation(reconciliationInput());
    expect(result.counts.formations).toBe(10);
    expect(result.counts.armies).toBe(10);
    expect(result.counts.units).toBe(2);
    expect(result.counts.fleets).toBe(6);
    expect(result.counts.ships).toBe(43);
  });

  it('conta 75 impianti = 44 fabbriche + 25 cantieri + 6 centri di ricerca', () => {
    const result = operatingReconciliation(reconciliationInput());
    expect(result.counts.facilities).toBe(75);
    expect(result.counts.factories).toBe(44);
    expect(result.counts.shipyards).toBe(25);
    expect(result.counts.researchCenters).toBe(6);
    expect(result.counts.mines).toBe(1);
    expect(result.counts.constructions).toBe(1);
  });

  it('non confonde le linee di manutenzione con le navi in manutenzione', () => {
    const result = operatingReconciliation(reconciliationInput({ capacity: capacityWithMaintenanceDemand }));
    expect(result.naval.maintenanceShips).toBe(7);
    expect(result.naval.maintenanceLines).toBe(12);
    expect(result.naval.underConstruction).toBe(2);
    // La domanda di manutenzione è già dentro le linee usate: non è una
    // seconda riserva da aggiungere, e le linee libere sono il resto.
    expect(result.industry.usedLines).toBe(12);
    expect(result.industry.freeLines).toBe(512);
    expect(result.industry.usedLines + result.industry.freeLines).toBe(result.industry.totalLines);
  });

  it('in legacy le linee di manutenzione non sono scafi in manutenzione', () => {
    // Forma **genuina** del payload legacy: la marina derivata non pubblica
    // «In manutenzione» (le linee di cantiere sono una domanda di capacità, non
    // l'evidenza di uno scafo in manutenzione).
    const legacyNavy = object('navy', 'navy', [
      fact('stato', 'Navi in servizio', 43, 'numero'),
      fact('stato', 'Linee di manutenzione', 12, 'numero'),
      fact('personale', 'Equipaggi', 5_840, 'numero'),
      fact('costi', 'Spesa della marina', 0.05, 'mld'),
    ]);
    const result = operatingReconciliation(reconciliationInput({
      personnel: null,
      manpower: { ...manpower, activePersonnel: 224_160 },
      capacity: capacityWithMaintenanceDemand,
      objects: [...objects.filter(item => item.kind !== 'navy'), legacyNavy],
    }));
    expect(result.naval.maintenanceShips).toBeNull();
    expect(result.naval.maintenanceLines).toBe(12);
    expect(result.naval.ships).toBe(43);
  });

  it('in legacy la marina derivata non inventa scafi in manutenzione né perde i totali', () => {
    const picture = operatingPicture(operatingInput({
      personnel: null,
      manpower: { ...manpower, activePersonnel: 224_160 },
      units: { fregate: 6, antinave: 40 },
      capacity: capacityWithMaintenanceDemand,
    }));
    const navy = picture.objects.find(item => item.kind === 'navy');
    // I totali canonici della marina restano quelli del contenitore: non sono
    // sovrascritti dal dettaglio rappresentativo (4 scafi su 6).
    expect(factOf(navy, 'Navi in servizio')).toBe(6);
    expect(factOf(navy, 'Equipaggi')).toBe(6 * 180);
    expect(factOf(navy, 'In manutenzione')).toBeNull();
    // La domanda di linee resta visibile e dichiarata come tale.
    expect(factOf(navy, 'Linee di manutenzione')).toBe(12);
    const ships = picture.objects.filter(item => item.kind === 'ship');
    expect(ships).toHaveLength(4);
    expect(ships.every(ship => ship.status !== 'maintenance')).toBe(true);
    expect(picture.reconciliation?.naval.ships).toBe(6);
    expect(picture.reconciliation?.naval.maintenanceShips).toBeNull();
    expect(picture.reconciliation?.naval.maintenanceLines).toBe(12);
  });

  it('legge lo stato dell’industria senza dire che è spenta', () => {
    const result = operatingReconciliation(reconciliationInput());
    expect(result.industry.totalLines).toBe(524);
    expect(result.industry.usedLines).toBe(0);
    expect(result.industry.freeLines).toBe(524);
    expect(result.industry.utilizationPct).toBe(0);
  });
});

describe('Forze E1 — tassonomia reale degli impianti', () => {
  it('classifica i tipi del motore senza ridurli a «factory»', () => {
    for (const category of ['steel_mill', 'arms_factory', 'vehicle_factory', 'aircraft_factory']) {
      expect(facilityGroupOf(object(`f-${category}`, 'facility', [], { category }))).toBe('factory');
    }
    expect(facilityGroupOf(object('f-shipyard', 'facility', [], { category: 'shipyard' }))).toBe('shipyard');
    for (const category of ['research_center', 'research', 'university']) {
      expect(facilityGroupOf(object(`f-${category}`, 'facility', [], { category }))).toBe('research');
    }
    // Payload storico senza categoria: l'ID dichiara il tipo, il nome no.
    expect(facilityGroupOf(object('shipyard-ITA-1', 'facility', []))).toBe('shipyard');
    expect(facilityGroupOf(object('university-ITA-1', 'facility', []))).toBe('research');
  });

  it('lo stato persistente pubblica la categoria reale, non un tipo generico', () => {
    const [factory] = persistentObjects({
      polityId: 'ITA',
      date: '2000-01-01',
      epoch: 'moderno',
      armies: [],
      facilities: [{
        id: 'fac-steel-1', kind: 'steel_mill', name: 'Acciaieria', regionId: null, regionName: 'Turin',
        capacity: 10, workers: 9_000, status: 'operational', activeOrders: [],
        createdDate: '2000-01-01', legacyDerived: false,
      }],
      ships: [],
      fleets: [],
      constructions: [],
      personnel,
      stock: {},
      endowment: {},
    });
    expect(factory.kind).toBe('facility');
    expect(factory.category).toBe('steel_mill');
    expect(facilityGroupOf(factory)).toBe('factory');
  });
});

describe('Forze E1 — il cantiere non persiste gli alias di presentazione', () => {
  it('il nome della sede resta canonico nello stato creato', () => {
    const construction = {
      id: 'construction-proj-1', targetType: 'steel_mill' as const, targetName: 'Nuova acciaieria',
      regionId: 'ITA-1', regionName: 'Turin', progress: 80,
      materialRequirements: {}, capacityDemand: 4, costRemaining: 0,
      expectedDate: null, createdDate: '2000-01-01', legacyDerived: true,
    };
    const done = advanceConstructions({
      polityId: 'ITA', constructions: [construction], ongoingProjectIds: [], facilities: [], date: '2000-06-01',
    });
    expect(done.created).toHaveLength(1);
    // L'alias è solo presentazione: lo stato salvato resta «Turin».
    expect(done.created[0].regionName).toBe('Turin');
  });
});

describe('Forze E1 — la chiusura dei conti distingue noto e sconosciuto', () => {
  it('se lo stock equipaggi non è noto, crews e marina restano null (non zero)', () => {
    const result = operatingReconciliation(reconciliationInput({
      personnel: { ...personnel, shipCrew: undefined as never },
    }));
    expect(result.source).toBe('persistent');
    expect(result.personnel.crews).toBeNull();
    expect(result.spend.navy).toBeNull();
    expect(result.notes.join(' ')).toMatch(/equipaggi/i);
  });

  it('un salvataggio parziale con shipCrew null non diventa zero marinai', () => {
    // Forma reale di un salvataggio parziale/legacy: lo stock del personale
    // esiste ma il campo degli equipaggi è stato salvato come `null`.
    // `Number(null)` è 0: leggerlo come «zero marinai» inventerebbe un numero.
    const result = operatingReconciliation(reconciliationInput({
      personnel: { ...personnel, shipCrew: null as never },
    }));
    expect(result.source).toBe('persistent');
    expect(result.personnel.crews).toBeNull();
    expect(result.personnel.unattributed).toBe(5_840);
    expect(result.spend.navy).toBeNull();
    expect(result.notes.join(' ')).toMatch(/equipaggi/i);
  });

  it('un residuo che si legge zero non diventa un numero', () => {
    const rounded = operatingReconciliation(reconciliationInput({
      objects: objects.map(item => item.id === 'army-1'
        ? { ...item, facts: item.facts.map(row => row.label === "Spese dell'armata" ? { ...row, value: 0.1864 } : row) }
        : item),
    }));
    // 1,8604 − 1,860 = 0,0004: sotto la precisione pubblicata (mld a 3 cifre).
    expect(rounded.spend.unattributed).toBe(0);
  });
});
describe('Forze E1 — alias di presentazione', () => {
  it('rende italiani i nomi di sede noti senza toccare gli ID', () => {
    expect(displayPlaceName('Turin')).toBe('Torino');
    expect(displayPlaceName('Rome')).toBe('Roma');
    expect(displayPlaceName('Florence')).toBe('Firenze');
    expect(displayPlaceName('Geona')).toBe('Genova');
    expect(displayPlaceName('Udin')).toBe('Udine');
    expect(displayPlaceName('  Turin ')).toBe('Torino');
    expect(displayPlaceName('Acri')).toBe('Acri');
    expect(displayPlaceName(null)).toBeNull();
  });

  it('rende italiani i nomi delle risorse noti, anche in maiuscolo', () => {
    expect(displayResourceName('oil')).toBe('Petrolio');
    expect(displayResourceName('OIL')).toBe('Petrolio');
    expect(displayResourceName('bauxite')).toBe('Bauxite');
    expect(displayResourceName('timber')).toBe('Legname');
    expect(displayResourceName('gas')).toBe('Gas naturale');
    expect(displayResourceName('petrolio')).toBe('Petrolio');
    expect(displayResourceName('sconosciuta')).toBe('sconosciuta');
    expect(displayResourceName(null)).toBeNull();
  });
});

/** Input del quadro operativo Italia-like: la stessa forma del backend reale. */
const operatingInput = (overrides: Record<string, unknown> = {}) => ({
  polityId: 'ITA',
  epoch: 'moderno',
  date: '2000-01-01',
  account: {
    polityId: 'ITA',
    provinces: 20,
    population: 59_000_000,
    gdp: 2100,
    nominalGdpUsdBillions: 2100,
    militaryPower: 320,
    factories: 44,
    ports: 25,
    universities: 6,
    forces: 10,
    mobilized: 0,
    monthlyRevenue: 30,
    monthlyExpenses: 20,
    monthlyBalance: 10,
    annualGrowthRate: 2,
    stability: 60,
    defenceBurdenPct: 1.09,
  } as never,
  manpower,
  personnel,
  coverage: [],
  readiness: { readinessPct: 80, status: 'stable', drivers: [] },
  units: {},
  stock: { money: 20, debts: [], food: 100, clothing: 100, weapons: 100, fuel: 100, research: 0, technologies: [] },
  needs: { food: 1, clothing: 0.5, weapons: 0.2, fuel: 0.4 },
  balance: [],
  capacity: capacity as never,
  orders: [],
  projects: [],
  maintenance: [],
  regions: [{ id: 'ITA-1', name: 'Turin' }],
  endowment: {} as never,
  technologies: [],
  ...overrides,
});

describe('Forze E1 — il quadro operativo pubblica la riconciliazione', () => {
  it('attacca la lettura agli oggetti senza riscriverne lo stato', () => {
    const picture = operatingPicture(operatingInput({
      units: { fregate: 6 },
      persistentObjects: objects.filter(item => item.kind !== 'force' && item.kind !== 'navy'),
    }));
    expect(picture.reconciliation).toBeTruthy();
    expect(picture.reconciliation?.personnel.total).toBe(230_000);
    expect(picture.reconciliation?.personnel.land).toBe(224_160);
    expect(picture.reconciliation?.personnel.crews).toBe(5_840);
    // Gli oggetti restano quelli pubblicati: la sede è solo resa in italiano.
    expect(picture.objects.length).toBeGreaterThan(100);
    const army = picture.objects.find(item => item.id === 'army-1')!;
    expect(army.regionName).toBe('Torino');
    expect(army.regionId).toBe('ITA-1');
    // La proiezione non riscrive gli oggetti del chiamante: la fonte resta
    // com'era e nessun salvataggio viene toccato.
    expect(objects.find(item => item.id === 'army-1')?.regionName).toBe('Turin');
    const navy = picture.objects.find(item => item.kind === 'navy');
    expect(factOf(navy, 'Navi in servizio')).toBe(43);
    expect(factOf(navy, 'Equipaggi')).toBe(5_840);
    expect(factOf(navy, 'In manutenzione')).toBe(7);
  });

  it('un impianto saturo è «a capacità satura», non «In manutenzione»', () => {
    const saturatedCapacity = {
      ...capacity,
      used: 10,
      free: 514,
      utilizationPct: 1.9,
      demand: 10,
      allocations: [{
        id: 'ord-prova',
        kind: 'military_production' as const,
        label: 'Fucili d’assalto ×40',
        capacityDemand: 10,
        sector: 'Fanteria (terra)',
        basis: 'Ordine di prova: 1 fabbrica richiesta.',
      }],
      byKind: { military_production: 10, project: 0, maintenance: 0 },
    };
    const picture = operatingPicture(operatingInput({ capacity: saturatedCapacity }));
    const factory = picture.objects.find(item => item.id === 'factory-ITA-1')!;
    expect(factory.status).toBe('maintenance');
    expect(factory.statusLabel).toBe('Capacità satura');
    expect(factory.statusLabel).not.toBe('In manutenzione');
  });

  it('non tocca facts e problems degli oggetti del chiamante', () => {
    const source = objects.find(item => item.id === 'army-1')!;
    const before = JSON.parse(JSON.stringify(source));
    const picture = operatingPicture(operatingInput({
      persistentObjects: objects.filter(item => item.kind !== 'force' && item.kind !== 'navy'),
    }));
    const army = picture.objects.find(item => item.id === 'army-1')!;
    // Il quadro è una copia di lettura: modificarlo non cambia il chiamante.
    army.facts[0].value = -1;
    army.problems.push({ severity: 'critical', label: 'inventato' });
    expect(source.facts[0].value).toBe(1);
    expect(source.problems).toHaveLength(0);
    expect(source).toEqual(before);
  });
});
