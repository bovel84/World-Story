/**
 * P0.1a — Testo pubblico delle repliche diplomatiche.
 *
 * Il modello deve produrre un oggetto `{message}`; la chat visibile non deve
 * mai mostrare l'involucro tecnico, un oggetto annidato o una frase tagliata.
 * Il parser storico (`parseChatResponse`) delega a questa politica condivisa.
 */
import { describe, expect, it } from 'vitest';
import { legacyChatText, publicChatText } from './public-chat-text';
import { parseChatResponse } from './chat';

const CLIPPED = '{"message":"Accettiamo i transiti. I nostri funzionari prop';

describe('P0.1a — involucro {message} valido', () => {
  it('decodifica una replica JSON grezza in testo naturale', () => {
    const text = publicChatText('{"message":"Accettiamo i transiti.\\nAttendiamo una proposta."}');
    expect(text).toBe('Accettiamo i transiti.\nAttendiamo una proposta.');
    expect(text).not.toContain('\\n');
    expect(text).not.toContain('{');
  });

  it('decodifica la stessa replica dentro un blocco markdown', () => {
    const text = publicChatText('```json\n{"message":"Accettiamo i transiti.\\nAttendiamo una proposta."}\n```');
    expect(text).toBe('Accettiamo i transiti.\nAttendiamo una proposta.');
  });

  it('conserva le virgolette naturali senza lasciare gli escape JSON', () => {
    const text = publicChatText('{"message":"Ha detto: \\"Accettiamo\\" senza condizioni."}');
    expect(text).toBe('Ha detto: "Accettiamo" senza condizioni.');
    expect(text).not.toContain('\\"');
  });

  it('accetta anche un involucro preceduto da testo, purché il message sia integro', () => {
    const text = publicChatText('Ecco la replica: {"message":"Accettiamo i transiti."}');
    expect(text).toBe('Accettiamo i transiti.');
  });
});

describe('P0.1a — repliche non utilizzabili', () => {
  it('da un involucro tagliato recupera solo la frase completa, mai la clausola incompleta', () => {
    const text = publicChatText(CLIPPED);
    expect(text).toBe('Accettiamo i transiti.');
    expect(text).not.toContain('prop');
    expect(text).not.toContain('{"message"');
  });

  it('restituisce null quando la prima frase dell’involucro è tagliata', () => {
    expect(publicChatText('{"message":"Accettiamo i trans')).toBeNull();
    expect(publicChatText('{"message":"Accettiamo')).toBeNull();
  });

  it('non trasforma in dialogo un taglio dentro una sequenza di escape', () => {
    expect(publicChatText('{"message":"Accettiamo i transiti. I nostri funzionari\\u00')).toBeNull();
    expect(publicChatText('{"message":"Accettiamo i transiti. I nostri funzionari\\')).toBeNull();
  });

  it('rifiuta message assente, non stringa o vuoto', () => {
    expect(publicChatText('{"reply":"Accettiamo i transiti."}')).toBeNull();
    expect(publicChatText('{"message":42}')).toBeNull();
    expect(publicChatText('{"message":null}')).toBeNull();
    expect(publicChatText('{"message":"   "}')).toBeNull();
  });

  it('rifiuta un oggetto annidato o tecnico', () => {
    expect(publicChatText('{"message":{"text":"Accettiamo i transiti."}}')).toBeNull();
    expect(publicChatText('{"result":{"message":"Accettiamo i transiti."}}')).toBeNull();
    expect(publicChatText('{"message":"Accettiamo i transiti.","meta":{"latency":12}}')).toBe(
      'Accettiamo i transiti.',
    );
  });

  it('rifiuta un involucro letterale dentro message', () => {
    expect(publicChatText('{"message":"{\\"message\\":\\"Accettiamo i transiti.\\"}"}')).toBeNull();
    expect(publicChatText('{"message":"[{\\"message\\":\\"Accettiamo\\"}]"}')).toBeNull();
  });

  it('rifiuta un testo vuoto o un markdown senza contenuto utile', () => {
    expect(publicChatText('')).toBeNull();
    expect(publicChatText('   \n  ')).toBeNull();
  });
});

describe('P0.1a — prosa piana (provider legacy tolleranti)', () => {
  it('accetta prosa naturale completa, anche su due paragrafi', () => {
    const prose = 'Accettiamo i transiti.\n\nAttendiamo una proposta concreta sulle verifiche.';
    expect(publicChatText(prose)).toBe(prose);
  });

  it('non indovina la fine di una frase generata: senza punteggiatura resta null', () => {
    expect(publicChatText('Prendiamo atto')).toBeNull();
    expect(publicChatText('Accettiamo i transiti')).toBeNull();
  });

  it('tiene la frase completa che precede una coda tagliata anche in prosa', () => {
    expect(publicChatText('Accettiamo i transiti. I nostri funzionari prop'))
      .toBe('Accettiamo i transiti.');
  });

  it('rifiuta una prosa che si interrompe su un connettivo o con virgolette aperte', () => {
    expect(publicChatText('Accettiamo i transiti ma')).toBeNull();
    expect(publicChatText('Ha detto "accettiamo i transiti')).toBeNull();
    expect(publicChatText('Accettiamo i transiti,')).toBeNull();
  });
});

