/**
 * Registro degli impegni: il client traduce tipo, stato e scadenza già calcolati
 * dal motore. Nessun conteggio di giorni inventato e nessuno stato dedotto.
 */
import { describe, expect, it } from 'vitest';
import {
  activeCommitmentsOf, commitmentBriefingLine, commitmentPartiesText, commitmentStatusLabel,
  commitmentStatusLabelFor, commitmentTimingText, commitmentTone, commitmentTypeLabel,
  commitmentTypeLabelFor, daysUntil, formatCommitmentDate, isTransitConsultationCommitment,
  sortCommitments, TRANSIT_CONSULTATION_ID_PREFIX,
} from './commitments';
import type { Commitment } from '../../services/api';

const commitment = (over: Partial<Commitment> = {}): Commitment => ({
  id: 'ITA|FRA|treaty|patto', type: 'treaty', actor: 'ITA', counterparty: 'FRA',
  description: 'Patto di non aggressione', createdDate: '1951-01-01', createdTurn: 1,
  status: 'active', deadline: null, sourceEventId: null, importance: 3,
  updatedDate: '1951-01-01', updatedTurn: 1, note: '', ...over,
});

describe('GAMEPLAY-LONG — registro degli impegni', () => {
  it('traduce tipi e stati, senza inventare etichette', () => {
    expect(commitmentTypeLabel('treaty')).toBe('Trattato');
    expect(commitmentTypeLabel('ultimatum')).toBe('Ultimatum');
    expect(commitmentTypeLabel('boh')).toBe('boh');
    expect(commitmentStatusLabel('broken')).toBe('tradito');
    expect(commitmentStatusLabel('active')).toBe('in vigore');
    expect(commitmentStatusLabel('strano')).toBe('strano');
  });

  it('il tono segue lo stato e l’importanza del motore', () => {
    expect(commitmentTone(commitment({ status: 'broken' }))).toBe('critical');
    expect(commitmentTone(commitment({ status: 'fulfilled' }))).toBe('positive');
    expect(commitmentTone(commitment({ status: 'expired' }))).toBe('warning');
    expect(commitmentTone(commitment({ status: 'superseded' }))).toBe('neutral');
    expect(commitmentTone(commitment({ importance: 3 }))).toBe('warning');
    expect(commitmentTone(commitment({ importance: 1 }))).toBe('neutral');
  });

  it('conta i giorni residui solo con date leggibili', () => {
    expect(daysUntil('1951-01-31', '1951-01-01')).toBe(30);
    expect(daysUntil('1951-01-01', '1951-01-31')).toBe(-30);
    expect(daysUntil(null, '1951-01-01')).toBeNull();
    expect(daysUntil('non-data', '1951-01-01')).toBeNull();
  });

  it('racconta la scadenza con le date del motore', () => {
    expect(commitmentTimingText(commitment({ deadline: '1951-01-31' }), '1951-01-19')).toBe('scade fra 12 giorni');
    expect(commitmentTimingText(commitment({ deadline: '1951-01-20' }), '1951-01-19')).toBe('scade fra 1 giorno');
    expect(commitmentTimingText(commitment({ deadline: '1951-01-19' }), '1951-01-19')).toBe('scade oggi');
    expect(commitmentTimingText(commitment({ deadline: '1951-01-10' }), '1951-01-19')).toBe('scaduto il 10 gen 1951');
    expect(commitmentTimingText(commitment(), '1951-03-01')).toBe('dal 1 gen 1951');
  });

  it('mostra le parti e l’impegno interno', () => {
    expect(commitmentPartiesText(commitment())).toBe('ITA → FRA');
    expect(commitmentPartiesText(commitment({ counterparty: null }))).toBe('ITA (interno)');
  });

  it('ordina per urgenza reale: prima ciò che stringe', () => {
    const today = '1951-01-10';
    const sorted = sortCommitments([
      commitment({ id: 'storia', status: 'fulfilled', importance: 3 }),
      commitment({ id: 'lontano', importance: 3, deadline: '1952-01-01' }),
      commitment({ id: 'vicino', importance: 1, deadline: '1951-01-20' }),
      commitment({ id: 'tradito', status: 'broken', importance: 2 }),
      commitment({ id: 'vigore', importance: 2 }),
    ], today);
    expect(sorted.map(item => item.id)).toEqual(['vicino', 'lontano', 'vigore', 'tradito', 'storia']);
    // A parità di rango conta l'importanza, poi il turno: nessun ordine casuale.
    const tied = sortCommitments([
      commitment({ id: 'b', importance: 1, createdTurn: 5 }),
      commitment({ id: 'a', importance: 1, createdTurn: 5 }),
      commitment({ id: 'c', importance: 3, createdTurn: 2 }),
    ], today);
    expect(tied.map(item => item.id)).toEqual(['c', 'a', 'b']);
  });

  it('tiene solo gli impegni in vigore', () => {
    expect(activeCommitmentsOf([
      commitment({ id: 'a' }), commitment({ id: 'b', status: 'broken' }),
    ]).map(item => item.id)).toEqual(['a']);
    expect(activeCommitmentsOf(null)).toEqual([]);
  });

  it('riconosce solo il namespace esatto del motore: prefisso + UUID canonico', () => {
    // Il motore apre il namespace solo con un UUID completo, come il backend.
    const engineId = `${TRANSIT_CONSULTATION_ID_PREFIX}0f9a4a2e-6c1d-4b7a-9e21-3f4c5d6e7a8b`;
    expect(isTransitConsultationCommitment(engineId)).toBe(true);
    expect(isTransitConsultationCommitment(
      `${TRANSIT_CONSULTATION_ID_PREFIX}0F9A4A2E-6C1D-4B7A-9E21-3F4C5D6E7A8B`,
    )).toBe(true);

    // Un ID che inizia col prefisso ma non è un UUID resta del modello: nessuna
    // etichetta, nessun lessico e nessuna protezione della consultazione.
    for (const forged of [
      `${TRANSIT_CONSULTATION_ID_PREFIX}engine-1`,
      `${TRANSIT_CONSULTATION_ID_PREFIX}not-a-uuid`,
      `${TRANSIT_CONSULTATION_ID_PREFIX}0f9a4a2e-6c1d-4b7a-9e21-3f4c5d6e7a8`,
      `${TRANSIT_CONSULTATION_ID_PREFIX}0f9a4a2e-6c1d-4b7a-0e21-3f4c5d6e7a8b`,
      TRANSIT_CONSULTATION_ID_PREFIX,
      '0f9a4a2e-6c1d-4b7a-9e21-3f4c5d6e7a8b',
    ]) {
      expect(isTransitConsultationCommitment(forged)).toBe(false);
    }
    expect(isTransitConsultationCommitment(null)).toBe(false);
    expect(isTransitConsultationCommitment(undefined)).toBe(false);

    const forgedCommitment = commitment({
      id: `${TRANSIT_CONSULTATION_ID_PREFIX}engine-1`,
      type: 'trade-agreement',
      status: 'expired',
      importance: 3,
    });
    expect(commitmentTypeLabelFor(forgedCommitment)).toBe('Accordo commerciale');
    expect(commitmentStatusLabelFor(forgedCommitment)).toBe('decaduto');
    expect(commitmentTone(forgedCommitment)).toBe('warning');
  });

  it('distingue una consultazione sui transiti dal resto del registro', () => {
    const consultation = commitment({
      id: `${TRANSIT_CONSULTATION_ID_PREFIX}0f9a4a2e-6c1d-4b7a-9e21-3f4c5d6e7a8b`,
      type: 'trade-agreement',
      description: 'Consultazione sui transiti commerciali per 30 giorni, fino al 3 marzo 1951.',
      deadline: '1951-03-03',
      note: 'Consultazione terminata alla scadenza.',
    });
    expect(isTransitConsultationCommitment(consultation.id)).toBe(true);
    expect(isTransitConsultationCommitment(commitment().id)).toBe(false);

    // Il tipo persistito non cambia: cambia solo la parola mostrata.
    expect(consultation.type).toBe('trade-agreement');
    expect(commitmentTypeLabel('trade-agreement')).toBe('Accordo commerciale');
    expect(commitmentTypeLabelFor(consultation)).toBe('Consultazione sui transiti');
    expect(commitmentTypeLabelFor(commitment())).toBe('Trattato');

    // Una consultazione conclusa non si legge come un impegno «decaduto».
    expect(commitmentStatusLabelFor({ ...consultation, status: 'expired' })).toBe('conclusa');
    expect(commitmentStatusLabelFor(consultation)).toBe('in vigore');
    expect(commitmentStatusLabelFor({ ...commitment(), status: 'expired' })).toBe('decaduto');

    // Anche la riga del briefing usa il nome onesto della consultazione.
    expect(commitmentBriefingLine(consultation, '1951-02-10'))
      .toContain('Consultazione sui transiti ITA → FRA');
  });

  it('la riga del briefing è completa ma breve', () => {
    const line = commitmentBriefingLine(commitment({ type: 'ultimatum', counterparty: 'AUT', deadline: '1951-01-22' }), '1951-01-10');
    expect(line).toBe('Ultimatum ITA → AUT: Patto di non aggressione · scade fra 12 giorni');
    expect(formatCommitmentDate('1815-09-08')).toBe('8 set 1815');
  });
});
