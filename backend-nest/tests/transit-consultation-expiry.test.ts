/**
 * P3 blocco B2a — scadenza e superficie della consultazione sui transiti.
 * =====================================================================
 *
 * La review del blocco A ha rilevato un'ambiguità: una consultazione sui
 * transiti che arriva alla scadenza non è «non onorata» come un obbligo futuro
 * generico, e non è nemmeno un «accordo commerciale» qualsiasi. Solo il
 * namespace del motore (`transit-consultation:`) riceve la nota e l'etichetta
 * specifiche; gli impegni legacy del modello restano con le parole di prima.
 * Nessuna migrazione di tipo, nessun effetto: solo lessico onesto.
 */
import { describe, expect, it } from 'vitest';
import {
  COMMITMENT_TYPE_LABEL,
  applyCommitmentProposals,
  describeCommitments,
  TRANSIT_CONSULTATION_COMMITMENT_LABEL,
  TRANSIT_CONSULTATION_COMMITMENT_PREFIX,
  TRANSIT_CONSULTATION_EXPIRY_NOTE,
  commitmentDisplayTypeLabel,
  isEngineOriginCommitmentId,
  type Commitment,
} from '../src/core/simulation/Commitments';

const active = (over: Partial<Commitment> = {}): Commitment => ({
  id: 'ITA|FRA|trade-agreement|consultazione',
  type: 'trade-agreement',
  actor: 'ITA',
  counterparty: 'FRA',
  description: 'Consultazione sui transiti commerciali per 30 giorni, fino al 3 marzo 1951.',
  createdDate: '1951-02-01',
  createdTurn: 4,
  status: 'active',
  deadline: '1951-03-03',
  sourceEventId: 'offerta-1',
  importance: 2,
  updatedDate: '1951-02-01',
  updatedTurn: 4,
  note: '',
  ...over,
});

const ENGINE_UUID = '2f8c1e4a-9b7d-4c3e-8a1f-6d5b2c9e7a10';

const engine = (over: Partial<Commitment> = {}): Commitment => active({
  id: `${TRANSIT_CONSULTATION_COMMITMENT_PREFIX}${ENGINE_UUID}`,
  ...over,
});

describe('P3-B2a — scadenza canonica della consultazione', () => {
  it('una consultazione scaduta non è «non onorata»', () => {
    const expired = applyCommitmentProposals([engine()], [], { date: '1951-03-04', turn: 5 });
    expect(expired.updated).toHaveLength(1);
    expect(expired.updated[0].status).toBe('expired');
    expect(expired.updated[0].note).toBe(TRANSIT_CONSULTATION_EXPIRY_NOTE);
    expect(expired.updated[0].note).not.toMatch(/non onorat/i);
    expect(expired.updated[0].note).not.toMatch(/ultimatum/i);
  });

  it('gli altri impegni mantengono le note di sempre', () => {
    const generic = applyCommitmentProposals([active({ id: 'legacy-1' })], [], {
      date: '1951-03-04', turn: 5,
    });
    expect(generic.updated[0].note).toBe('Obbligo futuro non onorato entro la scadenza.');

    const ultimatum = applyCommitmentProposals([
      active({ id: 'legacy-ultimatum', type: 'ultimatum' }),
    ], [], { date: '1951-03-04', turn: 5 });
    expect(ultimatum.updated[0].note).toBe('Ultimatum scaduto senza risposta.');
  });

  it('la consultazione ha un’etichetta distinta, senza cambiare il tipo salvato', () => {
    expect(isEngineOriginCommitmentId(engine().id)).toBe(true);
    expect(isEngineOriginCommitmentId(active().id)).toBe(false);
    expect(commitmentDisplayTypeLabel(engine())).toBe(TRANSIT_CONSULTATION_COMMITMENT_LABEL);
    expect(TRANSIT_CONSULTATION_COMMITMENT_LABEL).toBe('Consultazione sui transiti');
    // Il tipo persistito resta quello del dominio: nessuna migrazione.
    expect(engine().type).toBe('trade-agreement');
    expect(COMMITMENT_TYPE_LABEL['trade-agreement']).toBe('Accordo commerciale');
    expect(commitmentDisplayTypeLabel(active())).toBe('Accordo commerciale');
  });

  it('il blocco del prompt usa le parole giuste per la consultazione', () => {
    const text = describeCommitments([engine(), active({ id: 'legacy-2' })], {
      today: '1951-02-10',
    });
    expect(text).toContain('Consultazione sui transiti ITA verso FRA');
    expect(text).toContain('Accordo commerciale ITA verso FRA');
    expect(text).not.toMatch(/non onorat/i);
  });
});
