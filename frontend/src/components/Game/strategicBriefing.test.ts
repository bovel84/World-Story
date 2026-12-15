/**
 * LW01 — Briefing strategico: il read model è puro e deterministico.
 * Nessun LLM, nessun motore: solo la traduzione di dati già pubblicati.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { deriveStrategicBriefing, compactBriefing } from './strategicBriefing';
import type { CrisisSnapshot, GovernmentSnapshot, PeacetimePressure } from '../../services/api';

function pressure(over: Partial<PeacetimePressure>): PeacetimePressure {
  return {
    id: 'p1', kind: 'internal', template: 't', title: 'Sciopero nei porti',
    detail: 'd', severity: 3, source: 'Sindacati', options: [], status: 'active',
    createdDate: '1951-01-01', createdTurn: 1, resolvedOption: null, resolution: null,
    ...over,
  };
}

function crisis(level: 'calm' | 'watch' | 'critical'): CrisisSnapshot {
  return {
    state: {
      level,
      risks: [{ dimension: 'revolt', level, score: level === 'critical' ? 82 : level === 'watch' ? 55 : 12, title: 'Rischio di rivolta', detail: 'Consenso consumato.', drivers: [] }],
      headline: '', summary: '', criticalDays: { revolt: 0, insolvency: 0, invasion: 0 }, ending: null,
    },
    ending: null, finished: false, collapseDays: 90,
  };
}

function government(over: Partial<GovernmentSnapshot> = {}): GovernmentSnapshot {
  return {
    factions: [],
    dominantId: null,
    angriestId: null,
    cohesion: 60,
    pressureIndex: 30,
    headline: 'Il consiglio è diviso.',
    budget: { currency: 'mld', revenue: [], expense: [], revenueTotal: 0, expenseTotal: 0, balance: 0, effectiveTaxRatePct: 10, defenceBurdenPct: 0, socialBurdenPct: 0, educationBurdenPct: 0 },
    ...over,
  };
}

describe('LW01 — deriveStrategicBriefing', () => {
  it('senza dati resta stabile e non inventa voci', () => {
    const b = deriveStrategicBriefing({});
    expect(b.level).toBe('stable');
    expect(b.statusLabel).toBe('SOTTO CONTROLLO');
    expect(b.items).toHaveLength(0);
  });

  it('una crisi critica alza il livello e finisce in testa', () => {
    const b = deriveStrategicBriefing({ crisis: crisis('critical'), account: { stability: 20, socialTension: 88 } });
    expect(b.level).toBe('critical');
    expect(b.statusLabel).toBe('RICHIEDE ATTENZIONE');
    expect(b.items[0].id).toBe('crisis-revolt');
    expect(b.items[0].icon).toBe('🔴');
  });

  it('segnala tensione, deficit e tesoreria in scoperto', () => {
    const b = deriveStrategicBriefing({ account: { money: -0.2, monthlyBalance: -3, socialTension: 70, stability: 30, debtRatioPct: 62 } });
    const ids = b.items.map(i => i.id);
    expect(ids).toContain('treasury-negative');
    expect(ids).toContain('balance-deficit');
    expect(ids).toContain('tension-high');
    expect(ids).toContain('stability-low');
    expect(ids).toContain('debt-high');
  });

  it('ordina le voci per gravità', () => {
    const b = deriveStrategicBriefing({
      account: { money: -1 },
      ongoingProcesses: [{ id: 'x', title: 'Acciaieria', progress: 90 }],
    });
    expect(b.items[0].severity).toBe('critical');
    expect(b.items[b.items.length - 1].severity).toBe('opportunity');
  });

  it('segnala solo i fabbisogni che il motore ha pubblicato', () => {
    const withNeeds = deriveStrategicBriefing({ resources: { food: 1, fuel: 5, needs: { food: 4, fuel: 5 } } as never });
    expect(withNeeds.items.map(i => i.id)).toEqual(['shortage-food']);
    const withoutNeeds = deriveStrategicBriefing({ resources: { food: 1 } as never });
    expect(withoutNeeds.items).toHaveLength(0);
  });

  it('include sfide, mandati e manutenzione', () => {
    const b = deriveStrategicBriefing({
      pressures: [pressure({})],
      mandateDecisions: [{ mandateId: 'm', kind: 'k', resourceId: 'acciaio', minStock: '10', availableStock: '4', shortfall: '6' }],
      maintenanceObligations: [{ facilityId: 'f', typeName: 'Altoforno', sufficient: false, resourceId: 'carbone', shortfall: '3' }],
    });
    const ids = b.items.map(i => i.id);
    expect(ids).toContain('pressure-p1');
    expect(ids).toContain('mandate-m-k');
    expect(ids).toContain('maintenance-f');
  });

  it('fa emergere la pressione del consiglio e l’alleato più scontento', () => {
    const b = deriveStrategicBriefing({
      government: government({
        pressureIndex: 78,
        dominantId: 'industriali',
        angriestId: 'militari',
        factions: [
          { id: 'industriali', name: 'Industriali', interest: 'industria', powerPct: 40, satisfaction: 60, stance: 'favorevole', pressure: 30, demand: { lever: 'infrastrutture', title: 'Più acciaio', detail: 'Servono acciaierie.', direction: 'alza', urgency: 2 }, footprint: '' },
          { id: 'militari', name: 'Militari', interest: 'difesa', powerPct: 30, satisfaction: 20, stance: 'ostile', pressure: 80, demand: { lever: 'difesa', title: 'Più fondi', detail: 'Servono cannoni.', direction: 'alza', urgency: 3 }, footprint: '' },
        ],
      }),
    });
    const ids = b.items.map(i => i.id);
    expect(ids).toContain('gov-pressure');
    expect(ids).toContain('gov-militari');
    expect(ids).toContain('gov-agenda');
  });

  it('preferisce resources.money alla cassa del conto (BUG 1)', () => {
    const b = deriveStrategicBriefing({ resources: { money: 3 } as never, account: { money: -5 } });
    expect(b.items.map(i => i.id)).not.toContain('treasury-negative');
    expect(b.items.map(i => i.id)).not.toContain('treasury-low');
  });

  it('segnala la tesoreria negativa da resources.money (BUG 1)', () => {
    const b = deriveStrategicBriefing({ resources: { money: -0.4 } as never });
    expect(b.items.map(i => i.id)).toContain('treasury-negative');
  });

  it('usa account.money solo se resources.money manca (BUG 1)', () => {
    const b = deriveStrategicBriefing({ account: { money: -0.2 } });
    expect(b.items.map(i => i.id)).toContain('treasury-negative');
  });

  it('senza tesoreria pubblicata NON inventa un warning (BUG 1)', () => {
    const fromResources = deriveStrategicBriefing({ resources: {} as never });
    const fromAccount = deriveStrategicBriefing({ account: { monthlyBalance: 1 } });
    const fromNothing = deriveStrategicBriefing({});
    for (const b of [fromResources, fromAccount, fromNothing]) {
      const ids = b.items.map(i => i.id);
      expect(ids).not.toContain('treasury-negative');
      expect(ids).not.toContain('treasury-low');
    }
  });

  it('integra fatti del mondo e quadro diplomatico', () => {
    const b = deriveStrategicBriefing({
      worldFacts: [{ id: 'w-turchia', severity: 'warning', label: 'La Turchia riarma lo stretto', detail: '3 divisioni' }],
      diplomacy: { allies: ['FRA'], hostiles: ['SUN', 'TUR'] },
    });
    const ids = b.items.map(i => i.id);
    expect(ids).toContain('w-turchia');
    expect(ids).toContain('diplo-hostile');
    expect(ids).toContain('diplo-ally');
  });

  it('il Dossier mostra la card del briefing nella Situazione', () => {
    const dock = fs.readFileSync(path.resolve(__dirname, 'NationDock.tsx'), 'utf8');
    const screen = fs.readFileSync(path.resolve(__dirname, 'GameScreen.tsx'), 'utf8');
    // Derivazione UNA sola volta in GameScreen (nessuna duplicazione della logica).
    expect(screen).toContain('deriveStrategicBriefing');
    expect(dock).toContain('<StrategicBriefingCard');
    expect(dock).not.toContain('deriveStrategicBriefing(');
  });
});

describe('Task D — pertinenza al paese giocato', () => {
  const agenda = (name: string, polityId: string, description: string) => ({
    powers: [{
      polityId,
      name,
      objectives: [{
        id: `${polityId}:1`, description, type: 'x', priority: 3, progress: 20,
        since: '2000-01-01', reviewDate: '2000-06-01', reason: 'interesse dichiarato',
      }],
    }],
  });

  it('non duplica il prefisso «Rischio» della crisi', () => {
    const b = deriveStrategicBriefing({ crisis: crisis('watch') });
    const risk = b.items.find(item => item.id === 'crisis-revolt');
    expect(risk?.label).toBe('Rischio di rivolta');
    expect(risk?.label).not.toMatch(/Rischio: Rischio/i);
  });

  it('tiene l’agenda estera solo se un obiettivo nomina il paese giocato', () => {
    const foreign = deriveStrategicBriefing({
      strategicAgenda: agenda('Arabia Saudita', 'SAU', 'Estendere l’influenza nella penisola'),
      playerPolityId: 'ITA',
      playerPolityName: 'Italia',
    });
    expect(foreign.items.map(item => item.id)).not.toContain('agenda-SAU');

    const relevant = deriveStrategicBriefing({
      strategicAgenda: agenda('Francia', 'FRA', 'Contenere l’Italia nel Mediterraneo'),
      playerPolityId: 'ITA',
      playerPolityName: 'Italia',
    });
    expect(relevant.items.map(item => item.id)).toContain('agenda-FRA');
  });

  it('tiene i fatti del mondo solo con un nesso esplicito al paese giocato', () => {
    const foreign = deriveStrategicBriefing({
      worldFacts: [{ id: 'world-feed-gerusalemme', severity: 'info', label: 'Lo statuto di Gerusalemme', detail: 'Diplomazia' }],
      playerPolityId: 'ITA',
      playerPolityName: 'Italia',
    });
    expect(foreign.items.map(item => item.id)).not.toContain('world-feed-gerusalemme');

    const relevant = deriveStrategicBriefing({
      worldFacts: [{ id: 'world-feed-confine', severity: 'warning', label: 'La Francia mobilita truppe al confine con l’Italia', detail: 'Scontri' }],
      playerPolityId: 'ITA',
      playerPolityName: 'Italia',
    });
    expect(relevant.items.map(item => item.id)).toContain('world-feed-confine');
  });

  it('conserva i fatti del proprio paese e non usa l’ID tecnico come prova', () => {
    const own = deriveStrategicBriefing({
      worldFacts: [{ id: 'world-feed-own', severity: 'warning', label: 'Rivolta nelle campagne del nord', playerRelated: true }],
      playerPolityId: 'ITA',
      playerPolityName: 'Italia',
    });
    expect(own.items.map(item => item.id)).toContain('world-feed-own');

    // L'ID è un identificatore tecnico: da solo non rende pertinente un fatto
    // di un paese terzo (il testo non nomina l'Italia).
    const technicalOnly = deriveStrategicBriefing({
      worldFacts: [{ id: 'world-feed-ITA', severity: 'info', label: 'Lo statuto di Gerusalemme', detail: 'Diplomazia' }],
      playerPolityId: 'ITA',
      playerPolityName: 'Italia',
    });
    expect(technicalOnly.items.map(item => item.id)).not.toContain('world-feed-ITA');
  });
});

describe('LW06.1 — compactBriefing (MIGLIORIA 1)', () => {
  it('mostra solo le voci azionabili e rispetta il limite', () => {
    const briefing = deriveStrategicBriefing({
      account: { money: -1, monthlyBalance: -3, socialTension: 70 },
      ongoingProcesses: [{ id: 'x', title: 'Acciaieria', progress: 90 }],
    });
    const compact = compactBriefing(briefing, 2);
    expect(compact.visible).toBe(true);
    expect(compact.items).toHaveLength(2);
    expect(compact.items.every(i => i.severity !== 'info' && i.severity !== 'positive')).toBe(true);
    expect(compact.hiddenCount).toBeGreaterThan(0);
  });

  it('niente rumore quando non c’è nulla da segnalare', () => {
    const stable = deriveStrategicBriefing({});
    const compact = compactBriefing(stable);
    expect(compact.visible).toBe(false);
    expect(compact.items).toHaveLength(0);
  });

  it('ignora solo-info/positivo ma tiene le opportunità', () => {
    const onlyInfo = deriveStrategicBriefing({ fiscalPolicy: { taxRatePct: 45, label: 'Pressione massima', minPct: 4, maxPct: 45, effects: ['x'], defaultPct: 10, configured: true } });
    expect(compactBriefing(onlyInfo).visible).toBe(false);
    const opportunity = deriveStrategicBriefing({ ongoingProcesses: [{ id: 'x', title: 'Acciaieria', progress: 90 }] });
    expect(compactBriefing(opportunity).items[0].severity).toBe('opportunity');
  });
});

describe('LW01 — formato numerico it-IT del briefing', () => {
  it('usa la virgola decimale e non espone punti decimali inglesi', () => {
    const b = deriveStrategicBriefing({
      account: { money: -0.2, socialTension: 70, stability: 30, debtRatioPct: 62 },
      resources: { money: -0.2, food: 1, needs: { food: 4 } } as never,
    });
    const details = b.items.map(item => item.detail ?? '').join(' | ');
    expect(details).toContain('−0,20 mld');
    expect(details).toContain('70%');
    expect(details).not.toMatch(/\d\.\d+ mld/);
  });
});
