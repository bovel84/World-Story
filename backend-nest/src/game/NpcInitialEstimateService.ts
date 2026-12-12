/**
 * World Story — Profili iniziali degli NPC (fase B): riuso e tempo limitato.
 * ========================================================================
 * Servizio del **bootstrap**, non delle letture: riusa una stima già validata
 * dalla cache SQLite e, solo per i candidati senza stima, spende **una**
 * richiesta aggregata nel tempo residuo della finestra del client.
 *
 * Regole:
 *  - la cache non è una seconda fonte: ogni riga riletta passa di nuovo dalla
 *    pipeline di validazione (`applyNpcMilitaryEstimate`), e una riga rotta
 *    vale «nessuna stima», mai un profilo accettato per fiducia;
 *  - niente deadline esplicita o tempo residuo insufficiente (margine per la
 *    semina) ⇒ nessuna chiamata al provider, si parte col deterministico;
 *  - `setTimeout` + `AbortController`: il timeout vince anche se il provider
 *    ignora l'abort, e la cache si scrive **fuori** dalla promise del provider,
 *    solo dopo la corsa e con la deadline ricontrollata;
 *  - una risposta parziale promuove solo i candidati validi: un errore per
 *    polity non invalida gli altri e non impedisce di iniziare.
 */
import type { CountryInitialProfile, CountryProfileInput } from '../core/simulation/CountryInitialProfile';
import {
  applyNpcMilitaryEstimate,
  buildNpcEstimatePrompt, npcEstimateKey, parseNpcEstimates,
  NPC_ESTIMATE_REQUEST_LIMIT, type NpcEstimateBasis,
} from '../core/simulation/NpcInitialProfiles';
import { BOOTSTRAP_QUEUE_MARGIN_MS } from './BootstrapQueue';

/** Tetto aggiuntivo della stima NPC, oltre alla finestra del bootstrap. */
export const NPC_ESTIMATE_TIMEOUT_MS = 20_000;
/** Margine per semina/sync dopo il profilo: il tempo della stima NPC non può
 * consumarlo. È lo stesso margine della coda del bootstrap. */
export const NPC_ESTIMATE_SEEDING_MARGIN_MS = BOOTSTRAP_QUEUE_MARGIN_MS;

/** System prompt della richiesta aggregata: il contratto puntuale (schema,
 * tetti, divieti) è nel prompt JSON di `buildNpcEstimatePrompt`. */
export const NPC_ESTIMATE_SYSTEM = [
  'Stima dei profili militari iniziali delle nazioni non giocanti di una partita storica o fittizia.',
  'Rispondi SOLO con il JSON richiesto: grandezze aggregate del simulatore alla data di inizio.',
  'Nessun piano operativo, ordine, coordinata o posizione di reparti.',
  'Non presentare la stima come un fatto verificato: il server conserva difesa/bilancio e deriva le grandezze non richieste.',
].join('\n');

/** Un candidato: base deterministica, input della pipeline e impronta degli
 * input effettivi dello scenario. */
export interface NpcEstimateCandidate {
  base: CountryInitialProfile;
  input: CountryProfileInput;
  basis: NpcEstimateBasis;
}

/** Cache iniettabile: in produzione è SQLite, nei test è una mappa. */
export interface NpcEstimateRepository {
  get(key: string): unknown | null;
  put(key: string, military: CountryInitialProfile['military']): void;
}

/** UNA completion aggregata; il chiamante inietta provider e `singleAttempt`. */
export type NpcEstimateCompleter = (prompt: string, signal: AbortSignal) => Promise<string>;

export interface NpcEstimateDependencies {
  repository: NpcEstimateRepository;
  complete: NpcEstimateCompleter;
  /** Deadline assoluta del bootstrap. Senza, non si chiama il provider. */
  deadlineAt?: number;
  /** Orologio iniettabile per provare scadenza e margine senza attendere. */
  now?: () => number;
}

/**
 * Tempo effettivo concesso alla richiesta aggregata:
 * `min(20 s, deadlineAt - adesso - margine di semina)`. Zero (o negativo)
 * significa «non iniziare».
 */
