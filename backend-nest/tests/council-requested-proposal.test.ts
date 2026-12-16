import { describe, expect, it } from 'vitest';
import { isCouncilProposalRequest, parseCouncilProposalSpeech, stripCouncilProposalSpeech } from '../src/core/government/CouncilRequestedProposal';

const block = (factKeys: string[]) => 'Ecco un’opzione.\n\x60\x60\x60council_proposal\n'
  + JSON.stringify({ title: 'Rivedere il sostegno', action: 'Aumentare il sostegno alla popolazione.',
    risk: 'Il bilancio può peggiorare.', expectedEffect: 'Il sostegno potrebbe crescere.', factKeys }) + '\n\x60\x60\x60';

describe('Richieste di proposta durante una seduta', () => {
  it('distingue l’invito a proporre da domande di stato, anche se nominano proposte', () => {
    expect(isCouncilProposalRequest('Fammi una proposta per la sanità.')).toBe(true);
    expect(isCouncilProposalRequest('Mi proponi una misura per le scuole?')).toBe(true);
    expect(isCouncilProposalRequest('Quante proposte sono in attesa?')).toBe(false);
    expect(isCouncilProposalRequest('Quanti reparti ho?')).toBe(false);
  });

  it('accetta solo una scheda completa con evidenze esplicite della sedia', () => {
    const facts = { stability: 'Stabilità: 34/100' };
    expect(parseCouncilProposalSpeech(block(['stability']), facts)).toMatchObject({
      content: { problem: 'Stabilità: 34/100', cost: null }, keys: ['stability'],
    });
    expect(parseCouncilProposalSpeech(block(['stability', 'spesaInesistente']), facts)).toBeNull();
    expect(parseCouncilProposalSpeech(block(['stability']).slice(0, -3), facts)).toBeNull();
    expect(stripCouncilProposalSpeech(block(['stability']))).toBe('Ecco un’opzione.');
  });
});
