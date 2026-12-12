/**
 * Task C — il tentativo di salto ha un'identità, l'errore è italiano
 * ===================================================================
 * Un esito ignoto non è un fallimento: la chiave di idempotenza resta legata
 * alla **vita della partita** (gioco + ramo + generazione dello snapshot) e un
 * secondo click non può creare un altro run, anche se la SSE ha già mosso
 * data/turno/revisione. Solo un job dichiarato `failed` dal server libera la
 * chiave; il job accettato viene interrogato senza una nuova POST. L'errore
 * mostrato non riversa mai JSON, stack, percorsi, testi liberi del provider o
 * chiavi.
 */
import { describe, expect, it } from 'vitest';
import { ApiError, SimulationJobFailedError } from '../services/api';
import {
  advanceAnchorFor,
  advanceLifecycleFor,
  advanceResultTarget,
  describeAdvanceFailure,
  isAdvanceResultAlreadyApplied,
  isIdempotencyConflict,
  markAdvanceFailure,
  resolveAdvanceAttempt,
  type PendingAdvance,
} from './advanceAttempt';

const game = {
  id: 'game-1',
  headBranchId: 'branch-1',
  currentTurn: 2,
  worldRevision: 7,
  currentDate: '1951-01-15',
};

const lifecycle = advanceLifecycleFor(game, 3);

const pending = (over: Partial<PendingAdvance> = {}): PendingAdvance => ({
  key: 'key-1',
  days: 30,
  anchor: advanceAnchorFor(game),
  lifecycle,
  jobId: 'job-1',
  status: 'pending',
  ...over,
});

describe('advanceAnchorFor', () => {
  it('distingue gioco, ramo, turno, revisione e data', () => {
    const base = advanceAnchorFor(game);
    expect(base).toBe(advanceAnchorFor({ ...game }));
    expect(advanceAnchorFor({ ...game, id: 'game-2' })).not.toBe(base);
    expect(advanceAnchorFor({ ...game, headBranchId: 'branch-2' })).not.toBe(base);
    expect(advanceAnchorFor({ ...game, currentTurn: 3 })).not.toBe(base);
    expect(advanceAnchorFor({ ...game, worldRevision: 8 })).not.toBe(base);
    expect(advanceAnchorFor({ ...game, currentDate: '1951-02-01' })).not.toBe(base);
    expect(advanceAnchorFor(null)).toBe('');
  });
});

describe('advanceLifecycleFor', () => {
  it('dipende solo da gioco, ramo e generazione dello snapshot', () => {
    const base = advanceLifecycleFor(game, 3);
    expect(base).toBe(advanceLifecycleFor({ ...game }, 3));
    // Data, turno e revisione avanzano durante il salto: la vita non cambia.
    expect(advanceLifecycleFor({ ...game, currentTurn: 9, worldRevision: 12, currentDate: '1951-09-01' }, 3)).toBe(base);
    expect(advanceLifecycleFor({ ...game, id: 'game-2' }, 3)).not.toBe(base);
    expect(advanceLifecycleFor({ ...game, headBranchId: 'branch-2' }, 3)).not.toBe(base);
    expect(advanceLifecycleFor(game, 4)).not.toBe(base);
    expect(advanceLifecycleFor(null, 3)).toBe('');
  });
});

describe('resolveAdvanceAttempt', () => {
  it('riusa chiave, giorni e job anche quando data/turno/revisione sono avanzati', () => {
    const outcome = resolveAdvanceAttempt({
      pending: pending(),
      lifecycle,
      anchor: advanceAnchorFor({ ...game, currentTurn: 3, worldRevision: 8, currentDate: '1951-02-01' }),
      requestedDays: 90,
      freshKey: 'key-2',
    });
    expect(outcome.reused).toBe(true);
    expect(outcome.attempt.key).toBe('key-1');
    expect(outcome.attempt.days).toBe(30);
    expect(outcome.attempt.jobId).toBe('job-1');
    expect(outcome.attempt.lifecycle).toBe(lifecycle);
    expect(outcome.attempt.status).toBe('pending');
  });

  it('su un fallimento confermato può usare una chiave nuova, con i giorni richiesti', () => {
    const outcome = resolveAdvanceAttempt({
      pending: pending({ status: 'released', jobId: undefined }),
      lifecycle,
      anchor: advanceAnchorFor(game),
      requestedDays: 90,
      freshKey: 'key-2',
    });
    expect(outcome.reused).toBe(false);
    expect(outcome.attempt.key).toBe('key-2');
    expect(outcome.attempt.days).toBe(90);
    expect(outcome.attempt.lifecycle).toBe(lifecycle);
  });

  it('un fence esplicito (restore, rewind, load, switch) invalida il tentativo vecchio', () => {
    const outcome = resolveAdvanceAttempt({
      pending: pending(),
      lifecycle: advanceLifecycleFor(game, 4),
      anchor: advanceAnchorFor(game),
      requestedDays: 30,
      freshKey: 'key-2',
    });
    expect(outcome.reused).toBe(false);
    expect(outcome.attempt.key).toBe('key-2');
    expect(outcome.attempt.jobId).toBeUndefined();
  });
});

