/**
 * P0.1b — Il confine della risposta del Governo.
 * ==============================================
 * Il modello del ministro può rispondere con un involucro tecnico
 * `{"message":"…"}` invece della prosa nativa del protocollo di Governo. Quella
 * forma non è un intervento: non deve arrivare allo stream, alla cronologia
 * salvata (JEV) né alla Tavola. La prosa nativa e le direttive validate
 * (`decision`, `tavola`, `consiglio`) restano invece intatte: il confine non è
 * un filtro sulla punteggiatura del giocatore né un secondo protocollo.
 *
 * I test usano la rotta vera (`advisor.routes`) e la sessione vera: si sostituisce
 * solo la generazione del provider (`gameController.getAdvisor*WithPrompts`).
 * Nessun provider reale, nessun DB operativo: SQLite in `os.tmpdir()`.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http, { type Server } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MinisterMemoryScope } from '../src/core/government/MinisterMemory';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'minister-reply-envelope-'));
const originalDbPath = process.env.OPEN_PAX_DB_PATH;
const originalJev = process.env.JEV_MEMORY_ENABLED;
process.env.OPEN_PAX_DB_PATH = path.join(directory, 'test.sqlite');
process.env.JEV_MEMORY_ENABLED = 'true';

const decision = '```decision\n' + JSON.stringify({
  op: 'update-proposal',
  changes: [{
    label: 'Debito', kind: 'allocation', sharePct: 40, source: 'minister', status: 'proposed',
  }],
}) + '\n```';
const cleanProse = 'Il Tesoro è prudente sull’avanzo.';
const cleanReply = `${cleanProse}\n\n${decision}`;

/** Un involucro genuino: solo `message` può diventare discorso. */
function envelope(message: string): string {
  return JSON.stringify({ message });
}

const provider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate() { throw new Error('Unexpected provider generation'); },
  async stream() { throw new Error('Unexpected provider stream'); },
  clearCache() {},
};
let db: any;
let session: any;
let server: Server;
let url: string;
let scope: MinisterMemoryScope;
let jevMemory: typeof import('../src/repositories/jev-memory.repository').jevMemoryRepository;

function post(stream: boolean, message = 'Confrontiamo le coperture.') {
  return fetch(url + (stream ? '/stream' : ''), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, history: [] }),
  });
}

/** Il provider risponde con il testo dato; la sessione e la rotta restano vere. */
function providerSays(raw: string): void {
  vi.spyOn((session as any).gameController, 'getAdvisorWithPrompts').mockResolvedValue(raw);
  vi.spyOn((session as any).gameController, 'getAdvisorStreamWithPrompts')
    .mockImplementation(async (_gameData: unknown, _message: string, _history: unknown[], onToken: (chars: number) => void) => {
      onToken(raw.length);
      return raw;
    });
}

function savedTexts(): string[] {
  return jevMemory.listMemory({ kind: 'minister', ...scope }).map(record => record.text);
}