export function npcEstimateTimeBudget(deadlineAt?: number, now: number = Date.now()): number {
  if (deadlineAt === undefined || !Number.isFinite(deadlineAt)) return 0;
  const remaining = Math.floor(deadlineAt - now - NPC_ESTIMATE_SEEDING_MARGIN_MS);
  return Math.max(0, Math.min(NPC_ESTIMATE_TIMEOUT_MS, remaining));
}

/**
 * Profili finali dei candidati considerati: base deterministica, oppure stima
 * validata (dalla cache o dalla risposta aggregata).
 *
 * **Tetto di contratto**: si esaminano al massimo `NPC_ESTIMATE_REQUEST_LIMIT`
 * candidati distinti, in ordine di arrivo. Oltre il tetto la funzione non
 * restituisce nulla (non chiama il provider e non scrive la cache): il
 * chiamante conserva la propria base deterministica per i candidati esclusi.
 * Per i candidati restituiti la mappa contiene una riga definitiva ciascuno,
 * senza che il chiamante debba leggere la cache.
 */
export async function estimateNpcProfiles(
  candidates: readonly NpcEstimateCandidate[],
  deps: NpcEstimateDependencies,
): Promise<ReadonlyMap<string, CountryInitialProfile>> {
  const now = deps.now ?? Date.now;
  const result = new Map<string, CountryInitialProfile>();
  const misses: NpcEstimateCandidate[] = [];
  const seen = new Set<string>();
  for (const candidate of (candidates ?? []).slice(0, NPC_ESTIMATE_REQUEST_LIMIT)) {
    const polityId = candidate?.base?.polityId;
    if (!polityId || seen.has(polityId)) continue;
    seen.add(polityId);
    result.set(polityId, candidate.base);
    const key = npcEstimateKey(candidate.basis);
    let cached: unknown = null;
    // La cache è un'ottimizzazione: un errore di lettura (SQLite, JSON rotto)
    // equivale a «nessuna stima» e lascia al provider la decisione.
    try { cached = deps.repository.get(key); } catch { cached = null; }
    if (cached !== null && cached !== undefined) {
      const upgraded = applyNpcMilitaryEstimate(candidate.base, cached, candidate.input);
      if (upgraded) {
        result.set(polityId, upgraded);
        continue;
      }
    }
    misses.push(candidate);
  }
  if (misses.length === 0) return result;

  const budget = npcEstimateTimeBudget(deps.deadlineAt, now());
  if (budget <= 0) return result;

  const prompt = buildNpcEstimatePrompt(misses.map(candidate => candidate.basis));
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>(resolve => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, budget);
    timer.unref?.();
  });
  // Il provider non scrive mai: la corsa produce solo un esito da validare.
  const providerOutcome = Promise.resolve()
    .then(() => deps.complete(prompt, controller.signal))
    .then(raw => ({ raw }), error => ({ error }));
  let outcome: { raw: string } | { error: unknown } | null;
  try {
    outcome = await Promise.race([providerOutcome, timedOut]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  // Il timeout vince: nessuna scrittura tardiva, nemmeno se il provider
  // ignorava l'`AbortSignal` e risolve dopo.
  if (outcome === null || outcome === undefined) return result;
  if ('error' in outcome) return result;
  // Ricontrollo esplicito: la finestra può essersi chiusa durante la risposta.
  if (deps.deadlineAt === undefined || now() >= deps.deadlineAt) return result;
  const raw = typeof outcome.raw === 'string' ? outcome.raw : '';
  if (!raw) return result;

  let rows: Map<string, unknown>;
  try {
    rows = parseNpcEstimates(raw, misses.map(candidate => candidate.basis));
  } catch {
    return result;
  }
  for (const candidate of misses) {
    if (!rows.has(candidate.basis.polityId)) continue;
    const upgraded = applyNpcMilitaryEstimate(
      candidate.base, rows.get(candidate.basis.polityId), candidate.input,
    );
    if (!upgraded) continue;
    result.set(candidate.base.polityId, upgraded);
    // Scrittura DOPO la corsa e fuori dalla promise del provider: la cache è
    // best-effort, una sua indisponibilità non annulla la stima in memoria.
    try { deps.repository.put(npcEstimateKey(candidate.basis), upgraded.military); } catch { /* best-effort */ }
  }
  return result;
}
