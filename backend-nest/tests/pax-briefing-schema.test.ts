/**
 * WS-CONSULENTE-PAX — Le schede NARRATIVE (`basis: 'story'`) sono cittadini di
 * prima classe: titolo, sintesi e mosse bastano, senza chiavi del motore.
 *
 * Difende: una scheda story non muore per assenza di chiavi; le chiavi
 * eventualmente presenti si ignorano; le schede senza `basis` restano validate
 * esattamente come prima (S-I4); il round-trip client → server conserva
 * titolo/sintesi/basis del focus (S-I6).
 */
import { describe, expect, it } from 'vitest';
import { buildVerifiedWorldSnapshot, type VerifiedWorldSnapshot } from '../src/core/government/VerifiedWorldSnapshot';
import {
  InvalidAdvisorSituationError, parseAdvisorResponse, resolveAdvisorSituation, resolveFocusSituation,
} from '../src/core/government/AdvisorSituations';
import { InvalidCouncilIssueError, resolveCouncilIssue } from '../src/core/government/CouncilIssue';
import { realityAdvisorSchema } from '../src/routes/games/schemas';

const block = (kind: string, value: unknown) => `\`\`\`${kind}\n${JSON.stringify(value)}\n\`\`\``;

function world(): VerifiedWorldSnapshot {
  return buildVerifiedWorldSnapshot({
    gameData: {
      id: 'situations', playerPolityId: 'UGA', playerPolityName: 'Uganda', currentDate: '2000-06-01',
      world: { regions: { home: { id: 'home', name: 'Kampala', owner: 'UGA', coastal: false, objects: [] } } },
      worldState: {
        accounts: { UGA: { population: 10_000_000, socialTension: 65, stability: 20, monthlyBalance: -2, nominalGdpUsdBillions: 100, debtRatioPct: 40, debtServicePct: 5 } },
        resources: { stock: { money: 1, food: 0.5, weapons: 1 }, needs: { food: 1 } },
        arsenal: { units: {} },
      },
      relationships: {},
      ongoingProcesses: [],
    },
    commitments: [], operationalRows: [], foodCoverageMonths: 0.5,
  });
}

