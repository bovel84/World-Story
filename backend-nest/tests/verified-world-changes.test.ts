/**
 * C4 — `changes` in partita (tendenze).
 *
 * Il confronto col turno precedente non è mai stato disponibile perché:
 *  - `simulation_checkpoints.turn` registra il turno **concluso** mentre il
 *    payload porta `currentTurn = turn + 1`: l'ancora `turn = currentTurn - 1`
 *    cercava la riga sbagliata e poi ne pretendeva il payload di un altro turno;
 *  - lo storico dei conti non portava cibo né scorte, quindi anche con l'ancora
 *    giusta i delta alimentari e materiali restavano ignoti.
 *
 * Qui si verifica il percorso reale (pipeline del turno → checkpoint + storico
 * → snapshot), non una fixture costruita a mano: due turni giocati devono
 * produrre un `changes` popolato, con cibo e scorte confrontabili.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRealitySignals } from '../src/core/government/RealitySignals';
import { buildVerifiedWorldSnapshot, type VerifiedWorldSnapshot } from '../src/core/government/VerifiedWorldSnapshot';

const DB = path.join(os.tmpdir(), `world-story-changes-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = DB;

const WORLD_ID = 'changes_world';
let db: any;
let registry: any;

const stubProvider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate() { return { content: '{}' }; },
  async stream(mechanic: string, _system: string, _user: string, onToken: (chars: number) => void) {
    if (mechanic !== 'jump') throw new Error(`unexpected mechanic ${mechanic}`);
    const content = JSON.stringify({
      events: [{ headline: 'Svolta del periodo', description: 'Un evento del periodo.', date: '1951-01-15', mapChanges: [] }],
      narration: 'Il periodo trascorre senza nuove direttive.',
      voided: [], startChat: [], relationshipChanges: [],
      worldChanges: { regionOwners: {}, regionColors: {} }, actionOutcomes: [],
    });
    onToken(content.length);
    return { content };
  },
  clearCache() {},
};

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  const repos = await import('../src/repositories');
  const registryModule = await import('../src/session-registry');
  registryModule.initSessionRegistry(stubProvider);
  registry = registryModule.getSessionRegistry();
  repos.worldRepository.createWithRegions(
    { id: WORLD_ID, name: 'Changes', description: '', startDate: '1951-01-01', basePrompt: 'Test', historicalAccuracy: 0.8 },
    [{ id: `${WORLD_ID}_UGA`, name: 'Uganda', color: '#FF0000', owner: 'UGA',
      population: 5_000_000, gdp: 200, militaryPower: 40, flag: 'UGA', coastal: false,
      borders: [], objects: [] }],
  );
});

afterAll(() => {
  db?.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(DB + suffix, { force: true });
});

function previousDelta(snapshot: VerifiedWorldSnapshot, key: string) {
  return snapshot.changes.deltas.find(delta => delta.key === key);
}

/** Ogni test gioca la propria partita: nessun test dipende dall'ordine o dallo
 * stato lasciato dal precedente (il primo turno ha bisogno del salvataggio
 * `__rewind__`, il secondo lo cancella). */
async function playTurns(turns: number) {
  const created = registry.createSession(WORLD_ID, 'Presidente', `${WORLD_ID}_UGA`, '#FF0000');
  // Il bootstrap (punto storico iniziale compreso) è asincrono: aspettarlo
  // esplicitamente rende il test indipendente dall'ordine interno.
  await created.ready;
  const session = registry.getSession(created.gameId)!;
  for (let turn = 0; turn < turns; turn += 1) await session.processWorldAdvance(30);
  return session;
}

