/**
 * Task D — il nesso è esplicito, non una sottostringa.
 *
 * «Italia» dentro «italiano» non è una prova che la notizia tocchi l'Italia;
 * il codice `ITA` dentro «capitale» nemmeno. Servono confini di parola, così
 * il briefing non si riempie di paesi terzi per caso.
 */
import { describe, expect, it } from 'vitest';
import { hasPlayerContext, isPlayerRelevantWorldFact, playerLinkedText } from './playerRelevance';

const ITALIA = { playerPolityId: 'ITA', playerPolityName: 'Italia' };

describe('Task D — pertinenza esplicita al giocatore', () => {
  it('riconosce il codice e il nome come parole intere', () => {
    expect(playerLinkedText('La Francia mobilita truppe al confine con l’Italia', ITALIA)).toBe(true);
    expect(playerLinkedText('Vertice NATO: ITA partecipa', ITALIA)).toBe(true);
    expect(playerLinkedText('Un governo italiano isolato', ITALIA)).toBe(false);
    expect(playerLinkedText('La capitale resta calma', ITALIA)).toBe(false);
  });

  it('senza un contesto non dichiara pertinenza', () => {
    expect(hasPlayerContext({})).toBe(false);
    expect(playerLinkedText('Italia', {})).toBe(false);
  });

  it('il codice vale solo nella sua forma canonica maiuscola e isolata', () => {
    const PERU = { playerPolityId: 'PER', playerPolityName: 'Perù' };
    const ESTONIA = { playerPolityId: 'EST', playerPolityName: 'Estonia' };
    // «per» preposizione e «est» direzione sono parole italiane comuni: il
    // minuscolo non è il codice canonico del motore.
    expect(playerLinkedText('La delegazione parte per Vienna', PERU)).toBe(false);
    expect(playerLinkedText('Il fronte si sposta a est', ESTONIA)).toBe(false);
    expect(playerLinkedText('La delegazione PER Vienna', PERU)).toBe(true);
    // ITA è un codice esatto, non una qualunque sequenza di lettere.
    expect(playerLinkedText('Vertice ITA', ITALIA)).toBe(true);
    expect(playerLinkedText('Vertice ita', ITALIA)).toBe(false);
  });

  it('i sentinella della mappa non sono un paese da riconoscere nel testo', () => {
    // `player` e `neutral` sono marcatori della mappa, non codici di una polity:
    // non offrono un contesto con cui dichiarare pertinenza (nessun paese indovinato).
    expect(hasPlayerContext({ playerPolityId: 'player' })).toBe(false);
    expect(hasPlayerContext({ playerPolityId: 'neutral' })).toBe(false);
    expect(hasPlayerContext({ playerPolityName: 'neutral' })).toBe(false);
    expect(playerLinkedText('Il player cambia fazione', { playerPolityId: 'player' })).toBe(false);
    expect(playerLinkedText('Un mondo neutral', { playerPolityId: 'neutral' })).toBe(false);
    // Il nome mostrato resta una prova valida anche con un id sentinella.
    expect(hasPlayerContext({ playerPolityId: 'player', playerPolityName: 'Italia' })).toBe(true);
    expect(playerLinkedText('La Francia mobilita truppe al confine con l’Italia', {
      playerPolityId: 'player',
      playerPolityName: 'Italia',
    })).toBe(true);
  });

  it('la prova esplicita della regione propria resta pertinente anche senza il nome nel testo', () => {
    expect(isPlayerRelevantWorldFact({
      label: 'Scontri di confine',
      detail: 'Nessun nome del paese in questa prosa.',
      playerRelated: true,
    }, ITALIA)).toBe(true);
  });
});
