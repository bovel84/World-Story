/**
 * World Story — Dossier Nazionale vivo: test del read model
 * =========================================================
 * Verifica il principio del Dossier: `CountryInitialProfile` (Turno 0) + stato
 * corrente del motore = DOSSIER ATTUALE. I test usano solo numeri passati a
 * mano: il modulo è puro e non chiama né motore né rete.
 */
import { describe, expect, it } from 'vitest';
import { buildNationalDossierLive, technologyLabel } from './nationalDossierLive';
import { normalizeResources } from './nationDossier';
import type { CountryInitialProfilePayload, ArsenalResponse } from '../../services/api';
import type { NationAccount, NationResources } from './NationDock/types';

function profile(over: Partial<CountryInitialProfilePayload> = {}): CountryInitialProfilePayload {
  return {
    polityId: 'AAA',
    startDate: '1951-01-01',
    population: 48_000_000,
    economy: {
      nominalGdpUsdBillions: 12.7,
      debtRatioPct: 40,
      treasuryUsdBillions: 1.2,
      taxRatePct: 22,
      monthlyRevenue: 0.4,
      monthlyExpenses: 0.35,
    },
    military: {
      activePersonnel: 200_000,
      reservePersonnel: 100_000,
      formations: 10,
      averageFormationSize: 20_000,
      readinessPct: 60,
      defenceBurdenPct: 3.5,
      equipmentProfile: { tank: 300, fighter: 40, destroyer: 6 },
      trainingPct: 55,
      qualityPct: 50,
      logisticsPct: 45,
    },
    society: { stability: 62, socialTension: 28 },
    infrastructure: { factories: 6, ports: 3, universities: 4 },
    resources: { food: 5_000, clothing: 800, weapons: 1_200, fuel: 900, research: 400, technologies: ['radio'] },
    ...over,
  };
}

function account(over: Partial<NationAccount> = {}): NationAccount {
  return {
    population: 48_000_000,
    nominalGdpUsdBillions: 12.7,
    gdpPerCapitaUsd: 264_583,
    factories: 6,
    ports: 3,
    universities: 4,
    monthlyRevenue: 0.4,
    monthlyExpenses: 0.35,
    monthlyBalance: 0.05,
    stability: 62,
    socialTension: 28,
    money: 1.2,
    debt: 5.08,
    debtGross: 5.08,
    debtNet: 3.88,
    debtRatioPct: 40,
    ...over,
  };
}

function resources(over: Partial<NationResources> = {}): NationResources {
  return {
    money: 1.2,
    debt: 5.08,
    debtRatioPct: 40,
    food: 5_000,
    clothing: 800,
    weapons: 1_200,
    fuel: 900,
    research: 400,
    technologies: ['radio'],
    capacity: { food: 8_000, clothing: 2_000, weapons: 3_000, fuel: 2_000 },
    ...over,
  };
}

function arms(over: Partial<ArsenalResponse> = {}): ArsenalResponse {
  return {
    units: { tank: 300, fighter: 40, destroyer: 6 },
    qualityIndex: 50,
    manpower: { activePersonnel: 200_000, reservePersonnel: 100_000, mobilizedPersonnel: 0, formations: 10, mobilizedFormations: 0 },
    readiness: { readinessPct: 60 },
    catalog: [
      { id: 'tank', name: 'Carro armato', domain: 'terra' },
      { id: 'fighter', name: 'Caccia', domain: 'aria' },
      { id: 'destroyer', name: 'Cacciatorpediniere', domain: 'mare' },
    ],
    domains: [
      { domain: 'terra', label: 'Terra' },
      { domain: 'aria', label: 'Aria' },
      { domain: 'mare', label: 'Mare' },
    ],
    ...over,
  } as unknown as ArsenalResponse;
}

const findMetric = (metrics: { key: string }[], key: string) => metrics.find(m => m.key === key);

