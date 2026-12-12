/**
 * Task 1 — La proiezione compatta del Consiglio (modello puro).
 *
 * Le regole che questi test difendono:
 *  - il PIL pro capite nasce dalla STESSA popolazione e dallo STESSO PIL;
 *  - assenza e zero non coincidono: una metrica mancante resta `null`;
 *  - debito, cassa e saldo sono i valori misurati, non etichette;
 *  - la tensione sociale non è il rischio di rivolta, e non si inventa la
 *    coesione del governo;
 *  - al massimo tre eventi, nell'ordine canonico, con titoli limitati e senza
 *    materiale tecnico o prosa legacy illeggibile;
 *  - sette sedie nell'ordine canonico, una proposta solo se il record la prova,
 *    e nessun «contrario» dedotto dal rifiuto del Presidente.
 */
import { describe, expect, it } from 'vitest';
import {
  buildCouncilMemoryView,
  COUNCIL_MEMORY_EVENT_LIMIT,
  COUNCIL_MEMORY_HEADLINE_MAX,
  COUNCIL_MEMORY_TEXT_MAX,
  type CouncilMemoryInput,
} from '../src/core/government/CouncilMemoryView';
import { CABINET_SEATS, SEAT_LABEL, type CabinetSeat } from '../src/core/government/Cabinet';
import type { MinisterMemoryRecord } from '../src/core/government/MinisterMemory';
import type { VerifiedWorldFact, VerifiedWorldSnapshot } from '../src/core/government/VerifiedWorldSnapshot';

function fact(key: string, rawValue: number): VerifiedWorldFact {
  return { key, label: key, value: String(rawValue), rawValue, source: 'national_economy', sourceRef: key };
}

function snapshotWith(facts: Record<string, number> = {}): VerifiedWorldSnapshot {
  return {
    schemaVersion: 1,
    gameId: 'game-1',
    branchId: 'branch-1',
    date: '2000-01-01',
    turn: 1,
    polityId: 'ITA',
    polityName: 'Italia',
    facts: Object.fromEntries(Object.entries(facts).map(([key, value]) => [key, fact(key, value)])),
    recent: {
      events: [], orders: [], consequences: [], decisions: [], followUps: [], signedActs: [],
    },
  } as unknown as VerifiedWorldSnapshot;
}

function emptyMemory(): Record<CabinetSeat, MinisterMemoryRecord[]> {
  return Object.fromEntries(CABINET_SEATS.map(seat => [seat, []])) as Record<CabinetSeat, MinisterMemoryRecord[]>;
}

function input(
  snapshot: VerifiedWorldSnapshot,
  records: Partial<Record<CabinetSeat, MinisterMemoryRecord[]>> = {},
): CouncilMemoryInput {
  const memoryBySeat = emptyMemory();
  for (const [seat, list] of Object.entries(records)) memoryBySeat[seat as CabinetSeat] = list ?? [];
  return { snapshot, worldRevision: 7, memoryBySeat };
}

function record(over: Partial<MinisterMemoryRecord> = {}): MinisterMemoryRecord {
  return {
    id: 'r1',
    kind: 'proposal-discussed',
    state: 'discussed',
    summary: 'Una scuola a Torino',
    refs: { gameDate: '2000-01-01', turn: 1 },
    ...over,
  };
}

const card = (view: ReturnType<typeof buildCouncilMemoryView>, seat: CabinetSeat) =>
  view.ministers.find(minister => minister.seat === seat)!;

