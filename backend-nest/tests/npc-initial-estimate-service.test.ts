/**
 * Profili iniziali degli NPC (fase B) — Task 2.
 * ============================================
 * Il servizio riusa una stima già validata e, solo per i candidati senza
 * cache, spende **una** richiesta aggregata nel tempo residuo del bootstrap.
 * Regole provate qui:
 *  - la cache è una comodità, mai una seconda fonte: una riga rotta non si usa
 *    e non impedisce di chiedere (o di partire col deterministico);
 *  - il timeout vince anche se il provider ignora `AbortSignal`, e una
 *    risposta tardiva non scrive mai in cache;
 *  - una risposta parziale promuove solo i candidati validi; gli altri restano
 *    sulla base deterministica;
 *  - senza deadline esplicita (o con tempo residuo insufficiente) non si
 *    chiama il provider.
 *
 * Solo fixture sintetiche e provider finti: nessun database, nessun provider
 * reale, nessuna partita.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCountryInitialProfile, countryProfileSections, militaryEstimateConstraints,
  NPC_MILITARY_ESTIMATE_NOTE,
  type CountryInitialProfile, type CountryProfileInput,
} from '../src/core/simulation/CountryInitialProfile';
import {
  npcEstimateKey, NPC_ESTIMATE_REQUEST_LIMIT, type NpcEstimateBasis,
} from '../src/core/simulation/NpcInitialProfiles';
import {
  estimateNpcProfiles, npcEstimateTimeBudget,
  NPC_ESTIMATE_SEEDING_MARGIN_MS, NPC_ESTIMATE_TIMEOUT_MS,
  type NpcEstimateCandidate, type NpcEstimateDependencies,
} from '../src/game/NpcInitialEstimateService';
import { BOOTSTRAP_QUEUE_MARGIN_MS } from '../src/game/BootstrapQueue';

const START_DATE = '1995-01-01';

const inputFor = (polityId: string): CountryProfileInput => ({
  polityId,
  startDate: START_DATE,
  regions: [{
    id: `${polityId.toLowerCase()}-home`,
    owner: polityId,
    population: 4_000_000,
    gdp: 40,
    militaryPower: 50,
    coastal: false,
    objects: [],
  }],
});

const candidateFor = (polityId: string): NpcEstimateCandidate => {
  const input = inputFor(polityId);
  const base = buildCountryInitialProfile(input);
  const basis: NpcEstimateBasis = {
    polityId,
    countryName: `${polityId} Republic`,
    startDate: START_DATE,
    context: 'Scenario sintetico: solo grandezze aggregate del simulatore.',
    baseline: base,
    constraints: militaryEstimateConstraints(input, base.population),
  };
  return { base, input, basis };
};

/** Stima conforme: cambia solo la prontezza, che il firewall accetta. */
const militaryWithReadiness = (base: CountryInitialProfile, readinessPct: number) =>
  ({ ...base.military, readinessPct });

const replyFor = (rows: Array<{ polityId: string; military: unknown }>): string =>
  JSON.stringify({ estimates: rows });

interface MemoryRepository {
  entries: Map<string, unknown>;
  reads: string[];
  writes: Array<{ key: string; military: CountryInitialProfile['military'] }>;
  repository: NpcEstimateDependencies['repository'];
}

const memoryRepository = (entries: Record<string, unknown> = {}): MemoryRepository => {
  const store = new Map<string, unknown>(Object.entries(entries));
  const memory: MemoryRepository = {
    entries: store,
    reads: [],
    writes: [],
    repository: {
      get(key: string) {
        memory.reads.push(key);
        return store.has(key) ? store.get(key) : null;
      },
      put(key, military) {
        memory.writes.push({ key, military });
        store.set(key, military);
      },
    },
  };
  return memory;
};

