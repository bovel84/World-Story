/**
 * P3 — Consultazione sui transiti: esiti del tentativo dopo una lettura
 * ====================================================================
 *
 * Un tentativo con esito ignoto («Riprova» attivo) non deve bloccare il tavolo
 * quando il turno o lo snapshot cambiano. Qui si verificano le sole regole pure:
 *
 *  - stessa ancora → il tentativo resta e il retry è esattamente lo stesso;
 *  - ancora cambiata e offerta già confermata dal server → si adotta la prova;
 *  - ancora cambiata e stato non verificabile → il tentativo si ritira con un
 *    avviso onesto: mai «non inviata», mai «applicata» senza prova del server.
 */
import { describe, expect, it } from 'vitest';
import {
  carryConsultationNotice,
  CONSULTATION_PENDING_NOTICES,
  resolveConsultationPending,
  type ConsultationPending,
} from './transitConsultation';
import type { ConsultationAnchor, ConsultationOffer, ConsultationRead } from '../../services/api';

const ANCHOR_1: ConsultationAnchor = { branchId: 'branch-1', turn: 1, date: '1951-01-01', worldRevision: 1 };
const ANCHOR_2: ConsultationAnchor = { branchId: 'branch-1', turn: 2, date: '1951-02-01', worldRevision: 2 };
const COMMAND_ANCHOR_1 = { branchId: 'branch-1', turn: 1, worldRevision: 1 };

const offer = (over: Partial<ConsultationOffer> = {}): ConsultationOffer => ({
  id: 'offer-1',
  state: 'offered',
  stateLabel: 'offerta',
  status: 'proposed',
  version: 1,
  requestedDays: 30,
  supportedDays: 30,
  selectedDays: null,
  engineDecision: 'accepted',
  anchor: ANCHOR_1,
  stale: false,
  reply: { decision: 'accepted', requestedDays: 30, supportedDays: 30, reason: 'La controparte accetta 30 giorni.' },
  commitmentId: null,
  commitment: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  decidedAt: null,
  ...over,
});

const read = (over: Partial<ConsultationRead> = {}): ConsultationRead => ({
  chat: { id: 'chat-1', counterpartyPolityId: 'FRA', counterpartyName: 'Francia' },
  playerPolityId: 'ITA',
  anchor: ANCHOR_1,
  canWrite: true,
  writeBlockedReason: null,
  latest: null,
  history: [],
  historyLimit: 20,
  materialEffect: false,
  ...over,
});

const pending = (over: Partial<ConsultationPending> = {}): ConsultationPending => ({
  kind: 'confirm',
  token: 'token-esatto',
  offerId: 'offer-1',
  version: 1,
  selectedDays: 30,
  anchor: COMMAND_ANCHOR_1,
  ...over,
});

const confirmed = (commitment: ConsultationOffer['commitment'] = {
  id: 'commit-1', deadline: '1951-03-03', status: 'in vigore', materialEffect: false,
}) => offer({
  state: 'confirmed',
  stateLabel: 'confermata',
  status: 'confirmed',
  version: 2,
  selectedDays: 30,
  commitmentId: 'commit-1',
  commitment,
});

