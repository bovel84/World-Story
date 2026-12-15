import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ForzeReceipts } from './ForzeReceipts';
import { buildConsequenceBoard } from './consequenceBoard';

describe('Registro degli ordini di forza', () => {
  it('mostra costo, durata, origine e verifica del motore; i respinti con la causa', () => {
    const html = renderToStaticMarkup(<ForzeReceipts receipts={[
      { id: 'a', gameDate: '2000-01-13', turn: 3, source: 'atto', status: 'eseguito', title: 'Richiamo dal bacino', summary: 'Richiamati 100.000 uomini.', rows: [{ label: 'Riserva addestrata', before: 65_000, after: 165_000, unit: 'numero' }, { label: 'Tesoreria', before: 23.4, after: 23.208, unit: 'mld' }], costMld: 0.192, timing: 'effetto immediato', chronicledTurn: 4, createdAt: '' },
      { id: 'c', gameDate: '2000-02-01', turn: 4, source: 'forze', status: 'in_corso', title: 'Ordine di produzione avviato', summary: '10 × Carri armati in produzione.', rows: [], costMld: 2, timing: 'in corso — consegna prevista 1 marzo 2000', chronicledTurn: null, createdAt: '' },
      { id: 'b', gameDate: '2000-01-13', turn: 3, source: 'chat', status: 'respinto', title: 'Ordine di forza respinto', summary: 'Reparto non trovato: «7ª Brigata».', rows: [], costMld: 0, timing: 'nessun effetto', chronicledTurn: null, createdAt: '' },
    ]} />);
    expect(html).toContain('13 gennaio 2000 · Atto firmato · costo 0,192 mld · effetto immediato');
    expect(html).not.toContain('2000-01-13');
    expect(html).toContain('65.000 → 165.000');
    expect(html).toContain('23,40 mld → 23,208 mld');
    expect(html).toContain('Atto firmato');
    expect(html).toContain('Respinto');
    expect(html).toContain('Reparto non trovato');
    expect(html).toContain('In corso');
    expect(html).toContain('consegna prevista 1 marzo 2000');
  });

  it('la Tavola usa costo e durata del motore Forze, non la stima legacy', () => {
    const board = buildConsequenceBoard({
      draft: { id: 'd', text: 'Ordine di forza: Fondi «1ª Brigata corazzata» nella «2ª Brigata corazzata».', capability: 'text-order', note: '' } as any,
      road: { declaredCost: '47,42 mld', expectedGain: 'x', label: 'y' } as any,
      snapshotKey: 'k',
      preview: {
        feasible: true,
        costs: { timeDays: 0, inputs: [{ resourceId: 'money', name: 'Tesoreria', quantity: '0,00', unit: 'mld' }], upkeep: [], basis: 'recipe' },
        prerequisites: [], risks: [], warnings: [], summary: 'ok',
        forceOrder: { summary: 'fusione', rows: [{ label: 'Reparti', before: 12, after: 11, unit: 'numero' }], blockers: [], costMld: 0, timing: 'effetto immediato all’esecuzione dell’atto' },
      },
    });
    const direct = board.groups.find(group => group.id === 'direct')!.entries;
    expect(direct.map(entry => `${entry.label}: ${entry.detail}`)).toEqual([
      'Costo: 0 — nessuna spesa',
      'Durata: effetto immediato all’esecuzione dell’atto',
      'Reparti: 12 → 11',
    ]);
    const all = board.groups.flatMap(group => group.entries.map(entry => entry.detail)).join(' ');
    expect(all).not.toContain('47,42');
  });
});