describe('C4 — changes nel percorso reale del turno', () => {
  it('il secondo turno confronta con il punto iniziale, cibo e scorte compresi', async () => {
    const session = await playTurns(1);
    const snapshot = session.getVerifiedWorldSnapshot();
    expect(snapshot.changes).toMatchObject({ available: true, previousTurn: 1, previousDate: '1951-01-01' });

    // Il punto storico iniziale esiste: senza di esso il primo confronto
    // possibile sarebbe saltato per sempre.
    for (const key of ['foodCoverageMonths', 'foodMonthlyBalance', 'resources.food', 'resources.weapons', 'resources.fuel']) {
      expect(snapshot.changes.comparedKeys).toContain(key);
      expect(snapshot.facts[key].rawValue).toEqual(expect.any(Number));
    }
    // Un delta alimentare c'è: la storia porta la stessa lettura del motore.
    const coverage = previousDelta(snapshot, 'foodCoverageMonths');
    expect(coverage).toMatchObject({ after: snapshot.economy.foodCoverageMonths });
    expect(coverage!.previousSourceRef).toContain('national_account_history.');
    expect(coverage!.previousSourceRef).toContain('.1951-01-01.account.foodCoverageMonths');
    const food = previousDelta(snapshot, 'resources.food');
    expect(food).toMatchObject({ after: snapshot.economy.resources!.food });
    expect(food!.previousSourceRef).toContain('.1951-01-01.account.stock.food');
  });

  it('l’ancora canonica è il checkpoint, non il salvataggio di rewind', async () => {
    const session = await playTurns(2);
    // I checkpoint registrano il turno concluso: turn=2 ha payload currentTurn=3.
    const checkpoint = db.prepare('SELECT turn, data FROM simulation_checkpoints WHERE game_id = ? AND turn = 2')
      .get(session.id) as { turn: number; data: string };
    expect(JSON.parse(checkpoint.data).currentTurn).toBe(3);
    // Senza il salvataggio interno (percorsi che lo consumano) il confronto
    // deve restare possibile: il checkpoint è la storia canonica.
    db.prepare("DELETE FROM saves WHERE game_id = ? AND name = '__rewind__'").run(session.id);
    db.prepare("DELETE FROM saves WHERE game_id = ?").run(session.id);
    const snapshot = session.getVerifiedWorldSnapshot();
    expect(snapshot.changes).toMatchObject({ available: true, previousTurn: 2, previousDate: '1951-01-31' });
    expect(snapshot.changes.comparedKeys).toContain('resources.food');
    expect(snapshot.changes.deltas.some((delta: { key: string }) => delta.key === 'foodCoverageMonths')).toBe(true);
  });

  it('un calo piccolo di scorte non accende da solo un allarme', async () => {
    // Scorte ampie (dieci mesi), deficit minimo: le due misure cambiano, ma
    // nessuna soglia di allarme è superata. Il rumore non è un segnale.
    const gameData = (turn: number, date: string, food: number, balance: number) => ({
      id: 'noise', playerPolityId: 'ERI', currentTurn: turn, currentDate: date,
      worldState: {
        accounts: { ERI: { polityId: 'ERI', monthlyBalance: balance, nominalGdpUsdBillions: 100 } },
        resources: { stock: { money: 50, food }, needs: { food: 1 } },
      },
    });
    const previous = buildVerifiedWorldSnapshot({ gameData: gameData(1, '1951-01-01', 10, -0.4), operationalRows: [], commitments: [] });
    const snapshot = buildVerifiedWorldSnapshot({
      gameData: gameData(2, '1951-01-31', 9.9, -0.45),
      previousSnapshot: previous, operationalRows: [], commitments: [],
      foodCoverageMonths: 9.9, foodMonthlyBalance: -0.45,
    });
    expect(snapshot.changes.available).toBe(true);
    expect(previousDelta(snapshot, 'resources.food')!.delta).toBeLessThan(0);
    expect(previousDelta(snapshot, 'foodCoverageMonths')!.delta).toBeLessThan(0);
    const keys = buildRealitySignals(snapshot).map(signal => signal.key);
    expect(keys).not.toContain('food-coverage');
    expect(keys).not.toContain('economy-change');
    expect(keys).not.toContain('monthly-balance');
  });

  it('una riga di storia corrotta non sparisce in silenzio: il log dice partita e polity', async () => {
    const session = await playTurns(1);
    db.prepare(`UPDATE national_account_history SET account = ?
      WHERE game_id = ? AND game_date = ? AND polity_id = ?`)
      .run('{ riga corrotta', session.id, '1951-01-01', 'UGA');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const snapshot = session.getVerifiedWorldSnapshot();
      // Il confronto degrada a «non disponibile»: nessun delta inventato.
      expect(snapshot.changes.available).toBe(false);
      const messages = warn.mock.calls.map(call => String(call[0]));
      const account = messages.find(message => message.includes('account illeggibile'));
      expect(account).toBeTruthy();
      // Chi diagnostica deve sapere **quale** partita e quale polity: senza
      // identità il limite di frequenza nasconderebbe le altre partite.
      expect(account).toContain(session.id);
      expect(account).toContain('UGA');
    } finally {
      warn.mockRestore();
    }
  });

  it('il limite di frequenza del log è per partita: una partita rotta non nasconde le altre', async () => {
    const first = await playTurns(1);
    const second = await playTurns(1);
    for (const session of [first, second]) {
      db.prepare(`UPDATE national_account_history SET account = ?
        WHERE game_id = ? AND game_date = ? AND polity_id = ?`)
        .run('{ riga corrotta', session.id, '1951-01-01', 'UGA');
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(first.getVerifiedWorldSnapshot().changes.available).toBe(false);
      expect(second.getVerifiedWorldSnapshot().changes.available).toBe(false);
      const messages = warn.mock.calls
        .map(call => String(call[0]))
        .filter(message => message.includes('account illeggibile'));
      expect(messages).toHaveLength(2);
      expect(messages.some(message => message.includes(first.id))).toBe(true);
      expect(messages.some(message => message.includes(second.id))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it('se le scorte non si leggono, la riga iniziale si scrive e il bootstrap non fallisce', async () => {
    // Degrado del percorso di bootstrap: `recordAccountSnapshot` è best-effort.
    // Un errore del magazzino non deve né perdere il punto contabile né
    // impedire la creazione della partita (e nessun delta inventato).
    const { GameSession } = await import('../src/game-session');
    const original = (GameSession.prototype as any).recordAccountSnapshot;
    // Solo la scrittura del punto storico vede il magazzino rotto: il resto del
    // bootstrap (buildGameData, semina) continua a funzionare.
    const spy = vi.spyOn(GameSession.prototype as any, 'recordAccountSnapshot').mockImplementation(
      function (this: any, ...args: unknown[]) {
        const own = this.resourceStock;
        this.resourceStock = () => { throw new Error('stock_unavailable'); };
        // Inoltra **tutti** gli argomenti: il bootstrap marca `captureOpening`,
        // e scartarlo farebbe fallire la cattura del turno 1 invece di
        // esercitare il degrado reale delle scorte.
        try { return original.apply(this, args); } finally { this.resourceStock = own; }
      },
    );
    try {
      const created = registry.createSession(WORLD_ID, 'Presidente', `${WORLD_ID}_UGA`, '#FF0000');
      await created.ready;
      const session = registry.getSession(created.gameId)!;
      expect(session).toBeTruthy();
      expect(session.getVerifiedWorldSnapshot().date).toBe('1951-01-01');
      const row = db.prepare(`
        SELECT turn, account FROM national_account_history
        WHERE game_id = ? AND polity_id = ? AND game_date = ?
      `).get(created.gameId, 'UGA', '1951-01-01') as { turn: number; account: string } | undefined;
      expect(row).toBeTruthy();
      expect(row!.turn).toBe(1);
      const account = JSON.parse(row!.account);
      // Il punto contabile resta; le misure materiali mancanti restano ignote.
      expect(account.monthlyBalance).toEqual(expect.any(Number));
      expect(account.stock).toBeUndefined();
      expect(account.foodCoverageMonths).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });
});