describe('buildNationalDossierLive — attuale vs inizio', () => {
  it('1. a inizio partita il Dossier coincide con la baseline: variazioni nulle', () => {
    const live = buildNationalDossierLive({
      account: account(), resources: resources(), arms: arms(), initialProfile: profile(),
    });
    expect(live.hasBaseline).toBe(true);
    expect(live.baselineDate).toBe('1951-01-01');
    for (const metric of [...live.state, ...live.capacity]) {
      expect(metric.initial).not.toBeNull();
    }
    expect(findMetric(live.military, 'activePersonnel')!.delta).toBe(0);
    expect(findMetric(live.military, 'formations')!.delta).toBe(0);
    expect(findMetric(live.state, 'population')!.delta).toBe(0);
    expect(findMetric(live.finance, 'money')!.delta).toBe(0);
    expect(findMetric(live.capacity, 'factories')!.delta).toBe(0);
    expect(live.technology.unlockedSinceStart).toEqual([]);
    expect(live.technology.lostSinceStart).toEqual([]);
  });

  it('2. una variazione di tesoreria appare nel Dossier attuale ma non nella baseline', () => {
    const live = buildNationalDossierLive({
      account: account(), resources: resources({ money: 2.2 }), arms: arms(), initialProfile: profile(),
    });
    const money = findMetric(live.finance, 'money')!;
    expect(money.current).toBe(2.2);
    expect(money.initial).toBe(1.2);
    expect(money.delta).toBeCloseTo(1.0, 6);
    expect(live.baselineDate).toBe('1951-01-01');
  });

  it('2b. saldo mensile assente: resta non pubblicato, mai un falso zero', () => {
    // Il difetto: `(revenue ?? 0) - (expenses ?? 0)` trasformava «non
    // pubblicato» in «0,00», cioè inventava un pareggio che il motore non ha
    // dichiarato. Dato assente ≠ zero.
    const live = buildNationalDossierLive({
      account: account({ monthlyBalance: undefined, monthlyRevenue: undefined, monthlyExpenses: undefined }),
      resources: resources(),
      arms: arms(),
      initialProfile: profile(),
    });
    expect(findMetric(live.finance, 'monthlyBalance')!.current).toBeNull();

    // Con entrambe le voci presenti il saldo si deriva; con una sola no.
    const derived = buildNationalDossierLive({
      account: account({ monthlyBalance: undefined, monthlyRevenue: 0.5, monthlyExpenses: 0.35 }),
      resources: resources(), arms: arms(), initialProfile: profile(),
    });
    expect(findMetric(derived.finance, 'monthlyBalance')!.current).toBeCloseTo(0.15, 6);
    const partial = buildNationalDossierLive({
      account: account({ monthlyBalance: undefined, monthlyRevenue: 0.5, monthlyExpenses: undefined }),
      resources: resources(), arms: arms(), initialProfile: profile(),
    });
    expect(findMetric(partial.finance, 'monthlyBalance')!.current).toBeNull();
  });

  it('2c. addestramento e logistica non compaiono senza una fonte corrente', () => {
    // Il motore pubblica solo prontezza e qualità correnti: addestramento e
    // logistica restano nel profilo iniziale e non vanno spacciati per attuali.
    const live = buildNationalDossierLive({ account: account(), resources: resources(), arms: arms(), initialProfile: profile() });
    const keys = live.quality.map(metric => metric.key);
    expect(keys).toEqual(['readinessPct', 'qualityPct']);
    expect(keys).not.toContain('trainingPct');
    expect(keys).not.toContain('logisticsPct');
  });

  it('5. le tecnologie si leggono con l\'etichetta del catalogo, non con l\'ID grezzo', () => {
    expect(technologyLabel('industria_tessile')).toBe('Industria tessile');
    expect(technologyLabel('motorizzazione')).toBe('Motorizzazione');
    expect(technologyLabel('logistica_avanzata')).toBe('Logistica avanzata');
    expect(technologyLabel('')).toBe('');
  });

  it('3. perdita e acquisto di equipaggiamento aggiornano l’arsenale mostrato', () => {
    const lost = buildNationalDossierLive({
      account: account(), resources: resources(), arms: arms({ units: { tank: 250, fighter: 40, destroyer: 6 } }), initialProfile: profile(),
    });
    const tank = lost.equipment.flatMap(g => g.rows).find(r => r.id === 'tank')!;
    expect(tank.current).toBe(250);
    expect(tank.initial).toBe(300);
    expect(tank.delta).toBe(-50);
    const ground = lost.equipment.find(g => g.domain === 'terra')!;
    expect(ground.current).toBe(250);
    expect(ground.initial).toBe(300);

    const bought = buildNationalDossierLive({
      account: account(), resources: resources(), arms: arms({ units: { tank: 320, fighter: 40, destroyer: 6 } }), initialProfile: profile(),
    });
    const tankGain = bought.equipment.flatMap(g => g.rows).find(r => r.id === 'tank')!;
    expect(tankGain.delta).toBe(20);
  });

  it('4. il consumo di carburante abbassa la scorta attuale e ne mostra il riempimento', () => {
    const live = buildNationalDossierLive({
      account: account(), resources: resources({ fuel: 600 }), arms: arms(), initialProfile: profile(),
    });
    const fuel = live.resources.find(r => r.id === 'fuel')!;
    expect(fuel.current).toBe(600);
    expect(fuel.initial).toBe(900);
    expect(fuel.delta).toBe(-300);
    expect(fuel.capacity).toBe(2_000);
    expect(fuel.fillPct).toBe(30);
  });

  it('5. una nuova fabbrica alza il totale corrente rispetto al Turno 0', () => {
    const live = buildNationalDossierLive({
      account: account({ factories: 8 }), resources: resources(), arms: arms(), initialProfile: profile(),
    });
    const factories = findMetric(live.capacity, 'factories')!;
    expect(factories.current).toBe(8);
    expect(factories.initial).toBe(6);
    expect(factories.delta).toBe(2);
  });

  it('6. una tecnologia sbloccata compare tra quelle possedute dall’inizio', () => {
    const live = buildNationalDossierLive({
      account: account(), resources: resources({ technologies: ['radio', 'radar'] }), arms: arms(), initialProfile: profile(),
    });
    expect(live.technology.current).toEqual(['radar', 'radio']);
    expect(live.technology.unlockedSinceStart).toEqual(['radar']);
    expect(live.technology.lostSinceStart).toEqual([]);
  });

  it('7. dopo un reload la baseline resta identica e lo stato corrente è quello nuovo', () => {
    const baseline = profile();
    const before = buildNationalDossierLive({ account: account(), resources: resources(), arms: arms(), initialProfile: baseline });
    const after = buildNationalDossierLive({
      account: account({ factories: 9 }), resources: resources({ money: 0.8 }), arms: arms(), initialProfile: baseline,
    });
    // La baseline non cambia mai: stesso valore iniziale in entrambe le letture.
    expect(findMetric(after.capacity, 'factories')!.initial).toBe(findMetric(before.capacity, 'factories')!.initial);
    expect(findMetric(after.finance, 'money')!.initial).toBe(findMetric(before.finance, 'money')!.initial);
    // Lo stato corrente è quello persistito più di recente.
    expect(findMetric(after.capacity, 'factories')!.current).toBe(9);
    expect(findMetric(after.finance, 'money')!.current).toBe(0.8);
  });

  it('8. un salvataggio legacy senza baseline mostra solo lo stato corrente', () => {
    const live = buildNationalDossierLive({ account: account(), resources: resources(), arms: arms() });
    expect(live.hasBaseline).toBe(false);
    expect(live.baselineDate).toBeNull();
    expect(findMetric(live.state, 'population')!.current).toBe(48_000_000);
    expect(findMetric(live.state, 'population')!.initial).toBeNull();
    expect(findMetric(live.finance, 'money')!.initial).toBeNull();
    expect(live.equipment.flatMap(g => g.rows).find(r => r.id === 'tank')!.current).toBe(300);
  });

  it('raggruppa l’equipaggiamento per dominio e nasconde le quantità a zero', () => {
    const live = buildNationalDossierLive({
      account: account(),
      resources: resources(),
      arms: arms({ units: { tank: 300, fighter: 0, destroyer: 6, obsolete: 0 } }),
      initialProfile: profile({ military: { ...profile().military, equipmentProfile: { tank: 300, fighter: 0, destroyer: 6, obsolete: 0 } } }),
    });
    const domains = live.equipment.map(g => g.domain);
    expect(domains).toEqual(['terra', 'mare']);
    expect(live.equipment.flatMap(g => g.rows).map(r => r.id).sort()).toEqual(['destroyer', 'tank']);
  });

  it('spiega una capacità venuta meno mantenendo a schermo la voce persa', () => {
    const live = buildNationalDossierLive({
      account: account(),
      resources: resources(),
      arms: arms({ units: { tank: 0, fighter: 40, destroyer: 6 } }),
      initialProfile: profile(),
    });
    const tank = live.equipment.flatMap(g => g.rows).find(r => r.id === 'tank')!;
    expect(tank.current).toBe(0);
    expect(tank.initial).toBe(300);
    expect(tank.delta).toBe(-300);
  });
});

