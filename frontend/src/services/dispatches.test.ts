import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeWorldEventPayload } from './dispatches';

const apiSource = fs.readFileSync(path.resolve(__dirname, 'api.ts'), 'utf8');
const appSource = fs.readFileSync(path.resolve(__dirname, '..', 'App.tsx'), 'utf8');
// Fase 2: il gestore SSE vive in `useSimulationStream`.
const streamSource = fs.readFileSync(path.resolve(__dirname, '..', 'hooks', 'useSimulationStream.ts'), 'utf8');
// Fase 2: il salto temporale vive in `useWorldAdvance`.
const worldAdvanceSource = fs.readFileSync(path.resolve(__dirname, '..', 'hooks', 'useWorldAdvance.ts'), 'utf8');

describe('normalizzazione dispacci SSE', () => {
  it('legge il formato canonico dell’outbox a evento singolo', () => {
    expect(normalizeWorldEventPayload({
      eventId: 'event-1',
      runId: 'run-1',
      date: '2026-01-10',
      headline: 'Tavolo diplomatico',
      detail: 'Le delegazioni si incontrano.',
      source: 'world',
      sourceActionIds: ['action-1'],
    })).toEqual([{
      eventId: 'event-1',
      date: '2026-01-10',
      headline: 'Tavolo diplomatico',
      detail: 'Le delegazioni si incontrano.',
      source: 'world',
      regionIds: [],
      // §3.2/8: gli ordini da cui nasce il dispaccio attraversano la
      // normalizzazione, così il frontend può mostrare «Perché è accaduto».
      sourceActionIds: ['action-1'],
    }]);
  });

  it('mantiene la compatibilità con il vecchio formato aggregato senza prestargli il diff del lotto', () => {
    expect(normalizeWorldEventPayload({
      events: ['Titolo legacy'],
      eventDetails: [{ id: 'legacy-1', date: '2026-02-01', headline: 'Titolo dettagliato', detail: 'Corpo.', source: 'diplomacy' }],
      newDate: '2026-02-02',
      changedRegions: [{ id: 'region-1' }],
    })).toEqual([{
      eventId: 'legacy-1',
      date: '2026-02-01',
      headline: 'Titolo dettagliato',
      detail: 'Corpo.',
      source: 'diplomacy',
      // Il cambio dell'intero lotto non è la geografia di questo evento.
      regionIds: [],
    }]);
  });

  it('usa solo la geografia per evento già pubblicata dal motore', () => {
    expect(normalizeWorldEventPayload({
      eventId: 'event-2',
      date: '2026-02-03',
      headline: 'Beta passa di mano',
      detail: 'Il motore ha applicato il passaggio.',
      source: 'world',
      regionIds: ['region-b', 'region-b'],
    })).toEqual([{
      eventId: 'event-2',
      date: '2026-02-03',
      headline: 'Beta passa di mano',
      detail: 'Il motore ha applicato il passaggio.',
      source: 'world',
      regionIds: ['region-b'],
    }]);
    // Un elenco con un elemento malformato non diventa una mappa ridotta.
    expect(normalizeWorldEventPayload({
      eventId: 'event-3', date: '2026-02-03', headline: 'Evento malformato',
      source: 'world', regionIds: ['region-b', ''] as any,
    })[0]?.regionIds).toEqual([]);
    expect(normalizeWorldEventPayload({
      events: ['Uno', 'Due'],
      eventDetails: [
        { id: 'e-1', date: '2026-02-03', headline: 'Uno', detail: '', source: 'world', regionIds: ['region-a'] },
        { id: 'e-2', date: '2026-02-04', headline: 'Due', detail: '', source: 'world' },
      ],
      changedRegions: [{ id: 'region-lot' }],
    }).map(dispatch => dispatch.regionIds)).toEqual([['region-a'], []]);
  });

  it('ignora payload senza titoli utilizzabili', () => {
    expect(normalizeWorldEventPayload({ events: [] })).toEqual([]);
  });

  it('il frontend inoltra il formato canonico al feed visibile', () => {
    expect(streamSource).toContain('normalizeWorldEventPayload(data)');
    expect(streamSource).toContain('dispatch.eventId');
    expect(streamSource).toContain('dispatch.detail');
    expect(worldAdvanceSource).toContain('publishEventDetails(details)');
  });
});

describe('avanzamento asincrono attraverso il proxy', () => {
  it('accetta un job breve, ne interroga lo stato e recupera il risultato', () => {
    expect(apiSource).toContain('/simulation-jobs`');
    expect(apiSource).toContain('const statusEndpoint = `/games/${gameId}/simulation-jobs/${jobId}`');
    expect(apiSource).toContain('const resultEndpoint = `${statusEndpoint}/result`');
    // Task C: attesa limitata (deadline) e passo di polling esplicito.
    expect(apiSource).toContain('const interval = options.intervalMs ?? 1500');
    expect(apiSource).toContain('const deadline = now() + (options.deadlineMs ?? 10 * 60_000)');
    // Task C: una chiave già accettata riprende il suo job, non ne crea un altro.
    expect(apiSource).toContain('onJobAccepted?.(jobId)');
    // Task C round 2: l'identità del job arriva solo dalla POST accettata. Il
    // replay esatto è 2xx, quindi un corpo d'errore non può adottare un job
    // (era il modo per interrogare il job di un altro payload).
    expect(apiSource).not.toContain('error.jobId');
    expect(apiSource).not.toContain('function errorJobId');
    // Task C round 2: i flag di lavoro si spengono per proprietà, non per
    // «comando ancora corrente».
    expect(worldAdvanceSource).toContain('releaseAdvanceLatch(latch)');
    expect(worldAdvanceSource).toContain('useAdvanceLatchStore.getState().claim(lifecycle)');
    expect(apiSource).toContain('awaitSimulationJob(gameId, jobId, onProgress, waitOptions)');
  });
});
