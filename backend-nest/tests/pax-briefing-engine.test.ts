/**
 * WS-CONSULENTE-PAX — Il briefing `pax` montato nei percorsi reali.
 *
 * Difende il montaggio (§5.5): una sola chiamata in `getAdvisor` e
 * `getAdvisorStream`, il secondo tentativo a temperatura più fredda, il
 * fallback senza schede narrative, l'AbortSignal che non ritenta, la memoria del
 * briefing precedente nel prompt, il percorso `legacy` intatto e la sessione
 * (`GameSession`) che non fonde le situazioni deterministiche ma salva la
 * memoria del turno.
 *
 * Design: `docs/superpowers/specs/2026-12-07-consulente-situazioni-stile-pax-design.md`
 * §5.5, §8bis D1/D3/D5/D6.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PromptEngine } from '../src/prompt-builder';
import { PAX_BRIEFING_SYSTEM, parsePaxBriefing, type PaxBriefingMemory } from '../src/core/government/PaxBriefing';
import { buildAdvisorSituations, parseAdvisorResponse, serializeAdvisorResponse } from '../src/core/government/AdvisorSituations';
import type { VerifiedWorldSnapshot } from '../src/core/government/VerifiedWorldSnapshot';
import { fenced, politicalFixture } from './helpers/politicalAdvisorFixture';

// Il database vero non si tocca: la sessione usa solo repository spiati.
const TEST_DB = path.join(os.tmpdir(), `world-story-pax-engine-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

// import dinamici in `beforeAll`: un `await` di primo livello non è tipizzabile
// con il modulo CommonJS del progetto (`npx tsc -p tsconfig.test.json`).
let gameRepository: typeof import('../src/repositories').gameRepository;
let GameSession: typeof import('../src/game-session').GameSession;

const PREVIOUS_ENGINE = process.env.ADVISOR_BRIEFING_ENGINE;

beforeAll(async () => {
  ({ gameRepository } = await import('../src/repositories'));
  ({ GameSession } = await import('../src/game-session'));
});

beforeEach(() => { process.env.ADVISOR_BRIEFING_ENGINE = 'pax'; });
afterEach(() => {
  if (PREVIOUS_ENGINE === undefined) delete process.env.ADVISOR_BRIEFING_ENGINE;
  else process.env.ADVISOR_BRIEFING_ENGINE = PREVIOUS_ENGINE;
  vi.restoreAllMocks();
  try { fs.unlinkSync(TEST_DB); } catch { /* il database di test può non esistere */ }
});

/** Mosse senza cifre e in prima persona plurale, come chiede il prompt. */
const MOVE_TITLES = ['Stringere la morsa', 'Convoca il Consiglio', 'Agire in silenzio', 'Cedere sul terreno', 'Radunare i fedeli'];
const MOVE_CONTENT = [
  'Convochiamo i responsabili della sicurezza e disponiamo un controllo fermo sulle strade della capitale.',
  'Inviamo un messaggio riservato ai governatori e chiediamo un rapporto immediato sulla situazione locale.',
  'Disponiamo una missione discreta presso la capitale alleata e ascoltiamo che cosa chiedono i loro ministri.',
];
const CARD_TITLES = ['Prevenire un colpo di Stato', 'Una minaccia che sale a est', 'La riforma che divide',
  'Il prestito che stringe', 'Un confine da sorvegliare', 'I sindacati alla porta',
  'La flotta che manca', 'Un alleato esitante', 'La stagione del raccolto', 'Il palazzo in silenzio'];
// Descrizioni distinte: due proposte con la stessa domanda vengono deduplicate.
const CARD_DESCRIPTIONS = [
  'Una fronda militare matura nella capitale e cerca appoggi tra i comandanti delle caserme.',
  'Le colonne di un vicino irrequieto si muovono oltre il confine e allarmano i governatori.',
  'La riforma tributaria divide la maggioranza e le piazze chiedono una correzione immediata.',
  'Il servizio del debito stringe il bilancio e i ministri cercano una via d’uscita onorevole.',
  'Una provincia di frontiera chiede più presidio mentre i contrabbandieri cambiano rotta.',
  'I sindacati preparano uno sciopero generale e attendono una risposta del palazzo.',
  // Oltre la sesta scheda: il briefing pax può superare il tetto di otto questioni
  // delle chat, e ogni scheda deve conservare la sua proposta di Consiglio.
  'La flotta manca di unità moderne e i comandi chiedono un piano di riarmo navale.',
  'Un alleato esita a rinnovare l’intesa e chiede garanzie politiche prima di firmare.',
  'La stagione del raccolto si avvicina e servono decisioni su manodopera e prezzi.',
  'Il palazzo tace e i ministri attendono un segnale sulla linea del governo.',
];

