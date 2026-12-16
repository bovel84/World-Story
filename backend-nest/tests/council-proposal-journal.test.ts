/**
 * Task 1 — Registro canonico delle proposte del Consiglio.
 *
 * Due fedi difese qui:
 *  - il **modulo puro** taglia e normalizza ciò che il server accetta: titolo
 *    ≤8 parole, sei campi su una riga, ≤120 parole in tutto, costo/effetto
 *    `null` quando non misurati. Nessun testo arbitrario entra nel registro.
 *  - il **repository SQLite reale** conserva identità e stato attraverso un
 *    riavvio, isola partita/ramo/sedia/mandato, applica il confronto di
 *    versione (CAS) e firma in **una sola transazione**: la callback di coda
 *    gira dentro la transazione, una volta sola, e un errore non lascia né una
 *    riga di registro né un ordine parziale.
 *
 * Nessun modello, nessun effetto economico, nessuna rotta HTTP: la firma
 * esplicita è l'unico punto in cui questo file tocca la coda.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  COUNCIL_PROPOSAL_INTENT_KEY_MAX,
  COUNCIL_PROPOSAL_TEXT_MAX_WORDS,
  COUNCIL_PROPOSAL_TITLE_MAX_WORDS,
  compareCouncilProposalAnchors,
  councilProposalWordCount,
  normalizeCouncilIntentKey,
  normalizeCouncilProposalAnchor,
  normalizeCouncilProposalContent,
  normalizeCouncilProposalScope,
  type CouncilProposalAnchor,
  type CouncilProposalContent,
  type CouncilProposalScope,
} from '../src/core/government/CouncilProposal';
import type { councilProposalRepository as CouncilProposalRepository } from '../src/repositories/council-proposal.repository';

const databasePath = path.join(
  os.tmpdir(),
  `council-proposal-journal-${process.pid}-${Date.now()}-${randomUUID()}.db`,
);
process.env.OPEN_PAX_DB_PATH = databasePath;

let db: any;
let initDatabase: () => void;
let repository: typeof CouncilProposalRepository;
let gameId: string;
let branchId: string;

const PLAYER = 'presidente';

const content = (over: Partial<CouncilProposalContent> = {}): CouncilProposalContent => ({
  title: 'Preparare un piano di rientro',
  problem: 'Il debito costa interessi ogni anno e riduce il margine di bilancio.',
  action: 'Il Tesoro prepara un piano di rientro da discutere in Consiglio.',
  cost: null,
  expectedEffect: null,
  risk: 'Il piano può ridurre la spesa disponibile per altri programmi.',
  ...over,
});

const anchor = (over: Partial<CouncilProposalAnchor> = {}): CouncilProposalAnchor => ({
  turn: 1,
  date: '2000-01-01',
  worldRevision: 7,
  ...over,
});

function scope(over: Partial<CouncilProposalScope> = {}): CouncilProposalScope {
  return {
    gameId,
    branchId,
    seat: 'tesoro',
    mandate: 'tesoro@ITA:governo',
    ...over,
  };
}

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error: any) {
    // `vi.resetModules()` nel test di riapertura crea una seconda copia del
    // modulo: il nome stabile resta la verifica corretta, non l'identità della
    // classe importata all'inizio del file.
    if (error?.name === 'CouncilProposalConflictError' && typeof error.code === 'string') {
      return error.code;
    }
    throw error;
  }
  throw new Error('era attesa una CouncilProposalConflictError');
}

function pendingCount(): number {
  return Number(db.prepare('SELECT count(*) AS n FROM pending_actions WHERE game_id = ?').get(gameId).n);
}

function journalRow(id: string): any {
  return db.prepare('SELECT * FROM council_proposals WHERE id = ?').get(id);
}

/** La coda reale: una riga `pending_actions` e l'id canonico restituito. */
function enqueue(text: string): { id: string } {
  const id = randomUUID();
  db.prepare(`
    INSERT INTO pending_actions (id, game_id, text, created_at, status, delivery_status, execution_status)
    VALUES (?, ?, ?, ?, 'pending', 'queued', 'not_started')
  `).run(id, gameId, text, '2000-01-01T00:00:00.000Z');
  return { id };
}

function seedGame(id: string): void {
  db.prepare("INSERT INTO worlds (id, name, start_date) VALUES (?, ?, '2000-01-01')").run(`w-${id}`, id);
  db.prepare('INSERT INTO games (id, world_id) VALUES (?, ?)').run(id, `w-${id}`);
}

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  initDatabase = database.initDatabase;
  initDatabase();
  ({ councilProposalRepository: repository } = await import('../src/repositories/council-proposal.repository'));
});

beforeEach(() => {
  gameId = `game-${randomUUID()}`;
  branchId = randomUUID();
  seedGame(gameId);
});

afterAll(() => {
  db?.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(databasePath + suffix, { force: true });
});

