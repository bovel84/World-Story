/**
 * Ripresa di un salvataggio — la fotografia nazionale pubblicata.
 *
 * Il load esplicito riallinea il Dossier leggendo `/national-state` una volta.
 * Conti e storico non bastano: se il `gameId` non cambia (stessa partita), la
 * baseline verificata (`openingSnapshot`), il profilo e il magazzino restano
 * quelli della sessione precedente. Questi test bloccano la mappa unica
 * `national-state → stati pubblicati`, senza inventare campi assenti.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resumeNationalSnapshot } from './useResumeSave';

describe('resumeNationalSnapshot', () => {
  it('pubblica apertura, profilo e magazzino dalla stessa risposta dei conti', () => {
    const openingSnapshot = { date: '2000-01-01', turn: 1, account: { population: 62_825_532 } };
    const initialProfile = { polityId: 'ITA', startDate: '2000-01-01', population: 56_950_000 };
    const published = resumeNationalSnapshot({
      accounts: { ITA: { monthlyBalance: -0.61 } },
      history: [{ date: '2000-01-01', turn: 1, account: {} }],
      government: { voices: [] },
      initialProfile,
      openingSnapshot,
      resources: {
        money: 22.31, debt: 1_246.5, food: 78, technologies: ['radio'],
        capacity: { food: 100 },
      },
    });

    expect(published.accounts.ITA.monthlyBalance).toBe(-0.61);
    expect(published.history).toHaveLength(1);
    expect(published.government).toEqual({ voices: [] });
    expect(published.openingSnapshot).toBe(openingSnapshot);
    expect(published.initialProfile).toBe(initialProfile);
    expect(published.resources?.money).toBe(22.31);
    expect(published.resources?.debt).toBe(1_246.5);
    expect(published.resources?.food).toBe(78);
  });

  it('un salvataggio legacy non inventa una baseline', () => {
    const published = resumeNationalSnapshot({ accounts: {}, history: [] });
    expect(published.openingSnapshot).toBeNull();
    expect(published.initialProfile).toBeNull();
    expect(published.resources).toBeNull();
  });

  it('l’hook pubblica davvero apertura, profilo e magazzino dopo il load', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'useResumeSave.ts'), 'utf8');
    for (const setter of ['setNationalOpeningSnapshot', 'setNationalInitialProfile', 'setNationalResources']) {
      expect(source, `il load deve chiamare options.${setter}`).toContain(`options.${setter}(`);
    }
  });

  it('lo stesso salvataggio azzera la cronaca con il reset completo, non con un set vuoto', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'useResumeSave.ts'), 'utf8');
    // Il reset (`resetForRewind`) spegne anche annunci, idratazione e richieste
    // in volo: un `setFeedItems([])` lasciava acceso il bollettino e la GET
    // precedente poteva ripubblicare la cronaca vecchia dopo il load.
    expect(source).toContain('options.resetFeed(');
    expect(source).not.toContain('options.setFeedItems(');
  });
});
