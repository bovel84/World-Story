/**
 * B2 — IDENTITÀ NOMINALE DEL MONDO
 * ================================
 * Il registro di scenario (`data/presets/<id>/map-identity.json`, vedi
 * `scenario/identity.ts`) descrive **un mondo nato con la proiezione storica**.
 * Non descrive i mondi già esistenti: un salvataggio creato prima della
 * proiezione ha gli stessi `template_id`/`start_date` ma è nato con i nomi
 * dell'atlante moderno, e non deve essere rinominato a posteriori.
 *
 * Per questo il registro si applica solo con una **provenienza esplicita**:
 *   1. il mondo dichiara il preset del registro;
 *   2. la data del mondo è quella del registro;
 *   3. le regioni portano la testimonianza d'apertura scritta alla nascita
 *      (`world_regions.metadata.opening_identity`), con la versione del registro;
 *   4. preset, data e versione della testimonianza combaciano con il registro
 *      **corrente**.
 *
 * Niente veniva indovinato dal nome: un mondo vecchio, un mondo di un altro
 * preset o un mondo con data diversa restano sul proprio nome persistito.
 * Un codice ritirato (`MNE`, `KOS`, `SDS`…) non viene mai etichettato con il
 * nome dello Stato che ne ha assorbito le province: se un owner distinto esiste
 * davvero, conserva la propria identità. Nessun owner viene mutato in lettura.
 *
 * La risoluzione è **world-scoped** e memorizzata: il registro si legge una
 * volta per processo e la testimonianza una volta per mondo/sessione. Nessuna
 * lettura di file o database per singola etichetta.
 */

import { loadScenarioMapIdentity, type ScenarioMapIdentity } from './identity';
import { normalizeName } from '../utils/name-resolver';
import { polityDisplayNameIt } from '../utils/country-facts';

/** Chiave della testimonianza dentro `world_regions.metadata`. */
export const OPENING_IDENTITY_KEY = 'opening_identity';

/** Ciò che un mondo dichiara di essere nato con: preset, data e versione. */
export interface OpeningIdentityWitness {
  presetId: string;
  asOf: string;
  schemaVersion: number;
}

/** Provenienza disponibile per un mondo (testimonianza inclusa). */
export interface WorldIdentitySource {
  templateId?: string | null;
  startDate?: string | null;
  packageDirectory?: string;
  /** Oggetto `opening_identity` già estratto dalla metadata di regione. */
  witness?: unknown;
}

/** Nomi autorevoli di un mondo nato con una proiezione storica verificata. */
export interface WorldPolityNaming {
  readonly presetId: string;
  readonly asOf: string;
  readonly schemaVersion: number;
  readonly registry: string;
  /** Nome canonico del codice, `null` se non registrato o se ritirato. */
  canonicalName(code: string): string | null;
  /** Alias con cui il codice è citabile nei testi (nome canonico). */
  aliasesFor(code: string): string[];
  /** Vero se il codice moderno è stato assorbito da un'altra entità. */
  isRetired(code: string): boolean;
  /** Falso solo per un territorio presente ma non selezionabile alla data. */
  isPlayable(code: string): boolean;
}

/**
 * Errore tipizzato della creazione partita: una polity non giocabile alla data
 * del mondo proiettato. Il percorso HTTP lo traduce in 400 `not_playable`.
 */
export class NotPlayablePolityError extends Error {
  readonly code = 'not_playable';
  constructor(public readonly polityId: string, public readonly asOf: string) {
    super(`La nazione scelta (${polityId}) non è giocabile il ${asOf}. Il territorio resta sulla mappa, ma non è uno Stato selezionabile.`);
    this.name = 'NotPlayablePolityError';
  }
}

/** Registro letto una volta per processo: i file non cambiano a runtime. */
const registryCache = new Map<string, ScenarioMapIdentity | null>();

function registryFor(presetId: string, directory?: string): ScenarioMapIdentity | null {
  const key = directory ?? presetId;
  if (!registryCache.has(key)) {
    try {
      registryCache.set(key, loadScenarioMapIdentity(presetId, directory));
    } catch (error: any) {
      // Un registro malformato è un errore di deploy, non un motivo per
      // impedire la lettura di partite esistenti: si resta sui nomi persistiti.
      console.warn(`[WorldNaming] registro di scenario ignorato (${presetId}): ${error?.message ?? error}`);
      registryCache.set(key, null);
    }
  }
  return registryCache.get(key) ?? null;
}

function normalizeCode(code: unknown): string {
  return typeof code === 'string' ? code.trim().toUpperCase() : '';
}

/**
 * Legge e valida la testimonianza d'apertura. Qualunque forma incompleta è
 * `null`: senza prova certa non si applica il registro.
 */
export function openingIdentityWitness(value: unknown): OpeningIdentityWitness | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const presetId = typeof raw.preset_id === 'string' ? raw.preset_id.trim() : '';
  const asOf = typeof raw.as_of === 'string' ? raw.as_of.trim() : '';
  const schemaVersion = Number(raw.schema_version);
  if (!presetId) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return null;
  if (!Number.isInteger(schemaVersion) || schemaVersion < 1) return null;
  return { presetId, asOf, schemaVersion };
}