function paxCard(index: number, moves = 3) {
  return {
    title: CARD_TITLES[index % CARD_TITLES.length],
    description: CARD_DESCRIPTIONS[index % CARD_DESCRIPTIONS.length],
    kind: index % 2 ? 'opportunity' : 'problem',
    ministers: ['interno'],
    options: Array.from({ length: moves }, (_, move) => ({
      title: MOVE_TITLES[(index + move) % MOVE_TITLES.length],
      content: MOVE_CONTENT[(index + move) % MOVE_CONTENT.length],
    })),
  };
}

const INTRO = 'Eccellenza, il quadro richiede la vostra attenzione.';

function paxText(count = 6, moves = 3, intro = INTRO): string {
  return `${intro}\n\`\`\`pax_briefing\n${JSON.stringify({ intro, situations: Array.from({ length: count }, (_, index) => paxCard(index, moves)) })}\n\`\`\``;
}

/** Quello che `PromptEngine` consegna alla sessione: il testo già interpretato in
 *  blocchi `advisor_situation`/`council_issue` (il contratto reale di
 *  `getAdvisorWithPrompts`). */
function paxSerialized(snapshot: VerifiedWorldSnapshot, count = 6, moves = 3): string {
  return serializeAdvisorResponse(parsePaxBriefing(snapshot, paxText(count, moves)));
}

/** Un turno già giocato: serve la cronaca, che all'apertura non esiste ancora. */
function engineGame() {
  const f = politicalFixture();
  return { ...f, game: { ...f.game, results: [{
    id: 'r1', turn: 1, date: '2000-01-01',
    narration: 'La capitale osserva il nuovo governo con prudenza.',
    events: ['Un comizio disperso in piazza'],
  }] } };
}

