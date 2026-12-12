/**
 * P3 — Consultazione sui transiti commerciali: dominio puro
 * ======================================================
 * La trattativa Italia–Francia sui transiti (primo blocco P3) non può
 * dipendere dal provider per una decisione che il motore sa già prendere. Qui
 * vive la replica deterministica della controparte: ostile rifiuta, una durata
 * oltre il tetto ottenibile ottiene una **controfferta concreta**, entro il
 * tetto la proposta è accettata. Nessuna coercizione di input: i giorni sono
 * esattamente `30 | 60 | 90`, la relazione è canonica (alleato, neutrale,
 * ostile) e i valori assenti o sconosciuti non diventano mai un vantaggio.
 *
 * Il secondo pezzo è la clausola: l'impegno nasce **solo** da una conferma
 * esplicita della versione esatta sostenuta dalla controparte, con parti, chat,
 * offerta, turno e data verificati dal chiamante. La scadenza è il primo
 * giorno 30/60/90 del calendario gregoriano (`addDays`), la descrizione è
 * testo canonico e non un effetto: nessun conto, merce, porto o relazione si
 * muove qui.
 */
import type { RelationshipType } from '../RelationshipMatrix';
import type { Difficulty } from '../../prompts/difficulty';
import { addDays, formatItalianDate } from './calendar';
import type { CommitmentProposal } from './Commitments';

/** Le sole durate negoziabili, in giorni di gioco. */
export const TRANSIT_DURATIONS = [30, 60, 90] as const;
export type TransitDuration = (typeof TRANSIT_DURATIONS)[number];

/** Termini di una consultazione: oggi solo la durata, un giorno anche altro. */
export interface TransitConsultationTerms {
  readonly durationDays: TransitDuration;
}

/** Tetto ottenibile: `null` significa che la controparte non tratta. */
export function transitConsultationSupportedDays(input: {
  readonly relationship?: string | null;
  readonly difficulty?: string | null;
}): TransitDuration | null {
  const relationship = canonicalRelationship(input?.relationship);
  if (relationship === 'hostile') return null;
  return CEILING[canonicalPressure(input?.difficulty)][relationship];
}

/** Domanda del giocatore: la relazione e la difficoltà sono quelle del server. */
export interface TransitOfferRequest {
  /** Esattamente `30`, `60` o `90`: un valore diverso è un errore, non un arrotondamento. */
  readonly requestedDays: number;
  readonly relationship?: string | null;
  readonly difficulty?: string | null;
}

/**
 * Replica della controparte. `accepted` sostiene i termini richiesti,
 * `countered` sostiene termini più brevi e concreti, `refused` non sostiene
 * nulla. Chi legge non deve dedurre la decisione dal testo narrativo.
 */
export interface TransitConsultationReply {
  readonly decision: 'accepted' | 'countered' | 'refused';
  readonly requestedTerms: TransitConsultationTerms;
  readonly supportedTerms: TransitConsultationTerms | null;
  readonly reason: string;
}

/**
 * Tetti per relazione e difficoltà. Base: neutrale 30, alleato 90. Difficile
 * riduce (30 e 60) e difficilissimo la segue; facile concede 60 al neutrale.
 * `story` segue `easy` (il mondo è benevolo), `very_hard` segue `hard`.
 */
type Pressure = 'easy' | 'normal' | 'hard';

const CEILING: Record<Pressure, Record<Exclude<RelationshipType, 'hostile'>, TransitDuration>> = {
  easy: { neutral: 60, ally: 90 },
  normal: { neutral: 30, ally: 90 },
  hard: { neutral: 30, ally: 60 },
};

const RELATIONSHIPS: readonly RelationshipType[] = ['ally', 'neutral', 'hostile'];

/**
 * Solo i token canonici contano. Un valore assente, sconosciuto o scritto in
 * un'altra lingua resta «neutrale»: conservativo, non un'alleanza presunta.
 */