describe('markAdvanceFailure', () => {
  it('un job failed dichiarato dal server libera la chiave e dimentica il job', () => {
    const released = markAdvanceFailure(pending(), new SimulationJobFailedError('job-1', 'API Error: 424 - provider down'));
    expect(released?.status).toBe('released');
    expect(released?.jobId).toBeUndefined();
  });

  it('un 5xx generico (esito ignoto) non libera la chiave né il job', () => {
    const released = markAdvanceFailure(pending(), new ApiError(500, 'API Error: 500 - boom'));
    expect(released?.status).toBe('pending');
    expect(released?.jobId).toBe('job-1');
  });

  it('un 409 idempotente non è un fallimento del job', () => {
    const released = markAdvanceFailure(pending(), new ApiError(409, 'API Error: 409 - simulation_in_progress', 'simulation_in_progress'));
    expect(released?.status).toBe('pending');
    expect(released?.jobId).toBe('job-1');
  });

  it('un idempotency_conflict è riconosciuto esplicitamente', () => {
    const conflict = new ApiError(409, 'API Error: 409 - idempotency_conflict', 'idempotency_conflict', 'job-other');
    expect(isIdempotencyConflict(conflict)).toBe(true);
    const released = markAdvanceFailure(pending(), conflict);
    expect(released?.status).toBe('pending');
  });
});

describe('isAdvanceResultAlreadyApplied', () => {
  const world = (newTurn: number, newDate: string) => ({
    type: 'world_advanced',
    newTurn,
    newDate,
    result: { turn: newTurn, periodEnd: newDate },
  });

  it('un completamento tardivo sopra il turno corrente è già applicato', () => {
    expect(isAdvanceResultAlreadyApplied(world(2, '1951-02-01'), { currentTurn: 2, currentDate: '1951-02-01' })).toBe(true);
    expect(isAdvanceResultAlreadyApplied(world(2, '1951-02-01'), { currentTurn: 2, currentDate: '1951-02-01' })).toBe(true);
  });

  it('un risultato più vecchio non deve regredire data o turno', () => {
    expect(isAdvanceResultAlreadyApplied(world(1, '1951-01-01'), { currentTurn: 2, currentDate: '1951-02-01' })).toBe(true);
    expect(isAdvanceResultAlreadyApplied(world(2, '1951-01-15'), { currentTurn: 2, currentDate: '1951-02-01' })).toBe(true);
  });

  it('un risultato più nuovo va applicato', () => {
    expect(isAdvanceResultAlreadyApplied(world(3, '1951-03-01'), { currentTurn: 2, currentDate: '1951-02-01' })).toBe(false);
    expect(isAdvanceResultAlreadyApplied(world(2, '1951-03-01'), { currentTurn: 2, currentDate: '1951-02-01' })).toBe(false);
  });

  it('anche actions_processed e i checkpoint seguono la stessa regola', () => {
    const actions = {
      type: 'actions_processed',
      actions: [{ result: { turn: 2, periodEnd: '1951-02-01' } }],
    };
    expect(advanceResultTarget(actions)).toEqual({ turn: 3, date: '1951-02-01' });
    expect(isAdvanceResultAlreadyApplied(actions, { currentTurn: 3, currentDate: '1951-02-01' })).toBe(true);
    expect(isAdvanceResultAlreadyApplied(actions, { currentTurn: 2, currentDate: '1951-01-15' })).toBe(false);

    const checkpoint = { type: 'awaiting_next', newTurn: 2, newDate: '1951-01-15' };
    expect(isAdvanceResultAlreadyApplied(checkpoint, { currentTurn: 2, currentDate: '1951-01-15' })).toBe(true);
  });

  it('no_event_found non porta un turno e non viene mai considerato applicato', () => {
    expect(isAdvanceResultAlreadyApplied({ type: 'no_event_found' }, { currentTurn: 2, currentDate: '1951-02-01' })).toBe(false);
  });
});