describe('briefing pax nel motore', () => {
  it.each([false, true])('una sola chiamata, solo situazioni story (stream=%s)', async streaming => {
    const f = engineGame();
    type Call = { system: string; prompt: string; options?: Record<string, unknown> };
    const calls = new Map<string, Call[]>([['generate', []], ['stream', []]]);
    const generate = vi.fn(async (_mechanic: string, system: string, prompt: string, options?: Record<string, unknown>) => {
      calls.get('generate')!.push({ system, prompt, options });
      return { content: paxText() };
    });
    const stream = vi.fn(async (_mechanic: string, system: string, prompt: string, onToken: (chars: number) => void, options?: Record<string, unknown>) => {
      calls.get('stream')!.push({ system, prompt, options });
      onToken(1);
      return { content: paxText() };
    });
    const engine = new PromptEngine({ generate, stream } as never);
    const text = streaming
      ? await engine.getAdvisorStream(f.game as never, 'fammi il quadro', [], () => {})
      : await engine.getAdvisor(f.game as never, 'fammi il quadro');
    expect(generate.mock.calls.length + stream.mock.calls.length).toBe(1);
    const call = calls.get(streaming ? 'stream' : 'generate')![0];
    expect(call.system).toBe(PAX_BRIEFING_SYSTEM);
    expect(call.prompt).toContain('[Cronaca degli eventi]');
    expect(call.options).toMatchObject({ temperature: 0.7, maxTokens: 8000, singleAttempt: true });
    const parsed = parseAdvisorResponse(f.snapshot, text, 'president', { includeDeterministicSituations: false });
    expect(parsed.situations).toHaveLength(6);
    expect(parsed.situations.every(situation => situation.basis === 'story')).toBe(true);
    expect(parsed.situations.some(situation => situation.basis === 'signal')).toBe(false);
    expect(parsed.issues).toHaveLength(6);
  });

  it('formato sbagliato: un secondo tentativo a temperatura 0.4', async () => {
    const f = engineGame();
    let call = 0;
    const generate = vi.fn(async (..._args: unknown[]) => ({ content: ++call === 1
      ? 'Nessuna situazione: la risposta non contiene il blocco.'
      : paxText() }));
    const engine = new PromptEngine({ generate } as never);
    const text = await engine.getAdvisor(f.game as never, 'fammi il quadro');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[0][3]).toMatchObject({ temperature: 0.7 });
    expect(generate.mock.calls[1][3]).toMatchObject({ temperature: 0.4 });
    const parsed = parseAdvisorResponse(f.snapshot, text, 'president', { includeDeterministicSituations: false });
    expect(parsed.situations).toHaveLength(6);
    expect(parsed.situations.every(situation => situation.basis === 'story')).toBe(true);
  });

  it('due fallimenti: fallback senza terza chiamata e senza schede narrative', async () => {
    const f = engineGame();
    const generate = vi.fn(async () => ({ content: 'Risposta senza blocco pax_briefing.' }));
    const engine = new PromptEngine({ generate } as never);
    const text = await engine.getAdvisor(f.game as never, 'fammi il quadro');
    expect(generate).toHaveBeenCalledTimes(2);
    const parsed = parseAdvisorResponse(f.snapshot, text, 'president', { includeDeterministicSituations: false });
    expect(parsed.situations).toEqual([]);
    expect(text).toContain(f.context.governmentBrief);
    // La lista deterministica esiste, ma il fallback non la ripubblica (§8bis D5, Ruling A).
    expect(buildAdvisorSituations(f.snapshot).length).toBeGreaterThan(0);
  });

  it("AbortSignal: l'errore si propaga senza secondo tentativo", async () => {
    const f = engineGame();
    const controller = new AbortController();
    const generate = vi.fn(async () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    });
    const engine = new PromptEngine({ generate } as never);
    controller.abort();
    await expect(engine.getAdvisor(f.game as never, 'fammi il quadro', [], controller.signal)).rejects.toThrow('aborted');
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('il prompt riceve previous e current da game.advisorBriefingMemory', async () => {
    const f = engineGame();
    const previous: PaxBriefingMemory = { date: '2000-01-01', turn: 1,
      situations: [{ title: 'Il titolo del briefing precedente', description: 'Una vicenda già aperta.', optionTitles: ['Convoca il Consiglio'] }] };
    const current: PaxBriefingMemory = { date: '2000-01-01', turn: 1,
      situations: [{ title: 'Una situazione già presentata in questo turno', description: 'Una scheda già vista.', optionTitles: [] }] };
    const prompts: string[] = [];
    const generate = vi.fn(async (_mechanic: string, _system: string, prompt: string) => {
      prompts.push(prompt);
      return { content: paxText(2) };
    });
    const engine = new PromptEngine({ generate } as never);
    await engine.getAdvisor({ ...f.game, advisorBriefingMemory: { previous, current } } as never, 'dammi altre proposte');
    expect(prompts[0]).toContain('Il titolo del briefing precedente');
    expect(prompts[0]).toContain('Una situazione già presentata in questo turno');
    expect(prompts[0]).toMatch(/da due a quattro/i);
  });

  it('intro riscritta dalla guardia: la prosa è protetta e le situazioni restano', async () => {
    const f = engineGame();
    const generate = vi.fn(async () => ({ content: paxText(6, 3, 'FACT: la situazione è tesa e le scorte mancano.') }));
    const engine = new PromptEngine({ generate } as never);
    const text = await engine.getAdvisor(f.game as never, 'fammi il quadro');
    expect(generate).toHaveBeenCalledTimes(1);
    const parsed = parseAdvisorResponse(f.snapshot, text, 'president', { includeDeterministicSituations: false });
    expect(parsed.reply).toBe(f.context.governmentBrief);
    expect(parsed.situations).toHaveLength(6);
    expect(parsed.situations.every(situation => situation.basis === 'story')).toBe(true);
  });

  it('engine legacy: il percorso a due fasi resta invariato', async () => {
    process.env.ADVISOR_BRIEFING_ENGINE = 'legacy';
    const f = politicalFixture();
    const calls: string[] = [];
    const generate = vi.fn(async (_mechanic: string, _system: string, prompt: string) => {
      calls.push(prompt);
      return prompt.includes('FASE 1 DI 2')
        ? { content: f.situations.map(situation => fenced('advisor_situation', situation)).join('\n') }
        : { content: fenced('council_issue', f.issueFor(JSON.parse(prompt).situations[0].id)) };
    });
    const engine = new PromptEngine({ generate } as never);
    await engine.getAdvisor(f.game as never, 'fammi il quadro');
    expect(generate).toHaveBeenCalledTimes(4);
    expect(calls[0]).toContain('FASE 1 DI 2');
  });
});

