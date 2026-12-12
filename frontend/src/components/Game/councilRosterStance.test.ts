/**
 * P1 — la posizione del ministro accanto allo stato della sedia nel roster.
 * ========================================================================
 * La riga si legge dallo STESSO journal della proposta (`CouncilProposalView`):
 * nessuno store parallelo, nessuna data di sistema. Il testo è prescritto dal
 * piano P1 («Favorevole — proposta il …», poi «atto firmato il …»); un rifiuto
 * resta una decisione del Presidente, non un ministro «contrario».
 */
import { describe, expect, it } from 'vitest';
import type { CouncilProposalStatus, CouncilProposalView } from '../../services/api';
import { councilProposalDecidedContext, councilRosterStanceLabel } from './CouncilProposalCard';

interface ProposalOverrides {
  status?: CouncilProposalStatus;
  createdDate?: string;
  changedDate?: string;
  changedBy?: string;
  anchorDate?: string;
  signedDate?: string | null;
}

function proposal(overrides: ProposalOverrides = {}): CouncilProposalView {
  return {
    id: 'proposal-1',
    seat: 'tesoro',
    branchId: 'branch-1',
    intentKey: 'tesoro:rimborso-nominale:debito',
    content: {
      title: 'Rimborsare il debito',
      problem: 'Il debito pesa sul bilancio.',
      action: 'Rimborsare titoli con la cassa positiva.',
      cost: '1,00 mld',
      expectedEffect: 'Debito lordo -1,00 mld',
      risk: 'La cassa si riduce.',
    },
    status: overrides.status ?? 'proposed',
    version: 1,
    anchor: { turn: 1, date: overrides.anchorDate ?? '1951-01-01', worldRevision: 1 },
    createdBy: 'Tesoro',
    createdDate: overrides.createdDate ?? '1951-01-01',
    changedBy: overrides.changedBy ?? 'Tesoro',
    changedDate: overrides.changedDate ?? '1951-01-01',
    actionId: null,
    queueState: null,
    outcome: 'non_verificato',
    execution: {
      state: 'planned',
      actionId: null,
      amountMld: null,
      signedDate: overrides.signedDate ?? null,
      appliedDate: null,
      receipt: null,
    },
  };
}

describe('P1 — posizione del ministro nel roster', () => {
  it('senza proposta non inventa una posizione', () => {
    expect(councilRosterStanceLabel(null)).toBeNull();
  });

  it('la proposta appena registrata porta la data di creazione in GG/MM/AAAA', () => {
    expect(councilRosterStanceLabel(proposal())).toBe('Favorevole — proposta il 01/01/1951');
  });

  it('anche la bozza approvata resta una proposta: non è un atto firmato', () => {
    expect(councilRosterStanceLabel(proposal({ status: 'approved', changedDate: '1951-02-10' })))
      .toBe('Favorevole — proposta il 01/01/1951');
  });

  it('se manca la data di creazione usa l’ancora registrata', () => {
    const withoutCreated = { ...proposal(), createdDate: '' };
    expect(councilRosterStanceLabel(withoutCreated)).toBe('Favorevole — proposta il 01/01/1951');
  });

  it('una data non valida non diventa un giorno: ripiega sull’ancora', () => {
    const invalid = proposal({ createdDate: '1951-02-31', anchorDate: '1951-03-07' });
    expect(councilRosterStanceLabel(invalid)).toBe('Favorevole — proposta il 07/03/1951');
  });

  it('senza date valide omette la data invece di inventarla', () => {
    const undated = proposal({ createdDate: '', anchorDate: 'not-a-day' });
    expect(councilRosterStanceLabel(undated)).toBe('Favorevole — proposta');
  });

  it('dopo la firma parla di atto firmato, non di esecuzione', () => {
    const signed = proposal({ status: 'signed', changedDate: '1951-02-10', signedDate: '1951-02-09' });
    expect(councilRosterStanceLabel(signed)).toBe('Favorevole — atto firmato il 09/02/1951');
    expect(councilRosterStanceLabel(signed)).not.toContain('eseguit');
  });

  it('se manca la data della firma usa la data registrata della transizione', () => {
    const signed = proposal({ status: 'signed', signedDate: null, changedDate: '1951-02-10' });
    expect(councilRosterStanceLabel(signed)).toBe('Favorevole — atto firmato il 10/02/1951');
  });

  it('una data di firma non valida non viene mostrata', () => {
    const signed = proposal({ status: 'signed', signedDate: '1951-02-30', changedDate: '1951-03-01' });
    expect(councilRosterStanceLabel(signed)).toBe('Favorevole — atto firmato il 01/03/1951');
    const undated = proposal({ status: 'signed', signedDate: null, changedDate: '1951-02-30' });
    expect(councilRosterStanceLabel(undated)).toBe('Favorevole — atto firmato');
  });

  it('il rifiuto è del Presidente: il ministro resta favorevole, mai «contrario»', () => {
    const rejected = proposal({ status: 'rejected', changedDate: '1951-04-05' });
    const label = councilRosterStanceLabel(rejected);
    expect(label).toBe('Favorevole — proposta respinta dal Presidente il 05/04/1951');
    expect(label).not.toMatch(/contrari|ostile|contrario/i);
  });

  it('anche un rifiuto senza data resta una decisione del Presidente', () => {
    const rejected = proposal({ status: 'rejected', changedDate: '' });
    expect(councilRosterStanceLabel(rejected)).toBe('Favorevole — proposta respinta dal Presidente');
  });
});