describe('describeAdvanceFailure', () => {
  it('un fallimento confermato è italiano e riprovabile', () => {
    const failure = describeAdvanceFailure(new SimulationJobFailedError('job-1', 'API Error: 424 - provider down'));
    expect(failure.kind).toBe('confirmed_failed');
    expect(failure.retryLabel).toBe('Riprova');
    expect(failure.message).toMatch(/simulazione non è riuscita/i);
    expect(failure.message).toMatch(/Riprova/i);
  });

  it('un esito ignoto dice che si riusa lo stesso tentativo', () => {
    const failure = describeAdvanceFailure(new ApiError(502, 'API Error: 502 - proxy'));
    expect(failure.kind).toBe('uncertain');
    expect(failure.retryLabel).toBe('Riprova');
    expect(failure.message).toMatch(/stesso tentativo|senza creare un secondo salto/i);
  });

  it('una sincronizzazione fallita non è un nuovo salto', () => {
    const failure = describeAdvanceFailure(new ApiError(500, 'API Error: 500 - sync'), { sync: true });
    expect(failure.kind).toBe('sync');
    expect(failure.retryLabel).toBe('Sincronizza');
    expect(failure.message).toMatch(/registrato sul server|rialline/i);
  });

  it('un idempotency_conflict chiede solo di sincronizzare, senza toccare il job altrui', () => {
    const failure = describeAdvanceFailure(new ApiError(409, 'API Error: 409 - idempotency_conflict: job esistente job-other', 'idempotency_conflict', 'job-other'));
    expect(failure.kind).toBe('sync');
    expect(failure.retryLabel).toBe('Sincronizza');
    expect(failure.message).not.toContain('job-other');
    expect(failure.message).not.toContain('idempotency_conflict');
  });

  it('un job non ancora leggibile resta un esito ignoto, senza un secondo salto', () => {
    const failure = describeAdvanceFailure(new ApiError(404, 'API Error: 404 - Job non trovato'));
    expect(failure.kind).toBe('uncertain');
    expect(failure.retryLabel).toBe('Riprova');
    expect(failure.message).toMatch(/stesso job|senza creare un secondo salto/i);
  });

  it('non riversa JSON, stack, percorsi né chiavi del provider', () => {
    const payload = JSON.stringify({ error: 'Incorrect API key provided: sk-live-SECRET-123' });
    const failure = describeAdvanceFailure(new SimulationJobFailedError('job-1', `API Error: 424 - ${payload}`));
    expect(failure.message).not.toContain('sk-live');
    expect(failure.message).not.toContain('SECRET');
    expect(failure.message).not.toContain('{');
    expect(failure.message).not.toContain('"error"');
    expect(failure.message).not.toMatch(/at\s+\S+:\d+/);
    expect(failure.message).not.toContain('/Users/');
    expect(failure.message).not.toContain('node_modules');
  });

  it('non riversa una pagina HTML del proxy', () => {
    const failure = describeAdvanceFailure(new ApiError(502, 'API Error: 502 - <!doctype html><html>Bad gateway</html>'));
    expect(failure.message).not.toContain('<');
    expect(failure.message).not.toContain('html');
  });

  it('non riversa nemmeno un testo libero del provider, anche se leggibile', () => {
    const failure = describeAdvanceFailure(new SimulationJobFailedError('job-1', 'API Error: 424 - quota esaurita per il modello scelto'));
    expect(failure.message).not.toContain('quota esaurita');
    expect(failure.message).toMatch(/simulazione non è riuscita/i);
  });

  it('una chiave IA assente resta un’istruzione azionabile', () => {
    const failure = describeAdvanceFailure(new ApiError(401, 'API Error: 401 - Unauthorized: invalid api key sk-live-SECRET'));
    expect(failure.message).toMatch(/chiave|Modello/i);
    expect(failure.message).not.toContain('sk-live');
  });

  it('un job fallito per autenticazione indica «Modello», senza il testo del provider', () => {
    const failure = describeAdvanceFailure(new SimulationJobFailedError('job-1', 'API Error: 424 - {"error":"Incorrect API key provided: sk-live-SECRET"}'));
    expect(failure.kind).toBe('confirmed_failed');
    expect(failure.message).toMatch(/Modello|chiave/i);
    expect(failure.message).not.toContain('sk-live');
    expect(failure.message).not.toContain('{');
  });
});
