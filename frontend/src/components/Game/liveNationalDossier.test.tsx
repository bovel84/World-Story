/**
 * World Story — Dossier Nazionale vivo: consolidamento
 * ====================================================
 * Dopo il consolidamento c'è **una sola rappresentazione primaria per ogni
 * fatto**: le schede `NationalDossierLive` portano le cifre attuali vs Turno 0,
 * i vecchi blocchi del dock non le ricopiano più.
 *
 * Le verifiche qui sono di due tipi:
 *  - **render** (`renderToStaticMarkup`) della scheda viva, per le etichette e
 *    per l'assenza di metriche senza fonte corrente;
 *  - **sorgente** (`fs` + regex) del dock, per provare che le vecchie card
 *    duplicate non esistono più e che ogni scheda viva sta nel tab giusto.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NationalDossierLive, type DossierLivePart } from './LiveNationalDossier';
import { buildNationalDossierLive } from './nationalDossierLive';
import type { CountryInitialProfilePayload, ArsenalResponse } from '../../services/api';
import type { NationAccount, NationResources } from './NationDock/types';

const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
const DOCK = read('./NationDock.tsx');

function profile(over: Partial<CountryInitialProfilePayload> = {}): CountryInitialProfilePayload {
  return {
    polityId: 'AAA', startDate: '1951-01-01', population: 48_000_000,
    economy: { nominalGdpUsdBillions: 12.7, debtRatioPct: 40, treasuryUsdBillions: 1.2, taxRatePct: 22, monthlyRevenue: 0.4, monthlyExpenses: 0.35 },
    military: {
      activePersonnel: 200_000, reservePersonnel: 100_000, formations: 10, averageFormationSize: 20_000,
      readinessPct: 60, defenceBurdenPct: 3.5, equipmentProfile: { tank: 300 }, trainingPct: 55, qualityPct: 50, logisticsPct: 45,
    },
    society: { stability: 62, socialTension: 28 },
    infrastructure: { factories: 6, ports: 3, universities: 4 },
    resources: { food: 5_000, clothing: 800, weapons: 1_200, fuel: 900, research: 400, technologies: ['industria_tessile'] },
    ...over,
  };
}
const account = (over: Partial<NationAccount> = {}): NationAccount => ({
  population: 48_000_000, nominalGdpUsdBillions: 12.7, gdpPerCapitaUsd: 264_583,
  factories: 8, ports: 3, universities: 5, monthlyRevenue: 0.4, monthlyExpenses: 0.35, monthlyBalance: 0.05,
  stability: 62, socialTension: 28, money: 1.2, debt: 5.08, debtRatioPct: 40, ...over,
});
const resources = (over: Partial<NationResources> = {}): NationResources => ({
  money: 1.2, debt: 5.08, debtGross: 5.08, debtNet: 3.88,
  food: 5_000, clothing: 800, weapons: 1_200, fuel: 900, research: 400,
  technologies: ['industria_tessile'], capacity: { food: 8_000, clothing: 2_000, weapons: 3_000, fuel: 2_000 }, ...over,
});
const arms = (over: Partial<ArsenalResponse> = {}): ArsenalResponse => ({
  units: { tank: 250 }, qualityIndex: 50,
  manpower: { activePersonnel: 200_000, reservePersonnel: 100_000, mobilizedPersonnel: 0, formations: 10, mobilizedFormations: 0 },
  readiness: { readinessPct: 60 },
  catalog: [{ id: 'tank', name: 'Carro armato', domain: 'terra' }],
  domains: [{ domain: 'terra', label: 'Terra' }],
  ...over,
} as unknown as ArsenalResponse);

const live = (withBaseline = true) => buildNationalDossierLive({
  account: account(), resources: resources(), arms: arms(), initialProfile: withBaseline ? profile() : null,
});
const render = (part: DossierLivePart, withBaseline = true) =>
  renderToStaticMarkup(<NationalDossierLive live={live(withBaseline)} part={part} />);

describe('NationalDossierLive — schede vive', () => {
  it('3. la scheda «stato» rende popolazione, PIL, PIL pro capite, stabilità e tensione', () => {
    const markup = render('stato');
    for (const label of ['Popolazione', 'PIL nominale', 'PIL pro capite', 'Stabilità', 'Tensione sociale']) {
      expect(markup, `manca «${label}»`).toContain(label);
    }
    // L'unità del PIL pro capite si dichiara (N4): niente dollaro nudo.
    expect(markup).toContain('dollari di oggi');
    expect(markup).toContain('Inizio partita');
  });

  it('3b. la scheda «finanze» rende le voci di cassa e debito', () => {
    const markup = render('finanze');
    for (const label of ['Tesoreria', 'Entrate mensili', 'Spese mensili', 'Saldo mensile', 'Debito lordo', 'Debito netto (cassa dedotta)', 'Debito / PIL']) {
      expect(markup, `manca «${label}»`).toContain(label);
    }
    // Saldo corrente non pubblicato: il valore resta «—», mai 0,00 inventato.
    expect(render('finanze')).not.toContain('0,00 mld · Inizio');
  });

  it('3c. la scheda «finanze» conserva i segni di tesoreria, saldo e variazioni negative', () => {
    // Gli stessi numeri del motore, con i segni reali: cassa scoperta, saldo
    // mensile negativo e baseline positiva. La resa non deve perdere il meno
    // né sommarlo al `+` delle variazioni, e non deve toccare i valori.
    const negative = buildNationalDossierLive({
      account: account({ money: -0.5, monthlyBalance: -0.61 }),
      resources: resources({ money: -0.5 }),
      arms: arms(),
      // Baseline con saldo iniziale positivo (1,20 − 0,20 = 1,00 mld).
      initialProfile: profile({
        economy: { nominalGdpUsdBillions: 12.7, debtRatioPct: 40, treasuryUsdBillions: 1.2, taxRatePct: 22, monthlyRevenue: 1.2, monthlyExpenses: 0.2 },
      }),
    });
    const markup = renderToStaticMarkup(<NationalDossierLive live={negative} part="finanze" />);

    // Tesoreria corrente negativa e relativa variazione (1,20 → −0,50).
    expect(markup).toContain('−0,50 mld');
    expect(markup).toContain('−1,70 mld (−141,7%)');
    // Saldo corrente negativo e relativa variazione (1,00 → −0,61).
    expect(markup).toContain('−0,61 mld');
    expect(markup).toContain('−1,61 mld (−161,0%)');
    // Un solo meno: niente «+−», «−−» o doppioni.
    expect(markup).not.toContain('+−');
    expect(markup).not.toContain('−−');
    // I valori numerici restano quelli pubblicati, non riscritti per la resa.
    expect(negative.finance.find(metric => metric.key === 'money')?.current).toBe(-0.5);
    expect(negative.finance.find(metric => metric.key === 'monthlyBalance')?.current).toBe(-0.61);
    expect(negative.finance.find(metric => metric.key === 'monthlyBalance')?.delta).toBe(-1.61);
  });

  it('3d. il debito netto si rende nell’unità di conto, non come numero nudo', () => {
    // `debtNet` è denaro come il lordo: senza l'unità dichiarata la cifra si
    // confonderebbe con un conteggio (porti, formazioni) e perderebbe «mld».
    const net = buildNationalDossierLive({
      account: account({ money: 22.31, debt: 1_249.14 }),
      resources: resources({ money: 22.31, debt: 1_249.14, debtGross: 1_249.14, debtNet: 1_226.83 }),
      arms: arms(),
    });
    const markup = renderToStaticMarkup(<NationalDossierLive live={net} part="finanze" />);
    expect(markup).toContain('Debito netto (cassa dedotta)');
    expect(markup).toContain('1.226,83 mld');
    // Il lordo conserva la stessa unità: le due misure restano confrontabili.
    expect(markup).toContain('1.249,14 mld');
  });

  it('4. nessuna metrica del dock ricopia più le etichette delle schede vive', () => {
    // Le cifre che la scheda viva porta sono state tolte dai vecchi blocchi:
    // se una compare ancora nel dock come `label="…"`, la duplicazione è tornata.
    const duplicates = ['Tesoreria', 'Saldo mensile', 'Stabilità', 'Tensione sociale', 'Popolazione', 'PIL pro capite', 'Università', 'Debito pubblico', 'Riserve mobilitate', 'Qualità media armi'];
    for (const label of duplicates) {
      expect(DOCK, `«${label}» è ancora una card del dock: duplicazione col Dossier vivo`)
        .not.toContain(`label="${label}"`);
    }
  });

  it('4c. il riepilogo delle quantità correnti non è più nel vecchio blocco militare', () => {
    // `armsSummary` ridiceva «×N in servizio» per ogni mezzo: ora è solo nella
    // scheda viva «Forze armate». Resta `armsSplit` (deposito/assegnazione), che
    // è un fatto diverso.
    expect(DOCK).not.toContain('Armamenti in servizio');
    expect(DOCK).not.toContain('{armsSummary}');
    expect(DOCK).toContain('{armsSplit}');
  });

  it('7. la ricerca compare in una sola scheda: Risorse = materiali, Tecnologia = ricerca', () => {
    // `live.research` era reso sia in «Risorse strategiche» sia in «Tecnologia».
    const risorse = render('risorse');
    expect(risorse, 'la ricerca non deve stare in Risorse').not.toContain('Punti ricerca');
    const tecnologia = render('tecnologia');
    expect(tecnologia.match(/Punti ricerca/g)?.length, 'la ricerca sta solo in Tecnologia').toBe(1);
  });

  it('4b. ogni scheda viva ha ancora una metrica per volta (nessun doppione interno)', () => {
    const markup = render('militare');
    expect(markup.match(/Personale attivo/g)?.length).toBe(1);
    expect(markup.match(/Prontezza operativa/g)?.length).toBe(1);
    expect(markup.match(/Carro armato/g)?.length).toBe(1);
  });

  it('5. la scheda «tecnologia» usa l\'etichetta leggibile, non l\'ID grezzo', () => {
    const markup = render('tecnologia');
    expect(markup).toContain('Industria tessile');
    expect(markup).not.toContain('industria_tessile');
  });

  it('6. senza baseline (salvataggio legacy) mostra solo lo stato corrente', () => {
    const markup = render('stato', false);
    expect(markup).toContain('Popolazione');
    expect(markup).toContain('Baseline iniziale non disponibile');
    expect(markup).not.toContain('Inizio partita');
  });

  it('nessun addestramento/logistica «attuale» senza fonte corrente', () => {
    const markup = render('militare');
    expect(markup).not.toContain('Addestramento');
    expect(markup).not.toContain('Logistica');
    expect(markup).toContain('Prontezza operativa');
    expect(markup).toContain('Qualità');
  });
});

describe('NationDock — le schede vive stanno nei tab giusti', () => {
  const section = (name: string): string => {
    const start = DOCK.indexOf(`{active === '${name}' && (`);
    expect(start, `sezione ${name} non trovata`).toBeGreaterThan(-1);
    const next = DOCK.indexOf('{active === ', start + 1);
    return DOCK.slice(start, next === -1 ? DOCK.length : next);
  };

  it('«stato» in Situazione, «finanze»/«risorse»/«capacita» in Tesoro', () => {
    expect(section('situazione')).toContain('part="stato"');
    for (const part of ['finanze', 'risorse', 'capacita']) {
      expect(section('tesoro'), `manca ${part} in Tesoro`).toContain(`part="${part}"`);
    }
  });

  it('«tecnologia» in Regno e «militare» in Stato maggiore', () => {
    expect(section('regno')).toContain('part="tecnologia"');
    expect(section('statoMaggiore')).toContain('part="militare"');
    // «tecnologia» non sta più anche in Tesoro: una sola sede.
    expect(section('tesoro')).not.toContain('part="tecnologia"');
  });
});

/**
 * Task 2 — l'etichetta dell'«inizio» dice la verità sulla sua fonte.
 *
 * Con la riga del bootstrap il confronto è **verificato** e può dire
 * «invariato». Senza, resta la stima del profilo grezzo: si dichiara come
 * stima e non si afferma mai che nulla è cambiato.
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
    stability: 63,
    socialTension: 27,
    debtRatioPct: 108.5,
    factories: 120, ports: 40, universities: 60,
    money: 22.92, debt: 1_246.5,
    stock: { food: 900, clothing: 200, weapons: 17, fuel: 84, research: 150 },
  } as Record<string, unknown>,
};

const itaAccount = (over: Partial<NationAccount> = {}) => account({
  population: 62_825_532, nominalGdpUsdBillions: 1146, monthlyRevenue: 40.59, monthlyExpenses: 41.2,
  monthlyBalance: -0.61, money: 22.92, debt: 1_246.5, debtRatioPct: 108.5, factories: 120, ports: 40, universities: 60, ...over,
});

const itaResources = (over: Partial<NationResources> = {}) => resources({
  money: 22.92, debt: 1_246.5, debtGross: 1_246.5, debtNet: 1_223.58,
  debtRatioPct: 108.5, food: 900, clothing: 200, weapons: 17, fuel: 84, research: 150, ...over,
});

const itaProfile = () => profile({
  polityId: 'ITA', startDate: '2000-01-01', population: 56_950_000,
  economy: { nominalGdpUsdBillions: 1146, debtRatioPct: 108.5, treasuryUsdBillions: 22.92, taxRatePct: 30, monthlyRevenue: 40.59, monthlyExpenses: 41.2 },
  resources: { food: 900, clothing: 200, weapons: 4, fuel: 3, research: 150, technologies: ['industria_tessile'] },
});

describe('NationalDossierLive — fonte della baseline', () => {
  it('la baseline verificata dice «Inizio verificato» e mostra il delta reale del giorno', () => {
    const live = buildNationalDossierLive({
      account: itaAccount({ money: 22.31 }),
      resources: itaResources({ money: 22.31 }),
      arms: arms(),
      initialProfile: itaProfile(),
      openingSnapshot: ITA_OPENING,
    });
    const markup = renderToStaticMarkup(<NationalDossierLive live={live} part="finanze" />);
    expect(markup).toContain('Inizio verificato (2000-01-01)');
    // La tesoreria porta il delta del giorno, non l'affermazione di stabilità.
    expect(markup).toContain('Inizio verificato (2000-01-01): 22,92 mld · −0,61 mld');
    expect(markup).not.toContain('stima dal profilo');
  });

  it('la baseline verificata può dire «invariato» quando i conti coincidono', () => {
    const live = buildNationalDossierLive({
      account: itaAccount(), resources: itaResources(), arms: arms(),
      initialProfile: itaProfile(), openingSnapshot: ITA_OPENING,
    });
    const markup = renderToStaticMarkup(<NationalDossierLive live={live} part="finanze" />);
    expect(markup).toContain('Inizio verificato (2000-01-01)');
    expect(markup).toContain('invariato');
  });

  it('senza riga di apertura la stima del profilo si dichiara e non afferma «invariato»', () => {
    // Salvataggio legacy: i valori del profilo coincidono con l'attuale, ma non
    // è una verifica: «invariato» sarebbe una promessa che nessuno ha misurato.
    const live = buildNationalDossierLive({
      account: itaAccount({ money: 22.92 }), resources: itaResources(), arms: arms(),
      initialProfile: itaProfile(), openingSnapshot: null,
    });
    const markup = renderToStaticMarkup(<NationalDossierLive live={live} part="finanze" />);
    expect(markup).toContain('stima dal profilo');
    expect(markup).not.toContain('invariato');
    expect(markup).not.toContain('verificato');
  });

  it('ciò che la riga di apertura non registra è dichiarato non registrato', () => {
    const live = buildNationalDossierLive({
      account: itaAccount(), resources: itaResources({ technologies: ['radio'] }), arms: arms(),
      initialProfile: itaProfile(), openingSnapshot: ITA_OPENING,
    });
    const militare = renderToStaticMarkup(<NationalDossierLive live={live} part="militare" />);
    expect(militare).toContain('Inizio verificato (2000-01-01): non registrato');
    expect(militare).toContain('inizio: non registrato');
    const tecnologia = renderToStaticMarkup(<NationalDossierLive live={live} part="tecnologia" />);
    expect(tecnologia).toContain('Tecnologie iniziali non registrate nel punto di partenza');
    // Il profilo grezzo non riempie il vuoto: nessuna tecnologia «iniziale».
    expect(tecnologia).not.toContain('Tecnologie iniziali non più possedute');
  });
});

describe('NationalDossierLive — bilancio ordinario nella scheda finanze', () => {
  const budget = {
    primaryRevenue: 40, extraRevenue: 0.59, totalRevenue: 40.59,
    primaryExpenses: 41, interest: 2.08, totalExpenses: 43.08, monthlyBalance: -2.49,
  };

  it('riporta in una nota compatta le voci extra e interessi pubblicate dal server', () => {
    const live = buildNationalDossierLive({
      account: itaAccount({ ordinaryBudget: budget }),
      resources: itaResources({ budget }),
      arms: arms(), initialProfile: itaProfile(), openingSnapshot: ITA_OPENING,
    });
    const markup = renderToStaticMarkup(<NationalDossierLive live={live} part="finanze" />);
    expect(markup).toContain('Bilancio ordinario del mese');
    expect(markup).toContain('ricavi extra 0,59 mld');
    expect(markup).toContain('interessi 2,08 mld');
  });

  it('senza voci del bilancio non mostra una nota con zeri finti', () => {
    const live = buildNationalDossierLive({
      account: itaAccount(), resources: itaResources(), arms: arms(),
      initialProfile: itaProfile(), openingSnapshot: ITA_OPENING,
    });
    const markup = renderToStaticMarkup(<NationalDossierLive live={live} part="finanze" />);
    expect(markup).not.toContain('Bilancio ordinario del mese');
    expect(markup).not.toContain('ricavi extra 0,00');
  });

  it('dichiara perché il confronto del bilancio manca in una riga di apertura legacy', () => {
    const live = buildNationalDossierLive({
      account: itaAccount({ ordinaryBudget: budget }),
      resources: itaResources({ budget }),
      arms: arms(), initialProfile: itaProfile(), openingSnapshot: ITA_OPENING,
    });
    const markup = renderToStaticMarkup(<NationalDossierLive live={live} part="finanze" />);
    expect(markup).toContain('non registra le voci del bilancio ordinario');
    // La cassa resta confrontabile e non viene nascosta dalla nota.
    expect(markup).toContain('Inizio verificato (2000-01-01): 22,92 mld');
  });
});
