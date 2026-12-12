/**
 * WS-SITUAZIONI — Il bootstrap del Dossier deve reggere un modello reasoning.
 *
 * Misura del 2026-12-07 (`deepseek-v4.1-flash` via `ollama.com`, `reasoning.effort=low`):
 * con `maxTokens=1200` il modello spende tutto il budget in reasoning e
 * restituisce `content` vuoto con `finish_reason=length` (prompt ~1.4k token);
 * con `maxTokens=3000`/`4500` la stessa sezione completava. Il primo tentativo
 * era quindi **sempre** sprecato, e con 6 partite in parallelo il tempo per
 * sezione (35 s) e il budget complessivo (80 s) finivano prima del retry:
 * «tempo limite di 35 secondi superato nella sezione economy».
 *
 * Il test riproduce il modello: sotto una soglia di token risponde vuoto dopo
 * `REASONING_EMPTY_MS`, sopra risponde dopo `SECTION_MS`. Con il primo tentativo
 * a 1200/1800 il bootstrap non entra nella finestra del client; con un budget
 * iniziale già adeguato al reasoning completa con UNA completion per sezione.
 */
import { describe, expect, it, vi } from 'vitest';
import { LLMError } from '../src/llm/types';
import {
  COUNTRY_BOOTSTRAP_SECTION_MAX_TOKENS,
  COUNTRY_BOOTSTRAP_SECTION_REPAIR_MAX_TOKENS,
  BOOTSTRAP_SECTION_TIMEOUT_MS,
  BOOTSTRAP_TOTAL_TIMEOUT_MS,
  generateCountryInitialProfile,
  type CountryProfileInput,
  type CountryProfileSection,
} from '../src/core/simulation/CountryInitialProfile';
import { HISTORICAL_BASELINE_TIMEOUT_MS } from '../src/core/government/HistoricalBaseline';

/** Soglia misurata: sotto ~2500 token il reasoning esaurisce il budget. */
const REASONING_FLOOR_TOKENS = 2_500;
/** Una risposta vuota da troncamento arriva prima di una risposta completa. */
const REASONING_EMPTY_MS = 12_000;
/** Latenza misurata di una sezione che completa (~20-25 s con 6 partite). */
const SECTION_MS = 24_000;
/** `BOOTSTRAP_TIMEOUT_MS` di `frontend/src/components/Game/CountryStage.tsx`. */
const CLIENT_BOOTSTRAP_TIMEOUT_MS = 120_000;
/** Semina, materializzazione, pressioni e sync dopo il profilo. */
const BOOTSTRAP_TAIL_MS = 5_000;

const input = (): CountryProfileInput => ({
  polityId: 'BIH', startDate: '2000-01-01',
  regions: [{ id: 'BIH', owner: 'BIH', population: 3_750_000, gdp: 10, militaryPower: 20, coastal: false, objects: [] }],
});

/** Risposta valida per la sezione: riparte dal fallback del prompt. */
function reply(prompt: string): string {
  const { section, fallback } = JSON.parse(prompt) as { section: CountryProfileSection; fallback: any };
  // Il prompt dell'economia porta il fallback della sezione in `fallback`.
  if (section === 'economy') return JSON.stringify({ economy: { ...fallback, debtRatioPct: 25 } });
  if (section === 'national-state') {
    return JSON.stringify({ population: fallback.population, society: fallback.society, infrastructure: fallback.infrastructure });
  }
  return JSON.stringify({ military: fallback.military });
}

/** Modello reasoning finto: budget troppo piccolo ⇒ vuoto (troncato), poi risposta. */
const reasoningModel = (calls: Array<{ section?: CountryProfileSection; maxTokens?: number }>) =>
  async (_system: string, prompt: string, _signal: AbortSignal,
    options?: { maxTokens?: number; section?: CountryProfileSection }): Promise<string> => {
    calls.push({ section: options?.section, maxTokens: options?.maxTokens });
    const maxTokens = options?.maxTokens ?? 0;
    if (maxTokens < REASONING_FLOOR_TOKENS) {
      await new Promise(resolve => setTimeout(resolve, REASONING_EMPTY_MS));
      // Stessa forma dell'errore reale del provider (content vuoto, finish_reason=length).
      throw new LLMError('openai-compatible: risposta vuota dal modello', { provider: 'openai-compatible', retriable: true });
    }
    await new Promise(resolve => setTimeout(resolve, SECTION_MS));
    return reply(prompt);
  };

/** Avanza il tempo finto finché il bootstrap non si conclude (max 3 minuti). */
async function settle<T>(pending: Promise<T>): Promise<{ value?: T; error?: unknown }> {
  let done: { value?: T; error?: unknown } | null = null;
  void pending.then(value => { done = { value }; }, error => { done = { error }; });
  for (let elapsed = 0; elapsed < 180_000 && done === null; elapsed += 5_000) {
    await vi.advanceTimersByTimeAsync(5_000);
  }
  expect(done).not.toBeNull();
  return done!;
}