describe('Consiglio — elenco aperto e rewind contestuale', () => {
  it('non perde una proposta aperta dietro righe terminali più recenti', () => {
    const open = repository.create({ scope: scope(), anchor: anchor(), intentKey: 'aperta', content: content() }).proposal;
    for (let i = 1; i <= 24; i++) {
      const now = anchor({ turn: i + 1 });
      const { proposal } = repository.create({ scope: scope(), anchor: now, intentKey: `chiusa ${i}`, content: content() });
      repository.decide({ scope: scope(), id: proposal.id, version: 1, anchor: now, decision: 'reject' });
    }
    expect(repository.listOpenByBranch(gameId, branchId).map(p => p.id)).toEqual([open.id]);
  });

  it('il rewind riporta la revisione salvata senza riattivare il futuro e senza duplicare la firma', async () => {
    const { captureCouncilProposalSnapshot, restoreCouncilProposalSnapshot } =
      await import('../src/repositories/council-proposal-snapshot');
    const { proposal } = repository.create({ scope: scope(), anchor: anchor(), intentKey: 'aperta', content: content() });
    const checkpoint = captureCouncilProposalSnapshot(gameId, branchId);
    const approved = repository.decide({ scope: scope(), id: proposal.id, version: 1, anchor: anchor(), decision: 'approve' });
    const signed = repository.sign({ scope: scope(), id: proposal.id, version: approved.version, anchor: anchor() }, enqueue);
    restoreCouncilProposalSnapshot(checkpoint, { gameId, fromBranchId: branchId, branchId, worldRevision: 20, turn: 4, date: '2000-04-10' });
    const restored = repository.listOpenByBranch(gameId, branchId);
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ status: 'proposed', version: 1, content: proposal.content, anchor: { worldRevision: 20, turn: 4, date: '2000-04-10' }, actionId: null });
    expect(restored[0].id).not.toBe(proposal.id);
    expect(repository.findById(scope(), proposal.id)).toBeNull();
    expect(repository.findSignedByActionId(gameId, signed.actionId)?.id).toBe(proposal.id);
    const recaptured = captureCouncilProposalSnapshot(gameId, branchId);
    expect(recaptured.rows.map(({ turn: _t, date: _d, ...rest }) => rest))
      .toEqual(checkpoint.rows.map(({ turn: _t, date: _d, ...rest }) => rest));

    const child = 'test-branch';
    restoreCouncilProposalSnapshot(checkpoint, { gameId, fromBranchId: branchId, branchId: child, worldRevision: 30, turn: 5, date: '2000-05-10' });
    expect(repository.listOpenByBranch(gameId, branchId)).toEqual([]);
    expect(repository.listOpenByBranch(gameId, child)).toHaveLength(1);
    const childRows = captureCouncilProposalSnapshot(gameId, child).rows;
    expect(childRows.map(({ turn: _t, date: _d, ...rest }) => rest))
      .toEqual(checkpoint.rows.map(({ turn: _t, date: _d, ...rest }) => rest));
  });
});

describe('Consiglio — vincoli lessicali puri', () => {
  it('normalizza spazi e righe: i sei campi restano su una sola riga', () => {
    const normalized = normalizeCouncilProposalContent({
      title: '  Piano   di\nrientro ',
      problem: 'Il debito\tcosta interessi   ogni anno.',
      action: 'Preparare un piano\r\n da discutere.',
      cost: '  ',
      expectedEffect: '',
      risk: 'Riduce il margine per altri programmi.',
    });
    expect(normalized).toEqual({
      title: 'Piano di rientro',
      problem: 'Il debito costa interessi ogni anno.',
      action: 'Preparare un piano da discutere.',
      cost: null,
      expectedEffect: null,
      risk: 'Riduce il margine per altri programmi.',
    });
    expect(Object.keys(normalized).sort()).toEqual(['action', 'cost', 'expectedEffect', 'problem', 'risk', 'title']);
    expect(JSON.stringify(normalized)).not.toMatch(/\\n|\\r|\\t/);
  });

  it(`rifiuta un titolo oltre ${COUNCIL_PROPOSAL_TITLE_MAX_WORDS} parole`, () => {
    expect(codeOf(() => normalizeCouncilProposalContent(content({
      title: 'uno due tre quattro cinque sei sette otto nove',
    })))).toBe('invalid_content');
  });

  it(`accetta esattamente ${COUNCIL_PROPOSAL_TEXT_MAX_WORDS} parole e rifiuta la parola in più`, () => {
    const words = (count: number) => Array.from({ length: count }, (_, index) => `parola${index + 1}`).join(' ');
    const exact = normalizeCouncilProposalContent(content({
      title: 'Piano',
      problem: words(40),
      action: words(39),
      risk: words(40),
    }));
    expect(councilProposalWordCount(exact)).toBe(COUNCIL_PROPOSAL_TEXT_MAX_WORDS);
    expect(codeOf(() => normalizeCouncilProposalContent(content({
      title: 'Piano',
      problem: words(40),
      action: words(39),
      risk: words(41),
    })))).toBe('invalid_content');
  });

  it('costo ed effetto restano null se non misurati; se misurati restano distinti dai campi applicati', () => {
    const measured = normalizeCouncilProposalContent(content({
      cost: 'Circa 2 miliardi di lire',
      expectedEffect: 'Riduzione del debito non quantificata dal motore',
    }));
    expect(measured.cost).toBe('Circa 2 miliardi di lire');
    expect(measured.expectedEffect).toBe('Riduzione del debito non quantificata dal motore');
    expect(measured).not.toHaveProperty('appliedEffect');
    expect(measured).not.toHaveProperty('executed');
  });

  it('rifiuta controlli di formato e C1: un testo invisibile non entra nel registro', () => {
    for (const poisoned of [
      'Piano\u200Bdi rientro',   // spazio a larghezza zero (Cf)
      'Piano\u0085di rientro',   // C1 NEL
      'Piano\u202Edi rientro',   // override bidirezionale (Cf)
      'Piano\uFEFFdi rientro',   // BOM (Cf)
      'Piano\u0007di rientro',   // BEL (C0 non spaziale)
    ]) {
      expect(codeOf(() => normalizeCouncilProposalContent(content({ title: poisoned })))).toBe('invalid_content');
      expect(codeOf(() => normalizeCouncilProposalContent(content({ problem: poisoned })))).toBe('invalid_content');
    }
    // Tab e a capo restano spazi normali: non sono controlli di formato nascosti.
    expect(normalizeCouncilProposalContent(content({ title: 'Piano\t di\nrientro' })).title)
      .toBe('Piano di rientro');
  });

  it('problem, action e risk sono obbligatori; un valore non testuale non viene corretto', () => {
    expect(codeOf(() => normalizeCouncilProposalContent({ ...content(), problem: undefined } as any))).toBe('invalid_content');
    expect(codeOf(() => normalizeCouncilProposalContent({ ...content(), action: '   ' }))).toBe('invalid_content');
    expect(codeOf(() => normalizeCouncilProposalContent({ ...content(), risk: 42 } as any))).toBe('invalid_content');
    expect(codeOf(() => normalizeCouncilProposalContent('non un oggetto' as any))).toBe('invalid_content');
  });

  it('la chiave d’intento è semantica e stabile: accenti, maiuscole e punteggiatura non contano', () => {
    const first = normalizeCouncilIntentKey('  Piano   di RIÊNTRo — debito/PIL ');
    const second = normalizeCouncilIntentKey('piano di rientro debito pil');
    expect(first).toBe('piano di rientro debito pil');
    expect(first).toBe(second);
    expect(codeOf(() => normalizeCouncilIntentKey('  —  '))).toBe('invalid_intent_key');
    expect(codeOf(() => normalizeCouncilIntentKey('x'.repeat(COUNCIL_PROPOSAL_INTENT_KEY_MAX + 1)))).toBe('invalid_intent_key');
  });

  it('scope e anchor validati: ramo nullo privato, data reale, revisione intera', () => {
    expect(normalizeCouncilProposalScope(scope({ branchId: null })).branchId).toBeNull();
    expect(normalizeCouncilProposalScope(scope({ branchId: '' })).branchId).toBeNull();
    expect(codeOf(() => normalizeCouncilProposalScope(scope({ seat: 're' as any })))).toBe('invalid_scope');
    expect(codeOf(() => normalizeCouncilProposalScope(scope({ mandate: '   ' })))).toBe('invalid_scope');
    expect(normalizeCouncilProposalAnchor(anchor())).toEqual(anchor());
    expect(codeOf(() => normalizeCouncilProposalAnchor(anchor({ date: '2000-02-31' })))).toBe('invalid_anchor');
    expect(codeOf(() => normalizeCouncilProposalAnchor(anchor({ turn: 1.5 })))).toBe('invalid_anchor');
    expect(codeOf(() => normalizeCouncilProposalAnchor(anchor({ worldRevision: -1 })))).toBe('invalid_anchor');
  });

  it('il confronto degli anchor è totale e serve al replay esatto', () => {
    const base = anchor();
    expect(compareCouncilProposalAnchors(base, base)).toBe(0);
    expect(compareCouncilProposalAnchors(base, anchor({ turn: 2 }))).toBeLessThan(0);
    expect(compareCouncilProposalAnchors(base, anchor({ worldRevision: 8 }))).toBeLessThan(0);
    expect(compareCouncilProposalAnchors(anchor({ date: '2000-02-01' }), base)).toBeGreaterThan(0);
    expect(compareCouncilProposalAnchors(anchor({ turn: 0 }), base)).toBeLessThan(0);
  });
});

