import { describe, expect, it } from 'vitest';
import { buildConsequenceBoard } from './consequenceBoard';
import type { ProposalActDraft } from './actDraft';

const draft: ProposalActDraft = { id: 'w', seat: 'council', roadId: 'r', title: 'Guerra', text: 'Dichiariamo guerra all’Austria.', capability: 'text-order', note: '' };
const preview = (warPlan: any[]) => ({
  feasible: true, costs: { timeDays: 0, inputs: [], upkeep: [], basis: 'none' as const },
  prerequisites: [], risks: [], warnings: [], summary: 'Ordine registrabile', warPlan,
});
const all = (board: ReturnType<typeof buildConsequenceBoard>) => board.groups.flatMap(group => group.entries.map(e => `${e.label}: ${e.detail}`));

describe('Plancia delle conseguenze — atto di guerra', () => {
  it('mostra dichiarazione, reparti e fronte prima della firma', () => {
    const board = buildConsequenceBoard({ draft, snapshotKey: 's', preview: preview([{
      target: 'Austria', recognized: true, alreadyHostile: false, border: true, staging: ['Verona'],
      units: [{ name: 'Brigata A', from: 'Roma', to: 'Verona', alreadyThere: false }, { name: 'Brigata B', from: 'Verona', to: 'Verona', alreadyThere: true }],
      blocker: null,
    }]) });
    const text = all(board).join('\n');
    expect(text).toContain('Dichiarazione di guerra: Austria diventa nemico alla firma');
    expect(text).toContain('2 reparti verso Verona (1 già sul confine)');
    expect(text).toContain('Fronte: si apre al contatto su Verona');
  });

  it('dichiara l’assenza di confine o uno Stato non riconosciuto', () => {
    const board = buildConsequenceBoard({ draft, snapshotKey: 's', preview: preview([
      { target: 'Grecia', recognized: true, alreadyHostile: false, border: false, staging: [], units: [], blocker: 'Nessun confine terrestre con Grecia: la guerra sarà dichiarata, ma non si apre un fronte.' },
      { target: 'Atlantide', recognized: false, alreadyHostile: false, border: false, staging: [], units: [], blocker: '«Atlantide» non è uno Stato riconosciuto sulla mappa.' },
    ]) });
    const text = all(board).join('\n');
    expect(text).toContain('Offensiva: Nessun confine terrestre con Grecia');
    expect(text).toContain('Stato non riconosciuto: «Atlantide»');
  });
});
