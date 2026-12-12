/**
 * Task D — pertinenza di un testo al paese giocato.
 *
 * Il briefing non è un feed del mondo: una voce entra solo se ha un nesso
 * **esplicito** con la polity del giocatore (la nomina per codice o per nome
 * mostrato). Nessuna tabella di alleanze inventata, nessuna euristica fuzzy:
 * se il testo non la nomina, non è pertinente.
 */

export interface PlayerRelevanceContext {
  playerPolityId?: string | null;
  playerPolityName?: string | null;
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const trimmed = (value: unknown): string => String(value ?? '').trim();
const normalized = (value: unknown): string => trimmed(value).toLocaleLowerCase('it');

/** Marcatori della mappa: non sono codici né nomi di una polity. */
const SENTINEL_POLITIES = new Set(['player', 'neutral']);
const isSentinel = (value: string): boolean => SENTINEL_POLITIES.has(value.toLocaleLowerCase('en'));

/** Il codice del paese, oppure '' se è un sentinella (`player`/`neutral`). */
const polityId = (value: unknown): string => {
  const id = trimmed(value);
  return isSentinel(id) ? '' : id;
};

/** Il nome mostrato del paese, oppure '' se è un sentinella. */
const polityName = (value: unknown): string => {
  const name = normalized(value);
  return isSentinel(name) ? '' : name;
};

/** C'è un contesto con cui misurare la pertinenza? */
export function hasPlayerContext(context: PlayerRelevanceContext): boolean {
  return polityId(context.playerPolityId).length >= 2 || polityName(context.playerPolityName).length >= 3;
}

/** Il testo nomina il paese giocato, per codice o per nome mostrato. */
export function playerLinkedText(value: string | null | undefined, context: PlayerRelevanceContext): boolean {
  const text = trimmed(value);
  if (!text) return false;

  const boundary = `[^\\p{L}\\p{N}]`;
  const isWord = (haystack: string, term: string): boolean =>
    new RegExp(`(?:^|${boundary})${escapeRegExp(term)}(?:$|${boundary})`, 'u').test(haystack);

  // Il codice (ISO del motore) vale solo nella sua forma canonica: maiuscolo
  // esatto e parola isolata. «per»/«est» minuscoli sono parole italiane, non
  // i paesi PER/EST; il nome mostrato resta invece case-insensitive.
  const id = polityId(context.playerPolityId);
  if (id.length >= 2 && isWord(text, id)) return true;

  const name = polityName(context.playerPolityName);
  return name.length >= 3 && isWord(normalized(text), name);
}

/** Ciò che il read model del mondo sa già del fatto, senza ricostruirlo dal testo. */
export interface PlayerRelatedFact {
  label?: string | null;
  detail?: string | null;
  /** Prova esplicita già verificata da `worldPresence` (regionIds→owner o ordine del giocatore). */
  playerRelated?: boolean;
}

/**
 * Un fatto del mondo entra nel briefing se tocca già il giocatore (`playerRelated`,
 * prova esplicita di `worldPresence`) oppure se il suo TESTO lo nomina. L'ID
 * tecnico non è una prova: `world-feed-ITA` da solo non rende pertinente un
 * fatto di un paese terzo, e un fatto proprio non si perde perché la sua prosa
 * non ripete il nome del paese.
 */
export function isPlayerRelevantWorldFact(fact: PlayerRelatedFact, context: PlayerRelevanceContext): boolean {
  if (fact.playerRelated === true) return true;
  return playerLinkedText([fact.label ?? '', fact.detail ?? ''].join(' '), context);
}
