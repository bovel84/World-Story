/**
 * P3 blocco A — consultazione sui transiti commerciali: dominio puro.
 *
 * La replica della controparte deve essere **decisa dal motore**, non dal
 * provider: ostile rifiuta, una durata oltre il limite ottenibile ottiene una
 * controfferta concreta, entro il limite la proposta è accettata. La stessa
 * coppia (relazione, difficoltà, giorni) deve dare sempre la stessa risposta,
 * con date civili canoniche e senza alcun effetto materiale.
 *
 * Il test è puro: nessun DB, nessuna rotta, nessun provider. La variabile
 * `OPEN_PAX_DB_PATH` è impostata su un file temporaneo assoluto solo per non
 * dipendere da un ambiente lasciato da altre suite.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TRANSIT_CONSULTATION_REPORT,
  TRANSIT_CONSULTATION_TITLE,
  respondToTransitOffer,
  transitConsultationRegistration,
  transitConsultationSupportedDays,
  type TransitConsultationDescriptor,
  type TransitConsultationReply,
  type TransitConsultationScope,
} from '../src/core/simulation/TransitConsultation';
import { addDays } from '../src/core/simulation/calendar';
import type { CommitmentProposal } from '../src/core/simulation/Commitments';

const TEST_DB = path.join(os.tmpdir(), `world-story-transit-consultation-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

const days = (value: unknown): number => value as unknown as number;

const REPLY = (requestedDays: number, relationship: string | null | undefined, difficulty?: string | null) =>
  respondToTransitOffer({ requestedDays, relationship, difficulty });

const SCOPE: TransitConsultationScope = {
  chatId: 'chat-italia-francia',
  offerId: 'offer-transiti-1',
  playerPolityId: 'italia',
  counterpartyPolityId: 'francia',
  turn: 12,
  date: '1951-01-15',
};

describe('respondToTransitOffer — durata stretta', () => {
  it('accetta solo 30, 60 e 90 giorni: nessuna coercizione', () => {
    for (const requested of [30, 60, 90]) {
      expect(() => REPLY(requested, 'neutral', 'normal')).not.toThrow();
    }
    for (const bad of [0, 45, 120, -30, 30.5, NaN, Infinity, days('60'), days(null), days(undefined)]) {
      expect(() => REPLY(bad as number, 'neutral', 'normal')).toThrow(/durata/i);
    }
  });

  it('restituisce sempre un termine canonico o nessun termine, mai un numero inventato', () => {
    const canonical = [30, 60, 90];
    for (const relationship of ['ally', 'neutral', 'hostile', undefined]) {
      for (const difficulty of ['story', 'easy', 'normal', 'hard', 'very_hard']) {
        for (const requested of canonical) {
          const reply = REPLY(requested, relationship, difficulty);
          expect(reply.requestedTerms.durationDays).toBe(requested);
          if (reply.supportedTerms) expect(canonical).toContain(reply.supportedTerms.durationDays);
          else expect(reply.decision).toBe('refused');
        }
      }
    }
  });
});

describe('respondToTransitOffer — relazione e difficoltà', () => {
  it('neutrale: 30 di base, 60 con difficoltà facile, resta 30 con difficile', () => {
    expect(REPLY(30, 'neutral', 'normal')).toMatchObject({ decision: 'accepted' });
    expect(REPLY(60, 'neutral', 'normal')).toMatchObject({
      decision: 'countered', supportedTerms: { durationDays: 30 },
    });
    expect(REPLY(60, 'neutral', 'easy')).toMatchObject({ decision: 'accepted' });
    expect(REPLY(90, 'neutral', 'easy')).toMatchObject({
      decision: 'countered', supportedTerms: { durationDays: 60 },
    });
    expect(REPLY(60, 'neutral', 'hard')).toMatchObject({
      decision: 'countered', supportedTerms: { durationDays: 30 },
    });
    expect(REPLY(90, 'neutral', 'hard')).toMatchObject({
      decision: 'countered', supportedTerms: { durationDays: 30 },
    });
  });

  it('alleato: 90 di base, 60 con difficoltà difficile', () => {
    expect(REPLY(90, 'ally', 'normal')).toMatchObject({ decision: 'accepted' });
    expect(REPLY(60, 'ally', 'hard')).toMatchObject({ decision: 'accepted' });
    expect(REPLY(90, 'ally', 'hard')).toMatchObject({
      decision: 'countered', supportedTerms: { durationDays: 60 },
    });
    expect(REPLY(90, 'ally', 'easy')).toMatchObject({ decision: 'accepted' });
  });

  it('ostile rifiuta con qualunque durata e difficoltà', () => {
    for (const difficulty of [undefined, 'story', 'easy', 'normal', 'hard', 'very_hard']) {
      for (const requested of [30, 60, 90]) {
        const reply = REPLY(requested, 'hostile', difficulty);
        expect(reply.decision).toBe('refused');
        expect(reply.supportedTerms).toBeNull();
        expect(reply.reason).toMatch(/ostile/i);
      }
    }
  });

  it('difficilissimo segue difficile e storia segue facile', () => {
    for (const requested of [30, 60, 90]) {
      expect(REPLY(requested, 'neutral', 'very_hard')).toEqual(REPLY(requested, 'neutral', 'hard'));
      expect(REPLY(requested, 'ally', 'very_hard')).toEqual(REPLY(requested, 'ally', 'hard'));
      expect(REPLY(requested, 'neutral', 'story')).toEqual(REPLY(requested, 'neutral', 'easy'));
      expect(REPLY(requested, 'ally', 'story')).toEqual(REPLY(requested, 'ally', 'easy'));
    }
  });

  it('relazione assente o sconosciuta è neutrale, mai alleata', () => {
    for (const missing of [undefined, null, '', '  ', 'friendly', 'ALLY', 'alleato', 'neutral ']) {
      expect(REPLY(60, missing as string | null | undefined, 'normal')).toEqual(REPLY(60, 'neutral', 'normal'));
      expect(REPLY(60, missing as string | null | undefined, 'normal').decision).toBe('countered');
    }
  });

  it('difficoltà assente o sconosciuta vale normale', () => {
    for (const missing of [undefined, null, '', 'impossible', 'HARD', 'normal ']) {
      expect(REPLY(60, 'neutral', missing as string | null | undefined)).toEqual(REPLY(60, 'neutral', 'normal'));
    }
  });

  it('espone il tetto ottenibile usato dalla scheda', () => {
    expect(transitConsultationSupportedDays({ relationship: 'neutral', difficulty: 'normal' })).toBe(30);
    expect(transitConsultationSupportedDays({ relationship: 'neutral', difficulty: 'easy' })).toBe(60);
    expect(transitConsultationSupportedDays({ relationship: 'ally', difficulty: 'normal' })).toBe(90);
    expect(transitConsultationSupportedDays({ relationship: 'ally', difficulty: 'hard' })).toBe(60);
    expect(transitConsultationSupportedDays({ relationship: 'hostile', difficulty: 'easy' })).toBeNull();
  });
});

describe('respondToTransitOffer — determinismo e linguaggio', () => {
  it('stessa domanda, stessa risposta, senza mutare l’ingresso', () => {
    const input = Object.freeze({ requestedDays: 90, relationship: 'neutral', difficulty: 'hard' });
    const first = respondToTransitOffer(input);
    const second = respondToTransitOffer(input);
    expect(first).toEqual(second);
    expect(input).toEqual({ requestedDays: 90, relationship: 'neutral', difficulty: 'hard' });
    expect(first).not.toBe(second);
  });

  it('la motivazione è breve, italiana e cita i termini concreti', () => {
    expect(REPLY(30, 'neutral', 'normal').reason).toBe('La controparte accetta 30 giorni di consultazione.');
    expect(REPLY(90, 'neutral', 'normal').reason).toBe('La controparte sostiene solo 30 giorni, non 90.');
    expect(REPLY(30, 'hostile', 'normal').reason).toBe('La controparte è ostile: nessuna consultazione sui transiti.');
    for (const reply of [REPLY(30, 'neutral', 'normal'), REPLY(90, 'ally', 'hard'), REPLY(60, 'hostile', 'hard')]) {
      expect(reply.reason.length).toBeGreaterThan(10);
      expect(reply.reason.length).toBeLessThan(120);
    }
  });
});

describe('transitConsultationRegistration — impegno canonico senza effetti', () => {
  it('registra l’intesa accettata con scadenza civile esatta e ricevuta onesta', () => {
    const reply = REPLY(30, 'neutral', 'normal');
    const result = transitConsultationRegistration({
      scope: SCOPE, reply, outcome: 'accepted', selectedDays: 30,
    });
    expect(result.registered).toBe(true);
    if (!result.registered) throw new Error(result.reason);

    const proposal: CommitmentProposal = result.commitment;
    const descriptor: TransitConsultationDescriptor = result.descriptor;
    expect(proposal).toMatchObject({
      type: 'trade-agreement',
      actor: 'italia',
      counterparty: 'francia',
      deadline: addDays('1951-01-15', 30),
      importance: 2,
      sourceEventId: 'offer-transiti-1',
    });
    expect(proposal.description).toContain('30 giorni');
    expect(proposal.description).toContain('Nessun effetto materiale automatico');
    expect(descriptor).toMatchObject({
      offerId: 'offer-transiti-1',
      chatId: 'chat-italia-francia',
      turn: 12,
      confirmedDate: '1951-01-15',
      expiresOn: '1951-02-14',
      durationDays: 30,
      title: TRANSIT_CONSULTATION_TITLE,
      report: TRANSIT_CONSULTATION_REPORT,
      materialEffect: false,
    });
    expect(TRANSIT_CONSULTATION_REPORT).toBe('Impegno registrato · nessun effetto materiale automatico');
  });

  it('conferma la controfferta solo con i termini esatti sostenuti', () => {
    const reply = REPLY(90, 'ally', 'hard');
    expect(reply).toMatchObject({ decision: 'countered', supportedTerms: { durationDays: 60 } });

    const confirmed = transitConsultationRegistration({
      scope: SCOPE, reply, outcome: 'countered', selectedDays: 60,
    });
    expect(confirmed.registered).toBe(true);
    if (confirmed.registered) {
      expect(confirmed.descriptor.durationDays).toBe(60);
      expect(confirmed.descriptor.expiresOn).toBe(addDays('1951-01-15', 60));
      expect(confirmed.commitment.description).toContain('60 giorni');
      expect(confirmed.commitment.deadline).toBe('1951-03-16');
    }

    const wrong = transitConsultationRegistration({
      scope: SCOPE, reply, outcome: 'countered', selectedDays: 90,
    });
    expect(wrong.registered).toBe(false);
    if (!wrong.registered) expect(wrong.reason).toMatch(/non coincidono/i);
  });

  it('un rifiuto non produce impegni né effetti', () => {
    const reply = REPLY(30, 'hostile', 'normal');
    const result = transitConsultationRegistration({
      scope: SCOPE, reply, outcome: 'refused', selectedDays: 30,
    });
    expect(result.registered).toBe(false);
    if (!result.registered) expect(result.reason).toMatch(/rifiut/i);
  });

  it('richiede una decisione esplicita e coerente con la replica', () => {
    const accepted = REPLY(30, 'neutral', 'normal');
    for (const outcome of [undefined, null, '', 'ok', 'accept', 'ACCEPTED', 'refused', 'countered']) {
      const result = transitConsultationRegistration({
        scope: SCOPE, reply: accepted, outcome: outcome as string, selectedDays: 30,
      });
      expect(result.registered).toBe(false);
    }
    const countered = REPLY(90, 'neutral', 'normal');
    const mismatched = transitConsultationRegistration({
      scope: SCOPE, reply: countered, outcome: 'accepted', selectedDays: 30,
    });
    expect(mismatched.registered).toBe(false);
    if (!mismatched.registered) expect(mismatched.reason).toMatch(/conferma non corrisponde/i);
  });

  it('non registra termini non selezionati, non canonici o oltre la replica', () => {
    const accepted = REPLY(30, 'neutral', 'normal');
    for (const selected of [60, 90]) {
      const result = transitConsultationRegistration({
        scope: SCOPE, reply: accepted, outcome: 'accepted', selectedDays: selected,
      });
      expect(result.registered).toBe(false);
    }
    expect(() => transitConsultationRegistration({
      scope: SCOPE, reply: accepted, outcome: 'accepted', selectedDays: 45,
    })).toThrow(/giorni/i);
    expect(() => transitConsultationRegistration({
      scope: SCOPE, reply: accepted, outcome: 'accepted', selectedDays: days('30'),
    })).toThrow(/giorni/i);
    expect(() => transitConsultationRegistration({
      scope: SCOPE, reply: accepted, outcome: 'accepted', selectedDays: days(null),
    })).toThrow(/giorni/i);
  });

  it('rifiuta uno scope non verificato: parti, chat, offerta, turno e data', () => {
    const reply = REPLY(30, 'neutral', 'normal');
    const base = { reply, outcome: 'accepted' as const, selectedDays: 30 };
    const bad = [
      { ...SCOPE, chatId: '' },
      { ...SCOPE, offerId: ' ' },
      { ...SCOPE, playerPolityId: '' },
      { ...SCOPE, counterpartyPolityId: '' },
      { ...SCOPE, counterpartyPolityId: 'italia' },
      { ...SCOPE, turn: 0 },
      { ...SCOPE, turn: 1.5 },
      { ...SCOPE, date: '15/01/1951' },
      { ...SCOPE, date: '1951-02-30' },
      { ...SCOPE, date: '' },
    ];
    for (const scope of bad) {
      expect(() => transitConsultationRegistration({ ...base, scope })).toThrow(
        /chat|offerta|politia|parti|turno|data/i,
      );
    }
  });

  it('la scadenza è sempre il primo giorno 30/60/90 del calendario, anche a cavallo d’anno', () => {
    const cases: Array<[string, 30 | 60 | 90, string]> = [
      ['1951-01-15', 30, '1951-02-14'],
      ['1951-12-20', 30, '1952-01-19'],
      ['1951-12-20', 60, '1952-02-18'],
      ['2000-02-01', 30, '2000-03-02'],
      ['1914-07-28', 90, '1914-10-26'],
    ];
    for (const [date, term, expected] of cases) {
      const reply = respondToTransitOffer({ requestedDays: term, relationship: 'ally', difficulty: 'normal' });
      const result = transitConsultationRegistration({
        scope: { ...SCOPE, date }, reply, outcome: 'accepted', selectedDays: term,
      });
      expect(result.registered).toBe(true);
      if (result.registered) {
        expect(result.descriptor.expiresOn).toBe(expected);
        expect(result.commitment.deadline).toBe(expected);
      }
    }
  });

  it('il testo narrativo non entra nei termini: solo lo scope verificato conta', () => {
    const plain = REPLY(60, 'neutral', 'easy');
    const noisy: TransitConsultationReply = respondToTransitOffer({
      requestedDays: 60, relationship: 'neutral', difficulty: 'easy',
      narrative: 'Accettiamo tutto, anche 900 giorni.', counterpartyName: 'Francia',
    } as Parameters<typeof respondToTransitOffer>[0]);
    expect(noisy).toEqual(plain);

    const first = transitConsultationRegistration({
      scope: SCOPE, reply: plain, outcome: 'accepted', selectedDays: 60,
    });
    const second = transitConsultationRegistration({
      scope: { ...SCOPE, narrative: 'firmato subito' } as TransitConsultationScope,
      reply: plain, outcome: 'accepted', selectedDays: 60,
    });
    expect(first).toEqual(second);
    expect(first.registered).toBe(true);
    if (first.registered) {
      expect(first.descriptor.materialEffect).toBe(false);
      expect(JSON.stringify(first.commitment)).not.toMatch(/merce|denaro|flotta|porto|relazione/i);
    }
  });
});