describe('R2 — il tetto per sezione regge due profili in volo', () => {
  it('due profili in volo non si tagliano a vicenda: 25 + 25 + 38 s completano entrambi', async () => {
    // Rimisura 2026-12-08 (tre creazioni simultanee): con due bootstrap in volo
    // una sezione ha superato i 35 s e USA è fallita con «tempo limite di 35
    // secondi superato nella sezione military-resources». Qui i due profili
    // girano DAVVERO insieme: 25 + 25 + 38 = 88 s per ciascuno, dentro il budget
    // complessivo di 90 s; il conteggio delle chiamate dice che entrambi
    // arrivano alla terza sezione senza essere tagliati.
    vi.useFakeTimers();
    try {
      const calls: Array<{ profile: number; section: CountryProfileSection }> = [];
      const slowLast = (profile: number) => async (_system: string, prompt: string) => {
        const { section } = JSON.parse(prompt) as { section: CountryProfileSection };
        calls.push({ profile, section });
        await new Promise(resolve => setTimeout(resolve, section === 'military-resources' ? 38_000 : 25_000));
        return reply(prompt);
      };
      const first = generateCountryInitialProfile(input(), slowLast(0), { requireEstimate: true });
      const second = generateCountryInitialProfile(input(), slowLast(1), { requireEstimate: true });
      const [a, b] = [await settle(first), await settle(second)];
      expect(a.error).toBeUndefined();
      expect(b.error).toBeUndefined();
      expect(a.value?.provenance.source).toBe('llm-estimate');
      expect(b.value?.provenance.source).toBe('llm-estimate');
      for (const profile of [0, 1]) {
        expect(calls.filter(call => call.profile === profile).map(call => call.section))
          .toEqual(['economy', 'national-state', 'military-resources']);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('R2 — con la finestra già spesa non si chiede la stima LLM', async () => {
    // La passata deterministica per politia è sincrona: può consumare la
    // finestra. Prima di chiedere una completion si controlla di nuovo.
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      const completer = async (_system: string, prompt: string) => {
        calls.push(prompt);
        return reply(prompt);
      };
      const pending = generateCountryInitialProfile(input(), completer, {
        requireEstimate: true, deadlineAt: Date.now() - 1,
      });
      const result = await settle(pending);
      expect(String(result.error)).toMatch(/finestra del bootstrap esaurita/i);
      expect(calls).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('bootstrap del Dossier con un modello reasoning', () => {
  it('il budget iniziale di ogni sezione supera la soglia del reasoning', () => {
    const sections: CountryProfileSection[] = ['economy', 'national-state', 'military-resources'];
    for (const section of sections) {
      expect(COUNTRY_BOOTSTRAP_SECTION_MAX_TOKENS[section], section).toBeGreaterThanOrEqual(REASONING_FLOOR_TOKENS);
      // Il repair resta una seconda possibilità, più ampia del primo tentativo.
      expect(COUNTRY_BOOTSTRAP_SECTION_REPAIR_MAX_TOKENS[section], section)
        .toBeGreaterThan(COUNTRY_BOOTSTRAP_SECTION_MAX_TOKENS[section]);
    }
  });

  it('baseline + bootstrap + coda entrano nella finestra del client (120 s)', () => {
    expect(HISTORICAL_BASELINE_TIMEOUT_MS + BOOTSTRAP_TOTAL_TIMEOUT_MS + BOOTSTRAP_TAIL_MS)
      .toBeLessThanOrEqual(CLIENT_BOOTSTRAP_TIMEOUT_MS);
    // Una sezione deve poter finire dentro il budget complessivo con il retry.
    expect(BOOTSTRAP_SECTION_TIMEOUT_MS * 2).toBeGreaterThanOrEqual(BOOTSTRAP_TOTAL_TIMEOUT_MS / 2);
  });

  it('un modello che torna vuoto sotto soglia completa con una completion per sezione', async () => {
    vi.useFakeTimers();
    try {
      const calls: Array<{ section?: CountryProfileSection; maxTokens?: number }> = [];
      const pending = generateCountryInitialProfile(input(), reasoningModel(calls), { requireEstimate: true });
      const result = await settle(pending);
      expect(result.error).toBeUndefined();
      // Un solo tentativo per sezione: il budget iniziale non è sprecato.
      expect(calls.map(call => call.section)).toEqual(['economy', 'national-state', 'military-resources']);
      expect(result.value?.provenance.source).toBe('llm-estimate');
      expect(result.value?.provenance.notes.join(' ')).not.toMatch(/ripiegate/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('un modello davvero bloccato fallisce chiuso, senza profilo di ripiego', async () => {
    vi.useFakeTimers();
    try {
      const pending = generateCountryInitialProfile(input(), async () => new Promise<string>(() => {}), { requireEstimate: true });
      const result = await settle(pending);
      expect(String(result.error)).toMatch(/profilo iniziale.*partita non creata/i);
    } finally {
      vi.useRealTimers();
    }
  });
});