describe('Consiglio — stato compatto e metriche', () => {
  it('calcola il PIL pro capite dalla stessa popolazione e dallo stesso PIL', () => {
    const view = buildCouncilMemoryView(input(snapshotWith({
      population: 57_300_000,
      nominalGdpUsdBillions: 1146,
    })));

    expect(view.state.gameId).toBe('game-1');
    expect(view.state.branchId).toBe('branch-1');
    expect(view.state.worldRevision).toBe(7);
    expect(view.state.date).toBe('2000-01-01');
    expect(view.state.turn).toBe(1);
    expect(view.state.polity).toEqual({ id: 'ITA', name: 'Italia' });
    expect(view.state.metrics).toMatchObject({
      population: 57_300_000,
      nominalGdpUsdBillions: 1146,
      gdpPerCapitaUsd: 20_000,
    });
  });

  it('una metrica mancante o zero resta null, mai uno zero inventato', () => {
    const view = buildCouncilMemoryView(input(snapshotWith({
      population: 0,
      // PIL assente: non si ricava alcun pro capite.
    })));

    expect(view.state.metrics.population).toBeNull();
    expect(view.state.metrics.nominalGdpUsdBillions).toBeNull();
    expect(view.state.metrics.gdpPerCapitaUsd).toBeNull();
    expect(view.state.metrics.debtRatioPct).toBeNull();
    expect(view.state.metrics.monthlyBalanceUsdBillions).toBeNull();
    expect(view.state.metrics.treasuryUsdBillions).toBeNull();
  });

  it('debito, cassa e saldo conservano i valori misurati, zero compreso', () => {
    const view = buildCouncilMemoryView(input(snapshotWith({
      population: 57_300_000,
      nominalGdpUsdBillions: 1146,
      debtRatioPct: 120.4,
      monthlyBalance: -3.2,
      treasury: -12.5,
    })));
    expect(view.state.metrics.debtRatioPct).toBe(120.4);
    expect(view.state.metrics.monthlyBalanceUsdBillions).toBe(-3.2);
    expect(view.state.metrics.treasuryUsdBillions).toBe(-12.5);

    const measuredZero = buildCouncilMemoryView(input(snapshotWith({
      debtRatioPct: 0,
      monthlyBalance: 0,
      treasury: 0,
    })));
    expect(measuredZero.state.metrics.debtRatioPct).toBe(0);
    expect(measuredZero.state.metrics.monthlyBalanceUsdBillions).toBe(0);
    expect(measuredZero.state.metrics.treasuryUsdBillions).toBe(0);
  });

  it('la tensione sociale non diventa rischio di rivolta né coesione del governo', () => {
    const view = buildCouncilMemoryView(input(snapshotWith({
      socialTension: 88,
      stability: 20,
    })));
    expect(view.state.metrics.revoltRisk).toBeNull();
    expect(view.state.metrics.governmentCohesion).toBeNull();
  });

  it('la coesione esatta del governo entra solo se finita e dentro 0–100', () => {
    const measured = buildCouncilMemoryView({
      ...input(snapshotWith()),
      governmentCohesion: 63.4,
    });
    expect(measured.state.metrics.governmentCohesion).toBe(63.4);

    for (const invalid of [-1, 100.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const view = buildCouncilMemoryView({
        ...input(snapshotWith()),
        governmentCohesion: invalid,
      });
      expect(view.state.metrics.governmentCohesion).toBeNull();
    }

    const missing = buildCouncilMemoryView(input(snapshotWith()));
    expect(missing.state.metrics.governmentCohesion).toBeNull();
  });

  it('la revisione del mondo è quella della fonte, mai uno zero sintetico', () => {
    const unchanged = buildCouncilMemoryView({
      ...input(snapshotWith()),
      worldRevision: 12,
    });
    expect(unchanged.state.worldRevision).toBe(12);

    const unknown = buildCouncilMemoryView({
      ...input(snapshotWith()),
      worldRevision: Number.NaN,
    });
    expect(unknown.state.worldRevision).toBeNull();
  });
});

describe('Consiglio — eventi recenti', () => {
  const event = (id: string, headline: string, date: string) => ({
    id, date, headline, detail: null, sourceRef: `results.${id}`, sourceActionIds: [],
  });

  it('espone al massimo tre eventi nell’ordine canonico, non i primi tre', () => {
    const snapshot = snapshotWith();
    snapshot.recent.events = [
      event('e1', 'Primo', '2000-01-01'),
      event('e2', 'Secondo', '2000-01-02'),
      event('e3', 'Terzo', '2000-01-03'),
      event('e4', 'Quarto', '2000-01-04'),
      event('e5', 'Quinto', '2000-01-05'),
    ];
    const view = buildCouncilMemoryView(input(snapshot));
    expect(view.state.recentEvents).toHaveLength(COUNCIL_MEMORY_EVENT_LIMIT);
    expect(view.state.recentEvents.map(item => item.id)).toEqual(['e3', 'e4', 'e5']);
  });

  it('limita i titoli lunghi', () => {
    const snapshot = snapshotWith();
    snapshot.recent.events = [event('lungo', 'parola '.repeat(100), '2000-01-01')];
    const view = buildCouncilMemoryView(input(snapshot));
    expect(view.state.recentEvents).toHaveLength(1);
    expect(view.state.recentEvents[0].title.length).toBeLessThanOrEqual(COUNCIL_MEMORY_HEADLINE_MAX);
    expect(view.state.recentEvents[0].title.endsWith('…')).toBe(true);
  });

  it('scarta il materiale tecnico o la prosa legacy illeggibile', () => {
    const snapshot = snapshotWith();
    snapshot.recent.events = [
      event('json', '```json\n{"headline":"x"}\n```', '2000-01-01'),
      event('oggetto', '[object Object]', '2000-01-02'),
      event('undefined', 'undefined', '2000-01-03'),
      event('codice', 'function render() { return 1 }', '2000-01-04'),
      event('buono-1', 'Approvata la legge sulle scuole', '2000-01-05'),
      event('buono-2', 'Nuovo accordo commerciale', '2000-01-06'),
      event('buono-3', 'Inaugurato il ponte', '2000-01-07'),
    ];
    const view = buildCouncilMemoryView(input(snapshot));
    expect(view.state.recentEvents.map(item => item.id)).toEqual(['buono-1', 'buono-2', 'buono-3']);
    const rendered = JSON.stringify(view.state.recentEvents);
    expect(rendered).not.toContain('function');
    expect(rendered).not.toContain('[object Object]');
  });
});

describe('Consiglio — sette schede stabili', () => {
  it('espone sempre le sette sedie nell’ordine canonico, con ruolo e competenza', () => {
    const view = buildCouncilMemoryView(input(snapshotWith()));
    expect(view.ministers.map(minister => minister.seat)).toEqual([...CABINET_SEATS]);
    expect(view.ministers.map(minister => minister.role)).toEqual(CABINET_SEATS.map(seat => SEAT_LABEL[seat]));
    expect(view.ministers.every(minister => minister.reads.length > 0)).toBe(true);
  });

  it('una memoria vuota non inventa una proposta: la scheda è in attesa', () => {
    const view = buildCouncilMemoryView(input(snapshotWith()));
    for (const minister of view.ministers) {
      expect(minister.waiting).toBe(true);
      expect(minister.memoryCount).toBe(0);
      expect(minister.position).toBeNull();
      expect(minister.lastProposal).toBeNull();
      expect(minister.promise).toBeNull();
      expect(minister.refusal).toBeNull();
    }
  });

  it('una proposta discussa e poi accodata espone stato e riferimento, senza dedurre un rifiuto', () => {
    const view = buildCouncilMemoryView(input(snapshotWith(), {
      tesoro: [
        record({
          id: 'p1', kind: 'proposal-discussed', state: 'discussed',
          summary: 'Emissione di titoli per finanziare le scuole',
          refs: { gameDate: '2000-01-02', turn: 2 },
        }),
        record({
          id: 'p2', kind: 'queued-decision', state: 'queued',
          summary: 'Emissione di titoli accodata',
          refs: { gameDate: '2000-02-01', turn: 3, actId: 'act-9', orderId: 'order-9' },
        }),
      ],
    }));
    const tesoro = card(view, 'tesoro');
    expect(tesoro.waiting).toBe(false);
    expect(tesoro.memoryCount).toBe(2);
    expect(tesoro.position).toMatchObject({ state: 'queued', summary: 'Emissione di titoli accodata', date: '2000-02-01', turn: 3 });
    expect(tesoro.lastProposal).toMatchObject({
      id: 'p2', kind: 'queued-decision', state: 'queued', historical: true,
      refs: expect.objectContaining({ actId: 'act-9', orderId: 'order-9' }),
    });
    expect(tesoro.refusal).toBeNull();
    expect(tesoro.promise).toBeNull();
  });

  it('la reiezione del Presidente non diventa una posizione «contraria» del ministro', () => {
    const view = buildCouncilMemoryView(input(snapshotWith(), {
      guerra: [record({
        id: 'p3', kind: 'proposal-rejected', state: 'rejected',
        summary: 'Ridurre il bilancio militare',
        reason: 'Il Presidente ha respinto la proposta',
        refs: { gameDate: '2000-03-01', turn: 4 },
      })],
    }));
    const guerra = card(view, 'guerra');
    expect(guerra.lastProposal).toMatchObject({ id: 'p3', state: 'rejected', reason: 'Il Presidente ha respinto la proposta' });
    // La memoria dice che la PROPOSTA è stata respinta, non che il ministro è contrario.
    expect(guerra.refusal).toBeNull();
    expect(guerra.position).toMatchObject({ state: 'rejected' });
  });

  it('un esito verificato non è una proposta', () => {
    const view = buildCouncilMemoryView(input(snapshotWith(), {
      lavori: [record({
        id: 'outcome-1', kind: 'verified-outcome', state: 'verified',
        summary: 'Il ponte è operativo', refs: { gameDate: '2000-04-01', turn: 5 },
      })],
    }));
    const lavori = card(view, 'lavori');
    expect(lavori.position).toMatchObject({ state: 'verified', summary: 'Il ponte è operativo' });
    expect(lavori.lastProposal).toBeNull();
  });

  it('una revoca esce dalla proiezione attiva ma resta contata nella memoria', () => {
    const view = buildCouncilMemoryView(input(snapshotWith(), {
      tesoro: [
        record({
          id: 'vivo', kind: 'proposal-discussed', state: 'discussed',
          summary: 'Proposta viva', refs: { gameDate: '2000-01-01', turn: 1 },
        }),
        record({
          id: 'revocato', kind: 'queued-decision', state: 'revoked',
          summary: 'Decisione revocata', refs: { gameDate: '2000-02-01', turn: 2 },
        }),
      ],
    }));
    const tesoro = card(view, 'tesoro');
    expect(tesoro.waiting).toBe(false);
    expect(tesoro.memoryCount).toBe(2);
    expect(tesoro.position).toMatchObject({ state: 'discussed', summary: 'Proposta viva', date: '2000-01-01' });
    expect(tesoro.lastProposal).toMatchObject({ id: 'vivo', kind: 'proposal-discussed' });
    expect(JSON.stringify(tesoro)).not.toContain('Decisione revocata');
  });

  it('se il record attivo più recente è illeggibile la posizione resta null, senza promuovere un vecchio record', () => {
    const view = buildCouncilMemoryView(input(snapshotWith(), {
      tesoro: [
        record({
          id: 'vecchia', kind: 'proposal-discussed', state: 'discussed',
          summary: 'Proposta leggibile', refs: { gameDate: '2000-01-01', turn: 1 },
        }),
        record({
          id: 'tecnica', kind: 'proposal-discussed', state: 'discussed',
          summary: '{"provider":"ollama","raw":"SEGRETO"}', refs: { gameDate: '2000-02-01', turn: 2 },
        }),
      ],
    }));
    const tesoro = card(view, 'tesoro');
    expect(tesoro.position).toBeNull();
    // La proposta storica precedente può restare, con la sua data.
    expect(tesoro.lastProposal).toMatchObject({
      id: 'vecchia', historical: true,
      refs: expect.objectContaining({ gameDate: '2000-01-01' }),
    });
  });

  it('espone solo i riferimenti tipizzati: data ISO proiettata al giorno, id troppo lunghi scartati', () => {
    const view = buildCouncilMemoryView(input(snapshotWith(), {
      tesoro: [record({
        id: 'rif', kind: 'queued-decision', state: 'queued', summary: 'Atto accodato',
        refs: {
          gameDate: '2000-05-01T00:00:00.000Z', turn: 6, actId: 'a'.repeat(200),
          orderId: 'order-ok', messageId: 123, secret: 'NON-DIVULGARE', nested: { x: 1 },
        } as any,
      })],
    }));
    const tesoro = card(view, 'tesoro');
    // Un id oltre il limite è un riferimento inutilizzabile: si omette, non si
    // mutila in un id che non esiste. Un datetime ISO valido invece si proietta
    // al solo giorno, che è ciò che la scheda mostra.
    expect(tesoro.lastProposal?.refs).toEqual({
      orderId: 'order-ok',
      gameDate: '2000-05-01',
      turn: 6,
    });
    const rendered = JSON.stringify(tesoro);
    expect(rendered).not.toContain('NON-DIVULGARE');
    expect(rendered).not.toContain('nested');
    expect(rendered).not.toContain('123');
  });

  it('una data fuori dal giorno ISO resta assente, senza troncamenti inventati', () => {
    const view = buildCouncilMemoryView(input(snapshotWith(), {
      tesoro: [record({
        id: 'rif-data', kind: 'queued-decision', state: 'queued', summary: 'Atto accodato',
        refs: { gameDate: '2000-13-40', turn: 6 } as any,
      })],
    }));
    expect(card(view, 'tesoro').lastProposal?.refs.gameDate).toBe('');
  });

  it('scarta il testo tecnico legacy e limita le sintesi senza riscrivere il record', () => {
    const view = buildCouncilMemoryView(input(snapshotWith(), {
      tesoro: [
        record({
          id: 'leggibile', kind: 'proposal-discussed', state: 'discussed',
          summary: 'Programma di edilizia scolastica',
          refs: { gameDate: '2000-01-01', turn: 1 },
        }),
        record({
          id: 'lungo', kind: 'proposal-discussed', state: 'open',
          summary: 'parola '.repeat(100),
          refs: { gameDate: '2000-02-01', turn: 2 },
        }),
        record({
          id: 'tecnico', kind: 'proposal-discussed', state: 'discussed',
          summary: '{"provider":"ollama","raw":"SEGRETO"}',
          refs: { gameDate: '2000-03-01', turn: 3 },
        }),
      ],
    }));
    const tesoro = card(view, 'tesoro');
    expect(tesoro.memoryCount).toBe(3);
    // Il record attivo più recente è tecnico: la posizione corrente resta
    // assente invece di promuovere una voce vecchia a «attuale».
    expect(tesoro.position).toBeNull();
    // La proposta storica precedente resta, con la sua data e la sintesi limitata.
    expect(tesoro.lastProposal?.id).toBe('lungo');
    expect(tesoro.lastProposal?.summary.length).toBeLessThanOrEqual(COUNCIL_MEMORY_TEXT_MAX);
    expect(tesoro.lastProposal?.summary.endsWith('…')).toBe(true);
    expect(tesoro.lastProposal?.refs.gameDate).toBe('2000-02-01');
    const rendered = JSON.stringify(tesoro);
    expect(rendered).not.toContain('SEGRETO');
    expect(rendered).not.toContain('ollama');
    expect(rendered).not.toContain('"provider"');
  });
});
