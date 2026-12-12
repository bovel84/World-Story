/**
 * WS-CONSULENTE-PAX — Memoria del briefing per gioco, ramo e turno.
 *
 * Il briefing di ogni turno si conserva compatto (§5.4) e torna al turno dopo,
 * così il modello può proseguire le situazioni aperte invece di reinventarle.
 * Qui si prova solo la persistenza, sul database vero:
 *  1. il briefing di un turno si rilegge identico;
 *  2. un secondo salvataggio sullo stesso turno sostituisce il primo (upsert);
 *  3. il «precedente» è il turno più recente **prima** di quello chiesto, sul
 *     ramo;
 *  4. un ramo senza righe (il fork appena aperto) eredita dal genitore, poi dal
 *     nonno: si risale la catena dei rami, e un ramo fratello non antenato resta
 *     invisibile;
 *  5. senza righe lungo tutta la catena si legge `null`, e un payload corrotto
 *     non fa esplodere la lettura: torna `null` come una riga che non c'è, e la
 *     risalita prosegue verso il genitore invece di fermarsi lì;
 *  6. le situazioni si validano una per una: un elemento malformato si scarta,
 *     gli altri restano.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import type { PaxBriefingMemory } from '../src/core/government/PaxBriefing';

const TEST_DB = path.join(os.tmpdir(), `world-story-pax-briefing-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

const WORLD_ID = 'pax_briefing_world';
const GAME_ID = 'pax_briefing_game';
const MAIN_BRANCH = 'pax-briefing-main';
const FORK_BRANCH = 'pax-briefing-fork';
const FORK_CHILD_BRANCH = 'pax-briefing-fork-child';
const SIBLING_BRANCH = 'pax-briefing-sibling';
let db: any;
let gameRepository: any;

/** Riga di `game_branches`: la catena dei rami è la chiave della memoria. */
function seedBranch(id: string, parentBranchId: string | null = null): void {
  db.prepare(`INSERT INTO game_branches (id, game_id, name, parent_branch_id, origin_checkpoint_id, created_at)
    VALUES (?, ?, ?, ?, NULL, '1951-01-01T00:00:00.000Z')`).run(id, GAME_ID, id, parentBranchId);
}

/** Briefing minimo ma completo: bastano i campi del contratto. */
function m(turn: number, over: Partial<PaxBriefingMemory> = {}): PaxBriefingMemory {
  return {
    date: `1951-0${turn}-15`,
    turn,
    situations: [{
      title: `Situazione del turno ${turn}`,
      description: `Il paese affronta il tornante ${turn} con le forze che ha.`,
      optionTitles: ['Convoca il Consiglio', 'Rinvia la decisione'],
    }],
    ...over,
  };
}

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  db.prepare(`INSERT INTO worlds (id, name, description, start_date, base_prompt) VALUES (?, 'Pax briefing', '', '1951-01-01', '')`).run(WORLD_ID);
  db.prepare(`INSERT INTO games (id, world_id, current_turn, current_date) VALUES (?, ?, 1, '1951-01-01')`).run(GAME_ID, WORLD_ID);
  // Catena: main → fork → fork-child. Il fratello di fork ha main per genitore.
  seedBranch(MAIN_BRANCH);
  seedBranch(FORK_BRANCH, MAIN_BRANCH);
  seedBranch(FORK_CHILD_BRANCH, FORK_BRANCH);
  seedBranch(SIBLING_BRANCH, MAIN_BRANCH);
  const repos = await import('../src/repositories');
  gameRepository = repos.gameRepository;
});

afterAll(() => {
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const file = TEST_DB + suffix;
      if (fs.existsSync(file)) fs.rmSync(file);
    }
  } catch { /* tmp */ }
});

describe('WS-CONSULENTE-PAX — memoria del briefing: lettura e scrittura', () => {
  it('salva e rilegge il briefing del turno', () => {
    gameRepository.storeAdvisorBriefing(GAME_ID, MAIN_BRANCH, m(3));
    expect(gameRepository.getAdvisorBriefing(GAME_ID, MAIN_BRANCH, 3)).toEqual(m(3));
  });

  it('un secondo store sullo stesso turno sostituisce', () => {
    const m3bis = m(3, {
      date: '1951-03-20',
      situations: [{
        title: 'La crisi si chiude',
        description: 'Il Consiglio ha scelto e il paese tira il fiato.',
        optionTitles: ['Prendi atto'],
      }],
    });
    gameRepository.storeAdvisorBriefing(GAME_ID, MAIN_BRANCH, m3bis);
    expect(gameRepository.getAdvisorBriefing(GAME_ID, MAIN_BRANCH, 3)).toEqual(m3bis);
  });

  it('nessuna riga → null', () => {
    expect(gameRepository.getAdvisorBriefing(GAME_ID, MAIN_BRANCH, 99)).toBeNull();
    expect(gameRepository.getPreviousAdvisorBriefing(GAME_ID, MAIN_BRANCH, 1)).toBeNull();
    expect(gameRepository.getAdvisorBriefing('altro-gioco', MAIN_BRANCH, 3)).toBeNull();
  });
});