describe('P1 — la decisione già presa nomina chi ha deciso', () => {
  it('una proposta respinta dal Presidente porta il suo ruolo', () => {
    expect(councilProposalDecidedContext(proposal({ status: 'rejected', changedBy: 'presidente', changedDate: '1951-04-05' })))
      .toBe('Già decisa: respinta dal Presidente il 5 aprile 1951.');
  });

  it('una sedia conosciuta usa l’etichetta del gabinetto, non il testo grezzo', () => {
    expect(councilProposalDecidedContext(proposal({ status: 'rejected', changedBy: 'tesoro' })))
      .toBe('Già decisa: respinta dal Ministro del Tesoro il 1 gennaio 1951.');
    expect(councilProposalDecidedContext(proposal({ status: 'signed', changedBy: 'Tesoro' })))
      .toBe('Già decisa: firmata dal Ministro del Tesoro il 1 gennaio 1951.');
  });

  it('un attore sconosciuto o assente non diventa una frase inventata', () => {
    expect(councilProposalDecidedContext(proposal({ status: 'rejected', changedBy: 'anonimo' })))
      .toBe('Già decisa: respinta il 1 gennaio 1951.');
    expect(councilProposalDecidedContext(proposal({ status: 'rejected', changedBy: '' })))
      .toBe('Già decisa: respinta il 1 gennaio 1951.');
  });

  it('una firma usa la data registrata e ricade sulla transizione se è impossibile', () => {
    const signed = proposal({ status: 'signed', changedBy: 'presidente', changedDate: '1951-02-10', signedDate: '1951-02-09' });
    expect(councilProposalDecidedContext(signed)).toBe('Già decisa: firmata dal Presidente il 9 febbraio 1951.');
    const impossible = proposal({ status: 'signed', changedBy: 'presidente', changedDate: '1951-02-10', signedDate: '1951-02-30' });
    expect(councilProposalDecidedContext(impossible)).toBe('Già decisa: firmata dal Presidente il 10 febbraio 1951.');
  });

  it('solo una proposta chiusa ha una decisione da raccontare', () => {
    expect(councilProposalDecidedContext(null)).toBeNull();
    expect(councilProposalDecidedContext(proposal({ status: 'proposed' }))).toBeNull();
    expect(councilProposalDecidedContext(proposal({ status: 'approved' }))).toBeNull();
  });
});