/**
 * Task 2 — baseline verificata: la fotografia persistita dal bootstrap al giorno
 * di partenza (turno 1) batte il profilo grezzo. Numeri del caso Italia 2000:
 * il profilo stimava 56,95 mln di abitanti e 3 unità di carburante / 4 di
 * armamenti; il conto materializzato dal motore ne registrava 62.825.532, 84 e
 * 17. Il Dossier deve mostrare questi ultimi come «inizio», non i primi.
 */
const ITA_OPENING = {
  date: '2000-01-01',
  turn: 1,
  account: {
    polityId: 'ITA',
    population: 62_825_532,
    nominalGdpUsdBillions: 1146,
    gdpPerCapitaUsd: 18_241,
    monthlyRevenue: 40.59,
    monthlyExpenses: 41.2,
    monthlyBalance: -0.61,
    annualGrowthRate: 0.012,
    stability: 63,
    socialTension: 27,
    debtRatioPct: 108.5,
    factories: 120,
    ports: 40,
    universities: 60,
    money: 22.92,
    debt: 1_246.5,
    stock: { food: 900, clothing: 200, weapons: 17, fuel: 84, research: 150 },
  } as Record<string, unknown>,
};

const itaProfile = () => profile({
  polityId: 'ITA',
  startDate: '2000-01-01',
  population: 56_950_000,
  economy: { nominalGdpUsdBillions: 1146, debtRatioPct: 108.5, treasuryUsdBillions: 22.92, taxRatePct: 30, monthlyRevenue: 40.59, monthlyExpenses: 41.2 },
  resources: { food: 900, clothing: 200, weapons: 4, fuel: 3, research: 150, technologies: ['industria_tessile'] },
});

