/**
 * Task C1 — Ricevuta tipizzata del rimborso del Tesoro (non ancora cablata).
 *
 * Il repository deve riconoscere **una firma vera** del tipo
 * `tesoro:rimborso-nominale` dalla sola prova canonica — partita, ramo, sedia,
 * intento, `actionId` e testo esatto in coda — e registrare il preventivo
 * firmato senza muovere la cassa. Solo alla chiusura, con una data di gioco
 * realmente trascorsa, `settle` spende la cassa e applica il rimborso in una
 * sola transazione: ricevuta tipizzata e stock nuovo insieme, oppure niente.
 *
 * Copre: registrazione idempotente, rifiuto di ID/testo/ramo estranei, importo
 * non più coperto dal preventivo reale, spesa esatta, replay senza seconda
 * spesa, data non trascorsa, cassa insufficiente senza «riparazioni», stato
 * terminale non ripetibile e rollback reale con un trigger SQLite.
 *
 * SQLite temporaneo, nessun DB live, nessuna rotta, nessuna cache.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  TESORO_RETIREMENT_INTENT_KEY,
  TESORO_RETIREMENT_INTENT_NORMALIZED,
  formatTreasuryRetirementActionText,
} from '../src/repositories/council-treasury-act.repository';
import { normalizeCouncilIntentKey } from '../src/core/government/CouncilProposal';
import type {
  councilTreasuryActRepository as CouncilTreasuryActRepository,
} from '../src/repositories/council-treasury-act.repository';
import type { councilProposalRepository as CouncilProposalRepository } from '../src/repositories/council-proposal.repository';
import type { resourceRepository as ResourceRepository } from '../src/repositories/resource.repository';
import type { ResourceStock } from '../src/core/simulation/MaterialEconomy';

const databasePath = path.join(
  os.tmpdir(),
  `council-treasury-act-${process.pid}-${Date.now()}-${randomUUID()}.db`,
);
process.env.OPEN_PAX_DB_PATH = databasePath;

let db: any;
let initDatabase: () => void;
let acts: typeof CouncilTreasuryActRepository;
let proposals: typeof CouncilProposalRepository;
let stocks: typeof ResourceRepository;

const PLAYER = 'presidente';
const POLITY = 'ITA';
const SIGNED_DATE = '2000-01-01';
const LATER_DATE = '2000-02-01';

/** Il caso della scheda: cassa 22,92 mld e 1.249,14 mld di titoli. */
function goldenStock(over: Partial<ResourceStock> = {}): ResourceStock {
  return {
    money: 22.92,
    debts: [
      {
        id: 'debt-a', label: 'Titolo 10 anni', principal: 900, annualRatePct: 4.5,
        issuedDate: '1998-01-01', maturityDate: '2012-01-01', termYears: 10,
      },
      {
        id: 'debt-b', label: 'Titolo 15 anni', principal: 349.14, annualRatePct: 2,
        issuedDate: '1998-01-01', maturityDate: '2015-01-01', termYears: 15,
      },
    ],
    food: 100, clothing: 100, weapons: 100, fuel: 100, research: 0, technologies: [],
    ...over,
  };
}

function stockSnapshot(): unknown {
  return JSON.parse(stockRow()?.stock ?? 'null');
}

function stockRow(): { stock: string } | undefined {
  return db.prepare(
    'SELECT stock FROM game_resource_stocks WHERE game_id = ? AND polity_id = ?',
  ).get(gameId, POLITY) as { stock: string } | undefined;
}

function effectRow(): any {
  return db.prepare(
    'SELECT * FROM council_treasury_effects WHERE game_id = ? AND action_id = ?',
  ).get(gameId, actionId);
}

function effectCount(): number {
  return Number(db.prepare(
    'SELECT count(*) AS n FROM council_treasury_effects WHERE game_id = ?',
  ).get(gameId).n);
}

function pendingCount(): number {
  return Number(db.prepare(
    'SELECT count(*) AS n FROM pending_actions WHERE game_id = ?',
  ).get(gameId).n);
}