function canonicalRelationship(value: unknown): RelationshipType {
  return RELATIONSHIPS.includes(value as RelationshipType) ? value as RelationshipType : 'neutral';
}

/**
 * Difficoltà di gioco → pressione del tavolo. Sconosciuta = `normal`: il
 * default del motore, non un bonus.
 */
function canonicalPressure(value: unknown): Pressure {
  if (value === 'easy' || value === 'story') return 'easy';
  if (value === 'hard' || value === 'very_hard') return 'hard';
  return 'normal';
}

/** Durata stretta: niente stringhe, niente frazioni, niente arrotondamenti. */
function strictDuration(value: unknown, label: string): TransitDuration {
  if (typeof value !== 'number' || !Number.isInteger(value)
    || !(TRANSIT_DURATIONS as readonly number[]).includes(value)) {
    throw new TypeError(`Durata non valida (${label}): servono esattamente 30, 60 o 90 giorni.`);
  }
  return value as TransitDuration;
}

const terms = (durationDays: TransitDuration): TransitConsultationTerms => ({ durationDays });

/**
 * La replica del motore. Deterministica: stessa richiesta, stessa risposta.
 */
export function respondToTransitOffer(input: TransitOfferRequest): TransitConsultationReply {
  const requested = strictDuration(input?.requestedDays, 'giorni richiesti');
  const requestedTerms = terms(requested);
  const supported = transitConsultationSupportedDays(input);

  if (supported === null) {
    return {
      decision: 'refused',
      requestedTerms,
      supportedTerms: null,
      reason: 'La controparte è ostile: nessuna consultazione sui transiti.',
    };
  }
  if (requested <= supported) {
    return {
      decision: 'accepted',
      requestedTerms,
      supportedTerms: terms(requested),
      reason: `La controparte accetta ${requested} giorni di consultazione.`,
    };
  }
  return {
    decision: 'countered',
    requestedTerms,
    supportedTerms: terms(supported),
    reason: `La controparte sostiene solo ${supported} giorni, non ${requested}.`,
  };
}

/** Identità verificate dal chiamante: mai derivate dal titolo del tavolo o dal testo. */
export interface TransitConsultationScope {
  readonly chatId: string;
  readonly offerId: string;
  readonly playerPolityId: string;
  readonly counterpartyPolityId: string;
  readonly turn: number;
  /** Data di gioco della conferma, `AAAA-MM-GG`. */
  readonly date: string;
}

/**
 * Scheda della clausola: termini, parti, scadenza e ricevuta onesta. Non è un
 * effetto materiale e non contiene importi, merci o rotte.
 */
export interface TransitConsultationDescriptor {
  readonly offerId: string;
  readonly chatId: string;
  readonly turn: number;
  readonly confirmedDate: string;
  readonly durationDays: TransitDuration;
  readonly expiresOn: string;
  readonly title: string;
  readonly report: string;
  readonly materialEffect: false;
}

export type TransitRegistrationResult =
  | {
    readonly registered: true;
    readonly commitment: CommitmentProposal;
    readonly descriptor: TransitConsultationDescriptor;
  }
  | { readonly registered: false; readonly reason: string };

export const TRANSIT_CONSULTATION_TITLE = 'Consultazione sui transiti commerciali';
export const TRANSIT_CONSULTATION_REPORT = 'Impegno registrato · nessun effetto materiale automatico';
/** Versione canonica della clausola: stessa forma per ogni conferma. */
export function transitConsultationWording(durationDays: TransitDuration, expiresOn: string): string {
  return `Consultazione sui transiti commerciali per ${durationDays} giorni, fino al ${formatItalianDate(expiresOn)}. Nessun effetto materiale automatico.`;
}

/**
 * Data civile verificata: formato ISO e giorno realmente esistente. Il
 * calendario gregoriano (UTC) è l'unico autorizzato, come nel resto del gioco.
 */