/**
 * Piccolo blocco da unire alla `metadata` delle regioni durante la generazione
 * fresca. Non copia i nomi: registra soltanto l'identità con cui il mondo è
 * nato, così una lettura successiva può fidarsi del registro.
 */
export function openingIdentityMetadata(identity: {
  presetId: string;
  asOf: string;
  schemaVersion: number;
}): Record<string, unknown> {
  return {
    [OPENING_IDENTITY_KEY]: {
      preset_id: identity.presetId,
      as_of: identity.asOf,
      schema_version: identity.schemaVersion,
    },
  };
}

/**
 * Risolve i nomi autorevoli di un mondo **solo** con provenienza completa.
 * Qualsiasi prova mancante o incoerente → `null` (comportamento storico).
 */
export function resolveWorldNaming(source: WorldIdentitySource | null | undefined): WorldPolityNaming | null {
  const presetId = typeof source?.templateId === 'string' ? source.templateId.trim() : '';
  const startDate = typeof source?.startDate === 'string' ? source.startDate.trim() : '';
  const witness = openingIdentityWitness(source?.witness);
  if (!presetId || !startDate || !witness) return null;
  // Preset e data devono essere quelli dichiarati dal mondo e dalla testimonianza.
  if (witness.presetId !== presetId) return null;
  if (witness.asOf !== startDate) return null;
  const identity = registryFor(presetId, source?.packageDirectory);
  if (!identity) return null;
  // Il registro corrente deve essere la stessa versione con cui è nato il mondo.
  if (witness.asOf !== identity.asOf) return null;
  if (witness.schemaVersion !== identity.schemaVersion) return null;

  const retired = new Map<string, string>();
  for (const merge of identity.merges) {
    const from = normalizeCode(merge.from);
    const to = normalizeCode(merge.to);
    if (from && to) retired.set(from, to);
  }

  const canonical = new Map<string, string>();
  const aliases = new Map<string, string[]>();
  for (const [code, entity] of Object.entries(identity.entities)) {
    const normalized = normalizeCode(code);
    const name = String(entity?.name ?? '').trim();
    if (!normalized || !name) continue;
    // Un codice ritirato non è una polity del mondo: non riceve un nome
    // canonico e non può essere confuso con l'entità che ne assorbe le province.
    if (retired.has(normalized)) continue;
    canonical.set(normalized, name);
    aliases.set(normalized, [name]);
  }

  const playable = new Map<string, boolean>();
  for (const [code, entity] of Object.entries(identity.entities)) {
    const normalized = normalizeCode(code);
    if (!normalized) continue;
    playable.set(normalized, entity?.playable !== false);
  }

  return {
    presetId,
    asOf: identity.asOf,
    schemaVersion: identity.schemaVersion,
    registry: identity.registry || `data/presets/${presetId}/map-identity.json`,
    canonicalName: code => {
      const normalized = normalizeCode(code);
      if (!normalized || retired.has(normalized)) return null;
      return canonical.get(normalized) ?? null;
    },
    aliasesFor: code => aliases.get(normalizeCode(code)) ?? [],
    isRetired: code => retired.has(normalizeCode(code)),
    // Un codice sconosciuto è un'autorità dinamica: non si blocca. Solo il
    // registro può dichiarare un territorio presente ma non giocabile.
    isPlayable: code => {
      const normalized = normalizeCode(code);
      if (!normalized) return false;
      if (retired.has(normalized)) return false;
      return playable.get(normalized) !== false;
    },
  };
}

/**
 * Nome pubblico di una polity, con la stessa regola storica di
 * `GameSession.publicPolityName`:
 *   nome canonico del mondo (se provato) → nome curato della singola regione →
 *   nome italiano curato → nome del registro → codice.
 *
 * Un mondo senza provenienza non cambia comportamento: la funzione è la stessa
 * per DTO e sessione, così le due letture non possono divergere.
 */
export function worldPolityDisplayName(args: {
  polityId: string;
  naming?: WorldPolityNaming | null;
  registeredName?: string | null;
  /** Nomi delle regioni possedute dalla polity (dal vivo o dal mondo). */
  regionNames?: readonly string[];
}): string {
  const polityId = String(args.polityId || '');
  const canonical = args.naming?.canonicalName(polityId) ?? null;
  if (canonical) return canonical;
  const registered = String(args.registeredName ?? '');
  const owned = (args.regionNames ?? []).filter(name => typeof name === 'string' && name.length > 0);
  // Un'unica regione può rappresentare una nazione storica o alternativa
  // (es. Germania Ovest): conserva quel nome curato. Se è soltanto il nome del
  // registro, preferisci invece l'italiano.
  const curatedSingle = owned.length === 1 && normalizeName(owned[0]) !== normalizeName(registered)
    ? owned[0]
    : undefined;
  return curatedSingle || polityDisplayNameIt(polityId, registered || owned[0] || polityId);
}
