/**
 * A5 — Ripristino di un checkpoint: il futuro del ramo abbandonato non resta
 * nella cronaca.
 * =======================================================================
 * Riprodotto prima della correzione: dopo il ripristino il feed conservava le
 * anteprime e i dispacci del futuro che il nuovo ramo non ha mai vissuto (il
 * poll canonico li teneva perché fuori dalla finestra recente) e il bollettino
 * restava aperto su una notizia che apparteneva al ramo scartato. La sequenza
 * giusta è quella del rewind — `resetForRewind` — ma solo **dopo** che il ramo
 * ripristinato è diventato la fotografia canonica del client: su un
 * fallimento, o su un retry, la cronaca corrente non si tocca.
 *
 * Le prove sono sull'orchestratore puro (`restoreCheckpoint.ts`), perché il
 * progetto non ha un renderer DOM in vitest, più una guardia di cablaggio sul
 * punto in cui l'hook lo usa (stessa forma di `useResumeSave.test.ts`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mergeCanonicalTimeline, type TimedFeedItem } from './feedIntegration';
import { restoreCheckpointBranch } from './restoreCheckpoint';

const entry = (overrides: Partial<TimedFeedItem> & Pick<TimedFeedItem, 'id' | 'text'>): TimedFeedItem => ({
  kind: 'timeline',
  ...overrides,
} as TimedFeedItem);

function harness(overrides: Record<string, any> = {}) {
  const calls: string[] = [];
  let resets = 0;
  const steps = {
    restore: async () => { calls.push('restore'); return { simulationId: 'run-1', newTurn: 3, newDate: '2000-01-24' }; },
    loadCanonical: async () => { calls.push('canonical'); return { id: 'game-1' }; },
    commitCanonical: () => { calls.push('commit'); },
    resetFeed: () => { calls.push('reset'); resets += 1; },
    warmBranch: () => { calls.push('warm'); },
    reloadArchive: async () => { calls.push('reload'); },
    recordHistory: () => { calls.push('history'); },
    ...overrides,
  };
  return { calls, steps, resets: () => resets };
}

describe('restoreCheckpointBranch', () => {
  it('committa il ramo canonico e azzera la cronaca prima di ricaricarla', async () => {
    const { calls, steps, resets } = harness();
    const outcome = await restoreCheckpointBranch(steps);
    expect(outcome).toEqual({ status: 'restored' });
    expect(calls).toEqual(['restore', 'canonical', 'commit', 'reset', 'warm', 'reload', 'history']);
    expect(resets()).toBe(1);
  });

  it('azzera la cronaca solo dopo il commit canonico', async () => {
    const { calls, steps, resets } = harness({
      loadCanonical: async () => {
        calls.push('canonical');
        throw new Error('GET partita non disponibile');
      },
    });
    const outcome = await restoreCheckpointBranch(steps);
    expect(outcome.status).toBe('failed');
    // Niente commit, niente reset: la fotografia corrente resta quella del
    // ramo che il giocatore sta vedendo.
    expect(calls).toEqual(['restore', 'canonical']);
    expect(resets()).toBe(0);
  });

  it('un fallimento del restore non tocca la cronaca e un retry resetta una sola volta', async () => {
    let attempts = 0;
    const { calls, steps, resets } = harness({
      restore: async () => {
        calls.push(`restore-${attempts + 1}`);
        attempts += 1;
        if (attempts === 1) throw new Error('409 in riconciliazione');
        return { simulationId: 'run-1', newTurn: 3, newDate: '2000-01-24' };
      },
    });
    const failed = await restoreCheckpointBranch(steps);
    expect(failed.status).toBe('failed');
    expect(calls).toEqual(['restore-1']);
    expect(resets()).toBe(0);

    calls.length = 0;
    const retried = await restoreCheckpointBranch(steps);
    expect(retried).toEqual({ status: 'restored' });
    expect(calls).toEqual(['restore-2', 'canonical', 'commit', 'reset', 'warm', 'reload', 'history']);
    expect(resets()).toBe(1);
  });

  it('dopo il reset l’archivio caldo non può riportare il futuro del ramo abbandonato', () => {
    const future = entry({ id: 'tl-future', kind: 'world', text: 'Battaglia futura', date: '2000-01-31', read: false });
    const restoredArchive = [
      entry({ id: 'tl-bilancio', text: 'Bilancio 2000 in disavanzo', date: '2000-01-11' }),
      entry({ id: 'tl-vertice', text: 'Vertice di Ginevra', date: '2000-01-18' }),
    ];

    // Senza reset, il poll canonico conserva una voce già confermata che non è
    // nella pagina ricevuta: il futuro del ramo scartato sopravvive.
    expect(mergeCanonicalTimeline([future], restoredArchive, false).map(item => item.id))
      .toContain('tl-future');

    // Con il reset (feed vuoto + primo caricamento) la cronaca riparte dalla
    // sola fotografia ripristinata, e l'archivio è considerato letto: il
    // bollettino non riapre su notizie già passate.
    const warm = mergeCanonicalTimeline([], restoredArchive, true);
    expect(warm.map(item => item.id)).toEqual(['tl-bilancio', 'tl-vertice']);
    expect(warm.every(item => item.read)).toBe(true);
  });
});

describe('cablaggio del ripristino in useWorldAdvance', () => {
  const source = fs.readFileSync(path.resolve(__dirname, 'useWorldAdvance.ts'), 'utf8');

  it('il ramo di successo usa il reset completo della cronaca, non un set vuoto', () => {
    // `resetForRewind` spegne anteprime, bollettino (news flash), memo degli
    // annunci e la GET in volo; `setFeedItems([])` lasciava il bollettino
    // aperto sul ramo scartato.
    expect(source).toContain('resetFeed: resetForRewind');
    expect(source).not.toContain('setFeedItems');
  });

  it('handleRestoreCheckpoint passa dall’orchestratore e non duplica la sequenza', () => {
    const body = source.slice(source.indexOf('const handleRestoreCheckpoint'));
    expect(body).toContain('restoreCheckpointBranch({');
    // Il reset non deve essere chiamato a mano nel ramo di successo: vive
    // nell'orchestratore, dopo il commit canonico.
    expect(body.slice(0, body.indexOf('const handleContinueFrom'))).not.toContain('resetForRewind()');
  });
});