describe('briefing pax nella sessione', () => {
  it('apertura pax: memoria nel GameData, situazioni story e memoria salvata una volta', async () => {
    const f = politicalFixture();
    const gameData: Record<string, unknown> = {};
    const getAdvisorWithPrompts = vi.fn(async () => paxSerialized(f.snapshot));
    const harness = {
      id: 'pax-briefing-opening', currentTurn: 1, playerPolityId: 'UGA', historicalStartDate: '2000-01-01',
      hasActiveRun: () => false,
      fenceContext: () => ({ branchId: 'pax-branch', revision: 1 }),
      assertFenceValid: () => {},
      getHistoricalBaseline: async () => 'BASE-APERTURA',
      getPolityNationSituation: async () => null,
      advisorContext: () => f.context,
      buildGameData: () => gameData,
      gameController: { getAdvisorWithPrompts },
      advisorBriefingMemory: (GameSession.prototype as unknown as Record<string, unknown>).advisorBriefingMemory,
      advisorBriefingResponse: (GameSession.prototype as unknown as Record<string, unknown>).advisorBriefingResponse,
    };
    vi.spyOn(gameRepository, 'getHeadBranch').mockReturnValue('pax-branch');
    const previous: PaxBriefingMemory = { date: '2000-01-01', turn: 1,
      situations: [{ title: 'Il filone dell’apertura', description: 'Una vicenda già aperta.', optionTitles: [] }] };
    vi.spyOn(gameRepository, 'getPreviousAdvisorBriefing').mockReturnValue(previous);
    vi.spyOn(gameRepository, 'getAdvisorBriefing').mockReturnValue(null);
    const store = vi.spyOn(gameRepository, 'storeAdvisorBriefing').mockImplementation(() => {});

    const result = await GameSession.prototype.getAdvisorOpening.call(harness as never);
    expect(result.fallback).toBe(false);
    expect(result.situations).toHaveLength(6);
    expect(result.situations.every(situation => situation.basis === 'story')).toBe(true);
    // La memoria letta dal repository entra nel GameData del briefing di apertura.
    expect(gameData.advisorBriefingMemory).toEqual({ previous, current: null });
    expect(store).toHaveBeenCalledTimes(1);
    expect((store.mock.calls[0][2] as PaxBriefingMemory).situations).toHaveLength(6);
  });

  it('niente situazioni deterministiche, memoria del turno salvata, altre proposte in merge', async () => {
    const f = politicalFixture();
    const gameData: Record<string, unknown> = {};
    const getAdvisorWithPrompts = vi.fn(async () => paxSerialized(f.snapshot));
    const advisorResult = vi.fn(() => ({ reply: '', situations: [], issues: [], advisorContext: f.context }));
    const harness = {
      id: 'pax-briefing-session', currentTurn: 1,
      hasActiveRun: () => false,
      fenceContext: () => ({ branchId: 'pax-branch', revision: 1 }),
      assertFenceValid: () => {},
      advisorResult,
      buildGameData: () => gameData,
      gameController: { getAdvisorWithPrompts },
      advisorBriefingMemory: (GameSession.prototype as unknown as Record<string, unknown>).advisorBriefingMemory,
      advisorBriefingResponse: (GameSession.prototype as unknown as Record<string, unknown>).advisorBriefingResponse,
    };
    vi.spyOn(gameRepository, 'getHeadBranch').mockReturnValue('pax-branch');
    const store = vi.spyOn(gameRepository, 'storeAdvisorBriefing').mockImplementation(() => {});
    vi.spyOn(gameRepository, 'getPreviousAdvisorBriefing').mockReturnValue(null);
    const currentBriefing = vi.spyOn(gameRepository, 'getAdvisorBriefing').mockReturnValue(null);

    const first = await GameSession.prototype.getRealityAdvisor.call(harness as never, 'fammi il quadro');
    expect(first.situations).toHaveLength(6);
    expect(first.situations.every(situation => situation.basis === 'story')).toBe(true);
    expect(first.situations.some(situation => situation.basis === 'signal')).toBe(false);
    expect(store).toHaveBeenCalledTimes(1);
    const stored = store.mock.calls[0][2] as PaxBriefingMemory;
    expect(stored.turn).toBe(1);
    expect(stored.situations).toHaveLength(6);
    expect(stored.situations[0].optionTitles).toHaveLength(3);

    // «Altre proposte»: le nuove schede si aggiungono a quelle del turno (D3).
    currentBriefing.mockReturnValue(stored);
    getAdvisorWithPrompts.mockResolvedValueOnce(paxSerialized(f.snapshot, 2));
    const second = await GameSession.prototype.getRealityAdvisor.call(harness as never, 'dammi altre proposte');
    expect(second.situations).toHaveLength(2);
    expect(store).toHaveBeenCalledTimes(2);
    const merged = store.mock.calls[1][2] as PaxBriefingMemory;
    expect(merged.situations).toHaveLength(6 + 2);
    expect(merged.situations.slice(6).map(situation => situation.title)).toEqual([CARD_TITLES[0], CARD_TITLES[1]]);
    // La memoria letta dal repository entra nel GameData del briefing.
    const memory = gameData.advisorBriefingMemory as { previous: PaxBriefingMemory | null; current: PaxBriefingMemory | null };
    expect(memory.current).toEqual(stored);
  });

  it('dieci schede pax: dieci proposte sopravvivono alla sessione', async () => {
    const f = politicalFixture();
    const getAdvisorWithPrompts = vi.fn(async () => paxSerialized(f.snapshot, 10));
    const harness = {
      id: 'pax-briefing-ten', currentTurn: 1,
      hasActiveRun: () => false,
      fenceContext: () => ({ branchId: 'pax-branch', revision: 1 }),
      assertFenceValid: () => {},
      advisorResult: () => ({ reply: '', situations: [], issues: [], advisorContext: f.context }),
      buildGameData: () => ({}),
      gameController: { getAdvisorWithPrompts },
      advisorBriefingMemory: (GameSession.prototype as unknown as Record<string, unknown>).advisorBriefingMemory,
      advisorBriefingResponse: (GameSession.prototype as unknown as Record<string, unknown>).advisorBriefingResponse,
    };
    vi.spyOn(gameRepository, 'getHeadBranch').mockReturnValue('pax-branch');
    vi.spyOn(gameRepository, 'getPreviousAdvisorBriefing').mockReturnValue(null);
    vi.spyOn(gameRepository, 'getAdvisorBriefing').mockReturnValue(null);
    const store = vi.spyOn(gameRepository, 'storeAdvisorBriefing').mockImplementation(() => {});

    const result = await GameSession.prototype.getRealityAdvisor.call(harness as never, 'fammi il quadro');
    // Il tetto di otto questioni vale per la chat, non per un briefing pax.
    expect(result.situations).toHaveLength(10);
    expect(result.situations.every(situation => situation.basis === 'story')).toBe(true);
    expect(result.issues).toHaveLength(10);
    expect(result.issues.map(issue => issue.title)).toEqual(CARD_TITLES);
    expect(store).toHaveBeenCalledTimes(1);
    expect((store.mock.calls[0][2] as PaxBriefingMemory).situations).toHaveLength(10);
  });

  it('streaming del briefing: dieci proposte restano nel testo pubblicato', async () => {
    const f = politicalFixture();
    const harness = {
      id: 'pax-briefing-stream', currentTurn: 1,
      hasActiveRun: () => false,
      getVerifiedWorldSnapshot: () => f.snapshot,
      buildGameData: () => ({}),
      persistedPolityHistoricalBaselines: () => [],
      mentionedNpcPolityIds: () => [],
      advisorContext: () => f.context,
      gameController: { getAdvisorStreamWithPrompts: async () => paxSerialized(f.snapshot, 10) },
    };
    const text = await GameSession.prototype.getAdvisorStream.call(harness as never, 'fammi il quadro', [], () => {});
    // Il percorso in streaming non salva memoria, ma non deve perdere le schede oltre l'ottava.
    for (const title of CARD_TITLES) expect(text).toContain(title);
  });

  it('senza schede narrative tornano le situazioni deterministiche e la memoria non si salva', async () => {
    const f = politicalFixture();
    const getAdvisorWithPrompts = vi.fn(async () => 'Eccellenza, non ho un quadro da proporre.');
    const harness = {
      id: 'pax-briefing-fallback', currentTurn: 1,
      hasActiveRun: () => false,
      fenceContext: () => ({ branchId: 'pax-branch', revision: 1 }),
      assertFenceValid: () => {},
      advisorResult: () => ({ reply: '', situations: [], issues: [], advisorContext: f.context }),
      buildGameData: () => ({}),
      gameController: { getAdvisorWithPrompts },
      advisorBriefingMemory: (GameSession.prototype as unknown as Record<string, unknown>).advisorBriefingMemory,
      advisorBriefingResponse: (GameSession.prototype as unknown as Record<string, unknown>).advisorBriefingResponse,
    };
    vi.spyOn(gameRepository, 'getHeadBranch').mockReturnValue('pax-branch');
    vi.spyOn(gameRepository, 'getPreviousAdvisorBriefing').mockReturnValue(null);
    vi.spyOn(gameRepository, 'getAdvisorBriefing').mockReturnValue(null);
    const store = vi.spyOn(gameRepository, 'storeAdvisorBriefing').mockImplementation(() => {});

    const result = await GameSession.prototype.getRealityAdvisor.call(harness as never, 'fammi il quadro');
    expect(result.situations.length).toBe(buildAdvisorSituations(f.snapshot).length);
    expect(result.situations.every(situation => situation.basis === 'signal')).toBe(true);
    expect(store).not.toHaveBeenCalled();
  });
});