describe('Consiglio — registro SQLite reale', () => {
  it('ciclo di vita: proposta → approvata (nessun ordine) → modifica → firmata (un ordine collegato)', () => {
    const created = repository.create({
      scope: scope(),
      anchor: anchor(),
      intentKey: 'piano di rientro debito pil',
      content: content(),
      actor: 'tesoro',
    });
    expect(created.created).toBe(true);
    expect(created.proposal.status).toBe('proposed');
    expect(created.proposal.version).toBe(1);
    expect(created.proposal.actionId).toBeNull();
    expect(created.proposal.changedBy).toBe('tesoro');
    expect(created.proposal.changedDate).toBe('2000-01-01');
    expect(pendingCount()).toBe(0);

    const approved = repository.decide({
      scope: scope(), id: created.proposal.id, version: 1, anchor: anchor(),
      decision: 'approve', actor: PLAYER,
    });
    expect(approved.status).toBe('approved');
    expect(approved.version).toBe(2);
    expect(approved.actionId).toBeNull();
    expect(approved.changedBy).toBe(PLAYER);
    expect(pendingCount()).toBe(0);

    const edited = repository.decide({
      scope: scope(), id: created.proposal.id, version: 2,
      anchor: anchor({ turn: 2, date: '2000-02-01' }),
      decision: 'modify',
      content: content({ action: 'Il Tesoro prepara il piano entro giugno.' }),
      actor: 'tesoro',
    });
    expect(edited.status).toBe('approved');
    expect(edited.version).toBe(3);
    expect(edited.content.action).toBe('Il Tesoro prepara il piano entro giugno.');
    expect(edited.content.cost).toBeNull();
    expect(edited.content.expectedEffect).toBeNull();
    expect(edited.anchor).toEqual(anchor({ turn: 2, date: '2000-02-01' }));
    expect(edited.changedDate).toBe('2000-02-01');
    expect(pendingCount()).toBe(0);

    let calls = 0;
    const signed = repository.sign(
      { scope: scope(), id: created.proposal.id, version: 3, anchor: anchor({ turn: 2, date: '2000-02-01' }) },
      text => { calls += 1; expect(text).toBe('Il Tesoro prepara il piano entro giugno.'); return enqueue(text); },
    );
    expect(signed.replayed).toBe(false);
    expect(signed.proposal.status).toBe('signed');
    expect(signed.proposal.version).toBe(4);
    expect(signed.proposal.actionId).toBe(signed.actionId);
    expect(calls).toBe(1);
    expect(pendingCount()).toBe(1);
    expect(db.prepare('SELECT text FROM pending_actions WHERE id = ?').get(signed.actionId).text)
      .toBe('Il Tesoro prepara il piano entro giugno.');
  });

  it('riaprendo il database l’identità e lo stato restano gli stessi', async () => {
    const created = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'piano di rientro',
      content: content(), actor: 'tesoro',
    });
    const approved = repository.decide({
      scope: scope(), id: created.proposal.id, version: 1, anchor: anchor(), decision: 'approve',
    });
    const signed = repository.sign(
      { scope: scope(), id: created.proposal.id, version: approved.version, anchor: anchor() }, enqueue,
    );

    db.close();
    vi.resetModules();
    const database = await import('../src/database');
    db = database.default;
    database.initDatabase();
    ({ councilProposalRepository: repository } = await import('../src/repositories/council-proposal.repository'));

    const reopened = repository.findById(scope(), created.proposal.id);
    expect(reopened).not.toBeNull();
    expect(reopened!.id).toBe(created.proposal.id);
    expect(reopened!.status).toBe('signed');
    expect(reopened!.version).toBe(3);
    expect(reopened!.actionId).toBe(signed.actionId);
    expect(reopened!.content).toEqual(content());
    expect(repository.activeByScope(scope()).map(proposal => proposal.id)).toEqual([created.proposal.id]);

    // Il retry dopo il riavvio è lo stesso replay: nessuna seconda callback.
    let callsAfterReopen = 0;
    const replay = repository.sign(
      { scope: scope(), id: created.proposal.id, version: 2, anchor: anchor() },
      () => { callsAfterReopen += 1; return enqueue('mai chiamata'); },
    );
    expect(replay.replayed).toBe(true);
    expect(replay.actionId).toBe(signed.actionId);
    expect(callsAfterReopen).toBe(0);
    expect(pendingCount()).toBe(1);
  });

  it('lo stesso intento restituisce la riga esistente anche se rifiutata o firmata, senza toccarne il contenuto', () => {
    const first = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'Piano di rientro — debito/PIL',
      content: content(), actor: 'tesoro',
    });
    const rejected = repository.decide({
      scope: scope(), id: first.proposal.id, version: 1, anchor: anchor(), decision: 'reject', actor: PLAYER,
    });
    const repeated = repository.create({
      scope: scope(), anchor: anchor({ turn: 5, date: '2000-06-01' }),
      intentKey: 'piano   di rientro debito pil',
      content: content({ title: 'Titolo diverso', action: 'Testo diverso' }), actor: 'tesoro',
    });
    expect(repeated.created).toBe(false);
    expect(repeated.proposal.id).toBe(first.proposal.id);
    expect(repeated.proposal.status).toBe('rejected');
    expect(repeated.proposal.version).toBe(rejected.version);
    expect(repeated.proposal.content).toEqual(content());
    expect(repeated.proposal.anchor).toEqual(anchor());

    const signedFirst = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'seconda proposta', content: content({ title: 'Seconda' }),
    });
    repository.decide({ scope: scope(), id: signedFirst.proposal.id, version: 1, anchor: anchor(), decision: 'approve' });
    repository.sign({ scope: scope(), id: signedFirst.proposal.id, version: 2, anchor: anchor() }, enqueue);
    const signedRepeat = repository.create({
      scope: scope(), anchor: anchor({ turn: 9, date: '2000-09-01' }),
      intentKey: 'seconda proposta', content: content({ title: 'Cambiata' }),
    });
    expect(signedRepeat.created).toBe(false);
    expect(signedRepeat.proposal.id).toBe(signedFirst.proposal.id);
    expect(signedRepeat.proposal.status).toBe('signed');
    expect(signedRepeat.proposal.content.title).toBe('Seconda');
  });

  it('partite, rami, sedie e mandati sono scope isolati', () => {
    const otherGame = `game-${randomUUID()}`;
    seedGame(otherGame);
    const scopes: CouncilProposalScope[] = [
      scope(),
      scope({ branchId: randomUUID() }),
      scope({ seat: 'lavori' }),
      scope({ mandate: 'tesoro@ITA:opposizione' }),
      scope({ gameId: otherGame }),
      scope({ branchId: null }),
    ];
    const created = scopes.map((entry, index) => repository.create({
      scope: entry, anchor: anchor(), intentKey: 'piano di rientro',
      content: content({ title: `Proposta ${index + 1}` }), actor: entry.seat,
    }).proposal);
    expect(new Set(created.map(proposal => proposal.id)).size).toBe(scopes.length);

    scopes.forEach((entry, index) => {
      expect(repository.findById(entry, created[index].id)?.id).toBe(created[index].id);
      for (const other of scopes) {
        if (other === entry) continue;
        expect(repository.findById(other, created[index].id)).toBeNull();
        expect(repository.activeByScope(other).map(proposal => proposal.id)).not.toContain(created[index].id);
      }
    });
    // `null` è il ramo legacy privato: `''` è lo stesso scope, non un quinto ramo.
    expect(repository.findById(scope({ branchId: '' }), created[5].id)?.id).toBe(created[5].id);
    expect(repository.findById(scope(), created[5].id)).toBeNull();
    expect(repository.activeByScope(scope()).length).toBe(1);
  });

  it('una versione stantia non modifica, non approva e non firma', () => {
    const created = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'piano di rientro', content: content(),
    });
    const approveNow = () => repository.decide({
      scope: scope(), id: created.proposal.id, version: 1, anchor: anchor(), decision: 'approve',
    });
    expect(approveNow().version).toBe(2);
    expect(codeOf(() => repository.decide({
      scope: scope(), id: created.proposal.id, version: 1, anchor: anchor(),
      decision: 'modify', content: content({ title: 'Tardiva' }),
    }))).toBe('stale_version');
    // Un retry esatto dell'approvazione è idempotente; la stessa versione con un
    // anchor diverso è invece una richiesta ritardata e resta un conflitto.
    expect(approveNow().version).toBe(2);
    expect(codeOf(() => repository.decide({
      scope: scope(), id: created.proposal.id, version: 1,
      anchor: anchor({ turn: 2, date: '2000-02-01' }), decision: 'approve',
    }))).toBe('stale_version');
    expect(codeOf(() => repository.sign(
      { scope: scope(), id: created.proposal.id, version: 1, anchor: anchor() }, enqueue,
    ))).toBe('stale_version');
    expect(repository.findById(scope(), created.proposal.id)!.version).toBe(2);
    expect(repository.findById(scope(), created.proposal.id)!.content.title).toBe(content().title);
    expect(pendingCount()).toBe(0);
  });

  it('firma ripetuta: stesso id, callback una sola volta, replay solo con versione e anchor esatti', () => {
    const created = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'piano di rientro', content: content(),
    });
    repository.decide({ scope: scope(), id: created.proposal.id, version: 1, anchor: anchor(), decision: 'approve' });
    let calls = 0;
    const first = repository.sign(
      { scope: scope(), id: created.proposal.id, version: 2, anchor: anchor() },
      text => { calls += 1; return enqueue(text); },
    );
    const replay = repository.sign(
      { scope: scope(), id: created.proposal.id, version: 2, anchor: anchor() },
      () => { calls += 1; return enqueue('mai chiamata'); },
    );
    expect(replay.replayed).toBe(true);
    expect(replay.actionId).toBe(first.actionId);
    expect(replay.proposal.version).toBe(3);
    expect(calls).toBe(1);
    expect(pendingCount()).toBe(1);

    // Stessa versione pre-firma ma anchor diverso: payload diverso → conflitto.
    expect(codeOf(() => repository.sign(
      { scope: scope(), id: created.proposal.id, version: 2, anchor: anchor({ turn: 2, date: '2000-02-01' }) },
      () => { calls += 1; return enqueue('diversa'); },
    ))).toBe('already_signed');
    // Versione corrente (dopo la firma): non è un replay.
    expect(codeOf(() => repository.sign(
      { scope: scope(), id: created.proposal.id, version: 3, anchor: anchor() }, enqueue,
    ))).toBe('already_signed');
    expect(calls).toBe(1);
    expect(pendingCount()).toBe(1);
    expect(journalRow(created.proposal.id).action_id).toBe(first.actionId);
  });

  it('callback di coda che fallisce: registro immutato e nessuna scrittura parziale', () => {
    const created = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'piano di rientro', content: content(),
    });
    repository.decide({ scope: scope(), id: created.proposal.id, version: 1, anchor: anchor(), decision: 'approve' });
    const before = journalRow(created.proposal.id);

    expect(() => repository.sign(
      { scope: scope(), id: created.proposal.id, version: 2, anchor: anchor() },
      text => { enqueue(text); throw new Error('coda non disponibile'); },
    )).toThrow('coda non disponibile');
    expect(pendingCount()).toBe(0);
    expect(journalRow(created.proposal.id)).toEqual(before);
    expect(repository.findById(scope(), created.proposal.id)!.status).toBe('approved');

    // Un secondo tentativo pulito riesce: la transazione fallita non ha lasciato stato.
    const signed = repository.sign(
      { scope: scope(), id: created.proposal.id, version: 2, anchor: anchor() }, enqueue,
    );
    expect(signed.proposal.status).toBe('signed');
    expect(pendingCount()).toBe(1);
  });

  it('se fallisce l’aggiornamento del registro dopo la coda, ogni scrittura della callback viene annullata', async () => {
    // Questo test prova la proprietà transazionale del repository, non
    // l'adapter: Task 2 usa `session.queueAction` e il journal resta l'unica
    // autorità di replay. La ricevuta qui simula una scrittura SQLite qualsiasi
    // fatta dalla callback e deve tornare indietro con il registro.
    const { gameRepository } = await import('../src/repositories/game.repository');
    const created = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'piano di rientro', content: content(),
    });
    repository.decide({ scope: scope(), id: created.proposal.id, version: 1, anchor: anchor(), decision: 'approve' });
    const requestKey = `council-sign-${randomUUID()}`;
    const signWithReceipt = () => repository.sign(
      { scope: scope(), id: created.proposal.id, version: 2, anchor: anchor() },
      text => gameRepository.acceptActionSignature(
        gameId,
        requestKey,
        { text },
        () => {
          const id = randomUUID();
          db.prepare(`
            INSERT INTO pending_actions (id, game_id, text, created_at, status, delivery_status, execution_status)
            VALUES (?, ?, ?, ?, 'pending', 'queued', 'not_started')
          `).run(id, gameId, text, '2000-01-01T00:00:00.000Z');
          return { id };
        },
      ),
    );
    db.exec(`CREATE TEMP TRIGGER fail_council_sign BEFORE UPDATE ON council_proposals
             WHEN NEW.status = 'signed'
             BEGIN SELECT RAISE(ABORT, 'fault journal'); END`);
    try {
      expect(signWithReceipt).toThrow(/fault journal/);
      expect(pendingCount()).toBe(0);
      expect(db.prepare('SELECT count(*) AS n FROM action_signature_receipts WHERE game_id = ?').get(gameId).n).toBe(0);
      expect(repository.findById(scope(), created.proposal.id)!.status).toBe('approved');
      expect(repository.findById(scope(), created.proposal.id)!.actionId).toBeNull();
    } finally {
      db.exec('DROP TRIGGER fail_council_sign');
    }
  });

  it('dopo l’archivio lo stesso intento rinasce con un ID nuovo e il vecchio resta archiviato', () => {
    const old = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'piano di rientro', content: content({ title: 'Vecchia' }),
    });
    expect(repository.archiveScope(gameId, branchId)).toBe(1);

    const fresh = repository.create({
      scope: scope(), anchor: anchor({ turn: 3, date: '2000-03-01' }),
      intentKey: 'piano di rientro', content: content({ title: 'Nuova' }),
    });
    expect(fresh.created).toBe(true);
    expect(fresh.proposal.id).not.toBe(old.proposal.id);
    expect(fresh.proposal.intentKey).toBe('piano di rientro');
    expect(fresh.proposal.status).toBe('proposed');
    expect(fresh.proposal.version).toBe(1);

    // Il vecchio ID non è più aggiornabile né firmabile: l'archivio resta una barriera.
    expect(repository.findById(scope(), old.proposal.id)).toBeNull();
    expect(journalRow(old.proposal.id).archived_at).toBeTruthy();
    expect(journalRow(fresh.proposal.id).archived_at).toBeNull();
    expect(codeOf(() => repository.decide({
      scope: scope(), id: old.proposal.id, version: 1, anchor: anchor(), decision: 'approve',
    }))).toBe('archived');
    expect(codeOf(() => repository.sign(
      { scope: scope(), id: old.proposal.id, version: 1, anchor: anchor() }, enqueue,
    ))).toBe('archived');
    expect(repository.activeByScope(scope()).map(proposal => proposal.id)).toEqual([fresh.proposal.id]);

    // La nuova riga segue il ciclo normale, indipendente dalla vecchia.
    const approved = repository.decide({
      scope: scope(), id: fresh.proposal.id, version: 1, anchor: anchor({ turn: 3, date: '2000-03-01' }),
      decision: 'approve',
    });
    const signed = repository.sign(
      { scope: scope(), id: fresh.proposal.id, version: approved.version, anchor: approved.anchor }, enqueue,
    );
    expect(signed.proposal.status).toBe('signed');
    expect(journalRow(old.proposal.id).status).toBe('proposed');
    expect(journalRow(old.proposal.id).action_id).toBeNull();
  });

  it('archivio: le righe spariscono dalle letture attive e le scritture ritardate sono rifiutate', () => {
    const first = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'primo intento', content: content({ title: 'Primo' }),
    });
    const second = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'secondo intento', content: content({ title: 'Secondo' }),
    });
    expect(repository.archiveScope(gameId, branchId)).toBe(2);
    expect(repository.archiveScope(gameId, branchId)).toBe(0);

    expect(repository.findById(scope(), first.proposal.id)).toBeNull();
    expect(repository.activeByScope(scope())).toEqual([]);
    expect(journalRow(first.proposal.id).archived_at).toBeTruthy();

    expect(codeOf(() => repository.decide({
      scope: scope(), id: first.proposal.id, version: 1, anchor: anchor(), decision: 'approve',
    }))).toBe('archived');
    expect(codeOf(() => repository.sign(
      { scope: scope(), id: second.proposal.id, version: 1, anchor: anchor() }, enqueue,
    ))).toBe('archived');
    // Dopo il ripristino lo stesso intento rinasce con un ID nuovo; il vecchio
    // resta archiviato e non viene resuscitato.
    const sameIntent = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'primo intento', content: content({ title: 'Rinata' }),
    });
    expect(sameIntent.created).toBe(true);
    expect(sameIntent.proposal.id).not.toBe(first.proposal.id);
    expect(journalRow(first.proposal.id).archived_at).toBeTruthy();
    expect(pendingCount()).toBe(0);

    // Un intento nuovo nello stesso ramo dopo il ripristino nasce normalmente.
    const after = repository.create({
      scope: scope(), anchor: anchor({ turn: 3, date: '2000-03-01' }),
      intentKey: 'intento successivo', content: content({ title: 'Dopo' }),
    });
    expect(after.created).toBe(true);
    expect(repository.activeByScope(scope()).map(proposal => proposal.id))
      .toEqual([after.proposal.id, sameIntent.proposal.id]);
  });

  it('transizioni incompatibili: niente approvazione doppia, firma solo da approvata, rifiutata non si firma', () => {
    const approved = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'da approvare', content: content(),
    });
    repository.decide({ scope: scope(), id: approved.proposal.id, version: 1, anchor: anchor(), decision: 'approve' });
    expect(codeOf(() => repository.decide({
      scope: scope(), id: approved.proposal.id, version: 2, anchor: anchor(), decision: 'approve',
    }))).toBe('invalid_transition');

    const proposed = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'solo proposta', content: content({ title: 'Proposta' }),
    });
    expect(codeOf(() => repository.sign(
      { scope: scope(), id: proposed.proposal.id, version: 1, anchor: anchor() }, enqueue,
    ))).toBe('invalid_transition');
    expect(codeOf(() => repository.decide({
      scope: scope(), id: proposed.proposal.id, version: 1, anchor: anchor(),
      decision: 'approve', content: content(),
    }))).toBe('content_not_allowed');

    const rejected = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'rifiutata', content: content({ title: 'Rifiutata' }),
    });
    repository.decide({ scope: scope(), id: rejected.proposal.id, version: 1, anchor: anchor(), decision: 'reject' });
    expect(codeOf(() => repository.sign(
      { scope: scope(), id: rejected.proposal.id, version: 2, anchor: anchor() }, enqueue,
    ))).toBe('invalid_transition');
    expect(codeOf(() => repository.decide({
      scope: scope(), id: rejected.proposal.id, version: 2, anchor: anchor(),
      decision: 'modify', content: content(),
    }))).toBe('invalid_transition');
    expect(pendingCount()).toBe(0);
  });

  it('retry di decide: stessa versione, anchor e contenuto sono idempotenti; un payload diverso è un conflitto senza scritture', () => {
    const created = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'retry decide', content: content(),
    });
    const approved = repository.decide({
      scope: scope(), id: created.proposal.id, version: 1, anchor: anchor(), decision: 'approve',
    });
    const afterApprove = journalRow(created.proposal.id);

    // Il retry della stessa approvazione non riscrive la riga né cambia versione.
    const retriedApprove = repository.decide({
      scope: scope(), id: created.proposal.id, version: 1, anchor: anchor(), decision: 'approve',
    });
    expect(retriedApprove.status).toBe('approved');
    expect(retriedApprove.version).toBe(approved.version);
    expect(retriedApprove.changedBy).toBe(approved.changedBy);
    expect(journalRow(created.proposal.id)).toEqual(afterApprove);

    // Stessa versione pre-transizione ma anchor diverso: conflitto formale, stato invariato.
    expect(codeOf(() => repository.decide({
      scope: scope(), id: created.proposal.id, version: 1,
      anchor: anchor({ turn: 2, date: '2000-02-01' }), decision: 'approve',
    }))).toBe('stale_version');
    expect(journalRow(created.proposal.id)).toEqual(afterApprove);

    // La modifica ripetuta con lo stesso contenuto è idempotente; con un testo
    // diverso è un conflitto e non sovrascrive silenziosamente.
    const editedContent = content({ action: 'Il Tesoro prepara il piano entro giugno.' });
    const modified = repository.decide({
      scope: scope(), id: created.proposal.id, version: 2,
      anchor: anchor({ turn: 2, date: '2000-02-01' }), decision: 'modify', content: editedContent,
    });
    const afterModify = journalRow(created.proposal.id);
    const retriedModify = repository.decide({
      scope: scope(), id: created.proposal.id, version: 2,
      anchor: anchor({ turn: 2, date: '2000-02-01' }), decision: 'modify', content: editedContent,
    });
    expect(retriedModify.version).toBe(modified.version);
    expect(retriedModify.content.action).toBe(editedContent.action);
    expect(journalRow(created.proposal.id)).toEqual(afterModify);
    expect(codeOf(() => repository.decide({
      scope: scope(), id: created.proposal.id, version: 2,
      anchor: anchor({ turn: 2, date: '2000-02-01' }), decision: 'modify',
      content: content({ action: 'Testo diverso non richiesto.' }),
    }))).toBe('stale_version');
    expect(journalRow(created.proposal.id)).toEqual(afterModify);

    // Anche il rifiuto ripetuto è idempotente; usare la versione corrente è un conflitto.
    const rejected = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'retry reject', content: content({ title: 'Rifiuto' }),
    });
    repository.decide({
      scope: scope(), id: rejected.proposal.id, version: 1, anchor: anchor(), decision: 'reject',
    });
    const afterReject = journalRow(rejected.proposal.id);
    expect(repository.decide({
      scope: scope(), id: rejected.proposal.id, version: 1, anchor: anchor(), decision: 'reject',
    }).status).toBe('rejected');
    expect(journalRow(rejected.proposal.id)).toEqual(afterReject);
    // La versione corrente non è un retry: la transizione non è più compatibile.
    expect(codeOf(() => repository.decide({
      scope: scope(), id: rejected.proposal.id, version: 2, anchor: anchor(), decision: 'reject',
    }))).toBe('invalid_transition');
    // Stessa versione pre-transizione ma anchor diverso: conflitto di versione.
    expect(codeOf(() => repository.decide({
      scope: scope(), id: rejected.proposal.id, version: 1,
      anchor: anchor({ turn: 2, date: '2000-02-01' }), decision: 'reject',
    }))).toBe('stale_version');
    expect(journalRow(rejected.proposal.id)).toEqual(afterReject);
  });

  it('un ordine non può essere collegato a due proposte: la callback in conflitto annulla coda e registro', () => {
    const first = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'prima firmata', content: content({ title: 'Prima' }),
    });
    repository.decide({ scope: scope(), id: first.proposal.id, version: 1, anchor: anchor(), decision: 'approve' });
    const signedFirst = repository.sign(
      { scope: scope(), id: first.proposal.id, version: 2, anchor: anchor() }, enqueue,
    );

    const second = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'seconda firmata', content: content({ title: 'Seconda' }),
    });
    repository.decide({ scope: scope(), id: second.proposal.id, version: 1, anchor: anchor(), decision: 'approve' });
    const before = journalRow(second.proposal.id);
    const pendingBefore = pendingCount();

    // La callback scrive una riga di coda parziale e restituisce un ID già
    // collegato: il vincolo una-proposta-per-ordine deve annullare entrambe.
    expect(codeOf(() => repository.sign(
      { scope: scope(), id: second.proposal.id, version: 2, anchor: anchor() },
      text => {
        db.prepare(`
          INSERT INTO pending_actions (id, game_id, text, created_at, status, delivery_status, execution_status)
          VALUES (?, ?, ?, ?, 'pending', 'queued', 'not_started')
        `).run(randomUUID(), gameId, text, '2000-01-01T00:00:00.000Z');
        return { id: signedFirst.actionId };
      },
    ))).toBe('duplicate_action');
    expect(pendingCount()).toBe(pendingBefore);
    expect(journalRow(second.proposal.id)).toEqual(before);
    expect(journalRow(second.proposal.id).action_id).toBeNull();
    expect(repository.findById(scope(), second.proposal.id)!.status).toBe('approved');

    // Un ID nuovo e non collegato firma normalmente.
    const signedSecond = repository.sign(
      { scope: scope(), id: second.proposal.id, version: 2, anchor: anchor() }, enqueue,
    );
    expect(signedSecond.proposal.status).toBe('signed');
    expect(signedSecond.actionId).not.toBe(signedFirst.actionId);
    expect(pendingCount()).toBe(pendingBefore + 1);
  });

  it('la firma controlla l’anchor prima della transizione: una richiesta arretrata è stale_anchor', () => {
    const created = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'anchor prima', content: content(),
    });
    const stale = anchor({ turn: 0, date: '1999-12-31', worldRevision: 1 });
    expect(codeOf(() => repository.sign(
      { scope: scope(), id: created.proposal.id, version: 1, anchor: stale }, enqueue,
    ))).toBe('stale_anchor');

    const approved = repository.decide({
      scope: scope(), id: created.proposal.id, version: 1, anchor: anchor(), decision: 'approve',
    });
    expect(codeOf(() => repository.sign(
      { scope: scope(), id: created.proposal.id, version: approved.version, anchor: stale }, enqueue,
    ))).toBe('stale_anchor');
    expect(pendingCount()).toBe(0);
    expect(repository.findById(scope(), created.proposal.id)!.status).toBe('approved');
  });

  it('ramo futuro: una modifica dopo l’approvazione resta una bozza approvata e usa l’anchor nuovo', () => {
    const created = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'bozza modificabile', content: content(),
    });
    repository.decide({ scope: scope(), id: created.proposal.id, version: 1, anchor: anchor(), decision: 'approve' });
    const future = repository.decide({
      scope: scope(), id: created.proposal.id, version: 2,
      anchor: anchor({ turn: 4, date: '2000-04-01', worldRevision: 9 }),
      decision: 'modify', content: content({ action: 'Testo corretto dal Presidente.' }), actor: PLAYER,
    });
    expect(future.status).toBe('approved');
    expect(future.version).toBe(3);
    expect(future.changedBy).toBe(PLAYER);
    expect(future.changedDate).toBe('2000-04-01');
    expect(future.anchor.worldRevision).toBe(9);
    expect(future.content.action).toBe('Testo corretto dal Presidente.');

    // Un anchor precedente all'ultima modifica è una richiesta ritardata.
    expect(codeOf(() => repository.decide({
      scope: scope(), id: created.proposal.id, version: 3, anchor: anchor({ turn: 3, date: '2000-03-01' }),
      decision: 'modify', content: content(),
    }))).toBe('stale_anchor');
    const signed = repository.sign(
      { scope: scope(), id: created.proposal.id, version: 3, anchor: anchor({ turn: 4, date: '2000-04-01', worldRevision: 9 }) },
      enqueue,
    );
    expect(signed.proposal.status).toBe('signed');
    expect(signed.proposal.changedDate).toBe('2000-04-01');
  });

  it('letture e scritture fuori scope non rivelano né modificano la riga', () => {
    const created = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'isolata', content: content(),
    });
    const other = scope({ seat: 'guerra' });
    expect(repository.findById(other, created.proposal.id)).toBeNull();
    expect(codeOf(() => repository.decide({
      scope: other, id: created.proposal.id, version: 1, anchor: anchor(), decision: 'approve',
    }))).toBe('not_found');
    expect(codeOf(() => repository.sign(
      { scope: other, id: created.proposal.id, version: 1, anchor: anchor() }, enqueue,
    ))).toBe('not_found');
    expect(repository.findById(scope(), created.proposal.id)!.status).toBe('proposed');
    expect(pendingCount()).toBe(0);
  });

  it('findSignedByActionId legge la ricevuta anche archiviata, senza riattivarla', () => {
    const created = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'preparazione del Tesoro', content: content(),
    });
    const approved = repository.decide({
      scope: scope(), id: created.proposal.id, version: 1, anchor: anchor(), decision: 'approve',
    });
    const signed = repository.sign(
      { scope: scope(), id: created.proposal.id, version: approved.version, anchor: anchor() }, enqueue,
    );

    // Identità già unica: la partita e l'ID dell'ordine bastano.
    expect(repository.findSignedByActionId(gameId, signed.actionId)?.id).toBe(created.proposal.id);
    expect(repository.findSignedByActionId(gameId, signed.actionId)?.scope.branchId).toBe(branchId);
    expect(repository.findSignedByActionId(gameId, signed.actionId)?.actionId).toBe(signed.actionId);
    // Un'altra partita, un ID ignoto o un ID vuoto non hanno alcuna ricevuta.
    expect(repository.findSignedByActionId(`altro-${randomUUID()}`, signed.actionId)).toBeNull();
    expect(repository.findSignedByActionId(gameId, `ignoto-${randomUUID()}`)).toBeNull();
    expect(repository.findSignedByActionId(gameId, '   ')).toBeNull();

    // Una proposta approvata ma non firmata non è una ricevuta.
    const draftBranch = randomUUID();
    const draft = repository.create({
      scope: scope({ branchId: draftBranch, seat: 'lavori' }), anchor: anchor(),
      intentKey: 'bozza del Tesoro', content: content({ title: 'Bozza' }),
    });
    const approvedDraft = repository.decide({
      scope: scope({ branchId: draftBranch, seat: 'lavori' }), id: draft.proposal.id,
      version: 1, anchor: anchor(), decision: 'approve',
    });
    expect(repository.findSignedByActionId(gameId, approvedDraft.id)).toBeNull();

    // L'archivio del ripristino nasconde la revisione, non la ricevuta; e non
    // riattiva nulla.
    expect(repository.archiveScope(gameId, branchId)).toBe(1);
    expect(repository.findById(scope(), created.proposal.id)).toBeNull();
    expect(repository.activeByScope(scope())).toEqual([]);
    expect(repository.findSignedByActionId(gameId, signed.actionId)?.content).toEqual(content());
    expect(journalRow(created.proposal.id).archived_at).toBeTruthy();
    expect(journalRow(created.proposal.id).status).toBe('signed');
  });

  it('activeByScope è limitato, più recente prima, e non inventa righe', () => {
    const older = repository.create({
      scope: scope(), anchor: anchor(), intentKey: 'vecchia', content: content({ title: 'Vecchia' }),
    });
    const newer = repository.create({
      scope: scope(), anchor: anchor({ turn: 2, date: '2000-02-01' }),
      intentKey: 'nuova', content: content({ title: 'Nuova' }),
    });
    expect(repository.activeByScope(scope(), 1).map(proposal => proposal.id)).toEqual([newer.proposal.id]);
    expect(repository.activeByScope(scope(), 50).map(proposal => proposal.id)).toEqual([newer.proposal.id, older.proposal.id]);
    expect(repository.activeByScope(scope({ branchId: randomUUID() }))).toEqual([]);
  });
});