describe('P3-C — tentativo irrisolto dopo il cambio di ancora', () => {
  it('stessa ancora: il retry resta esattamente lo stesso tentativo', () => {
    const resolution = resolveConsultationPending({
      pending: pending(),
      read: read({ latest: offer() }),
    });
    expect(resolution).toEqual({
      keep: true, retire: false, adopt: null, notice: null,
    });
  });

  it('ancora cambiata: il tentativo si ritira con esito non verificabile, senza vecchio retry', () => {
    const resolution = resolveConsultationPending({
      pending: pending(),
      read: read({ anchor: ANCHOR_2, latest: null }),
    });
    expect(resolution.keep).toBe(false);
    expect(resolution.retire).toBe(true);
    expect(resolution.adopt).toBeNull();
    expect(resolution.notice).toBe(CONSULTATION_PENDING_NOTICES.unverified.confirm);
    // Nessuna affermazione sull'invio o sull'applicazione senza prova.
    expect(resolution.notice).not.toMatch(/non (è stata )?inviata|applicata|registrata/i);
  });

  it('una proposta senza id non è attribuibile: si ritira come non verificabile', () => {
    const resolution = resolveConsultationPending({
      pending: pending({ kind: 'propose', offerId: undefined, version: undefined, selectedDays: undefined }),
      read: read({ anchor: ANCHOR_2 }),
    });
    expect(resolution.retire).toBe(true);
    expect(resolution.adopt).toBeNull();
    expect(resolution.notice).toBe(CONSULTATION_PENDING_NOTICES.unverified.propose);
  });

  it('ancora cambiata e offerta già confermata dal server: si adotta la prova reale', () => {
    const adopted = confirmed();
    const resolution = resolveConsultationPending({
      pending: pending(),
      read: read({ anchor: ANCHOR_2, latest: adopted }),
    });
    expect(resolution.retire).toBe(true);
    expect(resolution.keep).toBe(false);
    expect(resolution.adopt).toBe(adopted);
    expect(resolution.notice).toBe(CONSULTATION_PENDING_NOTICES.confirmedWithProof);
    expect(resolution.notice).toContain('Registro');
  });

  it('confermata ma senza prova: si dice che la prova manca, non che l’impegno c’è', () => {
    const resolution = resolveConsultationPending({
      pending: pending(),
      read: read({ anchor: ANCHOR_2, latest: confirmed('unknown') }),
    });
    expect(resolution.retire).toBe(true);
    expect(resolution.adopt).not.toBeNull();
    expect(resolution.notice).toBe(CONSULTATION_PENDING_NOTICES.confirmedWithoutProof);
    expect(resolution.notice).toContain('prova');
    expect(resolution.notice).not.toContain('Registro');
  });

  it('stessa ancora ma il server ha già confermato la stessa offerta: si adotta la prova', () => {
    const adopted = confirmed();
    const resolution = resolveConsultationPending({
      pending: pending(),
      read: read({ latest: adopted }),
    });
    expect(resolution.retire).toBe(true);
    expect(resolution.adopt).toBe(adopted);
    expect(resolution.notice).toBe(CONSULTATION_PENDING_NOTICES.confirmedWithProof);
  });

  it('offerta chiusa senza impegno: stato noto dal server, nessun retry', () => {
    const closed = offer({
      state: 'rejected', stateLabel: 'chiusa', status: 'rejected', version: 2,
    });
    const resolution = resolveConsultationPending({
      pending: pending({ kind: 'reject', selectedDays: undefined }),
      read: read({ anchor: ANCHOR_2, latest: closed }),
    });
    expect(resolution.retire).toBe(true);
    expect(resolution.adopt).toBe(closed);
    expect(resolution.notice).toBe(CONSULTATION_PENDING_NOTICES.closedWithoutCommitment);
  });

  it('la conferma di un’altra offerta non presta la sua prova al tentativo', () => {
    const other = confirmed();
    const resolution = resolveConsultationPending({
      pending: pending(),
      read: read({ anchor: ANCHOR_2, latest: { ...other, id: 'offer-2' } }),
    });
    expect(resolution.retire).toBe(true);
    expect(resolution.adopt).toBeNull();
    expect(resolution.notice).toBe(CONSULTATION_PENDING_NOTICES.unverified.confirm);
  });

  it('senza lettura né ancora nota non si decide nulla: il tentativo resta', () => {
    const resolution = resolveConsultationPending({
      pending: pending(),
      read: null,
      anchor: null,
    });
    expect(resolution.keep).toBe(true);
    expect(resolution.retire).toBe(false);
    expect(resolution.notice).toBeNull();
  });
});

describe('P3-C — un avviso appartiene al tavolo che l’ha prodotto', () => {
  const SCOPE_1 = 'game-1:chat-1:branch-1:1:1';
  const SCOPE_2 = 'game-1:chat-1:branch-1:2:2';
  const NOTICE = CONSULTATION_PENDING_NOTICES.unverified.confirm;

  it('la rilettura forzata dello stesso tavolo non cancella l’avviso', () => {
    const carried = carryConsultationNotice({
      previous: { notice: NOTICE, noticeScopeKey: SCOPE_1 },
      scopeKey: SCOPE_1,
    });
    expect(carried).toEqual({ notice: NOTICE, noticeScopeKey: SCOPE_1 });
  });

  it('un tavolo nuovo non eredita l’avviso del tavolo precedente', () => {
    const carried = carryConsultationNotice({
      previous: { notice: NOTICE, noticeScopeKey: SCOPE_1 },
      scopeKey: SCOPE_2,
    });
    expect(carried).toEqual({ notice: null, noticeScopeKey: null });
  });

  it('un avviso nuovo sostituisce il precedente e si ancora al tavolo corrente', () => {
    const carried = carryConsultationNotice({
      previous: { notice: NOTICE, noticeScopeKey: SCOPE_1 },
      scopeKey: SCOPE_2,
      next: CONSULTATION_PENDING_NOTICES.confirmedWithoutProof,
    });
    expect(carried).toEqual({
      notice: CONSULTATION_PENDING_NOTICES.confirmedWithoutProof,
      noticeScopeKey: SCOPE_2,
    });
    // Lo scope precedente non è più associato a nessun avviso.
    expect(carryConsultationNotice({
      previous: carried,
      scopeKey: SCOPE_1,
    })).toEqual({ notice: null, noticeScopeKey: null });
  });

  it('senza avviso precedente non si inventa nulla', () => {
    expect(carryConsultationNotice({
      previous: { notice: null, noticeScopeKey: null },
      scopeKey: SCOPE_1,
    })).toEqual({ notice: null, noticeScopeKey: null });
  });
});