function verifiedDate(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("Data dell'intesa non valida: serve una data ISO AAAA-MM-GG verificata.");
  }
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) {
    throw new Error("Data dell'intesa non valida: il calendario gregoriano non ha quel giorno.");
  }
  return value;
}

/** Scope verificato: chat, offerta, parti, turno e data. Niente fiducia nel testo. */
function verifiedScope(scope: TransitConsultationScope): TransitConsultationScope {
  const fail = (): never => {
    throw new Error('Scope non verificato: chat, offerta, parti, turno e data devono provenire dal server.');
  };
  if (!scope || typeof scope !== 'object') fail();
  const ids = [scope.chatId, scope.offerId, scope.playerPolityId, scope.counterpartyPolityId];
  if (ids.some(id => typeof id !== 'string' || id.length === 0 || id.trim() !== id)) fail();
  if (scope.playerPolityId === scope.counterpartyPolityId) fail();
  if (typeof scope.turn !== 'number' || !Number.isInteger(scope.turn) || scope.turn < 1) fail();
  const date = verifiedDate(scope.date);
  return {
    chatId: scope.chatId,
    offerId: scope.offerId,
    playerPolityId: scope.playerPolityId,
    counterpartyPolityId: scope.counterpartyPolityId,
    turn: scope.turn,
    date,
  };
}

/**
 * Costruisce l'impegno **solo** dopo una conferma esplicita dell'esatta
 * versione sostenuta dalla controparte (`accepted` o `countered`). Un rifiuto,
 * una decisione assente o termini diversi non registrano nulla: nessun
 * impegno nasce da una bozza o da un testo narrativo.
 */
export function transitConsultationRegistration(input: {
  readonly scope: TransitConsultationScope;
  readonly reply: TransitConsultationReply;
  /** Decisione esplicita del giocatore: `accepted` o `countered`. */
  readonly outcome: string;
  /** Termini selezionati nella scheda, esattamente quelli sostenuti. */
  readonly selectedDays: number;
}): TransitRegistrationResult {
  const scope = verifiedScope(input?.scope);
  const selected = strictDuration(input?.selectedDays, 'termini selezionati');

  const reply = input?.reply;
  const decision = reply?.decision;
  if (decision !== 'accepted' && decision !== 'countered' && decision !== 'refused') {
    return { registered: false, reason: 'Replica della controparte non riconosciuta: nessun impegno registrato.' };
  }
  if (decision === 'refused' || !reply.supportedTerms) {
    return { registered: false, reason: 'La controparte ha rifiutato: nessun impegno registrato.' };
  }
  const supported = strictDuration(reply.supportedTerms.durationDays, 'termini sostenuti');
  if (input.outcome !== 'accepted' && input.outcome !== 'countered') {
    return {
      registered: false,
      reason: "Serve una decisione esplicita (accepted o countered) per registrare l'intesa.",
    };
  }
  if (input.outcome !== decision) {
    return {
      registered: false,
      reason: `La conferma non corrisponde alla replica della controparte (${decision}).`,
    };
  }
  if (selected !== supported) {
    return {
      registered: false,
      reason: `I termini selezionati (${selected} giorni) non coincidono con i termini sostenuti (${supported} giorni).`,
    };
  }

  const expiresOn = addDays(scope.date, selected);
  const commitment: CommitmentProposal = {
    type: 'trade-agreement',
    actor: scope.playerPolityId,
    counterparty: scope.counterpartyPolityId,
    description: transitConsultationWording(selected, expiresOn),
    deadline: expiresOn,
    importance: 2,
    sourceEventId: scope.offerId,
  };
  const descriptor: TransitConsultationDescriptor = {
    offerId: scope.offerId,
    chatId: scope.chatId,
    turn: scope.turn,
    confirmedDate: scope.date,
    durationDays: selected,
    expiresOn,
    title: TRANSIT_CONSULTATION_TITLE,
    report: TRANSIT_CONSULTATION_REPORT,
    materialEffect: false,
  };
  return { registered: true, commitment, descriptor };
}