beforeAll(async () => {
  const database = await import('../src/database');
  db = database.default;
  database.initDatabase();
  const repositories = await import('../src/repositories');
  jevMemory = (await import('../src/repositories/jev-memory.repository')).jevMemoryRepository;
  repositories.worldRepository.createWithRegions(
    { id: 'envelope-world', name: 'Envelope World', description: '', startDate: '1951-01-01', basePrompt: 'Test', historicalAccuracy: 0.8 },
    [{ id: 'envelope-world-ITA', name: 'Italia', color: '#112233', owner: 'ITA', population: 47_000_000, gdp: 2400, militaryPower: 110, flag: 'ITA', coastal: true, borders: [], objects: [] }],
  );
  const { initSessionRegistry } = await import('../src/session-registry');
  ({ session } = initSessionRegistry(provider).createSession('envelope-world', 'Player', 'envelope-world-ITA', '#112233'));
  repositories.gameRepository.ensureMainBranch(session.id);
  const { mandateFor } = await import('../src/core/government/MinisterMemory');
  scope = {
    gameId: session.id, branchId: session.fenceContext().branchId, seat: 'tesoro',
    mandate: mandateFor('tesoro', session.getGovernment(), session.getPlayer()?.polityId ?? null),
  };
  const { registerAdvisorRoutes } = await import('../src/routes/games/advisor.routes');
  const app = express();
  app.use(express.json());
  const router = express.Router();
  registerAdvisorRoutes(router);
  app.use('/api/games', router);
  server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as any).port}/api/games/${session.id}/government/minister/tesoro`;
});

beforeEach(() => {
  db.prepare('DELETE FROM minister_memory WHERE game_id = ?').run(session.id);
  db.prepare('DELETE FROM jev_memory WHERE game_id = ?').run(session.id);
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => {
  server?.closeAllConnections();
  if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  if (db?.open) db.close();
  if (originalDbPath === undefined) delete process.env.OPEN_PAX_DB_PATH; else process.env.OPEN_PAX_DB_PATH = originalDbPath;
  if (originalJev === undefined) delete process.env.JEV_MEMORY_ENABLED; else process.env.JEV_MEMORY_ENABLED = originalJev;
  fs.rmSync(directory, { recursive: true, force: true });
});

describe('P0.1b non-streaming minister reply boundary', () => {
  it('publishes the message of a genuine envelope with its valid decision directive', async () => {
    providerSays(envelope(`Il Tesoro è prudente sull’avanzo.\n\n${decision}`));
    const response = await post(false);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.reply).toBe(cleanReply);
    expect(body.reply).not.toContain('{"message"');
    expect(savedTexts().some(text => text.includes(cleanProse))).toBe(true);
    for (const text of savedTexts()) expect(text).not.toContain('{"message"');
  });

  it('recovers only the complete sentence of a partial message, never the technical remainder', async () => {
    providerSays('{"message":"Il Tesoro è prudente sull’avanzo. Il resto è tagliato');
    const response = await post(false);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.reply).toBe(cleanProse);
    for (const text of savedTexts()) expect(text).not.toContain('tagliato');
  });

  it('validates a council_issue carried inside the envelope instead of hiding it in prose', async () => {
    const issue = {
      title: 'Coperture dei porti', question: 'Verifichiamo le coperture?',
      suggestedMinisters: ['tesoro'], basis: 'story',
    };
    const message = `${cleanProse}\n\n\`\`\`council_issue\n${JSON.stringify(issue)}\n\`\`\``;
    providerSays(envelope(message));
    const response = await post(false);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.reply).toBe(cleanProse);
    expect(body.reply).not.toContain('council_issue');
    expect(body.issues).toHaveLength(1);
    expect(body.issues[0].title).toBe('Coperture dei porti');
    for (const saved of savedTexts()) expect(saved).not.toContain('{"message"');
  });

  it('normalizes a genuine envelope introduced by a short provider prefix', async () => {
    providerSays(`Ecco la replica: ${envelope(cleanProse)}`);
    const response = await post(false);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.reply).toBe(cleanProse);
    expect(body.reply).not.toContain('{"message"');
    expect(body.reply).not.toContain('Ecco la replica');
  });

  it('keeps a native decision block written outside the envelope instead of discarding it', async () => {
    providerSays(`${envelope(cleanProse)}\n\n${decision}`);
    const response = await post(false);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.reply).toBe(cleanReply);
    expect(body.reply).not.toContain('{"message"');
    expect(savedTexts().some(text => text.includes(decision))).toBe(true);
  });

  it('leaves ordinary native prose with a valid decision block byte-for-byte intact', async () => {
    providerSays(`${cleanProse}\n\n${decision}`);
    const response = await post(false);
    expect(response.status).toBe(200);
    expect((await response.json()).reply).toBe(cleanReply);
    expect(savedTexts().some(text => text.includes(cleanReply))).toBe(true);
  });

  it('does not apply the strict truncation guard to finished native prose', async () => {
    // La prosa nativa non è un involucro: nessun giudizio sulla punteggiatura,
    // nessuna rigenerazione e nessun errore per una frase senza punto finale.
    const native = 'Il Tesoro non spende l’avanzo senza una copertura chiara';
    providerSays(native);
    const response = await post(false);
    expect(response.status).toBe(200);
    expect((await response.json()).reply).toBe(native);
    expect(savedTexts().some(text => text.includes(native))).toBe(true);
  });

  it.each([
    ['a wrong shape', '{"reply":"Il Tesoro è prudente sull’avanzo."}'],
    ['a value without a complete sentence', '{"message":"Il Tesoro è prudente sull’avanzo, ma il resto"}'],
    ['a cut escape sequence', '{"message":"Il Tesoro è prudente sull’avanzo.\\u00'],
  ])('refuses %s with a safe Italian error and persists nothing', async (_label, raw) => {
    providerSays(raw);
    const response = await post(false);
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body).toMatchObject({ error: 'minister_unavailable', reason: 'unusable_reply', seat: 'tesoro' });
    expect(JSON.stringify(body)).not.toContain('Il Tesoro');
    expect(savedTexts()).toEqual([]);
  });
});