/** Esegue e restituisce il codice stabile di un rifiuto del repository. */
function refusalCode(run: () => unknown): string {
  try {
    run();
  } catch (error: any) {
    if (error?.name === 'CouncilTreasuryActError' && typeof error.code === 'string') {
      return error.code;
    }
    throw error;
  }
  throw new Error('era attesa una CouncilTreasuryActError');
}

let gameId: string;
let branchId: string;
let actionId: string;

function seedGame(id: string): void {
  db.prepare("INSERT INTO worlds (id, name, start_date) VALUES (?, ?, '2000-01-01')")
    .run(`w-${id}`, id);
  db.prepare('INSERT INTO games (id, world_id, current_turn, current_date) VALUES (?, ?, 1, ?)')
    .run(id, `w-${id}`, SIGNED_DATE);
}

function seedStock(stock: ResourceStock = goldenStock(), polityId = POLITY): void {
  stocks.upsert(gameId, polityId, stock, 1, SIGNED_DATE);
}

/** Rimette in coda un ordine con l'ID firmato, per simulare un esito del turno. */
function insertQueue(
  text: string,
  status: 'pending' | 'processing' | 'completed' = 'pending',
): void {
  const processing = status === 'processing';
  db.prepare(`
    INSERT INTO pending_actions (id, game_id, text, created_at, status, delivery_status, execution_status)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    actionId, gameId, text, `${SIGNED_DATE}T00:00:00.000Z`, status,
    processing ? 'issued' : 'queued', processing ? 'in_progress' : 'not_started',
  );
}

function settleNow(overrides: Record<string, unknown> = {}): unknown {
  return acts.settle({
    gameId, branchId, polityId: POLITY, actionId, endDate: LATER_DATE, turn: 2,
    ...overrides,
  } as any);
}

/**
 * Una firma **vera**: proposta del Tesoro con l'intento e il testo canonico,
 * approvazione, poi `sign` con la callback che scrive la riga reale di coda.
 * Nessun percorso di comodo: il repository sotto test non deve fidarsi di un
 * `actionId` inventato dal test.
 */
function signAct(options: {
  amountMld?: number;
  seat?: 'tesoro' | 'guerra';
  intentKey?: string;
  text?: string;
  branch?: string;
  game?: string;
} = {}): { actionId: string; proposalId: string } {
  const amount = options.amountMld ?? 1;
  const targetGame = options.game ?? gameId;
  const scope = {
    gameId: targetGame,
    branchId: options.branch ?? branchId,
    seat: options.seat ?? 'tesoro',
    mandate: `${options.seat ?? 'tesoro'}@${POLITY}:governo`,
  } as const;
  const text = options.text ?? formatTreasuryRetirementActionText(amount);
  const created = proposals.create({
    scope: scope as any,
    anchor: { turn: 1, date: SIGNED_DATE, worldRevision: 7 },
    intentKey: options.intentKey ?? TESORO_RETIREMENT_INTENT_KEY,
    content: {
      title: 'Rimborso del debito',
      problem: 'Il debito costa interessi ogni anno e la cassa può ridurlo.',
      action: text,
      cost: null,
      expectedEffect: null,
      risk: 'La cassa impegnata non sarà disponibile per altre spese.',
    },
    actor: 'tesoro',
  });
  const approved = proposals.decide({
    scope: scope as any,
    id: created.proposal.id,
    version: created.proposal.version,
    anchor: { turn: 1, date: SIGNED_DATE, worldRevision: 7 },
    decision: 'approve',
    actor: PLAYER,
  });
  const signed = proposals.sign(
    {
      scope: scope as any,
      id: created.proposal.id,
      version: approved.version,
      anchor: { turn: 1, date: SIGNED_DATE, worldRevision: 7 },
    },
    queuedText => {
      const id = randomUUID();
      db.prepare(`
        INSERT INTO pending_actions (id, game_id, text, created_at, status, delivery_status, execution_status)
        VALUES (?, ?, ?, ?, 'pending', 'queued', 'not_started')
      `).run(id, targetGame, queuedText, `${SIGNED_DATE}T00:00:00.000Z`);
      return { id };
    },
  );
  return { actionId: signed.actionId, proposalId: created.proposal.id };
}

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  initDatabase = database.initDatabase;
  initDatabase();
  ({ councilTreasuryActRepository: acts } = await import('../src/repositories/council-treasury-act.repository'));
  ({ councilProposalRepository: proposals } = await import('../src/repositories/council-proposal.repository'));
  ({ resourceRepository: stocks } = await import('../src/repositories/resource.repository'));
});

beforeEach(() => {
  gameId = `game-${randomUUID()}`;
  branchId = randomUUID();
  seedGame(gameId);
  seedStock();
  actionId = signAct().actionId;
});

afterAll(() => {
  db?.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(databasePath + suffix, { force: true });
});

describe('Consiglio/Tesoro — registrazione della firma', () => {
  it('registra la firma reale con preventivo esatto e non muove la cassa', () => {
    // La chiave del repository e quella normalizzata dal journal non possono
    // divergere: il riconoscimento dell'atto dipende da questa uguaglianza.
    expect(normalizeCouncilIntentKey(TESORO_RETIREMENT_INTENT_KEY))
      .toBe(TESORO_RETIREMENT_INTENT_NORMALIZED);
    expect(formatTreasuryRetirementActionText(0.5)).toContain('0,50 miliardi');
    const before = stockSnapshot();
    const result = acts.register({
      gameId, branchId, polityId: POLITY, actionId, amountMld: 1,
    });

    expect(result.replayed).toBe(false);
    expect(result.amountMld).toBe(1);
    expect(result.status).toBe('pending');
    expect(result.signedDate).toBe(SIGNED_DATE);
    const row = effectRow();
    expect(row).toMatchObject({
      game_id: gameId,
      branch_id: branchId,
      polity_id: POLITY,
      action_id: actionId,
      intent_key: 'tesoro rimborso nominale',
      amount_cents: 100,
      signed_date: SIGNED_DATE,
      status: 'pending',
      applied_date: null,
      receipt_json: null,
    });
    // Registrare è solo una ricevuta d'intenzione: cassa e titoli intatti.
    expect(stockSnapshot()).toEqual(before);
    expect(pendingCount()).toBe(1);
  });

  it('un replay esatto non crea una seconda riga e non richiede la coda ancora presente', () => {
    const first = acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const before = stockSnapshot();
    const changesBefore = Number(db.prepare('SELECT total_changes() AS n').get().n);

    const replay = acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });

    expect(replay.replayed).toBe(true);
    expect(replay.status).toBe('pending');
    expect(effectCount()).toBe(1);
    expect(Number(db.prepare('SELECT total_changes() AS n').get().n)).toBe(changesBefore);
    expect(stockSnapshot()).toEqual(before);

    // L'ordine può essere stato consumato dal turno: la firma registrata resta
    // riconoscibile e il replay non rilegge una coda che non esiste più.
    db.prepare('DELETE FROM pending_actions WHERE game_id = ? AND id = ?').run(gameId, actionId);
    expect(pendingCount()).toBe(0);
    expect(acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 }).replayed)
      .toBe(true);
    expect(first.replayed).toBe(false);
  });

  it('rifiuta un ID di un’altra partita, un ramo diverso e una firma archiviata', () => {
    const otherGame = `game-${randomUUID()}`;
    seedGame(otherGame);
    // Stesso actionId in un'altra partita: non esiste alcuna firma di quel Tesoro.
    expect(refusalCode(() => acts.register({
      gameId: otherGame, branchId, polityId: POLITY, actionId, amountMld: 1,
    }))).toBe('signed_act_not_found');

    expect(refusalCode(() => acts.register({
      gameId, branchId: randomUUID(), polityId: POLITY, actionId, amountMld: 1,
    }))).toBe('act_branch_mismatch');

    // Il ripristino di un ramo archivia il journal: una firma archiviata non
    // torna buona per un efecto nuovo.
    proposals.archiveScope(gameId, branchId);
    expect(refusalCode(() => acts.register({
      gameId, branchId, polityId: POLITY, actionId, amountMld: 1,
    }))).toBe('signed_act_not_found');
    expect(effectCount()).toBe(0);
  });

  it('rifiuta una coda modificata dopo la firma', () => {
    const forged = 'Il Tesoro rimborsa 1,00 miliardi ma senza toccare il debito.';
    db.prepare('UPDATE pending_actions SET text = ? WHERE game_id = ? AND id = ?')
      .run(forged, gameId, actionId);

    expect(refusalCode(() => acts.register({
      gameId, branchId, polityId: POLITY, actionId, amountMld: 1,
    }))).toBe('queue_text_mismatch');
    expect(effectCount()).toBe(0);
  });

  it('rifiuta una proposta modificata: il testo conservato non è più quello canonico', () => {
    const otherText = 'Rimborsare il debito con la cassa disponibile.';
    // Una modifica approvata cambia il testo conservato ma non la coda già
    // firmata: il registro non deve accettare una firma che non è più l'atto.
    db.prepare('UPDATE council_proposals SET content_json = ? WHERE game_id = ? AND action_id = ?')
      .run(JSON.stringify({
        title: 'Rimborso del debito',
        problem: 'Il debito costa interessi ogni anno e la cassa può ridurlo.',
        action: otherText,
        cost: null,
        expectedEffect: null,
        risk: 'La cassa impegnata non sarà disponibile per altre spese.',
      }), gameId, actionId);

    expect(refusalCode(() => acts.register({
      gameId, branchId, polityId: POLITY, actionId, amountMld: 1,
    }))).toBe('act_text_mismatch');
    expect(effectCount()).toBe(0);
  });

  it('rifiuta un importo che il preventivo reale non copre più', () => {
    const poorGame = `game-${randomUUID()}`;
    seedGame(poorGame);
    stocks.upsert(poorGame, POLITY, goldenStock({ money: 10 }), 1, SIGNED_DATE);
    // 5% di 10 = 0,50: la firma da 0,51 non è più misurabile.
    const poorAct = signAct({ game: poorGame, amountMld: 0.51 });

    expect(refusalCode(() => acts.register({
      gameId: poorGame, branchId, polityId: POLITY, actionId: poorAct.actionId, amountMld: 0.51,
    }))).toBe('amount_above_quote');
    expect(effectCount()).toBe(0);
    expect(stocks.get(poorGame, POLITY)?.stock.money).toBe(10);
  });

  it('rifiuta lo stesso ordine con importo o scope diversi', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const stored = effectRow();

    expect(refusalCode(() => acts.register({
      gameId, branchId, polityId: POLITY, actionId, amountMld: 0.99,
    }))).toBe('effect_conflict');
    expect(refusalCode(() => acts.register({
      gameId, branchId, polityId: 'FRA', actionId, amountMld: 1,
    }))).toBe('effect_conflict');
    expect(effectRow()).toEqual(stored);
  });

  it('riconosce l’atto solo per sedia Tesoro e intento di rimborso', () => {
    const otherGame = `game-${randomUUID()}`;
    seedGame(otherGame);
    stocks.upsert(otherGame, POLITY, goldenStock(), 1, SIGNED_DATE);

    const wrongIntent = signAct({ game: otherGame, intentKey: 'tesoro:preparazione-rientro:debito' });
    expect(refusalCode(() => acts.register({
      gameId: otherGame, branchId, polityId: POLITY,
      actionId: wrongIntent.actionId, amountMld: 1,
    }))).toBe('act_not_retirement');

    const otherSeatGame = `game-${randomUUID()}`;
    seedGame(otherSeatGame);
    stocks.upsert(otherSeatGame, POLITY, goldenStock(), 1, SIGNED_DATE);
    const wrongSeat = signAct({ game: otherSeatGame, seat: 'guerra' });
    expect(refusalCode(() => acts.register({
      gameId: otherSeatGame, branchId, polityId: POLITY,
      actionId: wrongSeat.actionId, amountMld: 1,
    }))).toBe('act_not_treasury');
    expect(effectCount()).toBe(0);
  });
});

describe('Consiglio/Tesoro — chiusura e ricevuta atomica', () => {
  it('paga dalla scorta reale solo alla data utile e conserva la ricevuta', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const settled = acts.settle({
      gameId, branchId, polityId: POLITY, actionId, endDate: LATER_DATE, turn: 2,
    });

    expect(settled.ok).toBe(true);
    if (!settled.ok) return;
    expect(settled.replayed).toBe(false);
    expect(settled.receipt).toMatchObject({
      actionId,
      polityId: POLITY,
      amountMld: 1,
      signedDate: SIGNED_DATE,
      appliedDate: LATER_DATE,
      cashBeforeMld: 22.92,
      cashAfterMld: 21.92,
      grossDebtBeforeMld: 1249.14,
      grossDebtAfterMld: 1248.14,
      netDebtBeforeMld: 1226.22,
      netDebtAfterMld: 1226.22,
    });
    expect(settled.receipt.retired).toEqual([{
      id: 'debt-a', label: 'Titolo 10 anni', principalRetiredMld: 1, annualRatePct: 4.5,
    }]);
    expect(settled.stock.money).toBe(21.92);
    expect(settled.stock.debts[0].principal).toBe(899);

    // Stock e ricevuta sono nella stessa riga persistita.
    const stored = stocks.get(gameId, POLITY)!;
    expect(stored.stock).toEqual(settled.stock);
    expect(stored.stock.money).toBe(21.92);
    expect(stored.updatedDate).toBe(LATER_DATE);
    const row = effectRow();
    expect(row.status).toBe('applied');
    expect(row.applied_date).toBe(LATER_DATE);
    expect(JSON.parse(row.receipt_json)).toEqual(settled.receipt);
  });

  it('il replay della stessa chiusura non spende due volte e vive dopo il consumo dell’ordine', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const first = acts.settle({
      gameId, branchId, polityId: POLITY, actionId, endDate: LATER_DATE, turn: 2,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    // Il turno consuma l'ordine: la ricevuta deve restare e il replay non deve
    // richiedere la coda né riscrivere la cassa.
    db.prepare('DELETE FROM pending_actions WHERE game_id = ? AND id = ?').run(gameId, actionId);
    const changesBefore = Number(db.prepare('SELECT total_changes() AS n').get().n);

    const replay = acts.settle({
      gameId, branchId, polityId: POLITY, actionId, endDate: LATER_DATE, turn: 3,
    });
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    expect(replay.replayed).toBe(true);
    expect(replay.receipt).toEqual(first.receipt);
    expect(replay.stock.money).toBe(21.92);
    expect(Number(db.prepare('SELECT total_changes() AS n').get().n)).toBe(changesBefore);

    // Una seconda chiusura con un'altra data sarebbe un secondo effetto: no.
    const repeated = acts.settle({
      gameId, branchId, polityId: POLITY, actionId, endDate: '2000-03-01', turn: 4,
    });
    expect(repeated).toEqual({ ok: false, code: 'already_applied' });
    expect(stocks.get(gameId, POLITY)!.stock.money).toBe(21.92);
  });

  it('rifiuta una data non trascorsa e non applica nulla', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const before = stockSnapshot();

    expect(acts.settle({
      gameId, branchId, polityId: POLITY, actionId, endDate: SIGNED_DATE, turn: 1,
    })).toEqual({ ok: false, code: 'date_not_after_signed' });
    expect(acts.settle({
      gameId, branchId, polityId: POLITY, actionId, endDate: '2000-02-31', turn: 1,
    })).toEqual({ ok: false, code: 'invalid_input' });
    expect(stockSnapshot()).toEqual(before);
    expect(effectRow().status).toBe('pending');
    expect(effectRow().receipt_json).toBeNull();
  });

  it('cassa insufficiente alla chiusura: rifiuto senza ricevuta e senza «riparazioni»', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    // Fra firma e chiusura la cassa è scesa: il settlement non ridimensiona
    // l'importo né tocca il debito.
    stocks.upsert(gameId, POLITY, goldenStock({ money: 0.5 }), 2, LATER_DATE);

    const refused = acts.settle({
      gameId, branchId, polityId: POLITY, actionId, endDate: LATER_DATE, turn: 2,
    });
    expect(refused).toEqual({
      ok: false, code: 'settlement_rejected', reason: 'cash_insufficient',
    });
    expect(stocks.get(gameId, POLITY)!.stock.money).toBe(0.5);
    expect(effectRow().status).toBe('pending');
    expect(effectRow().receipt_json).toBeNull();
  });

  it('uno stato terminale non si ripete e non produce una ricevuta finta', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    db.prepare("UPDATE council_treasury_effects SET status = 'skipped' WHERE game_id = ? AND action_id = ?")
      .run(gameId, actionId);

    expect(acts.settle({
      gameId, branchId, polityId: POLITY, actionId, endDate: LATER_DATE, turn: 2,
    })).toEqual({ ok: false, code: 'already_skipped' });
    expect(effectRow().receipt_json).toBeNull();
    expect(stocks.get(gameId, POLITY)!.stock.money).toBe(22.92);
  });

  it('un errore nella transazione annulla insieme stock e ricevuta', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const before = stockSnapshot();
    // Il CAS della ricevuta fallisce DOPO l'upsert dello stock: se la
    // transazione non fosse unica, la cassa sarebbe già stata spesa.
    db.exec(`CREATE TRIGGER c1_fail_receipt BEFORE UPDATE ON council_treasury_effects
      WHEN NEW.game_id = '${gameId}' AND NEW.action_id = '${actionId}'
      BEGIN SELECT RAISE(ABORT, 'c1 receipt failure'); END;`);
    try {
      expect(() => acts.settle({
        gameId, branchId, polityId: POLITY, actionId, endDate: LATER_DATE, turn: 2,
      })).toThrow(/c1 receipt failure/);
    } finally {
      db.exec('DROP TRIGGER IF EXISTS c1_fail_receipt');
    }

    expect(stockSnapshot()).toEqual(before);
    expect(effectRow().status).toBe('pending');
    expect(effectRow().receipt_json).toBeNull();

    // Tolto l'ostacolo, la stessa chiusura riesce una volta sola.
    const settled = acts.settle({
      gameId, branchId, polityId: POLITY, actionId, endDate: LATER_DATE, turn: 2,
    });
    expect(settled.ok).toBe(true);
    expect(stocks.get(gameId, POLITY)!.stock.money).toBe(21.92);
  });
});

describe('Consiglio/Tesoro — rifiuti tipizzati prima della scrittura', () => {
  it('uno scope malformato è invalid_input, non un’eccezione', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const before = stockSnapshot();
    const malformed: unknown[] = [
      null,
      undefined,
      { gameId, branchId, polityId: POLITY, actionId: '', endDate: LATER_DATE, turn: 2 },
      { gameId: '   ', branchId, polityId: POLITY, actionId, endDate: LATER_DATE, turn: 2 },
      { gameId, branchId: 42, polityId: POLITY, actionId, endDate: LATER_DATE, turn: 2 },
      { gameId, branchId, polityId: '', actionId, endDate: LATER_DATE, turn: 2 },
      { gameId, branchId, polityId: POLITY, actionId: { id: 1 }, endDate: LATER_DATE, turn: 2 },
    ];

    for (const input of malformed) {
      expect(acts.settle(input as any)).toEqual({ ok: false, code: 'invalid_input' });
    }
    expect(stockSnapshot()).toEqual(before);
    expect(effectRow()).toMatchObject({ status: 'pending', applied_date: null, receipt_json: null });
  });

  it('una firma archiviata non si esegue e non produce cassa né ricevuta', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const before = stockSnapshot();
    proposals.archiveScope(gameId, branchId);

    expect(settleNow()).toEqual({ ok: false, code: 'signed_act_not_found' });
    expect(stockSnapshot()).toEqual(before);
    expect(effectRow()).toMatchObject({ status: 'pending', applied_date: null, receipt_json: null });
  });

  it('una firma persa o con data cambiata non si esegue', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const before = stockSnapshot();

    // La data di gioco del journal è la prova dell'importo: se cambia, la
    // chiusura non può più riconoscere la firma registrata.
    db.prepare('UPDATE council_proposals SET changed_date = ? WHERE game_id = ? AND action_id = ?')
      .run('2000-01-02', gameId, actionId);
    expect(settleNow()).toEqual({ ok: false, code: 'signed_act_not_found' });

    // Firma sparita dal journal (ripristino/rimozione): nessun effetto.
    db.prepare('DELETE FROM council_proposals WHERE game_id = ? AND action_id = ?')
      .run(gameId, actionId);
    expect(settleNow()).toEqual({ ok: false, code: 'signed_act_not_found' });
    expect(stockSnapshot()).toEqual(before);
    expect(effectRow()).toMatchObject({ status: 'pending', receipt_json: null });
  });

  it('un journal riscritto dopo la registrazione è un rifiuto tipizzato', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const before = stockSnapshot();
    db.prepare('UPDATE council_proposals SET content_json = ? WHERE game_id = ? AND action_id = ?')
      .run(JSON.stringify({ action: 'Il Tesoro rimborsa 1,00 miliardi senza toccare il debito.' }),
        gameId, actionId);

    expect(settleNow()).toEqual({ ok: false, code: 'act_text_mismatch' });
    expect(stockSnapshot()).toEqual(before);
    expect(effectRow()).toMatchObject({ status: 'pending', receipt_json: null });
  });

  it('un ordine ritirato non paga', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const before = stockSnapshot();
    // La revoca dell'ordine cancella la riga di coda.
    db.prepare('DELETE FROM pending_actions WHERE game_id = ? AND id = ?').run(gameId, actionId);

    expect(settleNow()).toEqual({ ok: false, code: 'queue_missing' });
    expect(stockSnapshot()).toEqual(before);
    expect(effectRow()).toMatchObject({ status: 'pending', receipt_json: null });
  });

  it('un ordine già consumato non paga: serve una coda ancora pending/processing', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const before = stockSnapshot();
    db.prepare('DELETE FROM pending_actions WHERE game_id = ? AND id = ?').run(gameId, actionId);
    insertQueue(formatTreasuryRetirementActionText(1), 'completed');

    expect(settleNow()).toEqual({ ok: false, code: 'queue_not_current' });
    expect(stockSnapshot()).toEqual(before);
    expect(effectRow()).toMatchObject({ status: 'pending', receipt_json: null });
  });

  it('un ordine riscritto dopo la registrazione non paga', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const before = stockSnapshot();
    db.prepare('UPDATE pending_actions SET text = ? WHERE game_id = ? AND id = ?')
      .run('Il Tesoro rimborsa 1,00 miliardi ma senza toccare il debito.', gameId, actionId);

    expect(settleNow()).toEqual({ ok: false, code: 'queue_text_mismatch' });
    expect(stockSnapshot()).toEqual(before);
    expect(effectRow()).toMatchObject({ status: 'pending', receipt_json: null });
  });

  it('l’ordine ancora in esecuzione nello stesso completamento è una coda valida', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    // C2 chiude dentro la transazione del completamento, prima della pulizia
    // della coda: la riga è già `processing`, non ancora rimossa.
    db.prepare(`UPDATE pending_actions
                   SET status = 'processing', delivery_status = 'issued', execution_status = 'in_progress'
                 WHERE game_id = ? AND id = ?`).run(gameId, actionId);

    const settled = settleNow() as any;
    expect(settled.ok).toBe(true);
    expect(settled.replayed).toBe(false);
    expect(settled.stock.money).toBe(21.92);
    expect(effectRow().status).toBe('applied');

    // Dopo la pulizia della coda la ricevuta terminale resta rileggibile.
    db.prepare('DELETE FROM pending_actions WHERE game_id = ? AND id = ?').run(gameId, actionId);
    const replay = settleNow({ turn: 3 }) as any;
    expect(replay.ok).toBe(true);
    expect(replay.replayed).toBe(true);
    expect(replay.stock.money).toBe(21.92);
  });

  it('una ricevuta null o non oggetto è corrotto, non un’eccezione', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const first = settleNow() as any;
    expect(first.ok).toBe(true);
    const spent = stockSnapshot();

    for (const payload of [null, 'null', '42', '"receipt"', '[]'] as Array<string | null>) {
      db.prepare('UPDATE council_treasury_effects SET receipt_json = ? WHERE game_id = ? AND action_id = ?')
        .run(payload, gameId, actionId);
      expect(settleNow()).toEqual({ ok: false, code: 'corrupt_record' });
      expect(stockSnapshot()).toEqual(spent);
    }
  });

  it('una ricevuta coerente nella forma ma non nei numeri non è una prova', () => {
    acts.register({ gameId, branchId, polityId: POLITY, actionId, amountMld: 1 });
    const first = settleNow() as any;
    expect(first.ok).toBe(true);
    const spent = stockSnapshot();
    const base = JSON.parse(effectRow().receipt_json);

    // Ogni grandezza deve raccontare lo stesso rimborso: cassa, lordo, netto,
    // interessi e tranche. Una ricevuta che non torna non è «applicata».
    const tampered: Array<[string, (receipt: any) => void]> = [
      ['cassa', receipt => { receipt.cashAfterMld += 0.01; }],
      ['lordo', receipt => { receipt.grossDebtAfterMld += 0.01; }],
      ['netto', receipt => { receipt.netDebtAfterMld += 0.01; }],
      ['interessi', receipt => { receipt.annualSavingMld += 0.001; }],
      ['tranche', receipt => { receipt.retired[0].principalRetiredMld = 0.5; }],
    ];
    for (const [label, mutate] of tampered) {
      const receipt = JSON.parse(JSON.stringify(base));
      mutate(receipt);
      db.prepare('UPDATE council_treasury_effects SET receipt_json = ? WHERE game_id = ? AND action_id = ?')
        .run(JSON.stringify(receipt), gameId, actionId);
      expect(settleNow(), label).toEqual({ ok: false, code: 'corrupt_record' });
      expect(stockSnapshot(), label).toEqual(spent);
    }

    // Il rumore di rappresentazione del float è ammesso nella sola tolleranza
    // del motore; l'importo invece resta al centesimo esatto, senza epsilon.
    const noisy = JSON.parse(JSON.stringify(base));
    noisy.cashAfterMld += 1e-9;
    db.prepare('UPDATE council_treasury_effects SET receipt_json = ? WHERE game_id = ? AND action_id = ?')
      .run(JSON.stringify(noisy), gameId, actionId);
    expect(settleNow()).toMatchObject({ ok: true, replayed: true });

    for (const amountMld of [1.000001, 1 + 1e-12, 0.9999999999999999]) {
      const exact = JSON.parse(JSON.stringify(base));
      exact.amountMld = amountMld;
      db.prepare('UPDATE council_treasury_effects SET receipt_json = ? WHERE game_id = ? AND action_id = ?')
        .run(JSON.stringify(exact), gameId, actionId);
      expect(settleNow(), String(amountMld)).toEqual({ ok: false, code: 'corrupt_record' });
    }
  });
});
