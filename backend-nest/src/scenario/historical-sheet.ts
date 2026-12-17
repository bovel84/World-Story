/**
 * Scheda storica di scenario.
 * ===========================
 * La realtà storica alla data di scenario è la base di verità; i registri del
 * motore sono una simulazione sopra di essa, mai una smentita. Questa scheda è
 * **autorata** (fatti verificati, con provenienza) e non si genera dal modello:
 * un registro vuoto significa «non modellato», non «inesistente».
 *
 * Modulo puro sul contenuto: legge un file versionato accanto al preset e
 * produce il blocco che entra nel contesto dei ministri, delle proposte e della
 * cronaca. Nessun accesso al database, nessuna chiamata al provider.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const text = z.string().min(1).max(600);
const list = z.array(z.string().min(1).max(120)).max(30);
const names = z.array(z.string().min(1).max(40)).max(30);
const notes = z.array(z.string().min(1).max(90)).max(12);

const countrySchema = z.object({
  name: z.string().min(1).max(80),
  population: text,
  gdp: text,
  publicDebtPctGdp: text,
  growthPct: text,
  currency: text,
  memberships: text,
  institutions: text,
  health: text,
  education: text,
  military: z.object({
    conscription: text,
    strength: text,
    nuclear: text,
    airbases: names,
    defenceSpendingPctGdp: text,
  }),
  infrastructure: z.object({
    motorways: text,
    railways: text,
    seaPorts: names,
    airports: names,
    energy: text,
    digital: text,
  }),
  knownBottlenecks: notes,
  sources: list,
});

const sheetSchema = z.object({
  schemaVersion: z.literal(1),
  scenario: z.string().min(1).max(80),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  provenance: z.string().min(1).max(600),
  countries: z.record(z.string().min(2).max(12), countrySchema),
  /** Codici giocabili non ancora documentati: dichiarati, mai inventati. */
  pending: z.array(z.string().min(2).max(12)).max(400).default([]),
});

export type HistoricalCountry = z.infer<typeof countrySchema>;
export type HistoricalSheet = z.infer<typeof sheetSchema>;

const FILE = 'historical-sheet.json';
const cache = new Map<string, HistoricalSheet | null>();

/** `null` per uno scenario senza scheda: nessun fatto inventato. */
export function loadHistoricalSheet(scenarioDirectory: string): HistoricalSheet | null {
  const file = path.join(scenarioDirectory, FILE);
  if (cache.has(file)) return cache.get(file) ?? null;
  let parsed: HistoricalSheet | null = null;
  try {
    if (fs.existsSync(file)) parsed = sheetSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (error) {
    console.error('[HistoricalSheet] scheda non valida:', file, error);
    parsed = null;
  }
  cache.set(file, parsed);
  return parsed;
}

export function historicalSheetCoverage(sheet: HistoricalSheet | null): { documented: number; pending: number } {
  return { documented: sheet ? Object.keys(sheet.countries).length : 0, pending: sheet?.pending.length ?? 0 };
}

export function historicalSheetFor(sheet: HistoricalSheet | null, polityId: string | null | undefined): HistoricalCountry | null {
  if (!sheet || !polityId) return null;
  const key = String(polityId).trim().toUpperCase();
  return sheet.countries[key] ?? null;
}

export const HISTORICAL_GROUNDING_RULES = `[GERARCHIA STORICA] La storia alla data di scenario è la base di verità; i registri del motore sono simulazione sopra di essa. Registro vuoto = «non modellato», mai «inesistente»: non negare reti, porti, basi o istituzioni, non proporre di costruirli da zero, non bloccare azioni perché «il registro è vuoto»; le proposte partono dalla rete reale (manutenzione, potenziamento, colli di bottiglia). I «Porti/Stabilimenti di <città>» derivati dalla capacità nazionale non sono impianti reali. Gli indici del motore (prontezza %, tensione /100, criminalità /10, gettito in scala) sono indici interni, mai misure reali: per popolazione, debito, crescita e spesa usa la scheda e, se il motore imposta altro, dichiara lo scostamento («nella simulazione: X; nel 2000 reale: Y»). Niente anacronismi: ciò che non è in scheda o nel motore resta un ordine di grandezza o si omette.`;

function bullet(label: string, value: string): string {
  return `- ${label}: ${value}`;
}

/** Blocco compatto per il contesto di un ministro (o della cronaca). */
export function renderHistoricalSheet(sheet: HistoricalSheet | null, polityId: string | null | undefined, date: string): string {
  const country = historicalSheetFor(sheet, polityId);
  if (!sheet || !country) {
    return `[SCHEDA STORICA — non disponibile]
Nessuna scheda autorata per questa nazione alla data ${date}: non inventare fatti, cifre o infrastrutture.
${HISTORICAL_GROUNDING_RULES}`;
  }
  return [
    `[SCHEDA STORICA — ${country.name.toUpperCase()} — ${sheet.asOf}] ${HISTORICAL_GROUNDING_RULES}`,
    bullet('Popolazione ed economia', `${country.population}; ${country.publicDebtPctGdp}; ${country.growthPct}`),
    bullet('Istituzioni e moneta', `${country.institutions.split('. ')[0]}; ${country.currency.split(';')[0]}`),
    bullet('Reti', `${country.infrastructure.motorways}; ${country.infrastructure.railways}`),
    bullet('Porti e aeroporti', `${country.infrastructure.seaPorts.join(', ')}; ${country.infrastructure.airports.join(', ')}`),
    bullet('Difesa', `${country.military.strength}; ${country.military.conscription}; basi: ${country.military.airbases.join(', ')}`),
    bullet('Sanità e scuola', `${country.health}; ${country.education}`),
  ].join('\n');
}

/**
 * Le frasi che affermano l'inesistenza di ciò che la scheda dichiara esistente.
 * Non è un filtro sul modello: è la verifica usata dai test di coerenza.
 */
const DENIAL = /(registro[^.]{0,80}(vuoto|non registra|nessun[oa]?)|nessun[oa]?\s+(?:porto|aeroporto|base|linea|strada|ferrovia|autostrada)[^.]{0,40}registrat|nessun[oa]?\s+(?:\w+\s+){0,2}registrat[oaie]|non\s+esiste|non\s+esiste\s+un[ao]?\s+\w+|non\s+(?:esiste|esistono|ha|hanno)\s+(?:una\s+)?(?:rete|porti|aeroporti|basi|ferrovie|strade)|problema di esistenza|costruire (?:la rete|le ferrovie|gli aeroporti) da zero)/gi;

export function findHistoricalDenials(text: string): string[] {
  return [...String(text ?? '').matchAll(DENIAL)].map(match => match[0].trim().slice(0, 160));
}

/** Le infrastrutture derivate dalla capacità nazionale non sono luoghi. */
export function stripDerivedInfrastructureFacts<T extends Record<string, any>>(facts: T): T {
  const out: Record<string, any> = { ...facts };
  for (const key of ['ports', 'factories']) {
    const entry = out[key];
    const raw = entry?.rawValue;
    if (Array.isArray(raw) && raw.length > 0 && raw.every((id: unknown) => String(id).startsWith('derived-'))) {
      delete out[key];
    }
  }
  return out as T;
}
