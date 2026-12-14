import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
const inline = read('CouncilIssueInline.tsx');
const office = read('GovernmentOffice.tsx');
const start = office.indexOf('const openIssue =');
const opening = office.slice(start, office.indexOf('\n  };', start));

describe('Advisor → Council: questione, non opzione', () => {
  it('la card non offre scelta o rendering delle options', () => {
    expect(inline).not.toContain('issue.options');
    expect(inline).not.toContain('aria-pressed');
    expect(inline).toContain('onOpenIssue(issue)');
  });

  it('la stanza si apre sulla questione; la mossa scelta è solo una misura proposta', () => {
    expect(opening).toContain('const room = startRoom(rapporteur, discussionIssue)');
    // La stanza riceve la questione sanificata: le options non entrano nella issue.
    expect(opening).not.toContain('startRoom(rapporteur, issue)');
    // La mossa scelta NON è una scorciatoia approvata: diventa una misura
    // proposta e la bozza si ricava dalla Tavola.
    expect(opening).toContain('const chosenOption = ');
    expect(opening).toContain('chosenOption ? seedChosenRoad(room, chosenOption');
    expect(opening).toContain(': room;');
    expect(opening).toContain('councilDraft(seeded, currentTurn ?? 0)');
  });

  it('il relatore usa i ministri server-side, non un elenco inventato nel browser', () => {
    expect(opening).toContain('discussionIssue.suggestedMinisters.find(seat => CABINET_SEATS.includes(seat))');
    expect(read('AdvisorSituationsPanel.tsx')).not.toContain('suggestedMinisters: []');
  });

  it('il clic non firma e non accoda', () => {
    expect(opening).not.toContain('onQueueOrder');
    expect(opening).not.toContain('signDraft');
  });
});