describe('P0.1a — punteggiatura chiara per il testo generato', () => {
  it('da un involucro chiuso che si interrompe a metà clausola tiene solo la frase completa', () => {
    const text = publicChatText('{"message":"Accettiamo i transiti. I nostri funzionari prop"}');
    expect(text).toBe('Accettiamo i transiti.');
    expect(text).not.toContain('prop');
  });

  it('rifiuta un involucro chiuso che non contiene una frase completa', () => {
    expect(publicChatText('{"message":"I nostri funzionari prop"}')).toBeNull();
    expect(publicChatText('{"message":"Accettato"}')).toBeNull();
  });
});

describe('P0.1a — testo legacy già salvato (solo lettura)', () => {
  it('mostra un testo breve e pulito senza punteggiatura invece dell’avviso', () => {
    expect(legacyChatText('Accettato')).toBe('Accettato');
    expect(legacyChatText('Prendiamo atto')).toBe('Prendiamo atto');
    expect(legacyChatText('{"message":"Accettato"}')).toBe('Accettato');
  });

  it('continua a rifiutare array, JSON tecnici e segnaposto', () => {
    expect(legacyChatText('[{"message":"Accettiamo i transiti."}]')).toBeNull();
    expect(legacyChatText('{"reply":"Accettiamo i transiti."}')).toBeNull();
    expect(legacyChatText('{"message":{"text":"Accettiamo i transiti."}}')).toBeNull();
    expect(legacyChatText('…')).toBeNull();
    expect(legacyChatText('')).toBeNull();
  });

  it('recupera la frase completa di una riga legacy tagliata', () => {
    expect(legacyChatText(CLIPPED)).toBe('Accettiamo i transiti.');
    expect(legacyChatText('{"message":"Accettiamo i transiti. I nostri funzionari prop"}'))
      .toBe('Accettiamo i transiti.');
    expect(legacyChatText(CLIPPED)).not.toContain('prop');
  });
});

describe('P0.1a — tag del parlante: prosa reale conservata, array mai', () => {
  it('toglie un tag [Nazione] iniziale e conserva la prosa, anche in una replica nuova', () => {
    expect(legacyChatText('[Francia] Accettiamo i transiti.')).toBe('Accettiamo i transiti.');
    expect(legacyChatText('[Francia] Prendiamo atto')).toBe('Prendiamo atto');
    expect(legacyChatText('[Regno Unito]: Accettiamo i transiti.')).toBe('Accettiamo i transiti.');
    expect(publicChatText('[Francia] Accettiamo i transiti.')).toBe('Accettiamo i transiti.');
    expect(publicChatText('{"message":"[Francia] Accettiamo i transiti."}'))
      .toBe('Accettiamo i transiti.');
    expect(publicChatText('[Francia] Accettiamo i transiti. I nostri funzionari prop'))
      .toBe('Accettiamo i transiti.');
  });

  it('non trasforma in prosa un array, un array malformato o un tag seguito da tecnico', () => {
    expect(legacyChatText('["Accettiamo", "i transiti."]')).toBeNull();
    expect(legacyChatText('[{"message":"Accettiamo i transiti."}]')).toBeNull();
    expect(legacyChatText('[{"message":"Accettiamo i transiti."')).toBeNull();
    expect(legacyChatText('[1,2,3]')).toBeNull();
    expect(legacyChatText('[Francia]')).toBeNull();
    expect(legacyChatText('[Francia] {"message":"Accettiamo i transiti."}')).toBeNull();
    expect(publicChatText('["Accettiamo", "i transiti."]')).toBeNull();
    expect(publicChatText('[{"message":"Accettiamo i transiti."}]')).toBeNull();
    expect(publicChatText('[Francia]')).toBeNull();
  });
});

describe('P0.1a — parseChatResponse conserva la firma e delega', () => {
  it('restituisce message null, mai il segnaposto o l’involucro grezzo', () => {
    expect(parseChatResponse('')).toEqual({ message: null });
    expect(parseChatResponse('{"message":"Accettiamo i trans')).toEqual({ message: null });
    expect(parseChatResponse(CLIPPED)).toEqual({ message: 'Accettiamo i transiti.' });
  });

  it('restituisce il testo naturale per una replica valida', () => {
    expect(parseChatResponse('{"message":"Accettiamo i transiti."}'))
      .toEqual({ message: 'Accettiamo i transiti.' });
  });
});