const itaAccount = (over: Partial<NationAccount> = {}) => account({
  population: 62_825_532, nominalGdpUsdBillions: 1146, monthlyRevenue: 40.59, monthlyExpenses: 41.2,
  monthlyBalance: -0.61, money: 22.92, debt: 1_246.5, debtRatioPct: 108.5, factories: 120, ports: 40, universities: 60,
  ...over,
});

const itaResources = (over: Partial<NationResources> = {}) => resources({
  money: 22.92, debt: 1_246.5, debtGross: 1_246.5, debtNet: 1_223.58,
  debtRatioPct: 108.5, food: 900, clothing: 200, weapons: 17, fuel: 84, research: 150, ...over,
});

describe('buildNationalDossierLive — baseline verificata (Italia 2000)', () => {
  it('1. «inizio» è la riga persistita del giorno Mondo, non il profilo grezzo', () => {
    const live = buildNationalDossierLive({
      account: itaAccount(), resources: itaResources(), arms: arms(),
      initialProfile: itaProfile(), openingSnapshot: ITA_OPENING,
    });
    expect(live.baselineSource).toBe('verified-opening');
    expect(live.verifiedBaseline).toBe(true);
    expect(live.hasBaseline).toBe(true);
    expect(live.baselineDate).toBe('2000-01-01');
    expect(findMetric(live.state, 'population')!.initial).toBe(62_825_532);
    expect(live.resources.find(row => row.id === 'fuel')!.initial).toBe(84);
    expect(live.resources.find(row => row.id === 'weapons')!.initial).toBe(17);
    expect(findMetric(live.finance, 'money')!.initial).toBe(22.92);
    expect(findMetric(live.finance, 'debt')!.initial).toBe(1_246.5);
    expect(findMetric(live.finance, 'monthlyBalance')!.initial).toBe(-0.61);
    // A inizio partita il conto coincide: nessuna variazione inventata.
    expect(findMetric(live.state, 'population')!.delta).toBe(0);
    expect(live.resources.find(row => row.id === 'fuel')!.delta).toBe(0);
  });

  it('2. una spesa dello stesso giorno produce una variazione reale', () => {
    // Il giocatore impegna cassa e consuma carburante il giorno di apertura:
    // il conto attuale si muove, la fotografia iniziale resta quella del
    // bootstrap. La differenza è la variazione, non «invariato».
    const live = buildNationalDossierLive({
      account: itaAccount({ money: 22.31 }),
      resources: itaResources({ money: 22.31, fuel: 78 }),
      arms: arms(),
      initialProfile: itaProfile(),
      openingSnapshot: ITA_OPENING,
    });
    const money = findMetric(live.finance, 'money')!;
    expect(money.initial).toBe(22.92);
    expect(money.current).toBe(22.31);
    expect(money.delta).toBeCloseTo(-0.61, 6);
    const fuel = live.resources.find(row => row.id === 'fuel')!;
    expect(fuel.delta).toBe(-6);
  });

  it('3d. distingue debito lordo e netto: il netto deduce la cassa, il lordo resta invariato', () => {
    const snapshot = {
      ...ITA_OPENING,
      account: { ...ITA_OPENING.account, money: 22.92, debt: 1_249.14 },
    };
    const live = buildNationalDossierLive({
      account: itaAccount({ money: 22.31, monthlyBalance: -0.61 }),
      resources: itaResources({
        money: 22.31, debt: 1_249.14, debtGross: 1_249.14, debtNet: 1_226.83,
      }),
      arms: arms(), initialProfile: itaProfile(), openingSnapshot: snapshot,
    });
    const gross = findMetric(live.finance, 'debt')!;
    const net = findMetric(live.finance, 'debtNet')!;
    expect(gross.label).toBe('Debito lordo');
    expect(net.label).toBe('Debito netto (cassa dedotta)');
    // Nessuna sostituzione silenziosa: il lordo resta titoli + scoperto.
    expect(gross.current).toBe(1_249.14);
    expect(gross.initial).toBe(1_249.14);
    expect(net.current).toBe(1_226.83);
    // Inizio: 1.249,14 − 22,92 = 1.226,22; fine: − 22,31 = 1.226,83.
    expect(net.initial).toBe(1_226.22);
    expect(net.delta).toBeCloseTo(0.61, 6);
  });

  it('3e. senza netto dal server il Dossier non ricalcola il lordo e non finge il netto', () => {
    const live = buildNationalDossierLive({
      account: itaAccount(), resources: itaResources({ debtNet: undefined }),
      arms: arms(), initialProfile: itaProfile(), openingSnapshot: ITA_OPENING,
    });
    expect(findMetric(live.finance, 'debtNet')!.current).toBeNull();
  });

  it('3. nessun campo mescolato: ciò che lo snapshot non registra resta non disponibile', () => {
    const snapshot = {
      ...ITA_OPENING,
      account: { population: 62_825_532, monthlyBalance: -0.61 } as Record<string, unknown>,
    };
    const live = buildNationalDossierLive({
      account: itaAccount(), resources: itaResources(), arms: arms(),
      initialProfile: itaProfile(), openingSnapshot: snapshot,
    });
    // Stabilità, cassa, debito, fabbriche e scorte non sono nella riga: il
    // profilo grezzo non può riempirle di nascosto.
    expect(findMetric(live.state, 'stability')!.initial).toBeNull();
    expect(findMetric(live.state, 'nominalGdpUsdBillions')!.initial).toBeNull();
    expect(findMetric(live.finance, 'money')!.initial).toBeNull();
    expect(findMetric(live.finance, 'debt')!.initial).toBeNull();
    expect(findMetric(live.capacity, 'factories')!.initial).toBeNull();
    expect(live.resources.find(row => row.id === 'food')!.initial).toBeNull();
    expect(live.research.initial).toBeNull();
    // La popolazione c'è: quella sì, verificata.
    expect(findMetric(live.state, 'population')!.initial).toBe(62_825_532);
  });

  it('4. tecnologia ed equipaggiamento non registrati restano esplicitamente ignoti', () => {
    const live = buildNationalDossierLive({
      account: itaAccount(), resources: itaResources({ technologies: ['radio'] }), arms: arms(),
      initialProfile: itaProfile(), openingSnapshot: ITA_OPENING,
    });
    // Il profilo grezzo contiene `industria_tessile` e un parco mezzi: non sono
    // la fotografia del magazzino reale e non vanno spacciati per «inizio».
    expect(live.technology.initial).toBeNull();
    expect(live.technology.unlockedSinceStart).toBeNull();
    expect(live.technology.lostSinceStart).toBeNull();
    for (const group of live.equipment) {
      expect(group.initial).toBeNull();
      expect(group.delta).toBeNull();
      for (const row of group.rows) {
        expect(row.initial).toBeNull();
        expect(row.delta).toBeNull();
      }
    }
    // Le qualità operative non sono nello snapshot: nessun valore inventato.
    expect(live.quality.every(metric => metric.initial === null)).toBe(true);
    expect(live.military.every(metric => metric.initial === null)).toBe(true);
  });

  it('5. un salvataggio senza riga di apertura resta una stima del profilo, dichiarata', () => {
    const live = buildNationalDossierLive({
      account: itaAccount(), resources: itaResources(), arms: arms(),
      initialProfile: itaProfile(), openingSnapshot: null,
    });
    expect(live.baselineSource).toBe('profile-estimate');
    expect(live.verifiedBaseline).toBe(false);
    expect(live.hasBaseline).toBe(true);
    expect(findMetric(live.state, 'population')!.initial).toBe(56_950_000);
    expect(live.resources.find(row => row.id === 'fuel')!.initial).toBe(3);
    expect(live.resources.find(row => row.id === 'weapons')!.initial).toBe(4);
  });

  it('6. senza profilo e senza apertura non esiste alcuna baseline', () => {
    const live = buildNationalDossierLive({ account: itaAccount(), resources: itaResources(), arms: arms() });
    expect(live.baselineSource).toBe('none');
    expect(live.verifiedBaseline).toBe(false);
    expect(live.hasBaseline).toBe(false);
    expect(findMetric(live.state, 'population')!.initial).toBeNull();
  });

  it('7. riga di apertura legacy senza voci: niente confronto totali contro entrate primarie', () => {
    // Review 3b: il conto corrente è proiettato (`ordinaryBudget`), la riga
    // persistita no. Sottrarre le primarie iniziali dai totali correnti
    // fingerebbe una variazione che nessuno ha misurato.
    const budget = {
      primaryRevenue: 40, extraRevenue: 0.59, totalRevenue: 40.59,
      primaryExpenses: 41, interest: 0.2, totalExpenses: 41.2, monthlyBalance: -0.61,
    };
    const live = buildNationalDossierLive({
      account: itaAccount({ ordinaryBudget: budget }),
      resources: itaResources({ budget }),
      arms: arms(), initialProfile: itaProfile(), openingSnapshot: ITA_OPENING,
    });
    const revenue = findMetric(live.finance, 'monthlyRevenue')!;
    const expenses = findMetric(live.finance, 'monthlyExpenses')!;
    const balance = findMetric(live.finance, 'monthlyBalance')!;
    expect(revenue.current).toBe(40.59);
    expect(revenue.initial).toBeNull();
    expect(revenue.delta).toBeNull();
    expect(expenses.initial).toBeNull();
    expect(balance.initial).toBeNull();
    expect(balance.delta).toBeNull();
    // Cassa e debito restano confrontabili: la riga li registra davvero.
    expect(findMetric(live.finance, 'money')!.initial).toBe(22.92);
    expect(findMetric(live.finance, 'debt')!.initial).toBe(1_246.5);
    expect(live.financeNote).toContain('non registra');
  });

  it('8. riga di apertura con le voci ordinarie: il confronto dei totali resta possibile', () => {
    const budget = {
      primaryRevenue: 40, extraRevenue: 0.59, totalRevenue: 40.59,
      primaryExpenses: 41, interest: 0.2, totalExpenses: 41.2, monthlyBalance: -0.61,
    };
    const opening = {
      ...ITA_OPENING,
      account: { ...ITA_OPENING.account, ordinaryBudget: budget },
    };
    const live = buildNationalDossierLive({
      account: itaAccount({ ordinaryBudget: budget }),
      resources: itaResources({ budget }),
      arms: arms(), initialProfile: itaProfile(), openingSnapshot: opening,
    });
    expect(findMetric(live.finance, 'monthlyRevenue')!.initial).toBe(40.59);
    expect(findMetric(live.finance, 'monthlyExpenses')!.initial).toBe(41.2);
    expect(findMetric(live.finance, 'monthlyBalance')!.initial).toBe(-0.61);
    expect(findMetric(live.finance, 'monthlyRevenue')!.delta).toBe(0);
    expect(live.financeNote).toBeNull();
  });

  it('8b. riga di apertura composta ma conto corrente primario: nessuna variazione inventata', () => {
    // Direzione opposta della #7: qui è la riga del giorno 1 a registrare i
    // totali (extra + interessi) mentre il conto corrente pubblica le sole voci
    // primarie. Sottrarre i totali iniziali dalle primarie correnti fingerebbe
    // entrate e spese calate di 0,59 e 0,20 mld: il confronto vale in
    // entrambe le direzioni o non vale affatto.
    const budget = {
      primaryRevenue: 40, extraRevenue: 0.59, totalRevenue: 40.59,
      primaryExpenses: 41, interest: 0.2, totalExpenses: 41.2, monthlyBalance: -0.61,
    };
    const opening = {
      ...ITA_OPENING,
      account: { ...ITA_OPENING.account, ordinaryBudget: budget },
    };
    const live = buildNationalDossierLive({
      account: itaAccount({ monthlyRevenue: 40, monthlyExpenses: 41, monthlyBalance: -1 }),
      resources: itaResources(),
      arms: arms(), initialProfile: itaProfile(), openingSnapshot: opening,
    });
    const revenue = findMetric(live.finance, 'monthlyRevenue')!;
    const expenses = findMetric(live.finance, 'monthlyExpenses')!;
    const balance = findMetric(live.finance, 'monthlyBalance')!;
    expect(revenue.current).toBe(40);
    expect(revenue.initial).toBeNull();
    expect(revenue.delta).toBeNull();
    expect(expenses.current).toBe(41);
    expect(expenses.initial).toBeNull();
    expect(expenses.delta).toBeNull();
    expect(balance.current).toBe(-1);
    expect(balance.initial).toBeNull();
    expect(balance.delta).toBeNull();
    // Cassa e debito restano confrontabili: la riga li registra davvero.
    expect(findMetric(live.finance, 'money')!.initial).toBe(22.92);
    expect(findMetric(live.finance, 'debt')!.initial).toBe(1_246.5);
    expect(live.financeNote).toContain('conto');
  });

  it('9. il netto e le voci di bilancio normalizzati dal payload arrivano al Dossier', () => {
    // Regressione della catena reale: `/national-state` → `normalizeResources`
    // → builder. Se la normalizzazione scarta `debtNet`/`budget`, il Dossier
    // non può mostrare né il netto né gli extra/interessi.
    const normalized = normalizeResources({
      stock: { money: 22.31, food: 900, clothing: 200, weapons: 17, fuel: 84, research: 150 },
      debt: 1249.14, debtGross: 1249.14, debtNet: 1226.83,
      budget: { primaryRevenue: 40, extraRevenue: 0.59, totalRevenue: 40.59, primaryExpenses: 41, interest: 2.08, totalExpenses: 43.08, monthlyBalance: -2.49 },
    });
    const live = buildNationalDossierLive({
      account: itaAccount(), resources: normalized, arms: arms(),
      initialProfile: itaProfile(), openingSnapshot: ITA_OPENING,
    });
    expect(findMetric(live.finance, 'debtNet')!.current).toBe(1226.83);
    expect(findMetric(live.finance, 'debt')!.current).toBe(1249.14);
    expect(live.ordinaryBudget).toEqual({ extraRevenue: 0.59, interest: 2.08 });
  });

  it('10. la nota di finanza riporta le sole voci disponibili, senza zeri inventati', () => {
    const live = buildNationalDossierLive({
      account: itaAccount({ ordinaryBudget: { extraRevenue: 0.59 } }),
      resources: itaResources({ budget: { extraRevenue: 0.59 } }),
      arms: arms(), initialProfile: itaProfile(), openingSnapshot: ITA_OPENING,
    });
    expect(live.ordinaryBudget).toEqual({ extraRevenue: 0.59, interest: null });
  });
});