describe('schede narrative basis story', () => {
  it('resolveAdvisorSituation accetta una situazione story senza chiavi', () => {
    const s = resolveAdvisorSituation(world(), { title: 'Un complotto a Kampala', summary: 'Ufficiali scontenti si riuniscono.', basis: 'story', kind: 'problem',
      options: [{ title: 'Stanarli', content: 'Infiltriamo i circoli degli ufficiali a Kampala.' }, { title: 'Comprarli', content: 'Offriamo promozioni ai capi della fronda.' }] });
    expect(s).toMatchObject({ basis: 'story', signalKeys: [], importance: 2, title: 'Un complotto a Kampala' });
    expect(s.options).toHaveLength(2);
  });
  it('una situazione story ignora chiavi inventate invece di morire', () => {
    expect(resolveAdvisorSituation(world(), { title: 'T', summary: 'S', basis: 'story', signalKeys: ['inventata'] }).signalKeys).toEqual([]);
  });
  it('senza basis la situazione senza chiavi resta invalida', () => {
    expect(() => resolveAdvisorSituation(world(), { title: 'T', summary: 'S', signalKeys: [] })).toThrow(InvalidAdvisorSituationError);
  });
  it('resolveCouncilIssue accetta una proposta story senza fonti', () => {
    const issue = resolveCouncilIssue(world(), { title: 'Un complotto', question: 'Ufficiali scontenti.', basis: 'story', suggestedMinisters: ['interno'],
      options: [{ title: 'Stanarli', content: 'Infiltriamo i circoli degli ufficiali.' }, { title: 'Comprarli', content: 'Offriamo promozioni ai capi.' }],
      verifiedFacts: [], sourceRefs: [] });
    expect(issue).toMatchObject({ basis: 'story', verifiedFacts: [], sourceRefs: [] });
    expect(issue.options).toHaveLength(2);
  });
  it('senza basis una proposta senza fonti resta invalida', () => {
    expect(() => resolveCouncilIssue(world(), { title: 'T', question: 'Q', suggestedMinisters: ['interno'] })).toThrow(InvalidCouncilIssueError);
  });
  it('resolveFocusSituation story usa titolo e sintesi del client', () => {
    expect(resolveFocusSituation(world(), { id: 'situation-x', basis: 'story', title: 'Un complotto', summary: 'Ufficiali scontenti.' }))
      .toMatchObject({ id: 'situation-x', basis: 'story', title: 'Un complotto', summary: 'Ufficiali scontenti.', signalKeys: [] });
  });
  it('parseAdvisorResponse non scarta come istruttoria una proposta story', () => {
    const text = block('advisor_situation', { id: 'sx', title: 'Fronda', summary: 'Dobbiamo valutare la fedeltà degli ufficiali.', basis: 'story' })
      + block('council_issue', { title: 'Fronda', question: 'Dobbiamo valutare la fedeltà degli ufficiali.', basis: 'story', situationId: 'sx', suggestedMinisters: ['interno'],
        options: [{ title: 'Stanarli', content: 'Infiltriamo i circoli degli ufficiali.' }, { title: 'Comprarli', content: 'Offriamo promozioni ai capi.' }] });
    const r = parseAdvisorResponse(world(), text, 'president', { includeDeterministicSituations: false });
    expect(r.situations.map(s => s.id)).toEqual(['sx']);
    expect(r.issues).toHaveLength(1);
  });
  it('lo schema della rotta conserva title/summary/basis del focus', () => {
    const parsed = realityAdvisorSchema.parse({ focusSituation: { id: 'sx', basis: 'story', title: 'T', summary: 'S' } });
    expect(parsed.focusSituation).toMatchObject({ basis: 'story', title: 'T', summary: 'S' });
  });

  // Round 1 — le chiavi si IGNORANO su una scheda story: nemmeno la loro forma
  // (vuote, troppe) può ucciderla, perché il resolver non le guarda.
  it('una situazione story accetta liste di chiavi vuote', () => {
    const s = resolveAdvisorSituation(world(), { title: 'T', summary: 'S', basis: 'story', signalKeys: [], evidenceKeys: [] });
    expect(s.signalKeys).toEqual([]);
  });

  it('una situazione story accetta più di 5 signalKeys', () => {
    const signalKeys = Array.from({ length: 6 }, (_, i) => `inventata-${i}`);
    expect(resolveAdvisorSituation(world(), { title: 'T', summary: 'S', basis: 'story', signalKeys }).signalKeys).toEqual([]);
  });

  it('una proposta story accetta liste di chiavi vuote', () => {
    const issue = resolveCouncilIssue(world(), { title: 'T', question: 'Q', basis: 'story', suggestedMinisters: ['interno'],
      factKeys: [], verifiedFacts: [], signalKeys: [], anchorKeys: [], evidenceKeys: [] });
    expect(issue).toMatchObject({ basis: 'story', verifiedFacts: [], sourceRefs: [] });
  });

  it('una proposta story non valida né tronca le chiavi, le ignora', () => {
    const many = Array.from({ length: 30 }, (_, i) => `inventata-${i}`);
    const issue = resolveCouncilIssue(world(), { title: 'T', question: 'Q', basis: 'story', suggestedMinisters: ['interno'],
      signalKeys: many, anchorKeys: many, evidenceKeys: many });
    expect(issue.signalKeys).toBeUndefined();
    expect(issue.anchorKeys).toBeUndefined();
    expect(issue.evidenceKeys).toBeUndefined();
    expect(issue.verifiedFacts).toEqual([]);
    expect(issue.sourceRefs).toEqual([]);
  });

  it('una proposta story con chiavi inventate non le propaga nel risultato', () => {
    const issue = resolveCouncilIssue(world(), { title: 'T', question: 'Q', basis: 'story', suggestedMinisters: ['interno'], signalKeys: ['inventata'] });
    expect(issue.signalKeys).toBeUndefined();
    expect(issue.verifiedFacts).toEqual([]);
  });

  // Guardrail S-I4: le schede con chiavi mantengono ESATTAMENTE i limiti di oggi.
  it('le schede senza basis mantengono i limiti delle liste di chiavi', () => {
    expect(() => resolveAdvisorSituation(world(), { title: 'T', summary: 'S', evidenceKeys: [] })).toThrow(InvalidAdvisorSituationError);
    expect(() => resolveAdvisorSituation(world(), { title: 'T', summary: 'S', signalKeys: ['a', 'b', 'c', 'd', 'e', 'f'] })).toThrow(InvalidAdvisorSituationError);
    expect(() => resolveCouncilIssue(world(), { title: 'T', question: 'Q', suggestedMinisters: ['interno'], signalKeys: [] })).toThrow(InvalidCouncilIssueError);
    expect(() => resolveCouncilIssue(world(), { title: 'T', question: 'Q', suggestedMinisters: ['interno'], anchorKeys: [] })).toThrow(InvalidCouncilIssueError);
    expect(() => resolveCouncilIssue(world(), { title: 'T', question: 'Q', suggestedMinisters: ['interno'], evidenceKeys: [] })).toThrow(InvalidCouncilIssueError);
    expect(() => resolveCouncilIssue(world(), { title: 'T', question: 'Q', suggestedMinisters: ['interno'], signalKeys: Array.from({ length: 25 }, (_, i) => `k${i}`) })).toThrow(InvalidCouncilIssueError);
  });
});