const provider = (reply: string) => {
  const calls: Array<{ prompt: string; signal: AbortSignal }> = [];
  const complete = vi.fn(async (prompt: string, signal: AbortSignal) => {
    calls.push({ prompt, signal });
    return reply;
  });
  return { calls, complete };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('NpcInitialEstimateService — cache, una richiesta, ripiego', () => {
  it('uses valid cached entries without provider calls', async () => {
    const candidate = candidateFor('AAA');
    const key = npcEstimateKey(candidate.basis);
    const cached = militaryWithReadiness(candidate.base, 91);
    const memory = memoryRepository({ [key]: cached });
    const fake = provider(replyFor([]));

    const result = await estimateNpcProfiles([candidate], {
      repository: memory.repository,
      complete: fake.complete,
      deadlineAt: Date.now() + 60_000,
    });

    expect(fake.complete).not.toHaveBeenCalled();
    expect(memory.reads).toEqual([key]);
    expect(memory.writes).toEqual([]);
    const upgraded = result.get('AAA');
    expect(upgraded?.military.readinessPct).toBe(91);
    expect(upgraded?.military.defenceBurdenPct).toBe(candidate.base.military.defenceBurdenPct);
    // Provenienza: una riga di cache valida resta una **stima**, non un dato
    // deterministico travestito. La nota accompagnia il profilo.
    expect(countryProfileSections(upgraded)['military-resources']?.source).toBe('llm-estimate');
    expect(upgraded?.provenance.notes).toContain(NPC_MILITARY_ESTIMATE_NOTE);
    // Solo la sezione militare cambia: economia, società e ancore restano quelle.
    expect(upgraded?.economy).toEqual(candidate.base.economy);
    expect(upgraded?.society).toEqual(candidate.base.society);
    expect(upgraded?.mapBaseline).toEqual(candidate.base.mapBaseline);
  });

  it('returns at most the contract cap and leaves the excluded candidates to the caller', async () => {
    // Quattro candidati: il contratto ne esamina al massimo tre. Oltre il tetto
    // la funzione non restituisce nulla, così il chiamante tiene la sua base.
    const candidates = ['AAA', 'BBB', 'CCC', 'DDD'].map(candidateFor);
    const memory = memoryRepository();
    const fake = provider(replyFor([]));

    const result = await estimateNpcProfiles(candidates, {
      repository: memory.repository,
      complete: fake.complete,
      deadlineAt: Date.now() + 60_000,
    });

    expect(fake.complete).toHaveBeenCalledTimes(1);
    expect([...result.keys()]).toEqual(['AAA', 'BBB', 'CCC']);
    expect(result.has('DDD')).toBe(false);
    const requested = (JSON.parse(fake.calls[0].prompt) as { requested: unknown[] }).requested;
    expect(requested).toHaveLength(NPC_ESTIMATE_REQUEST_LIMIT);
  });

  it('invalid cached entries are not used', async () => {
    const candidate = candidateFor('AAA');
    const key = npcEstimateKey(candidate.basis);
    // Prontezza fuori scala: il firewall rifiuta la riga. Non deve passare.
    const memory = memoryRepository({ [key]: militaryWithReadiness(candidate.base, 500) });
    const fake = provider(replyFor([]));

    const result = await estimateNpcProfiles([candidate], {
      repository: memory.repository,
      complete: fake.complete,
      deadlineAt: Date.now() + 60_000,
    });

    expect(fake.complete).toHaveBeenCalledTimes(1);
    expect(result.get('AAA')).toEqual(candidate.base);
    expect(memory.writes).toEqual([]);
  });

  it('one completion upgrades only valid requested candidates', async () => {
    const first = candidateFor('AAA');
    const second = candidateFor('BBB');
    const foreign = candidateFor('CCC');
    const memory = memoryRepository();
    const fake = provider(replyFor([
      { polityId: 'AAA', military: militaryWithReadiness(first.base, 72) },
      { polityId: 'BBB', military: militaryWithReadiness(second.base, 150) },
      { polityId: 'CCC', military: militaryWithReadiness(foreign.base, 80) },
    ]));

    const result = await estimateNpcProfiles([first, second], {
      repository: memory.repository,
      complete: fake.complete,
      deadlineAt: Date.now() + 60_000,
    });

    expect(fake.complete).toHaveBeenCalledTimes(1);
    expect(result.get('AAA')?.military.readinessPct).toBe(72);
    expect(result.get('BBB')).toEqual(second.base);
    expect(result.has('CCC')).toBe(false);
    // Una sola riga valida scritta: mai righe per ID non richiesti o rifiutate.
    expect(memory.writes.map(write => write.key)).toEqual([npcEstimateKey(first.basis)]);
    // Una richiesta aggregata contiene al massimo il tetto del contratto.
    const requested = (JSON.parse(fake.calls[0].prompt) as { requested: unknown[] }).requested;
    expect(requested).toHaveLength(2);
    expect(requested.length).toBeLessThanOrEqual(NPC_ESTIMATE_REQUEST_LIMIT);
  });

  it('times out even if provider ignores abort and never saves late results', async () => {
    vi.useFakeTimers();
    const candidate = candidateFor('AAA');
    const memory = memoryRepository();
    let release!: (value: string) => void;
    let signalSeen: AbortSignal | undefined;
    const complete = vi.fn((_prompt: string, signal: AbortSignal) => new Promise<string>(resolve => {
      signalSeen = signal;
      release = resolve;
    }));
    // Budget effettivo = min(20 s, deadline - adesso - margine) = 25 ms.
    const deadlineAt = Date.now() + NPC_ESTIMATE_SEEDING_MARGIN_MS + 25;
    expect(npcEstimateTimeBudget(deadlineAt)).toBe(25);

    const pending = estimateNpcProfiles([candidate], {
      repository: memory.repository,
      complete,
      deadlineAt,
    });
    await vi.advanceTimersByTimeAsync(25);
    const result = await pending;

    expect(result.get('AAA')).toEqual(candidate.base);
    expect(signalSeen?.aborted).toBe(true);
    expect(complete).toHaveBeenCalledTimes(1);

    // Il provider ignorava l'abort: la risposta arriva DOPO la scadenza.
    release(replyFor([{ polityId: 'AAA', military: militaryWithReadiness(candidate.base, 88) }]));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(memory.writes).toEqual([]);
    expect(result.get('AAA')).toEqual(candidate.base);
  });

  it('discards a response resolved after the absolute deadline without writing', async () => {
    const candidate = candidateFor('AAA');
    const memory = memoryRepository();
    const deadlineAt = 1_000_000 + 30_000;
    let clock = 1_000_000;
    const complete = vi.fn(async () => {
      // Il provider risponde, ma la finestra si è chiusa nel frattempo.
      clock = deadlineAt + 1;
      return replyFor([{ polityId: 'AAA', military: militaryWithReadiness(candidate.base, 88) }]);
    });

    const result = await estimateNpcProfiles([candidate], {
      repository: memory.repository,
      complete,
      deadlineAt,
      now: () => clock,
    });

    expect(result.get('AAA')).toEqual(candidate.base);
    expect(memory.writes).toEqual([]);
  });

  it('insufficient remaining time keeps baseline with no provider call', async () => {
    const candidate = candidateFor('AAA');
    const memory = memoryRepository();
    const fake = provider(replyFor([{ polityId: 'AAA', military: militaryWithReadiness(candidate.base, 88) }]));
    const deadlineAt = Date.now() + NPC_ESTIMATE_SEEDING_MARGIN_MS - 1;

    const result = await estimateNpcProfiles([candidate], {
      repository: memory.repository,
      complete: fake.complete,
      deadlineAt,
    });

    expect(fake.complete).not.toHaveBeenCalled();
    expect(result.get('AAA')).toEqual(candidate.base);
  });

  it('refuses to start without an explicit bootstrap deadline', async () => {
    const candidate = candidateFor('AAA');
    const memory = memoryRepository();
    const fake = provider(replyFor([
      { polityId: 'AAA', military: militaryWithReadiness(candidate.base, 88) },
    ]));

    const result = await estimateNpcProfiles([candidate], {
      repository: memory.repository,
      complete: fake.complete,
    });

    expect(fake.complete).not.toHaveBeenCalled();
    expect(result.get('AAA')).toEqual(candidate.base);
  });

  it('keeps working when the cache read or the cache write fails', async () => {
    const candidate = candidateFor('AAA');
    const fake = provider(replyFor([
      { polityId: 'AAA', military: militaryWithReadiness(candidate.base, 83) },
    ]));

    const readFails = await estimateNpcProfiles([candidate], {
      repository: {
        get: () => { throw new Error('sqlite read unavailable'); },
        put: () => {},
      },
      complete: fake.complete,
      deadlineAt: Date.now() + 60_000,
    });
    expect(readFails.get('AAA')?.military.readinessPct).toBe(83);

    const writeFails = await estimateNpcProfiles([candidate], {
      repository: {
        get: () => null,
        put: () => { throw new Error('sqlite write unavailable'); },
      },
      complete: fake.complete,
      deadlineAt: Date.now() + 60_000,
    });
    // La stima resta valida in memoria: il fallimento del salvataggio è un
    // ripiego silenzioso, non un errore che impedisce di iniziare.
    expect(writeFails.get('AAA')?.military.readinessPct).toBe(83);
    expect(fake.complete).toHaveBeenCalledTimes(2);
  });

  it('keeps the baseline when the provider returns unreadable output', async () => {
    const candidate = candidateFor('AAA');
    const memory = memoryRepository();
    const fake = provider('non-json at all');

    const result = await estimateNpcProfiles([candidate], {
      repository: memory.repository,
      complete: fake.complete,
      deadlineAt: Date.now() + 60_000,
    });

    expect(fake.complete).toHaveBeenCalledTimes(1);
    expect(result.get('AAA')).toEqual(candidate.base);
    expect(memory.writes).toEqual([]);
  });

  it('uses the contract timeout and the bootstrap seeding margin', () => {
    expect(NPC_ESTIMATE_TIMEOUT_MS).toBe(20_000);
    expect(BOOTSTRAP_QUEUE_MARGIN_MS).toBe(8_000);
    expect(npcEstimateTimeBudget(Date.now() + 60_000)).toBe(NPC_ESTIMATE_TIMEOUT_MS);
    expect(npcEstimateTimeBudget(undefined)).toBe(0);
  });
});
