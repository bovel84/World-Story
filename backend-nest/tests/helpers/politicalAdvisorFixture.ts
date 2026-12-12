/**
 * Fixture condivisa dei test del Consulente: un mondo piccolo (Uganda) con un
 * segnale reale (scorte alimentari) e un'apertura politica senza cifre, fatta di
 * tre filoni (`riforma`, `missione`, `giochi`).
 *
 * Estratta da `tests/advisor-two-stage.test.ts` perché anche il montaggio del
 * briefing `pax` (`tests/pax-briefing-engine.test.ts`) legge gli stessi dati.
 */
import { buildVerifiedWorldSnapshot } from '../../src/core/government/VerifiedWorldSnapshot';
import { buildRealityAdvisorContext } from '../../src/core/government/RealityAdvisor';
import { buildRealitySignals } from '../../src/core/government/RealitySignals';
import { buildStrategicThreadEvidence } from '../../src/core/government/StrategicThreads';

export const fenced = (tag: string, value: unknown) => '```' + tag + '\n' + JSON.stringify(value) + '\n```';

export function fixture() {
  const game = {
    id: 'advisor-two-pass', currentDate: '2000-01-01', currentTurn: 1,
    world: { name: 'Millennium Dawn', startDate: '2000-01-01', basePrompt: 'Uganda 2000',
      prompts: {}, regions: { ug: { id: 'ug', name: 'Uganda', owner: 'UGA', coastal: false, objects: [] } } },
    players: [{ id: 'p', name: 'Presidente', regionId: 'ug', polityId: 'UGA' }],
    playerPolityId: 'UGA', actions: [], results: [],
    worldState: { accounts: { UGA: { population: 10000000, stability: 50, monthlyBalance: -2 } },
      resources: { stock: { money: 2, food: 0.4 }, needs: { food: 1 } } },
    relationships: {},
  };
  const snapshot = buildVerifiedWorldSnapshot({ gameData: game, commitments: [], operationalRows: [], foodCoverageMonths: 0.4 });
  const signalKey = buildRealitySignals(snapshot).find(s => s.key === 'food-coverage')?.key;
  if (!signalKey) throw new Error('Fixture missing food coverage');
  const context = buildRealityAdvisorContext(snapshot, undefined, undefined, undefined, 'briefing').advisorContext;
  const situation = { id: 'scorte', title: 'Scorte alimentari in difficoltà',
    summary: 'Le scorte alimentari sono limitate; il Tesoro deve valutare come garantire le forniture.',
    signalKeys: [signalKey] };
  const issue = { title: 'Garantire gli approvvigionamenti',
    question: 'Quale politica di approvvigionamento autorizziamo per proteggere le scorte?',
    situationId: 'scorte', signalKeys: [signalKey], suggestedMinisters: ['tesoro'],
    options: [
      { title: 'Acquisti mirati', content: 'Autorizziamo acquisti mirati entro i fondi disponibili, tutelando le scorte ma comprimendo altre priorità.' },
      { title: 'Accordi commerciali', content: 'Proponiamo nuovi accordi di fornitura, riducendo il rischio immediato ma accettando condizioni negoziali.' },
      { title: 'Ridistribuire le risorse', content: 'Destiniamo risorse esistenti alle scorte essenziali, sacrificando temporaneamente altri programmi.' },
      { title: 'Piano graduale', content: 'Distribuiamo gli acquisti su più fasi, contenendo la spesa iniziale ma esponendoci a ritardi.' },
    ] };
  return { game: { ...game, advisorContext: context }, context, snapshot, situation, issue };
}

// Synthetic opening dossier: independent political decisions without numeric alerts.
export function politicalFixture() {
  const f = fixture();
  const context = { ...f.context,
    temporalScope: { initialDate: '2000-01-01', currentDate: '2000-01-01' },
    nationSituation: 'Il governo propone una riforma tributaria e i sindacati contestano la distribuzione degli oneri.\nLa missione all’estero attende un mandato politico per il passaggio a una gestione civile.\nLa città ospitante prepara i Giochi e deve conciliare sicurezza e accesso dei cittadini.',
  };
  const themes = ['riforma', 'missione', 'giochi'];
  const situations = buildStrategicThreadEvidence(f.snapshot, context).filter(item => item.sourceRef === 'nationSituation')
    .map((item, index) => ({ id: themes[index], title: themes[index], summary: item.text, signalKeys: [], evidenceKeys: [item.key] }));
  const issueFor = (id: string) => ({ ...f.issue, signalKeys: undefined, evidenceKeys: situations.find(item => item.id === id)!.evidenceKeys,
    title: `Decisione ${id}`, question: `Quale mandato politico scegliamo per ${id}?`, situationId: id,
  });
  return { ...f, context, situations, issueFor, game: { ...f.game, advisorContext: context } };
}