describe('P0.1b streaming minister reply boundary', () => {
  it('streams the sanitized message with its directive and saves the same public text', async () => {
    providerSays(envelope(`Il Tesoro è prudente sull’avanzo.\n\n${decision}`));
    const response = await post(true);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(cleanReply);
    expect(savedTexts().some(text => text.includes(cleanReply))).toBe(true);
  });

  it('keeps ordinary native prose (with a decision block) untouched through the stream', async () => {
    providerSays(`${cleanProse}\n\n${decision}`);
    const response = await post(true);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(cleanReply);
  });

  it('recovers a partial envelope as complete prose, without raw JSON or directives', async () => {
    providerSays('{"message":"Il Tesoro è prudente sull’avanzo.\\n\\n```decision\\n{\\"op\\":\\"update-proposal\\"');
    const response = await post(true);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toBe(cleanProse);
    for (const saved of savedTexts()) {
      expect(saved).not.toContain('{"message"');
      expect(saved).not.toContain('```decision');
    }
  });

  it('answers an unusable envelope with one bounded Italian error and no saved exchange', async () => {
    providerSays('{"message":"Il Tesoro è prudente sull’avanzo, ma il resto');
    const response = await post(true);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: 'minister_unavailable', reason: 'unusable_reply', seat: 'tesoro' });
    expect(savedTexts()).toEqual([]);
  });
});

describe('P0.1b native directives and technical remnants', () => {
  const datedDecision = '```decision\n' + JSON.stringify({
    op: 'update-proposal',
    changes: [{ label: 'Debito.', kind: 'allocation', sharePct: 40, source: 'minister', status: 'proposed' }],
  }) + '\n```';

  it('keeps a native reply that opens with a complete decision directive byte-for-byte', async () => {
    const native = `${decision}\n\n${cleanProse}`;
    providerSays(native);
    const response = await post(false);
    expect(response.status).toBe(200);
    expect((await response.json()).reply).toBe(native);
    expect(savedTexts().some(text => text.includes(native))).toBe(true);
  });

  it('keeps a native directive-only reply byte-for-byte', async () => {
    providerSays(decision);
    const response = await post(false);
    expect(response.status).toBe(200);
    expect((await response.json()).reply).toBe(decision);
  });

  it('does not append a directive written inside a clipped envelope', async () => {
    // Involucro tagliato: la direttiva è ancora dentro la stringa JSON, non
    // fuori. Non è una direttiva esterna e non va applicata né mostrata.
    const raw = JSON.stringify({ message: `${cleanProse}\n\n${datedDecision}` }).slice(0, -2);
    providerSays(raw);
    const response = await post(false);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.reply).toBe(cleanProse);
    expect(body.reply).not.toContain('```');
    expect(body.reply).not.toContain('Debito.');
    expect(savedTexts().some(text => text.includes(cleanProse))).toBe(true);
    for (const text of savedTexts()) expect(text).not.toContain('```decision');
  });

  it('keeps the external decision of a structurally closed but malformed envelope', async () => {
    // Involucro chiuso ma JSON non valido (virgola finale). La sua direttiva
    // interna resta dentro l'involucro e non si applica; la direttiva scritta
    // DOPO la chiusura è esterna e va conservata, senza testo tecnico.
    const malformed = `{"message":${JSON.stringify(`${cleanProse}\n\n${datedDecision}`)},}`;
    providerSays(`${malformed}\n\n${decision}`);
    const response = await post(false);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.reply).toBe(cleanReply);
    expect(body.reply.match(/```decision/g)).toHaveLength(1);
    expect(body.reply).not.toContain('{"message"');
    expect(body.reply).not.toContain('\\"');
    expect(savedTexts().some(text => text.includes(cleanReply))).toBe(true);
  });

  it('refuses a message polluted by an inline technical JSON fragment', async () => {
    providerSays(JSON.stringify({ message: `Il Tesoro è prudente sull’avanzo con {"tool":"x"} e chiude.` }));
    const response = await post(false);
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body).toMatchObject({ error: 'minister_unavailable', reason: 'unusable_reply', seat: 'tesoro' });
    expect(JSON.stringify(body)).not.toContain('tool');
    expect(savedTexts()).toEqual([]);
  });

  it('keeps ordinary quoted language inside a genuine envelope', async () => {
    const message = 'Il Tesoro ha detto "prudenza": nessun avanzo senza copertura.';
    providerSays(envelope(message));
    const response = await post(false);
    expect(response.status).toBe(200);
    expect((await response.json()).reply).toBe(message);
  });
});

describe('P0.1b minister opening boundary', () => {
  it('normalizes a genuine envelope in the greeting without dropping its metadata', async () => {
    vi.spyOn(session, 'getMinisterOpening').mockResolvedValue({ reply: envelope(cleanProse), source: 'llm' });
    const response = await fetch(`${url}/opening`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.reply).toBe(cleanProse);
    expect(body.source).toBe('llm');
  });

  it('answers an unreadable greeting with the same safe Italian error', async () => {
    vi.spyOn(session, 'getMinisterOpening').mockResolvedValue({ reply: '{"reply":"Il Tesoro è prudente."}', source: 'llm' });
    const response = await fetch(`${url}/opening`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
    });
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body).toMatchObject({ error: 'minister_unavailable', reason: 'unusable_reply', seat: 'tesoro' });
    expect(JSON.stringify(body)).not.toContain('Il Tesoro');
  });
});