describe('WS-CONSULENTE-PAX — il precedente è il turno più recente prima', () => {
  it('previous = turno più recente < beforeTurn sullo stesso ramo', () => {
    gameRepository.storeAdvisorBriefing(GAME_ID, MAIN_BRANCH, m(1));
    gameRepository.storeAdvisorBriefing(GAME_ID, MAIN_BRANCH, m(3));
    gameRepository.storeAdvisorBriefing(GAME_ID, MAIN_BRANCH, m(5));
    expect(gameRepository.getPreviousAdvisorBriefing(GAME_ID, MAIN_BRANCH, 6)).toEqual(m(5));
    expect(gameRepository.getPreviousAdvisorBriefing(GAME_ID, MAIN_BRANCH, 5)).toEqual(m(3));
    expect(gameRepository.getPreviousAdvisorBriefing(GAME_ID, MAIN_BRANCH, 3)).toEqual(m(1));
  });

  it('fork senza righe → briefing del ramo genitore', () => {
    // `fork` ha main per genitore: il fork appena aperto prosegue le situazioni
    // del ramo da cui è nato, non quelle di un altro ramo del gioco.
    expect(gameRepository.getPreviousAdvisorBriefing(GAME_ID, FORK_BRANCH, 6)).toEqual(m(5));
    expect(gameRepository.getPreviousAdvisorBriefing(GAME_ID, FORK_BRANCH, 5)).toEqual(m(3));
    expect(gameRepository.getPreviousAdvisorBriefing(GAME_ID, FORK_BRANCH, 2)).toEqual(m(1));
  });

  it('un ramo fratello non antenato è ignorato', () => {
    // Il fratello di `fork` ha una riga più recente (turno 8), ma non è nella
    // catena: la memoria viene dal genitore comune `main`.
    gameRepository.storeAdvisorBriefing(GAME_ID, SIBLING_BRANCH, m(8, { date: '1951-08-15' }));
    expect(gameRepository.getPreviousAdvisorBriefing(GAME_ID, FORK_BRANCH, 9)).toEqual(m(5));
    expect(gameRepository.getPreviousAdvisorBriefing(GAME_ID, FORK_BRANCH, 6)).toEqual(m(5));
  });

  it('risale al nonno e si ferma al primo ramo con righe', () => {
    // `fork` ha una riga propria (turno 7), `fork-child` nessuna: la memoria del
    // figlio viene dal genitore, non dal nonno più recente.
    gameRepository.storeAdvisorBriefing(GAME_ID, FORK_BRANCH, m(7, { date: '1951-07-15' }));
    expect(gameRepository.getPreviousAdvisorBriefing(GAME_ID, FORK_CHILD_BRANCH, 9)).toEqual(m(7, { date: '1951-07-15' }));
    // Sotto il turno 7 del genitore, il figlio risale al nonno `main`.
    expect(gameRepository.getPreviousAdvisorBriefing(GAME_ID, FORK_CHILD_BRANCH, 7)).toEqual(m(5));
  });
});

describe('WS-CONSULENTE-PAX — un payload corrotto vale come riga assente', () => {
  it('JSON non valido → null invece di un’eccezione', () => {
    db.prepare(`INSERT INTO game_advisor_briefings (game_id, branch_id, turn, date, payload, updated_at)
      VALUES (?, 'rotto', 7, '1951-07-01', '{non json', '1951-07-01T00:00:00.000Z')`).run(GAME_ID);
    expect(gameRepository.getAdvisorBriefing(GAME_ID, 'rotto', 7)).toBeNull();

    db.prepare(`INSERT INTO game_advisor_briefings (game_id, branch_id, turn, date, payload, updated_at)
      VALUES (?, 'vuoto', 8, '1951-08-01', 'null', '1951-08-01T00:00:00.000Z')`).run(GAME_ID);
    expect(gameRepository.getAdvisorBriefing(GAME_ID, 'vuoto', 8)).toBeNull();
  });

  it('un payload corrotto sul fork non nasconde il briefing del genitore', () => {
    // Un fork nuovo con la sola riga corrotta: la risalita non si ferma sulla
    // riga illeggibile e trova il briefing del ramo da cui è nato.
    const CORRUPT_FORK = 'pax-briefing-corrupt-fork';
    seedBranch(CORRUPT_FORK, MAIN_BRANCH);
    db.prepare(`INSERT INTO game_advisor_briefings (game_id, branch_id, turn, date, payload, updated_at)
      VALUES (?, ?, 9, '1951-09-01', '{"date":1951', '1951-09-01T00:00:00.000Z')`).run(GAME_ID, CORRUPT_FORK);
    expect(gameRepository.getAdvisorBriefing(GAME_ID, CORRUPT_FORK, 9)).toBeNull();
    expect(gameRepository.getPreviousAdvisorBriefing(GAME_ID, CORRUPT_FORK, 10)).toEqual(m(5));
  });

  it('una situazione malformata si scarta, le altre restano', () => {
    const MIXED = 'pax-briefing-mixed';
    db.prepare(`INSERT INTO game_advisor_briefings (game_id, branch_id, turn, date, payload, updated_at)
      VALUES (?, ?, 4, '1951-04-01', ?, '1951-04-01T00:00:00.000Z')`).run(GAME_ID, MIXED, JSON.stringify({
      date: '1951-04-01',
      turn: 4,
      situations: [
        { title: 'Rotta', description: 'La situazione buona resta.' },
        { title: 42, description: 'Elemento senza titolo valido.' },
        'non un oggetto',
        { title: 'Mosse filtrate', description: 'Solo i titoli stringa restano.', optionTitles: ['Convoca il Consiglio', 7, null] },
      ],
    }));
    expect(gameRepository.getAdvisorBriefing(GAME_ID, MIXED, 4)).toEqual({
      date: '1951-04-01',
      turn: 4,
      situations: [
        { title: 'Rotta', description: 'La situazione buona resta.', optionTitles: [] },
        { title: 'Mosse filtrate', description: 'Solo i titoli stringa restano.', optionTitles: ['Convoca il Consiglio'] },
      ],
    });
  });
});
