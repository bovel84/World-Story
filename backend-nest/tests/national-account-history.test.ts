/**
 * Storico dei conti nazionali: deduplica per data, isolamento per ramo e
 * potatura delle date più vecchie. È la fonte delle tendenze del Dossier
 * Nazione: nessun punto viene interpolato dal client.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import os from 'os';
import path from 'path';

const TEST_DB = path.join(os.tmpdir(), `world-story-accounts-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

let repo: typeof import('../src/repositories/national-account.repository')['nationalAccountRepository'];
let db: any;

const GAME = 'acct_game';
const BRANCH = 'acct_branch';
const POLITY = 'BWA';

const account = (balance: number) => ({ polityId: POLITY, monthlyBalance: balance, stability: 50 });

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  repo = (await import('../src/repositories/national-account.repository')).nationalAccountRepository;
  // La tabella è creata da database.ts all'import; nessuna FK richiesta.
  db.prepare('DELETE FROM national_account_history WHERE game_id = ?').run(GAME);
});

describe('nationalAccountRepository', () => {
  it('registra i punti in ordine cronologico e li restituisce dal più vecchio', () => {
    repo.append(GAME, BRANCH, POLITY, 1, '1951-01-01', account(-2));
    repo.append(GAME, BRANCH, POLITY, 2, '1951-02-01', account(-1));
    repo.append(GAME, BRANCH, POLITY, 3, '1951-03-01', account(1));
    const points = repo.list(GAME, BRANCH, POLITY);
    expect(points.map((p) => p.date)).toEqual(['1951-01-01', '1951-02-01', '1951-03-01']);
    expect(points.map((p) => p.account.monthlyBalance)).toEqual([-2, -1, 1]);
    expect(points[2].turn).toBe(3);
  });

  it('aggiorna lo stesso giorno invece di duplicarlo', () => {
    repo.append(GAME, BRANCH, POLITY, 3, '1951-03-01', account(5));
    const points = repo.list(GAME, BRANCH, POLITY);
    expect(points.filter((p) => p.date === '1951-03-01')).toHaveLength(1);
    expect(points[points.length - 1].account.monthlyBalance).toBe(5);
  });

  it('isola i punti per ramo', () => {
    repo.append(GAME, 'other_branch', POLITY, 1, '1951-01-01', account(99));
    const points = repo.list(GAME, BRANCH, POLITY);
    expect(points.every((p) => p.account.monthlyBalance !== 99)).toBe(true);
    expect(repo.list(GAME, 'other_branch', POLITY)).toHaveLength(1);
  });

  it('conserva solo le date più recenti', () => {
    for (let month = 1; month <= 70; month += 1) {
      const date = new Date(Date.UTC(1951, month - 1, 1)).toISOString().slice(0, 10);
      repo.append(GAME, BRANCH, POLITY, month, date, account(month));
    }
    const points = repo.list(GAME, BRANCH, POLITY, 999);
    expect(points.length).toBe(60);
    expect(points[0].account.monthlyBalance).toBe(11);
    expect(points[points.length - 1].account.monthlyBalance).toBe(70);
  });

  it('limita il numero di punti richiesti mantenendo i più recenti', () => {
    const points = repo.list(GAME, BRANCH, POLITY, 5);
    expect(points.length).toBe(5);
    expect(points[points.length - 1].account.monthlyBalance).toBe(70);
  });
});

describe('giorno di partenza — la fotografia iniziale non si riscrive né si pota', () => {
  const OPENING_GAME = 'acct_opening';
  const OPENING_BRANCH = 'acct_opening_branch';

  it('un tick successivo sullo stesso giorno non sostituisce la fotografia del turno 1', () => {
    // Il difetto: `ON CONFLICT DO UPDATE` faceva sì che un'operazione applicata
    // il giorno stesso del bootstrap — o un turno 2 con la stessa data Mondo —
    // riscrivesse il punto iniziale. Il Dossier perdeva la base «prima del
    // gioco» e ogni spesa reale risultava invisibile.
    repo.append(OPENING_GAME, OPENING_BRANCH, POLITY, 1, '1951-01-01', account(-2.5), { openingDate: '1951-01-01', captureOpening: true });
    repo.append(OPENING_GAME, OPENING_BRANCH, POLITY, 2, '1951-01-01', account(9), { openingDate: '1951-01-01' });
    const points = repo.list(OPENING_GAME, OPENING_BRANCH, POLITY);
    expect(points).toHaveLength(1);
    expect(points[0].turn).toBe(1);
    expect(points[0].account.monthlyBalance).toBe(-2.5);
  });

  it('senza indicazione del giorno di partenza lo stesso giorno si aggiorna come prima', () => {
    repo.append(OPENING_GAME, 'other_day_branch', POLITY, 1, '1951-01-01', account(-2.5));
    repo.append(OPENING_GAME, 'other_day_branch', POLITY, 1, '1951-01-01', account(3));
    const points = repo.list(OPENING_GAME, 'other_day_branch', POLITY);
    expect(points).toHaveLength(1);
    expect(points[0].account.monthlyBalance).toBe(3);
  });

  it('la fotografia iniziale sopravvive alla potatura di oltre 60 giorni', () => {
    repo.append(OPENING_GAME, 'prune_branch', POLITY, 1, '1950-12-01', account(-3), { openingDate: '1950-12-01', captureOpening: true });
    for (let month = 1; month <= 70; month += 1) {
      const date = new Date(Date.UTC(1951, month - 1, 1)).toISOString().slice(0, 10);
      repo.append(OPENING_GAME, 'prune_branch', POLITY, month + 1, date, account(month), { openingDate: '1950-12-01' });
    }
    const rows = db.prepare(`SELECT game_date, turn FROM national_account_history
      WHERE game_id = ? AND branch_id = ? AND polity_id = ? ORDER BY game_date`).all(OPENING_GAME, 'prune_branch', POLITY) as Array<{ game_date: string; turn: number }>;
    // La riga di partenza non è mai una delle date potate: resta la più vecchia.
    expect(rows[0].game_date).toBe('1950-12-01');
    expect(rows[0].turn).toBe(1);
    expect(rows.length).toBe(61);
    // La potatura continua a valere per lo storico ordinario.
    expect(rows[1].game_date).toBe('1951-11-01');
  });

  it('findOpening legge il turno 1 alla data Mondo sulla linea antenata, mai i fratelli', async () => {
    const { worldRepository } = await import('../src/repositories/world.repository');
    const { gameRepository } = await import('../src/repositories/game.repository');
    const worldId = 'acct_branch_world';
    if (!worldRepository.findById(worldId)) {
      worldRepository.createWithRegions({ id: worldId, name: 'rami', startDate: '1951-01-01' }, []);
    }
    const game = 'acct_branches';
    const startDate = '1951-01-01';
    gameRepository.create({ id: game, worldId });
    gameRepository.create({ id: 'acct_siblings', worldId });
    const insertBranch = (id: string, parent: string | null) => db.prepare(`
      INSERT INTO game_branches (id, game_id, name, parent_branch_id, origin_checkpoint_id, created_at)
      VALUES (?, ?, ?, ?, NULL, ?)
    `).run(id, game, id, parent, new Date().toISOString());
    insertBranch('root', null);
    insertBranch('middle', 'root');
    insertBranch('head', 'middle');
    insertBranch('sibling', 'root');
    // Apertura solo sulla radice; il ramo intermedio registra un turno 2 alla
    // stessa data (mai una nuova apertura), il fratello un turno 1 che non conta.
    repo.append(game, 'root', POLITY, 1, startDate, { ...account(-4), population: 62_825_532 }, { openingDate: startDate, captureOpening: true });
    repo.append(game, 'middle', POLITY, 2, startDate, { ...account(7), population: 1 });
    repo.append(game, 'sibling', POLITY, 1, startDate, { ...account(99), population: 99 });
    repo.append(game, 'head', POLITY, 3, '1951-04-01', account(2));

    const opening = repo.findOpening(game, 'head', POLITY, startDate);
    expect(opening).not.toBeNull();
    expect(opening!.turn).toBe(1);
    expect(opening!.date).toBe(startDate);
    expect(opening!.account.monthlyBalance).toBe(-4);
    expect(opening!.account.population).toBe(62_825_532);

    // Un ramo sconosciuto (nessuna riga in `game_branches`) vale solo per sé.
    expect(repo.findOpening(game, 'non_ancestor', POLITY, startDate)).toBeNull();

    // Un fratello non è un antenato: la sua apertura non risale alla testa.
    const siblingGame = 'acct_siblings';
    const insertSiblingBranch = (id: string, parent: string | null) => db.prepare(`
      INSERT INTO game_branches (id, game_id, name, parent_branch_id, origin_checkpoint_id, created_at)
      VALUES (?, ?, ?, ?, NULL, ?)
    `).run(id, siblingGame, id, parent, new Date().toISOString());
    insertSiblingBranch('sib_root', null);
    insertSiblingBranch('sib_head', 'sib_root');
    insertSiblingBranch('sib_sibling', 'sib_root');
    repo.append(siblingGame, 'sib_sibling', POLITY, 1, startDate, account(99), { openingDate: startDate, captureOpening: true });
    expect(repo.findOpening(siblingGame, 'sib_head', POLITY, startDate)).toBeNull();
  });

  it('findOpening non inventa un inizio da uno storico troncato', () => {
    const game = 'acct_legacy';
    repo.append(game, 'legacy_branch', POLITY, 4, '1951-04-01', account(1));
    repo.append(game, 'legacy_branch', POLITY, 5, '1951-05-01', account(2));
    expect(repo.findOpening(game, 'legacy_branch', POLITY, '1951-01-01')).toBeNull();
  });
});

describe('apertura: la cattura è un atto esplicito del bootstrap', () => {
  const START = '2000-01-01';

  it('una scrittura normale su un ramo ripristinato non crea un finto inizio: eredita quello vero', async () => {
    // Il difetto: `append` accettava la prima riga turno 1 alla data Mondo su
    // qualunque ramo. Su un ramo figlio ripristinato (load/rewind) una spesa
    // dello stesso giorno scriveva un turno 1 con i conti già spesi, e il
    // Dossier lo mostrava come «inizio» al posto della fotografia del padre.
    const { worldRepository } = await import('../src/repositories/world.repository');
    const { gameRepository } = await import('../src/repositories/game.repository');
    const worldId = 'acct_fork_world';
    if (!worldRepository.findById(worldId)) {
      worldRepository.createWithRegions({ id: worldId, name: 'fork', startDate: START }, []);
    }
    const game = 'acct_fork';
    gameRepository.create({ id: game, worldId });
    const insertBranch = (id: string, parent: string | null) => db.prepare(`
      INSERT INTO game_branches (id, game_id, name, parent_branch_id, origin_checkpoint_id, created_at)
      VALUES (?, ?, ?, ?, NULL, ?)
    `).run(id, game, id, parent, new Date().toISOString());
    insertBranch('fork_root', null);
    insertBranch('fork_child', 'fork_root');

    // Bootstrap sul ramo principale: cassa prima del gioco, cattura esplicita.
    repo.append(game, 'fork_root', POLITY, 1, START,
      { ...account(-2.92), money: 22.92, population: 62_825_532 },
      { openingDate: START, captureOpening: true });
    // Riapertura del salvataggio turno 1 sul figlio + spesa dello stesso giorno:
    // una scrittura normale non può diventare l'apertura del figlio.
    repo.append(game, 'fork_child', POLITY, 1, START,
      { ...account(-3.53), money: 22.31, population: 62_825_532 },
      { openingDate: START });

    const childRows = db.prepare(`
      SELECT game_date, turn FROM national_account_history
      WHERE game_id = ? AND branch_id = ? AND polity_id = ?
    `).all(game, 'fork_child', POLITY) as Array<{ turn: number }>;
    expect(childRows.filter((row) => Number(row.turn) === 1)).toHaveLength(0);

    const opening = repo.findOpening(game, 'fork_child', POLITY, START);
    expect(opening).not.toBeNull();
    expect(opening!.account.money).toBe(22.92);
    expect(opening!.account.monthlyBalance).toBe(-2.92);
  });

  it('un salvataggio legacy senza apertura non ne riceve una da un tick dello stesso giorno', () => {
    // Nessuna riga alla data Mondo: una scrittura normale non può coniare
    // l'apertura che il bootstrap non ha mai registrato.
    const game = 'acct_legacy_mint';
    repo.append(game, 'legacy_mint_branch', POLITY, 1, START, account(9), { openingDate: START });

    const rows = db.prepare(`
      SELECT game_date, turn FROM national_account_history
      WHERE game_id = ? AND branch_id = ? AND polity_id = ?
    `).all(game, 'legacy_mint_branch', POLITY) as Array<{ turn: number }>;
    expect(rows).toHaveLength(0);
    expect(repo.findOpening(game, 'legacy_mint_branch', POLITY, START)).toBeNull();
  });
});
