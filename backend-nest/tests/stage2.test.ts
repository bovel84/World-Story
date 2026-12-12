/**
 * Интеграционные тесты Этапа 2 (с заглушкой LLM):
 *   voided-действия попадают в ленту, rewind откатывает ход,
 *   Intervene обрывает пачку событий, консолидация истории,
 *   сложность доезжает до промпта, auto-jump берёт дату из targetDate.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';

const TEST_DB = path.join(os.tmpdir(), `world-story-stage2-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

let db: any;
let worldRepository: any;
let gameRepository: any;
let initSessionRegistry: any;
let getSessionRegistry: any;

/** Последний промпт симуляции, ушедший в «LLM» */
let capturedPrompt = '';
/** Счётчик вызовов механики consolidation */
let consolidationCalls = 0;
/** Режим ответа заглушки на механику jump */
let jumpMode: 'contacts_batch' | 'normal' | 'voided' | 'auto' | 'auto_future' | 'auto_player_contact' | 'auto_foreign_contact' | 'auto_multi' | 'auto_late_reaction' | 'world' | 'outcome' | 'outcome_past' | 'outcome_complete' | 'no_event' | 'intervene' | 'auto_same' | 'auto_news_batch' | 'auto_horizon' | 'fixed_same' | 'multi' | 'budget' | 'move_accepted' = 'normal';
/** Testo dell'ordine a cui la risposta `move_accepted` attribuisce un esito accettato. */
let moveOrderText = '';
/** projectId da copiare nell'outcome di chiusura del fixture F01. */
let projectToCompleteId: string | undefined;

const WORLD_ID = 'stage2_world';

function jumpResponse(): any {
  switch (jumpMode) {
    case 'contacts_batch':
      return {
        events: [
          { headline: 'La Polonia interpella la ФРГ', description: 'Varsavia chiede al governo della ФРГ di aprire i colloqui di confine.',
            date: '1951-01-10', mapChanges: [] },
          { headline: 'La Francia invita la ФРГ', description: 'Parigi propone alla ФРГ un confronto sui transiti commerciali.',
            date: '1951-02-05', mapChanges: [] },
          { headline: 'Cambia il controllo della regione ceca', description: 'Sviluppo successivo ai due inviti.',
            date: '1951-02-20', mapChanges: [{ type: 'transfer', regionName: 'Чехословакия', newOwner: 'Polonia' }] },
        ],
        narration: 'Due inviti e un successivo sviluppo.', voided: [],
        startChat: [
          { participants: ['Polonia'], topic: 'Colloqui sul confine', message: 'Chiediamo di aprire i colloqui sul confine.',
            kind: 'ultimatum', eventHeadline: 'La Polonia interpella la ФРГ' },
          { participants: ['Francia'], topic: 'Transiti commerciali', message: 'Proponiamo un incontro sui transiti commerciali.',
            kind: 'negotiation', eventHeadline: 'La Francia invita la ФРГ' },
        ],
        worldChanges: { regionOwners: {}, regionColors: {} }, targetDate: '1951-02-20',
      };
    case 'move_accepted':
      // Un ordine di movimento accettato SENZA `move_unit`: il motore deve
      // completare lo spostamento (reconcileAcceptedMoves) o spiegare il blocco.
      return {
        events: [
          { headline: 'La Dieta delibera sul dispiegamento federale', description: 'Discussione e voti.', date: '1951-01-20', mapChanges: [] },
        ],
        narration: 'Il governo federale dispone il movimento delle formazioni.',
        actionOutcomes: [{
          action: moveOrderText,
          status: 'accepted',
          summary: 'Ordine accettato: la Dieta dispone il movimento.',
        }],
        voided: [],
        startChat: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
      };
    case 'voided':
      return {
        events: [],
        narration: 'Советники отговорили правительство от безумной затеи.',
        voided: [{ action: 'Захватить весь мир за неделю', reason: 'Нереалистично для 1951 года' }],
        startChat: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
      };
    case 'auto':
      return {
        events: [
          { headline: 'Подписан важный договор', description: 'Итог месяцев переговоров.', date: '1951-03-10', mapChanges: [] },
        ],
        narration: 'Время шло до значимого события.',
        voided: [],
        startChat: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
        targetDate: '1951-03-10',
      };
    case 'auto_same':
      return {
        events: [
          { headline: 'Primo evento del giorno', description: 'Prima svolta.', date: '1951-01-20', mapChanges: [] },
          { headline: 'Secondo evento stesso giorno', description: 'Seconda svolta nella stessa data.', date: '1951-01-20', mapChanges: [] },
        ],
        narration: 'Due eventi nella stessa data.',
        voided: [],
        startChat: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
        targetDate: '1951-01-20',
      };
    case 'auto_news_batch':
      return {
        events: [
          { headline: 'Uganda: comunità rurali chiedono provvedimenti', description: 'Nuova pressione interna.', date: '1951-01-10', mapChanges: [] },
          { headline: 'I commercianti regionali aprono nuove trattative', description: 'Filone esterno documentato.', date: '1951-01-15', mapChanges: [] },
          { headline: 'Una delegazione presenta una proposta concreta', description: 'Terzo evento ammissibile.', date: '1951-01-20', mapChanges: [] },
          { headline: 'La Polonia firma un nuovo patto', description: 'Svolta ulteriore del mondo.', date: '1951-02-01',
            mapChanges: [{ type: 'transfer', regionName: 'Польша', newOwner: 'ФРГ' }] },
          { headline: 'Una crisi commerciale produce nuove misure', description: 'Quinto fatto documentato.', date: '1951-02-20', mapChanges: [] },
        ],
        narration: 'Cinque dispacci proposti.',
        voided: [], startChat: [],
        worldChanges: { regionOwners: {}, regionColors: {} }, targetDate: '1951-02-20',
      };
    case 'auto_horizon':
      return {
        events: [
          { headline: 'Nuova trattativa regionale', description: 'Le parti aprono un negoziato.', date: '1951-01-20', mapChanges: [] },
          { headline: 'Un cambiamento di confine molti mesi dopo', description: 'Non appartiene all’orizzonte.',
            date: '1951-09-01', mapChanges: [{ type: 'transfer', regionName: 'Польша', newOwner: 'ФРГ' }] },
        ],
        narration: 'Solo il primo evento ricade nella finestra di ricerca.',
        voided: [], startChat: [], worldChanges: { regionOwners: {}, regionColors: {} },
        targetDate: '1951-09-01',
      };
    case 'auto_multi':
      // Auto-jump con più ordini: un evento per ciascun ordine, targetDate
      // sulla data dell'ultimo evento emesso.
      return {
        events: [
          { headline: 'Prima svolta dell’ordine', description: 'La prima conseguenza verificabile del primo ordine.', date: '1951-03-10', mapChanges: [] },
          { headline: 'Seconda svolta dell’ordine', description: 'La conseguenza del secondo ordine, dopo la prima svolta.', date: '1951-03-20', mapChanges: [] },
        ],
        narration: 'Un evento per ciascun ordine in coda.',
        voided: [],
        startChat: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
        targetDate: '1951-03-20',
      };
    case 'fixed_same':
      return {
        events: [
          { headline: 'Primo evento del giorno', description: 'Prima svolta.', date: '1951-01-20', mapChanges: [] },
          { headline: 'Secondo evento stesso giorno', description: 'Seconda svolta nella stessa data.', date: '1951-01-20', mapChanges: [] },
        ],
        narration: 'Due eventi nella stessa data.',
        voided: [],
        startChat: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
        targetDate: '1951-01-20',
      };
    case 'multi':
      // §9.3: più eventi nel salto fisso → playback «un evento alla volta».
      return {
        events: [
          { headline: 'Prima svolta del periodo', description: 'La prima conseguenza verificabile.', date: '1951-01-20', mapChanges: [{ type: 'transfer', regionName: 'Польша', newOwner: 'ФРГ' }] },
          { headline: 'Seconda svolta del periodo', description: 'La conseguenza successiva nella stessa catena causale.', date: '1951-02-10', mapChanges: [{ type: 'transfer', regionName: 'Чехословакия', newOwner: 'ФРГ' }] },
        ],
        narration: 'Il periodo completo è stato simulato.',
        actionOutcomes: [{
          action: 'Действие игрока',
          status: 'accepted',
          summary: 'L’espansione occidentale procede per tappe.',
          eventHeadlines: ['Prima svolta del periodo', 'Seconda svolta del periodo'],
        }],
        voided: [],
        startChat: [],
        // Effetti globali: applicabili SOLO a destinazione raggiunta.
        worldChanges: { regionOwners: { 'Великобритания': 'ФРГ' }, regionColors: {} },
      };
    case 'budget':
      // §7.2/T36: stream troncato senza record «complete» → budget esaurito.
      // NDJSON con due righe evento e NESSUNA chiusura del periodo.
      return { content: [
        JSON.stringify({ type: 'event', headline: 'Crisi a metà periodo', description: 'La crisi esplode a metà del salto.', date: '1951-01-20', mapChanges: [{ type: 'transfer', regionName: 'Польша', newOwner: 'ФРГ' }] }),
        JSON.stringify({ type: 'event', headline: 'Escalation della crisi', description: 'La crisi si aggravata prima del termine del budget.', date: '1951-02-10', mapChanges: [] }),
      ].join('\n') };
    case 'outcome_past':
      return {
        events: [{ headline: 'Avvio progetto', description: 'Il progetto viene avviato.', date: '1951-01-10', mapChanges: [] }],
        narration: 'Avvio progetto.',
        actionOutcomes: [{
          action: 'Действие игрока', status: 'partial', summary: 'Il progetto è in corso.',
          expectedDate: '1950-12-31', eventHeadlines: ['Avvio progetto'],
        }],
        voided: [], startChat: [], worldChanges: { regionOwners: {}, regionColors: {} },
      };
    case 'outcome_complete':
      return {
        events: [
          { headline: 'Misura economica completata', description: 'La misura preparata in precedenza viene attuata.', date: '1951-02-15', mapChanges: [] },
        ],
        narration: 'La misura è completata.',
        actionOutcomes: [{
          action: 'Действие игрока',
          status: 'accepted',
          summary: 'L’ordine ripetuto completa la misura precedentemente avviata.',
          completesProjectId: projectToCompleteId,
          eventHeadlines: ['Misura economica completata'],
        }],
        voided: [],
        startChat: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
      };
    case 'outcome':
      return {
        events: [
          { headline: 'Misura economica preparatoria', description: 'Il governo avvia la verifica delle risorse.', date: '1951-01-15', mapChanges: [] },
        ],
        narration: 'È iniziata una misura preparatoria.',
        actionOutcomes: [{
          action: 'Действие игрока',
          status: 'partial',
          summary: 'L’ordine ha avviato una misura preparatoria, non un esito completo.',
          expectedDate: '1951-06-01',
          eventHeadlines: ['Misura economica preparatoria'],
        }],
        voided: [],
        startChat: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
      };
    case 'no_event':
      return {
        events: [],
        narration: 'Nessuna svolta importante emerge nell’orizzonte cercato.',
        voided: [],
        startChat: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
      };
    case 'world':
      return {
        events: [
          { headline: 'Il mondo reagisce', description: 'Una crisi già in corso produce un fatto verificabile.', date: '1951-01-12', mapChanges: [] },
        ],
        narration: 'Il mondo si è mosso senza un nuovo ordine del giocatore.',
        voided: [],
        startChat: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
      };
    case 'auto_player_contact':
      return {
        events: [{
          headline: 'La Polonia chiede garanzie alla ФРГ',
          description: 'La Polonia interpella direttamente la ФРГ e propone una trattativa sulle garanzie di confine.',
          date: '1951-02-10', mapChanges: [],
        }],
        narration: 'Richiesta diplomatica al governo del giocatore.',
        voided: [],
        startChat: [{ participants: ['Polonia'], topic: 'Chiediamo garanzie sui confini.', kind: 'negotiation', eventHeadline: 'La Polonia chiede garanzie alla ФРГ' }],
        worldChanges: { regionOwners: {}, regionColors: {} },
        targetDate: '1951-02-10',
      };
    case 'auto_foreign_contact':
      return {
        events: [{
          headline: 'La Polonia invita la Francia a un vertice',
          description: 'La Polonia interpella soltanto la Francia per i colloqui commerciali regionali.',
          date: '1951-02-10', mapChanges: [],
        }],
        narration: 'Il vertice riguarda solo le due nazioni NPC.',
        voided: [],
        startChat: [{ participants: ['Polonia'], topic: 'Proponiamo un vertice con la Francia.', kind: 'summit', eventHeadline: 'La Polonia invita la Francia a un vertice' }],
        worldChanges: { regionOwners: {}, regionColors: {} },
        targetDate: '1951-02-10',
      };
    case 'auto_future':
      return {
        events: [
          { headline: 'Il primo evento importante', description: 'La Polonia risponde alla proposta tedesca.', date: '1951-03-10', mapChanges: [],
            reactions: [{ actorId: 'POL', optionId: 'POL:condition', polityName: 'Polonia', role: 'counterparty', stance: 'conditional', response: 'Condiziona l’apertura a garanzie di confine.', counterAction: 'Richiama le riserve di confine.' }] },
          { headline: 'Un evento futuro da non applicare', description: 'La Francia subisce un cambio di governo successivo.', date: '1951-03-20', mapChanges: [] },
        ],
        narration: 'Il primo evento viene seguito da una crisi futura che non deve comparire.',
        voided: [],
        startChat: [{ polityName: 'Polonia', topic: 'Discussione futura da non aprire' }],
        relationshipChanges: [{ from: 'DEU', to: 'POL', relationship: 'ally', reason: 'Esito futuro' }],
        worldChanges: { regionOwners: { 'Francia': 'ФРГ' }, regionColors: {} },
        targetDate: '1951-03-20',
      };
    case 'auto_late_reaction':
      // Auto-jump: i fatti di contorno NON fermano il salto; il salto si
      // arresta sulla decisione NPC che risponde agli ordini del giocatore.
      return {
        events: [
          { headline: 'Fatto di contorno del periodo', description: 'Un cantiere lontano dalle trattative avanza senza decisioni verso il giocatore.', date: '1951-02-20', mapChanges: [] },
          { headline: 'La controparte decide', description: 'La Polonia risponde alla proposta tedesca con una decisione concreta.', date: '1951-03-10', mapChanges: [],
            reactions: [{ actorId: 'POL', optionId: 'POL:condition', polityName: 'Polonia', role: 'counterparty', stance: 'conditional', response: 'Accetta un negoziato limitato.', counterAction: 'Richiama le riserve di confine.' }] },
          { headline: 'Conseguenza oltre la decisione', description: 'Fatto successivo alla decisione che non deve entrare nel checkpoint.', date: '1951-04-01', mapChanges: [{ type: 'transfer', regionName: 'Польша', newOwner: 'ФРГ' }] },
        ],
        narration: 'Il salto si ferma sulla decisione polacca.',
        voided: [],
        startChat: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
        targetDate: '1951-04-01',
      };
    case 'intervene':
      return {
        events: [
          { headline: 'ФРГ аннексировала Польшу', description: 'Первое событие.', date: '1951-02-01', mapChanges: [{ type: 'transfer', regionName: 'Польша', newOwner: 'ФРГ' }] },
          { headline: 'ФРГ аннексировала Чехословакию', description: 'Второе событие.', date: '1951-02-10', mapChanges: [{ type: 'transfer', regionName: 'Чехословакия', newOwner: 'ФРГ' }] },
          { headline: 'ФРГ аннексировала Францию', description: 'Третье событие.', date: '1951-02-20', mapChanges: [{ type: 'transfer', regionName: 'Франция', newOwner: 'ФРГ' }] },
        ],
        narration: 'Стремительная экспансия.',
        voided: [],
        startChat: [],
        // Итоговые worldChanges при Intervene применяться НЕ должны
        worldChanges: { regionOwners: { 'Великобритания': 'ФРГ' }, regionColors: {} },
      };
    default:
      return {
        events: [
          { headline: 'Польша капитулировала', description: 'Короткая кампания.', date: '1951-01-20', mapChanges: [{ type: 'transfer', regionName: 'Польша', newOwner: 'ФРГ' }] },
        ],
        narration: 'Польша пала.',
        actionOutcomes: [{
          action: 'Действие игрока',
          status: 'partial',
          summary: 'L’ordine ha avviato una misura preparatoria, non un esito completo.',
          eventHeadlines: ['Польша капитулировала'],
        }],
        voided: [],
        startChat: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
      };
  }
}

const stubProvider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate(mechanic: string, system: string, user: string) {
    if (mechanic === 'converter') {
      // Il batch converter elenca gli ordini come [actionId:...] nel prompt:
      // un modello reale risponde con UN elemento per ciascuno (index per
      // riallacciare l'actionId), non con un oggetto singolo.
      const batchCount = (user.match(/\[actionId:/g) || []).length;
      if (batchCount > 0) {
        return {
          content: JSON.stringify(Array.from({ length: batchCount }, (_, i) => ({
            type: 'action',
            text: 'Действие игрока',
            index: i + 1,
          }))),
        };
      }
      return { content: JSON.stringify({ type: 'action', text: 'Действие игрока' }) };
    }
    if (mechanic === 'consolidation') {
      consolidationCalls++;
      return { content: 'КОНСПЕКТ: сжатая история первых раундов' };
    }
    if (mechanic === 'chat') {
      // Il confine P0.1a rifiuta un involucro senza `message`: la chat di
      // questa fixture deve rispondere con il contratto reale.
      return { content: JSON.stringify({ message: 'Accettiamo di discutere le modalità del confronto.' }) };
    }
    if (mechanic === 'jump') {
      capturedPrompt = `${system}\n${user}`;
      const response = jumpResponse();
      // Il caso «budget» simula uno stream NDJSON troncato: la risposta è già
      // contenuto grezzo, non un oggetto da serializzare una seconda volta.
      if (typeof response?.content === 'string') return { content: response.content };
      return { content: JSON.stringify(response) };
    }
    return { content: JSON.stringify({ type: 'develop', description: 'Развитие', priority: 5 }) };
  },
  async stream(mechanic: string, system: string, user: string, onToken: (chars: number) => void, options?: any) {
    const r = await this.generate(mechanic, system, user, options);
    onToken(r.content.length);
    return r;
  },
  clearCache() {},
};

function createGame(difficulty?: string): { gameId: string; session: any } {
  const created = getSessionRegistry().createSession(WORLD_ID, 'Player', `${WORLD_ID}_DEU`, '#FF0000', difficulty);
  return created;
}

beforeAll(async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.99);

  const dbModule = await import('../src/database');
  db = dbModule.default;
  dbModule.initDatabase();

  const repos = await import('../src/repositories');
  worldRepository = repos.worldRepository;
  gameRepository = repos.gameRepository;

  const registryModule = await import('../src/session-registry');
  initSessionRegistry = registryModule.initSessionRegistry;
  getSessionRegistry = registryModule.getSessionRegistry;

  worldRepository.createWithRegions(
    { id: WORLD_ID, name: 'Stage2 World', description: '', startDate: '1951-01-01', basePrompt: 'Тестовый лор', historicalAccuracy: 0.8 },
    [
      { id: `${WORLD_ID}_DEU`, name: 'ФРГ', color: '#FF0000', owner: 'DEU', population: 5000000, gdp: 200, militaryPower: 300, flag: 'DEU' },
      { id: `${WORLD_ID}_POL`, name: 'Польша', color: '#00FF00', owner: 'POL', population: 3000000, gdp: 100, militaryPower: 100, flag: 'POL' },
      { id: `${WORLD_ID}_CZE`, name: 'Чехословакия', color: '#0000FF', owner: 'CZE', population: 2000000, gdp: 90, militaryPower: 80, flag: 'CZE' },
      { id: `${WORLD_ID}_FRA`, name: 'Франция', color: '#FFFF00', owner: 'FRA', population: 4000000, gdp: 180, militaryPower: 200, flag: 'FRA' },
      { id: `${WORLD_ID}_GBR`, name: 'Великобритания', color: '#FF00FF', owner: 'GBR', population: 4500000, gdp: 190, militaryPower: 250, flag: 'GBR' },
    ]
  );

  initSessionRegistry(stubProvider);
});

afterAll(() => {
  vi.restoreAllMocks();
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const f = TEST_DB + suffix;
      if (fs.existsSync(f)) fs.rmSync(f);
    }
  } catch { /* tmp */ }
});

describe('Engine invariants across a real session', () => {
  it('applies economy for the actual auto-jump period', async () => {
    jumpMode = 'auto';
    const { session } = createGame();
    const gdp = session.getRegion(`${WORLD_ID}_DEU`).gdp;
    // La crescita dipende dalla capacità industriale del paese (base nazionale
    // + impianti): il test usa il tasso dichiarato dal motore, non una costante.
    const growth = session.getNationalAccounts().DEU.annualGrowthRate;
    session.queueAction('Attendere il trattato');
    await session.processNextAction(0);
    const elapsed = (Date.parse('1951-03-10') - Date.parse('1951-01-01')) / 86400000;
    expect(growth).toBeGreaterThan(0);
    expect(session.getRegion(`${WORLD_ID}_DEU`).gdp).toBeCloseTo(gdp * (1 + growth) ** (elapsed / 365), 8);
    jumpMode = 'normal';
  });

  it('does not build factories just because a rejected order names one', async () => {
    jumpMode = 'voided';
    const { session } = createGame();
    const before = structuredClone(session.getRegion(`${WORLD_ID}_DEU`).objects);
    session.queueAction('Costruire una fabbrica istantaneamente senza risorse');
    await session.processNextAction(30);
    expect(session.getRegion(`${WORLD_ID}_DEU`).objects).toEqual(before);
    jumpMode = 'normal';
  });

  it('an invalid horizon neither mutates nor marks an order as processing', async () => {
    const { session } = createGame();
    const action = session.queueAction('Ordine');
    await expect(session.processNextAction(NaN)).rejects.toThrow();
    expect(action.status).toBe('pending');
    expect(session.getCurrentTurn()).toBe(1);
  });

  it('uses national NPC context once per owner and never publishes self-conquest', async () => {
    const { session } = createGame();
    session.getRegion(`${WORLD_ID}_POL`).owner = 'FRA';
    session.getRegion(`${WORLD_ID}_CZE`).owner = 'FRA';
    const nationalPopulation = ['POL', 'CZE', 'FRA'].reduce((sum, code) => sum + session.getRegion(`${WORLD_ID}_${code}`).population, 0);
    const npc = vi.spyOn(session.gameController, 'processNPCTurn').mockImplementation(async () => ({
      type: 'war', targetRegionId: `${WORLD_ID}_POL`, description: 'Conquista inventata', priority: 8,
    }));
    const events = await session.processNPCTurns(3, 7);
    expect(npc).toHaveBeenCalledTimes(2); // FRA (three provinces) + GBR
    const contexts = npc.mock.calls.map(call => call[1] as any);
    expect(contexts.map(ctx => ctx.polityId).sort()).toEqual(['FRA', 'GBR']);
    expect(contexts.find(ctx => ctx.polityId === 'FRA').population).toBe(nationalPopulation);
    expect(events).toEqual([]);
    expect(session.getRegion(`${WORLD_ID}_POL`).owner).toBe('FRA');
  });

  it('advanceDate validates the horizon before touching the world', async () => {
    const { session } = createGame();
    const before = { date: session.getCurrentDate(), turn: session.getCurrentTurn() };
    await expect(session.advanceDate(NaN)).rejects.toThrow();
    await expect(session.advanceDate(-5)).rejects.toThrow();
    expect(session.getCurrentDate()).toBe(before.date);
    expect(session.getCurrentTurn()).toBe(before.turn);
  });

  it('advanceDate moves calendar and economy together and persists both', async () => {
    const { gameId, session } = createGame();
    const gdp = session.getRegion(`${WORLD_ID}_DEU`).gdp;
    const growth = session.getNationalAccounts().DEU.annualGrowthRate;
    const { newDate } = await session.advanceDate(90);
    expect(newDate).toBe('1951-04-01');
    expect(session.getRegion(`${WORLD_ID}_DEU`).gdp).toBeCloseTo(gdp * (1 + growth) ** (90 / 365), 8);
    // Persisted, not only in memory
    expect(db.prepare('SELECT * FROM games WHERE id = ?').get(gameId).current_date).toBe('1951-04-01');
    expect(db.prepare('SELECT gdp FROM game_regions WHERE game_id = ? AND region_id = ?').get(gameId, `${WORLD_ID}_DEU`).gdp)
      .toBeCloseTo(gdp * (1 + growth) ** (90 / 365), 8);
  });

  it('live ticks broadcast economic changes even when borders stay unchanged', async () => {
    const { session } = createGame();
    const messages: any[] = [];
    session.setSSEBroadcaster((type: string, data: any) => { if (type === 'world_event') messages.push(data); });
    const initialGDP = session.getRegion(`${WORLD_ID}_DEU`).gdp;
    await session.worldTick();
    expect(messages).toHaveLength(1);
    expect(messages[0].changedRegions.find((r: any) => r.id === `${WORLD_ID}_DEU`).gdp).toBeGreaterThan(initialGDP);
    expect(messages[0].newDate).toBe('1951-01-08');
    expect(messages[0].eventDetails).toHaveLength(messages[0].events.length);
  });

  it('WORLD-ALIVE P3 — un conflitto ostile produce una conquista visibile in mappa e dispacci', async () => {
    const { session } = createGame();
    const messages: any[] = [];
    session.setSSEBroadcaster((type: string, data: any) => { if (type === 'world_event') messages.push(data); });

    // Mondo minimo: POL (NPC forte) confinante con il DEU del giocatore, già ostili.
    const deu = session.getRegion(`${WORLD_ID}_DEU`);
    const pol = session.getRegion(`${WORLD_ID}_POL`);
    deu.borders = [`${WORLD_ID}_POL`];
    pol.borders = [`${WORLD_ID}_DEU`];
    deu.militaryPower = 0;
    pol.militaryPower = 1000;
    (session as any).diplomacy.matrix().set('POL', 'DEU', 'hostile');
    (session as any).diplomacy.matrix().set('DEU', 'POL', 'hostile');
    const operational = session.operationalStoreFor();
    const { materializeNpcMilitary } = await import('../src/core/simulation/OperationalState');
    const canonicalUnits = [...operational.units()];
    // Il mondo minimo non ha oggetti army: un fronte richiede reparti reali.
    for (const polityId of ['DEU', 'POL']) {
      if (canonicalUnits.some((unit: any) => unit.polityId === polityId)) continue;
      canonicalUnits.push(...materializeNpcMilitary({
        polityId, epoch: 'guerra_fredda', date: session.getCurrentDate(),
        formations: 1, activePersonnel: 12_000,
        regions: [{ id: `${WORLD_ID}_${polityId}`, name: polityId }], depot: {}, existing: [],
      }).units);
    }
    // La potenza dichiarata non sostituisce i reparti persistenti: POL piena,
    // DEU sotto organico e disarmata, senza affidarsi alla taglia d'epoca.
    operational.saveUnits(canonicalUnits.map((unit: any) => {
      if (unit.polityId === 'POL') return {
        ...unit, regionId: pol.id, regionName: pol.name, establishmentPersonnel: 12_000, personnel: 12_000,
        equipment: { fucili: 9_600 }, readiness: 1, status: 'operational', order: 'attack',
      };
      if (unit.polityId === 'DEU') return {
        ...unit, regionId: deu.id, regionName: deu.name, establishmentPersonnel: 12_000, personnel: 100,
        equipment: {}, readiness: 0.1, status: 'degraded', order: 'defend',
      };
      return unit;
    }));
    session.publicFronts();
    (session as any).warFronts.ensureNpcUnits(30);
    expect(operational.units().some((unit: any) => unit.polityId === 'DEU' && unit.frontId)).toBe(true);
    expect(operational.units().some((unit: any) => unit.polityId === 'POL' && unit.frontId)).toBe(true);
    session.saveResourceStock('POL', {
      ...session.resourceStock('POL'), food: 1_000, weapons: 1_000, fuel: 1_000, clothing: 1_000,
    });

    let captured = false;
    for (let tick = 0; tick < 200 && !captured; tick++) {
      messages.length = 0;
      await session.worldTick();
      const event = messages[0]?.events?.find((headline: string) => /conquista/.test(headline));
      if (event) captured = true;
    }

    expect(captured).toBe(true);
    expect(session.getRegion(`${WORLD_ID}_DEU`).owner).toBe('POL');
    // La conquista è nel diff delle regioni cambiate (mappa) e nei dispacci della timeline.
    expect(messages[0].changedRegions.some((r: any) => r.id === `${WORLD_ID}_DEU` && r.owner === 'POL')).toBe(true);
    expect(messages[0].eventDetails).toHaveLength(messages[0].events.length);
    expect(session.getResults().some(result => result.events.some((headline: string) => /conquista/.test(headline)))).toBe(true);
  });
});

describe('Auto-jump senza eventi', () => {
  it('non consuma ordini né crea un turno quando non trova una svolta', async () => {
    jumpMode = 'no_event';
    const { gameId, session } = createGame();
    const queued = session.queueAction('Attendere senza assumere iniziative');
    const dateBefore = session.getCurrentDate();
    const turnBefore = session.getCurrentTurn();
    const resultsBefore = session.getResults().length;

    const processed = await session.processAllPendingActions(0);

    expect(processed).toEqual([]);
    expect(session.getCurrentDate()).toBe(dateBefore);
    expect(session.getCurrentTurn()).toBe(turnBefore);
    expect(session.getResults()).toHaveLength(resultsBefore);
    expect(session.getPendingActions()).toEqual([
      expect.objectContaining({ id: queued.id, status: 'pending' }),
    ]);
    expect(db.prepare('SELECT status, checkpoint_date FROM simulation_runs WHERE game_id = ? ORDER BY created_at DESC LIMIT 1').get(gameId))
      .toMatchObject({ status: 'no_event', checkpoint_date: dateBefore });
    jumpMode = 'normal';
  });
});

describe('Isolamento regionale per partita', () => {
  it('una conquista in una partita non muta la copia regionale di un’altra', async () => {
    jumpMode = 'normal';
    const first = createGame();
    first.session.queueAction('Attaccare la Polonia');
    await first.session.processNextAction(30);
    expect(first.session.getRegion(`${WORLD_ID}_POL`).owner).toBe('DEU');

    const second = createGame();
    expect(second.session.getRegion(`${WORLD_ID}_POL`).owner).toBe('POL');
    expect(gameRepository.getGameRegions(second.gameId).find((region: any) => region.id === `${WORLD_ID}_POL`)?.owner).toBe('POL');
  });
});

describe('Persistenza della coda di ordini', () => {
  it('ricarica gli ordini pendenti dopo la ricostruzione della sessione', async () => {
    const { gameId, session } = createGame();
    const queued = session.queueAction('Preparare il bilancio per il prossimo trimestre');
    const game = gameRepository.findById(gameId);
    const { GameSession } = await import('../src/game-session');
    const restored = new GameSession(gameId, WORLD_ID, stubProvider);

    restored.reconstructFromDB({
      currentTurn: game.current_turn,
      currentDate: game.current_date,
      players: game.players,
      basePrompt: game.world.base_prompt,
      difficulty: game.difficulty,
    });

    expect(restored.getPendingActions()).toEqual([
      expect.objectContaining({ id: queued.id, text: queued.text, status: 'pending' }),
    ]);
  });
});

describe('Idempotenza della simulazione', () => {
  it('rifiuta una seconda richiesta mentre lo stesso turno è in corso', async () => {
    jumpMode = 'world';
    const { session } = createGame();
    const controller = session.gameController as any;
    const original = controller.processTurnWithPrompts.bind(controller);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const simulate = vi.spyOn(controller, 'processTurnWithPrompts')
      .mockImplementation(async (...args: any[]) => {
        await gate;
        return original(...args);
      });

    const first = session.processWorldAdvance(30);
    await Promise.resolve();
    expect(session.isSimulationInProgress()).toBe(true);
    await expect(session.processWorldAdvance(30)).rejects.toMatchObject({
      name: 'SimulationInProgressError',
    });
    release();
    await first;
    expect(session.isSimulationInProgress()).toBe(false);
    simulate.mockRestore();
    jumpMode = 'normal';
  });
});

describe('Simulazione del mondo senza nuovi ordini', () => {
  it('usa il motore causale senza creare un ordine fittizio del giocatore', async () => {
    jumpMode = 'world';
    const { gameId, session } = createGame();
    const controller = session.gameController as any;
    const simulate = vi.spyOn(controller, 'processTurnWithPrompts');
    const npcTurns = vi.spyOn(session as any, 'processNPCTurns');
    const randomEvents = vi.spyOn(session as any, 'applyRandomEvents');

    const result = await session.processWorldAdvance(30, 'world-run-idempotency-key');

    expect(simulate).toHaveBeenCalledTimes(1);
    expect(simulate.mock.calls[0][1]).toEqual([]);
    expect(npcTurns).not.toHaveBeenCalled();
    expect(randomEvents).not.toHaveBeenCalled();
    expect(session.getPendingActions()).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM actions WHERE game_id = ?').get(gameId).n).toBe(0);
    expect(result.events).toContain('Il mondo reagisce');
    expect(result.simulationId).toEqual(expect.any(String));
    const run = db.prepare('SELECT status, checkpoint_date, checkpoint_id, idempotency_key FROM simulation_runs WHERE id = ?').get(result.simulationId);
    expect(run).toMatchObject({
      status: 'completed',
      checkpoint_date: '1951-01-31',
      checkpoint_id: expect.any(String),
      idempotency_key: 'world-run-idempotency-key',
    });
    const checkpoint = db.prepare('SELECT revision, turn, game_date, data FROM simulation_checkpoints WHERE id = ?').get(run.checkpoint_id);
    // F02: la revisione proviene dal contatore monotono world_revision — la
    // prima mutazione canonica di una partita nuova è 1, non turno+1.
    expect(checkpoint).toMatchObject({ revision: 1, turn: 1, game_date: '1951-01-31' });
    expect(JSON.parse(checkpoint.data).currentDate).toBe('1951-01-31');
    expect(db.prepare('SELECT game_date, headline FROM simulation_events WHERE run_id = ?').get(result.simulationId))
      .toMatchObject({ game_date: '1951-01-12', headline: 'Il mondo reagisce' });
    expect(result.timelineEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: expect.any(String),
        date: '1951-01-12',
        headline: 'Il mondo reagisce',
        simulationId: result.simulationId,
      }),
    ]));
    expect(session.getCurrentDate()).toBe('1951-01-31');
    simulate.mockRestore();
    npcTurns.mockRestore();
    randomEvents.mockRestore();
    jumpMode = 'normal';
  });
});

describe('Esiti individuali nel lotto', () => {
  it('associa l’outcome strutturato al singolo ordine senza creare un secondo turno', async () => {
    jumpMode = 'outcome';
    const { session } = createGame();
    session.queueAction('Preparare una misura economica');

    const action = await session.processNextAction(30);

    expect(action.result.outcome).toEqual({
      status: 'partial',
      summary: 'L’ordine ha avviato una misura preparatoria, non un esito completo.',
      expectedDate: '1951-06-01',
    });
    expect(action.result.events).toEqual(['Misura economica preparatoria']);
    expect(db.prepare('SELECT title, summary, status, started_date, expected_date FROM ongoing_processes WHERE game_id = ? AND source_action_id = ?')
      .get(session.id, action.id)).toMatchObject({
        title: 'Preparare una misura economica',
        summary: 'L’ordine ha avviato una misura preparatoria, non un esito completo.',
        status: 'ongoing',
        started_date: '1951-01-01',
        expected_date: '1951-06-01',
      });
    expect(db.prepare('SELECT status, summary, event_headlines FROM simulation_action_outcomes WHERE run_id = ? AND action_id = ?')
      .get(action.result.simulationId, action.id)).toMatchObject({
        status: 'partial',
        summary: 'L’ordine ha avviato una misura preparatoria, non un esito completo.',
        event_headlines: JSON.stringify(['Misura economica preparatoria']),
      });
    expect(session.getResults().at(-1)?.timelineEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({
        headline: 'Misura economica preparatoria',
        sourceActionIds: [action.id],
      }),
    ]));
    expect(session.getCurrentTurn()).toBe(2);
    // Caricare lo stesso checkpoint ricrea la tabella actions, ma il record
    // del run resta consultabile: l'audit non dipende dalla riga effimera.
    const saved = session.save('verifica audit run');
    const snapshot = db.prepare('SELECT data FROM saves WHERE id = ?').get(saved.saveId);
    session.loadFromSave(JSON.parse(snapshot.data));
    await session.persistLoadedState();
    expect(db.prepare('SELECT COUNT(*) AS n FROM simulation_action_outcomes WHERE run_id = ?')
      .get(action.result.simulationId).n).toBe(1);
    jumpMode = 'normal';
  });
});

describe('Ciclo di vita dei processi', () => {
  it('Save/Load rimuove i processi creati nel futuro del ramo', async () => {
    jumpMode = 'outcome';
    const { session } = createGame();
    const saved = session.save('prima del progetto');
    const snapshot = db.prepare('SELECT data FROM saves WHERE id = ?').get(saved.saveId);
    session.queueAction('Preparare una misura economica');
    await session.processNextAction(30);
    expect(gameRepository.getOngoingProcesses(session.id)).toHaveLength(1);

    session.loadFromSave(JSON.parse(snapshot.data));
    expect(gameRepository.getOngoingProcesses(session.id)).toHaveLength(0);
    jumpMode = 'normal';
  });

  it('scarta una data prevista retrodatata dal modello', async () => {
    jumpMode = 'outcome_past';
    const { session } = createGame();
    session.queueAction('Avviare un progetto');
    await session.processNextAction(30);
    expect(gameRepository.getOngoingProcesses(session.id)[0].expected_date).toBeNull();
    jumpMode = 'normal';
  });

  it('non chiude un progetto sotto la soglia di completamento; lo chiude quando è maturo', async () => {
    jumpMode = 'outcome';
    const { session } = createGame();
    session.queueAction('Preparare una misura economica');
    const first = await session.processNextAction(30);
    projectToCompleteId = gameRepository.getOngoingProcesses(session.id)[0].id;

    // Primo tentativo di chiusura: il cantiere non è materialmente pronto
    // (avanzamento sotto soglia), quindi il motore NON chiude.
    jumpMode = 'outcome_complete';
    session.queueAction('Preparare una misura economica');
    await session.processNextAction(30);
    expect(db.prepare('SELECT status FROM ongoing_processes WHERE game_id = ? AND source_action_id = ?')
      .get(session.id, first.id)).toMatchObject({ status: 'ongoing' });

    // Il tempo passa e il progetto matura: la chiusura esplicita è accettata.
    session.queueAction('Preparare una misura economica');
    await session.processNextAction(240);
    expect(db.prepare('SELECT status, summary FROM ongoing_processes WHERE game_id = ? AND source_action_id = ?')
      .get(session.id, first.id)).toMatchObject({
        status: 'completed',
        summary: 'L’ordine ripetuto completa la misura precedentemente avviata.',
      });
    jumpMode = 'normal';
    projectToCompleteId = undefined;
  });
});

describe('Этап 2: очередь действий', () => {
  it('simula tutti gli ordini pendenti nello stesso salto, non un salto per ordine', async () => {
    // Evita modifiche di confine nel fixture condiviso: qui verifichiamo il
    // batching, non un particolare esito militare.
    jumpMode = 'voided';
    const { session } = createGame();
    const controller = session.gameController as any;
    const simulate = vi.spyOn(controller, 'processTurnWithPrompts');
    const first = session.queueAction('Preparare le difese occidentali');
    const second = session.queueAction('Proporre un patto alla Polonia');

    const processed = await session.processAllPendingActions(30);

    expect(simulate).toHaveBeenCalledTimes(1);
    expect(simulate.mock.calls[0][1]).toEqual([
      { actionId: first.id, text: first.text },
      { actionId: second.id, text: second.text },
    ]);
    const gameData = simulate.mock.calls[0][0] as any;
    expect(gameData.npcStrategicProfiles).toContain('[POL]');
    expect(gameData.npcStrategicProfiles).toContain('profilo persistente');
    expect(gameData.npcStrategicProfiles).toContain('Priorità correnti');
    expect(gameData.npcStrategicProfiles).toContain('Memoria strategica');
    expect(processed.map((action: any) => action.id)).toEqual([first.id, second.id]);
    expect(processed.every((action: any) => action.status === 'completed')).toBe(true);
    expect(processed.map((action: any) => action.result.turn)).toEqual([1, 1]);
    expect(session.getCurrentTurn()).toBe(2);
    expect(session.getCurrentDate()).toBe('1951-01-31');
    simulate.mockRestore();
    jumpMode = 'normal';
  });

  it('ricostruisce la memoria NPC soltanto dai dispacci canonici persistiti', () => {
    const { session } = createGame();
    (session as any).results.push({
      id: 'memory-turn',
      turn: 1,
      narration: 'La Polonia prende posizione.',
      events: ['La Polonia respinge la proposta'],
      date: '1951-01-15',
      timelineEvents: [{
        id: 'memory-event',
        date: '1951-01-15',
        headline: 'La Polonia respinge la proposta tedesca',
        detail: 'Varsavia invoca la sicurezza delle frontiere e mantiene aperto soltanto un tavolo tecnico.',
        source: 'world',
      }],
    });

    const gameData = (session as any).buildGameData(['Riaprire il negoziato con la Polonia']);
    expect(gameData.npcStrategicProfiles).toContain('[POL]');
    expect(gameData.npcStrategicProfiles).toContain('La Polonia respinge la proposta tedesca');
    expect(gameData.npcStrategicProfiles).toContain('sicurezza delle frontiere');
  });

  it('удаляет ожидающее действие и не оставляет скрытый приказ на сервере', () => {
    const { session } = createGame();
    const first = session.queueAction('Первое действие');
    session.queueAction('Второе действие');

    expect(session.removePendingAction(first.id)).toBe(true);
    expect(session.getPendingActions().map((action: any) => action.text)).toEqual(['Второе действие']);
    expect(session.removePendingAction(first.id)).toBe(false);
  });

  it('modifica un ordine in coda prima della presa in carico e la persiste', async () => {
    const { gameId, session } = createGame();
    const first = session.queueAction('Ordine originale');
    session.queueAction('Secondo ordine');

    // Modifica valida: testo aggiornato in memoria.
    const updated = session.updatePendingAction(first.id, 'Ordine riformulato');
    expect(updated).not.toBeNull();
    expect(updated!.text).toBe('Ordine riformulato');
    expect(session.getPendingActions().map((a: any) => a.text)).toEqual(['Ordine riformulato', 'Secondo ordine']);

    // La modifica sopravvive alla ricostruzione della sessione dal DB.
    const game = gameRepository.findById(gameId);
    const { GameSession } = await import('../src/game-session');
    const restored = new GameSession(gameId, WORLD_ID, stubProvider);
    restored.reconstructFromDB({
      currentTurn: game.current_turn,
      currentDate: game.current_date,
      players: game.players,
      basePrompt: game.world.base_prompt,
      difficulty: game.difficulty,
    });
    expect(restored.getPendingActions().map((a: any) => a.text)).toEqual(['Ordine riformulato', 'Secondo ordine']);

    // Testo vuoto o ordine inesistente: nessuna mutazione.
    expect(session.updatePendingAction(first.id, '   ')).toBeNull();
    expect(session.updatePendingAction('inesistente', 'Nuovo testo')).toBeNull();
    expect(session.getPendingActions().map((a: any) => a.text)).toEqual(['Ordine riformulato', 'Secondo ordine']);
  });
});

describe('T08: coda con soli ordini già completati', () => {
  it('usa lo stesso motore causale senza nuovi ordini, un solo turno', async () => {
    jumpMode = 'world';
    const { session } = createGame();
    const completed = session.queueAction('Ordine già svolto');
    // Simula un ordine già portato a termine (non più pendente).
    session.getPendingActions().find(a => a.id === completed.id)!.status = 'completed';

    const controller = session.gameController as any;
    const simulate = vi.spyOn(controller, 'processTurnWithPrompts');

    const processed = await session.processAllPendingActions(30);

    // Nessun ordine nuovo: il lotto è vuoto, il mondo usa il motore causale.
    expect(processed).toEqual([]);
    expect(simulate).toHaveBeenCalledTimes(1);
    expect(simulate.mock.calls[0][1]).toEqual([]);
    // Un solo salto, non uno per ogni ordine completato.
    expect(session.getCurrentTurn()).toBe(2);
    expect(session.getCurrentDate()).toBe('1951-01-31');
    simulate.mockRestore();
    jumpMode = 'normal';
  });
});

describe('G24: migliora formulazione (anteprima senza accodare)', () => {
  it('restituisce una riformulazione senza mutare coda, data o turno', async () => {
    const { session } = createGame();
    const dateBefore = session.getCurrentDate();
    const turnBefore = session.getCurrentTurn();

    const result = await session.enhanceAction('Costruire nuove fabbriche');

    // Il convertitore stub restituisce «Действие игрока»: l'anteprima è
    // quella proposta, non l'originale.
    expect(result.original).toBe('Costruire nuove fabbriche');
    expect(result.enhanced).toBe('Действие игрока');

    // Nessun ordine accodato, nessun avanzamento del tempo.
    expect(session.getPendingActions()).toEqual([]);
    expect(session.getCurrentDate()).toBe(dateBefore);
    expect(session.getCurrentTurn()).toBe(turnBefore);
  });

  it('rifiuta un testo vuoto senza chiamare il convertitore', async () => {
    const { session } = createGame();
    const controller = session.gameController as any;
    const spy = vi.spyOn(controller, 'enhanceAction');
    await expect(session.enhanceAction('   ')).rejects.toThrow('obbligatorio');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('Этап 2: voided-действия', () => {
  it('отклонённое симуляцией действие попадает в ленту с пометкой', async () => {
    jumpMode = 'voided';
    const { session } = createGame();
    session.queueAction('Захватить весь мир за неделю');
    const action = await session.processNextAction(30);

    expect(action.status).toBe('completed');
    const events = action.result.events as string[];
    expect(events.some(e => e.includes('non attua la direttiva') && e.includes('Захватить весь мир за неделю'))).toBe(true);
    expect(events.some(e => e.includes('Нереалистично для 1951 года'))).toBe(true);
    jumpMode = 'normal';
  });
});

describe('Этап 2: rewind', () => {
  it('откат возвращает владельцев, дату и ход; повторный откат невозможен', async () => {
    jumpMode = 'normal';
    const { gameId, session } = createGame();
    const dateBefore = session.getCurrentDate();
    const turnBefore = session.getCurrentTurn();
    const sse: Array<{ type: string; data: any }> = [];
    session.setSSEBroadcaster((type: string, data: any) => sse.push({ type, data }));

    session.queueAction('Атаковать Польшу');
    await session.processNextAction(30);
    const oldRun = db.prepare('SELECT id FROM simulation_runs WHERE game_id = ? ORDER BY rowid DESC LIMIT 1')
      .get(gameId) as { id: string };
    expect((db.prepare('SELECT COUNT(*) AS n FROM simulation_events WHERE run_id = ?')
      .get(oldRun.id) as any).n).toBeGreaterThan(0);

    // Ход применился
    expect(session.getRegion(`${WORLD_ID}_POL`).owner).toBe('DEU');
    expect(session.getCurrentDate()).not.toBe(dateBefore);
    expect(session.canRewind()).toBe(true);

    const rewound = session.rewind();
    expect(rewound).not.toBeNull();
    expect(rewound.date).toBe(dateBefore);
    expect(rewound.turn).toBe(turnBefore);
    expect(session.getRegion(`${WORLD_ID}_POL`).owner).toBe('POL');
    expect(session.getCurrentDate()).toBe(dateBefore);
    expect(session.getCurrentTurn()).toBe(turnBefore);

    // Записи откаченного хода вычищены из БД
    const actions = db.prepare('SELECT COUNT(*) AS n FROM actions WHERE game_id = ?').get(gameId);
    const results = db.prepare('SELECT COUNT(*) AS n FROM turn_results WHERE game_id = ?').get(gameId);
    expect(actions.n).toBe(0);
    expect(results.n).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM simulation_events WHERE run_id = ?')
      .get(oldRun.id) as any).n).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM simulation_checkpoints WHERE run_id = ?')
      .get(oldRun.id) as any).n).toBe(0);
    expect((db.prepare('SELECT status FROM simulation_runs WHERE id = ?')
      .get(oldRun.id) as any).status).toBe('interrupted');
    expect((db.prepare(`SELECT COUNT(*) AS n FROM simulation_outbox
      WHERE run_id = ? AND delivery_state = 'pending'`).get(oldRun.id) as any).n).toBe(0);
    const reset = sse.filter(event => event.type === 'turn_complete').at(-1)?.data;
    expect(reset).toMatchObject({ rewound: true, resetTimeline: true, events: [], eventDetails: [], newDate: dateBefore });

    // Снапшот потреблён — второй откат подряд невозможен
    expect(session.canRewind()).toBe(false);
    expect(session.rewind()).toBeNull();
  });
});

describe('Этап 2: Intervene', () => {
  it('§9.3 «Intervieni qui»: chiude il salto al checkpoint mostrato, senza applicare il futuro', async () => {
    jumpMode = 'intervene';
    const { session } = createGame();

    const broadcasts: Array<{ type: string; data: any }> = [];
    session.setSSEBroadcaster((type: string, data: any) => broadcasts.push({ type, data }));

    session.queueAction('Экспансия на запад');
    // Salto fisso di 90 giorni con TRE eventi proposti: il primo diventa
    // checkpoint, gli altri restano in attesa di conferma esplicita.
    const batch = await session.processNextAction(90);
    expect(batch).toBeNull(); // il batch non è concluso: è in pausa su un evento

    const paused = (session as any).getPausedRunInfo();
    expect(paused).toMatchObject({ remaining: 2, destination: '1951-04-01' });
    expect(session.getCurrentDate()).toBe('1951-02-01');
    expect(session.getRegion(`${WORLD_ID}_POL`).owner).toBe('DEU');
    expect(session.getRegion(`${WORLD_ID}_CZE`).owner).toBe('CZE');
    expect(session.getRegion(`${WORLD_ID}_FRA`).owner).toBe('FRA');

    // «Intervieni qui»: il run si chiude AL CHECKPOINT MOSTRATO.
    const outcome = await (session as any).tryIntervenePausedRun(paused.simulationId);
    expect(outcome.type).toBe('intervened');
    expect(outcome.newDate).toBe('1951-02-01');

    // Nessun evento futuro applicato, nessun worldChanges di fine periodo.
    expect(session.getRegion(`${WORLD_ID}_CZE`).owner).toBe('CZE');
    expect(session.getRegion(`${WORLD_ID}_GBR`).owner).toBe('GBR');
    expect(session.getCurrentDate()).toBe('1951-02-01');

    // Il run è persistito come «intervened» con il checkpoint dell'evento.
    const run = db.prepare('SELECT status, checkpoint_date FROM simulation_runs WHERE id = ?').get(paused.simulationId);
    expect(run).toMatchObject({ status: 'intervened', checkpoint_date: '1951-02-01' });
    expect((session as any).getPausedRunInfo()).toBeNull();

    // L'ordine è finalized con gli eventi APPLICATI, non quelli scartati.
    const queue = session.getPendingActions();
    expect(queue).toHaveLength(0);
    // La coda persistita non lo contiene più: l'audit vive in «actions» e
    // «simulation_action_outcomes», non come ordine ancora elaborabile.
    expect(db.prepare('SELECT COUNT(*) AS n FROM pending_actions WHERE game_id = ?').get(session.id).n).toBe(0);
    const audit = db.prepare('SELECT text FROM actions WHERE game_id = ?').get(session.id);
    expect(audit.text).toBe('Экспансия на запад');
    const events = outcome.result.events as string[];
    expect(events).toContain('ФРГ аннексировала Польшу');
    expect(events).not.toContain('ФРГ аннексировала Чехословакия');
    expect(events).not.toContain('ФРГ аннексировала Францию');
    expect(events.some(e => e.includes('La cronaca si arresta alla data scelta dal governo'))).toBe(true);

    // Il checkpoint per-evento è stato pubblicato con `checkpoint: true`, non
    // come anteprima di streaming; la chiusura arriva con turn_complete.
    const checkpointEvent = broadcasts.find(m => m.type === 'jump_event');
    expect(checkpointEvent.data).toMatchObject({ checkpoint: true, streaming: false });
    expect(checkpointEvent.data.awaitingNext).toMatchObject({ remaining: 2 });
    expect(checkpointEvent.data.changedRegions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: `${WORLD_ID}_POL`, owner: 'DEU' }),
    ]));
    const committed = broadcasts.find(m => m.type === 'turn_complete');
    expect(committed.data).toMatchObject({ intervened: true, newDate: '1951-02-01' });
    jumpMode = 'normal';
  });
});

describe('Этап 2: auto-jump «к следующему событию»', () => {
  it('senza ordini applica anche il secondo dispaccio quando ha la stessa data', async () => {
    jumpMode = 'auto_same';
    try {
      const { session } = createGame();
      await session.processWorldAdvance(0);
      const headlines = session.getResults().flatMap((result: any) => result.events);
      expect(headlines).toContain('Primo evento del giorno');
      expect(headlines).toContain('Secondo evento stesso giorno');
      expect(session.getCurrentDate()).toBe('1951-01-20');
      expect(session.getRegion(`${WORLD_ID}_POL`).owner).toBe('POL');
      expect(session.getChats()).toHaveLength(0);
      expect(session.getPendingActions()).toHaveLength(0);
      expect(capturedPrompt).toContain('Regole auto-jump senza ordini');
    } finally {
      jumpMode = 'normal';
    }
  });

  it('auto-jump breve non pubblica eventi futuri né applica la loro mappa', async () => {
    jumpMode = 'auto_horizon';
    try {
      const { session } = createGame();
      await session.processWorldAdvance(0);
      expect(session.getCurrentDate()).toBe('1951-01-20');
      const headlines = session.getResults().flatMap((result: any) => result.events);
      expect(headlines).toContain('Nuova trattativa regionale');
      expect(headlines).not.toContain('Un cambiamento di confine molti mesi dopo');
      expect(session.getRegion(`${WORLD_ID}_POL`).owner).toBe('POL');
    } finally {
      jumpMode = 'normal';
    }
  });

  it('senza ordini applica tutti i cinque dispacci cronologici senza limite numerico', async () => {
    jumpMode = 'auto_news_batch';
    try {
      const { session } = createGame();
      await session.processWorldAdvance(0);
      const events = session.getResults().flatMap((result: any) => result.events);
      expect(events).toContain('Uganda: comunità rurali chiedono provvedimenti');
      expect(events).toContain('I commercianti regionali aprono nuove trattative');
      expect(events).toContain('Una delegazione presenta una proposta concreta');
      expect(events).toContain('La Polonia firma un nuovo patto');
      expect(events).toContain('Una crisi commerciale produce nuove misure');
      expect(session.getCurrentDate()).toBe('1951-02-20');
      expect(session.getRegion(`${WORLD_ID}_POL`).owner).toBe('DEU');
      expect(session.getChats()).toHaveLength(0);
      expect(capturedPrompt).toContain('Non imporre limiti numerici agli eventi');
    } finally {
      jumpMode = 'normal';
    }
  });

  it('apre una chat solo dopo un evento che interpella direttamente il giocatore', async () => {
    jumpMode = 'auto_player_contact';
    try {
      const { session } = createGame();
      await session.processWorldAdvance(0);
      expect(session.getResults().flatMap((r: any) => r.events)).toContain('La Polonia chiede garanzie alla ФРГ');
      expect(session.getChats()).toHaveLength(1);
      expect(session.getChats()[0].polityId).toBe('POL');
      expect(session.getChatMessages(session.getChats()[0].id).some((m: any) =>
        m.content === 'Chiediamo garanzie sui confini.')).toBe(true);
    } finally {
      jumpMode = 'normal';
    }
  });

  it('non apre una chat con il giocatore per trattative autonome fra NPC', async () => {
    jumpMode = 'auto_foreign_contact';
    try {
      const { session } = createGame();
      await session.processWorldAdvance(0);
      expect(session.getResults().flatMap((r: any) => r.events)).toContain('La Polonia invita la Francia a un vertice');
      expect(session.getChats()).toHaveLength(0);
    } finally {
      jumpMode = 'normal';
    }
  });

  it('non applica effetti globali né apre chat per la sola reazione o un evento futuro', async () => {
    jumpMode = 'auto_future';
    const { session } = createGame();
    session.queueAction('Attendere la risposta della Polonia');

    const action = await session.processNextAction(0);

    expect(session.getCurrentDate()).toBe('1951-03-10');
    expect(session.getRegion(`${WORLD_ID}_FRA`).owner).toBe('FRA');
    expect(session.getChats()).toHaveLength(0);
    expect(action.result.events).toContain('Il primo evento importante');
    expect(action.result.events).not.toContain('Un evento futuro da non applicare');
    expect(action.result.narration).toContain('La Polonia risponde alla proposta tedesca.');
    expect(action.result.narration).not.toContain('crisi futura');
    expect(capturedPrompt).toContain('Questa modalità PREVALE su qualunque istruzione del preset');
    expect(capturedPrompt).toContain('Fermati sull\'evento che contiene quella decisione');
    expect(capturedPrompt).toContain('"targetDate":null');
    expect(capturedPrompt).toContain("oppure prendere un'iniziativa propria SOLO se deriva");
    jumpMode = 'normal';
  });

  it('дата берётся из targetDate ответа LLM, а не +365 дней', async () => {
    jumpMode = 'auto';
    const { session } = createGame();
    session.queueAction('Ждать важных новостей');
    await session.processNextAction(0); // jumpDays <= 0 — auto-режим

    expect(session.getCurrentDate()).toBe('1951-03-10');
    jumpMode = 'normal';
  });

  it('T24: nel salto fisso eventi distinti sulla stessa data sono ordinabili e applicati uno alla volta', async () => {
    jumpMode = 'fixed_same';
    const { session } = createGame();
    const queued = session.queueAction('Preparare una proposta');

    // Salto fisso (jumpDays > 0): il primo evento diventa checkpoint e il
    // secondo resta in attesa di conferma (§9.3). Nessun giorno inventato.
    const batch = await session.processAllPendingActions(30);
    expect((batch as any).paused).toBe(true);
    const runId = (batch as any).simulationId;
    expect(session.getCurrentDate()).toBe('1951-01-20');
    expect((session as any).getPausedRunInfo()).toMatchObject({ remaining: 1 });

    // «Continua»: il secondo evento della stessa data è applicato dopo il
    // primo, con sequenza stabile (T24) e senza aggiungere giorni.
    await (session as any).continueSimulation(runId);
    expect(session.getCurrentDate()).toBe('1951-01-20');
    expect((session as any).getPausedRunInfo()).toMatchObject({ remaining: 0 });

    // L'ultimo «Continua» autorizza l'avanzamento a destinazione.
    const done = await (session as any).continueSimulation(runId);
    expect(done.type).toBe('run_completed');
    expect(session.getCurrentDate()).toBe('1951-01-31');
    expect(session.getCurrentTurn()).toBe(2);

    // Entrambi gli eventi sono in cronaca, nello stesso ordine di sequenza.
    const runEvents = session.getResults()
      .filter((record: any) => record.simulationId === runId)
      .flatMap((record: any) => record.events);
    expect(runEvents.indexOf('Primo evento del giorno')).toBeLessThan(runEvents.indexOf('Secondo evento stesso giorno'));
    expect(runEvents).toContain('Primo evento del giorno');
    expect(runEvents).toContain('Secondo evento stesso giorno');

    // Un solo turno logico per l'intero salto (§9.1) e ordini finalized una volta sola.
    expect(db.prepare('SELECT COUNT(*) AS n FROM turn_results WHERE game_id = ? AND turn = 1').get(session.id).n).toBe(3);
    expect(session.getPendingActions().find((a: any) => a.id === queued.id)).toBeUndefined();
    jumpMode = 'normal';
  });

  it('T24: nell\'auto-jump i fatti sulla stessa data restano sul medesimo giorno', async () => {
    jumpMode = 'auto_same';
    const { session } = createGame();
    session.queueAction('Attendere la svolta');
    const action = await session.processNextAction(0);

    // Nessuno dei due eventi porta una decisione NPC: il budget li applica
    // entrambi senza inventare un giorno in più.
    expect(session.getCurrentDate()).toBe('1951-01-20');
    expect(action.result.events).toContain('Primo evento del giorno');
    expect(action.result.events).toContain('Secondo evento stesso giorno');
    jumpMode = 'normal';
  });

  it('auto-jump con più ordini: accetta fino a N eventi, data arrestata all’ultimo evento', async () => {
    jumpMode = 'auto_multi';
    const { session } = createGame();
    session.queueAction('Primo ordine in coda');
    session.queueAction('Secondo ordine in coda');
    const batch = await session.processAllPendingActions(0);

    // Il motore accetta più svolte quando il provider le giustifica; la data
    // di arrivo è quella dell'ultimo evento accettato, non oltre.
    expect(session.getCurrentDate()).toBe('1951-03-20');
    const result = (batch as any[])[0].result;
    expect(result.events).toContain('Prima svolta dell’ordine');
    expect(result.events).toContain('Seconda svolta dell’ordine');
    // Il prompt vieta la traduzione meccanica ordine → dispaccio (la notizia
    // dice cosa è cambiato, non ripete la richiesta) e insieme pretende che
    // **ogni** ordine abbia il proprio dispaccio: erano due regole in conflitto.
    expect(capturedPrompt).toContain('OGNI ORDINE PRODUCE UNA NOTIZIA');
    expect(capturedPrompt).toContain('ogni ordine riceve il proprio dispaccio');
    expect(capturedPrompt).not.toContain('NON trasformare automaticamente');
    expect(capturedPrompt).toContain('Fermati sull\'evento che contiene quella decisione');
    jumpMode = 'normal';
  });

  it('auto-jump: prosegue oltre i fatti di contorno e si ferma sulla decisione NPC', async () => {
    jumpMode = 'auto_late_reaction';
    const { session } = createGame();
    session.queueAction('Proporre un negoziato alla Polonia');

    const action = await session.processNextAction(0);

    // Il fatto di contorno si applica, la decisione polacca chiude il salto,
    // la conseguenza successiva resta fuori dal checkpoint.
    expect(session.getCurrentDate()).toBe('1951-03-10');
    expect(action.result.events).toContain('Fatto di contorno del periodo');
    expect(action.result.events).toContain('La controparte decide');
    expect(action.result.events).not.toContain('Conseguenza oltre la decisione');
    // La conseguenza troncata non ha trasferito la Polonia alla Germania.
    expect(session.getRegion(`${WORLD_ID}_POL`).owner).toBe('POL');
    jumpMode = 'normal';
  });
});

describe('Этап 2: сложность', () => {
  it('блок сложности доезжает до промпта симуляции', async () => {
    const { session } = createGame('hard');
    session.queueAction('Обычное действие');
    await session.processNextAction(30);
    expect(capturedPrompt).toContain('Difficoltà: Difficile');
  });

  it('без явной сложности — Обычная', async () => {
    const { session } = createGame();
    session.queueAction('Обычное действие');
    await session.processNextAction(30);
    expect(capturedPrompt).toContain('Difficoltà: Normale');
  });

  it('мусорная сложность нормализуется в Обычную', async () => {
    const { session } = createGame('impossible-mode');
    session.queueAction('Обычное действие');
    await session.processNextAction(30);
    expect(capturedPrompt).toContain('Difficoltà: Normale');
  });
});

describe('Этап 2: консолидация истории', () => {
  it('сжимает старые раунды через LLM и персистит результат; повтор без новых раундов — no-op', async () => {
    const { gameId, session } = createGame();

    // Симулируем 26 прожитых раундов без реальных ходов
    (session as any).currentTurn = 27;
    (session as any).results = Array.from({ length: 26 }, (_, i) => ({
      id: `r${i + 1}`,
      turn: i + 1,
      narration: `Раунд ${i + 1}: что-то произошло`,
      countryResponse: '',
      events: [],
    }));
    (session as any).consolidatedUpTo = 0;
    (session as any).consolidatedHistory = '';

    consolidationCalls = 0;
    await (session as any).maybeConsolidate();

    expect(consolidationCalls).toBe(1);
    expect((session as any).consolidatedHistory).toContain('КОНСПЕКТ');
    expect((session as any).consolidatedUpTo).toBe(26);

    const row = db.prepare('SELECT consolidated_history, consolidated_up_to FROM games WHERE id = ?').get(gameId);
    expect(row.consolidated_history).toContain('КОНСПЕКТ');
    expect(row.consolidated_up_to).toBe(26);

    // Новых раундов нет — повторный вызов ничего не делает
    await (session as any).maybeConsolidate();
    expect(consolidationCalls).toBe(1);
  });

  it('до startRound консолидация не запускается', async () => {
    const { session } = createGame();
    (session as any).currentTurn = 10;
    (session as any).results = Array.from({ length: 9 }, (_, i) => ({
      id: `x${i}`, turn: i + 1, narration: 'n', countryResponse: '', events: [],
    }));
    (session as any).consolidatedUpTo = 0;

    consolidationCalls = 0;
    await (session as any).maybeConsolidate();
    expect(consolidationCalls).toBe(0);
  });

  it('consolida la memoria senza perdere la cronaca persistita paginabile', async () => {
    const { gameId, session } = createGame();
    // Simula 150 turni già persistiti nel DB.
    const insert = db.prepare(`
      INSERT INTO turn_results (id, game_id, turn, narration, country_response, events, timeline_events, date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (let t = 1; t <= 150; t++) {
      const ev = [{ id: `ev-${t}`, date: '1951-01-01', headline: `Evento ${t}`, detail: 'd', source: 'world' }];
      insert.run(`turn-${t}`, gameId, t, '', '[]', '[]', JSON.stringify(ev), '1951-01-01');
    }

    // Pagina 1: i primi 50 turni.
    const page1 = session.getTimelinePage(0, 50);
    expect(page1.timeline.length).toBe(50);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextAfter).toBe(50);
    expect(page1.timeline[0].turn).toBe(1);
    expect(page1.timeline[0].events[0].headline).toBe('Evento 1');

    // Pagina 2: continua dal cursore.
    const page2 = session.getTimelinePage(page1.nextAfter, 50);
    expect(page2.timeline[0].turn).toBe(51);
    expect(page2.hasMore).toBe(true);

    // Pagina finale.
    const page3 = session.getTimelinePage(page2.nextAfter, 50);
    expect(page3.timeline.length).toBe(50);
    expect(page3.hasMore).toBe(false);
    expect(page3.timeline.at(-1)!.turn).toBe(150);
    // Test pesante (150 righe + tre pagine): su un runner condiviso il limite
    // predefinito di 5 s non basta e il fallimento non direbbe nulla sul codice.
  }, 20000);
});

describe('§9.3 — playback «un evento alla volta» per i salti fissi', () => {
  it('committa un checkpoint per evento; gli effetti globali solo a destinazione raggiunta', async () => {
    jumpMode = 'multi';
    const { session } = createGame();
    const queued = session.queueAction('Espandere l’influenza occidentale');

    // 90 giorni: destinazione 1951-04-01. Due eventi proposti (20/01, 10/02).
    const batch = await session.processAllPendingActions(90);
    const pausedResult = batch as any;
    expect(pausedResult.paused).toBe(true);
    expect(pausedResult.type).toBe('awaiting_next');
    expect(pausedResult.event.headline).toBe('Prima svolta del periodo');
    expect(pausedResult.event.date).toBe('1951-01-20');
    expect(pausedResult.remaining).toBe(1);
    expect(pausedResult.destination).toBe('1951-04-01');

    // Il primo evento è APPLICATO; il secondo resta una proposta non applicata.
    expect(session.getRegion(`${WORLD_ID}_POL`).owner).toBe('DEU');
    expect(session.getRegion(`${WORLD_ID}_CZE`).owner).toBe('CZE');
    expect(session.getRegion(`${WORLD_ID}_GBR`).owner).toBe('GBR');
    expect(session.getCurrentDate()).toBe('1951-01-20');
    // Il turno cresce UNA volta per l’intero salto, non per evento.
    expect(session.getCurrentTurn()).toBe(2);

    // Il run è in pausa durevole: stato, checkpoint e proposte persistite.
    const run = db.prepare('SELECT status, checkpoint_date, checkpoint_id, turn, pending_state FROM simulation_runs WHERE id = ?')
      .get(pausedResult.simulationId) as any;
    expect(run.status).toBe('awaiting_next');
    expect(run.checkpoint_date).toBe('1951-01-20');
    expect(run.turn).toBe(1);
    const persisted = JSON.parse(run.pending_state);
    expect(persisted.remainingEvents).toHaveLength(1);
    expect(persisted.remainingEvents[0].headline).toBe('Seconda svolta del periodo');
    expect(persisted.destination).toBe('1951-04-01');
    // L’ordine è emesso: resta in coda come «processing», non è reinviato.
    expect(session.getPendingActions()[0]).toMatchObject({ id: queued.id, status: 'processing' });

    // Checkpoint per-evento con revisione crescente (F02: contatore monotono,
    // non più turno+indice — il primo checkpoint del run è la revisione 1).
    const cp1 = db.prepare('SELECT revision, turn, game_date FROM simulation_checkpoints WHERE id = ?').get(run.checkpoint_id) as any;
    expect(cp1).toMatchObject({ revision: 1, turn: 1, game_date: '1951-01-20' });
    const eventRow = db.prepare('SELECT game_date, headline, checkpoint_id FROM simulation_events WHERE run_id = ?').get(pausedResult.simulationId) as any;
    expect(eventRow).toMatchObject({ game_date: '1951-01-20', headline: 'Prima svolta del periodo' });

    // «Continua»: il secondo evento diventa checkpoint, il mondo resta in pausa.
    const second = await (session as any).continueSimulation(pausedResult.simulationId) as any;
    expect(second.type).toBe('awaiting_next');
    expect(second.event.headline).toBe('Seconda svolta del periodo');
    expect(session.getRegion(`${WORLD_ID}_CZE`).owner).toBe('DEU');
    expect(session.getRegion(`${WORLD_ID}_GBR`).owner).toBe('GBR'); // effetti globali NON anticipati
    expect(session.getCurrentDate()).toBe('1951-02-10');
    expect((session as any).getPausedRunInfo()).toMatchObject({ remaining: 0 });

    // Ultimo «Continua»: avanzamento deterministico a destinazione e chiusura.
    const done = await (session as any).continueSimulation(pausedResult.simulationId) as any;
    expect(done.type).toBe('run_completed');
    expect(session.getCurrentDate()).toBe('1951-04-01');
    expect(session.getCurrentTurn()).toBe(2);
    // Solo ora gli effetti globali del periodo completato si applicano.
    expect(session.getRegion(`${WORLD_ID}_GBR`).owner).toBe('DEU');

    // Il run è chiuso: completed, con il checkpoint finale a destinazione.
    const finished = db.prepare('SELECT status, checkpoint_date FROM simulation_runs WHERE id = ?').get(pausedResult.simulationId) as any;
    expect(finished).toMatchObject({ status: 'completed', checkpoint_date: '1951-04-01' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM simulation_checkpoints WHERE run_id = ?').get(pausedResult.simulationId).n).toBe(3);
    // Due eventi canonici + i bollettini economici del periodo finale.
    const eventRows = db.prepare('SELECT headline FROM simulation_events WHERE run_id = ? ORDER BY rowid').all(pausedResult.simulationId) as any[];
    expect(eventRows.map(row => row.headline)).toContain('Prima svolta del periodo');
    expect(eventRows.map(row => row.headline)).toContain('Seconda svolta del periodo');

    // Ordini finalized UNA volta sola, con esiti collegati agli eventi applicati.
    expect(session.getPendingActions()).toHaveLength(0);
    const outcome = db.prepare('SELECT status, summary, event_headlines FROM simulation_action_outcomes WHERE run_id = ?')
      .get(pausedResult.simulationId) as any;
    expect(outcome).toMatchObject({
      status: 'accepted',
      summary: 'L’espansione occidentale procede per tappe.',
      event_headlines: JSON.stringify(['Prima svolta del periodo', 'Seconda svolta del periodo']),
    });
    jumpMode = 'normal';
  });

  it('T36: budget esaurito a metà salto → paused_budget, destinazione NON raggiunta', async () => {
    jumpMode = 'budget';
    const { session } = createGame();
    session.queueAction('Gestire la crisi');

    // Stream NDJSON troncato: due eventi, nessun record «complete».
    const batch = await session.processAllPendingActions(90) as any;
    expect(batch.paused).toBe(true);
    expect(batch.event.headline).toBe('Crisi a metà periodo');
    expect((session as any).getPausedRunInfo()).toMatchObject({ incomplete: true });

    const second = await (session as any).continueSimulation(batch.simulationId) as any;
    // L’ultimo evento applicato chiude il run: il budget non ha coperto il resto.
    expect(second.type).toBe('paused_budget');
    expect(second.newDate).toBe('1951-02-10');
    expect(session.getCurrentDate()).toBe('1951-02-10');
    expect(second.destination).toBe('1951-04-01');

    const run = db.prepare('SELECT status, checkpoint_date FROM simulation_runs WHERE id = ?').get(batch.simulationId) as any;
    expect(run).toMatchObject({ status: 'paused_budget', checkpoint_date: '1951-02-10' });
    // Gli effetti globali di un periodo non coperto non entrano nel mondo.
    expect(db.prepare('SELECT pending_state FROM simulation_runs WHERE id = ?').get(batch.simulationId).pending_state).toBeNull();
    // Il periodo è dichiarato NON completato: la ripresa è un nuovo salto.
    const events = second.result.events as string[];
    expect(events.some(e => e.includes('Nessun ulteriore sviluppo viene confermato nel periodo'))).toBe(true);
    expect(session.getPendingActions()).toHaveLength(0);
    jumpMode = 'normal';
  });

  it('il playback in pausa sopravvive al riavvio del backend (§9.2/§9.3)', async () => {
    jumpMode = 'multi';
    const { gameId, session } = createGame();
    const queued = session.queueAction('Espansione verificabile');

    const batch = await session.processAllPendingActions(90) as any;
    expect(batch.paused).toBe(true);

    // Ricostruzione della sessione dal DB, come dopo un riavvio del processo.
    const game = gameRepository.findById(gameId);
    const { GameSession } = await import('../src/game-session');
    const revived = new GameSession(gameId, WORLD_ID, stubProvider);
    revived.reconstructFromDB({
      currentTurn: game.current_turn,
      currentDate: game.current_date,
      players: game.players,
      basePrompt: game.world.base_prompt,
      difficulty: game.difficulty,
    });

    // Il run in pausa e i suoi ordini «processing» sono ancora lì.
    const info = (revived as any).getPausedRunInfo();
    expect(info).toMatchObject({ simulationId: batch.simulationId, remaining: 1 });
    expect(revived.getPendingActions()[0]).toMatchObject({ id: queued.id, status: 'processing' });

    // «Continua» funziona dal nuovo processo: il mondo riprende dal checkpoint.
    const second = await (revived as any).continueSimulation(batch.simulationId) as any;
    expect(second.type).toBe('awaiting_next');
    expect(second.event.headline).toBe('Seconda svolta del periodo');
    expect(revived.getCurrentDate()).toBe('1951-02-10');
    const done = await (revived as any).continueSimulation(batch.simulationId) as any;
    expect(done.type).toBe('run_completed');
    expect(revived.getCurrentDate()).toBe('1951-04-01');
    expect(revived.getPendingActions()).toHaveLength(0);
    jumpMode = 'normal';
  });

  it('un nuovo salto durante la pausa è un conflitto esplicito (409 simulation_paused)', async () => {
    jumpMode = 'multi';
    const { session } = createGame();
    session.queueAction('Prima direttiva');
    const batch = await session.processAllPendingActions(90) as any;
    expect(batch.paused).toBe(true);

    session.queueAction('Ordine durante la pausa');
    await expect(session.processAllPendingActions(30)).rejects.toThrow('attend');
    await expect(session.processWorldAdvance(30)).rejects.toThrow('attend');
    // Il mondo non è avanzato di un giorno per il tentativo rifiutato.
    expect(session.getCurrentDate()).toBe('1951-01-20');

    // Interviene chiude il run e riabilita i salti.
    await (session as any).tryIntervenePausedRun(batch.simulationId);
    expect(session.getCurrentDate()).toBe('1951-01-20');
    jumpMode = 'normal';
  });

  it('Save durante la pausa preserva il run; Rewind lo invalida e restituisce gli ordini (§12)', async () => {
    jumpMode = 'multi';
    const { session } = createGame();
    const queued = session.queueAction('Direttiva da preservare');
    const batch = await session.processAllPendingActions(90) as any;
    expect(batch.paused).toBe(true);

    // Save durante la pausa: salva l’ultimo checkpoint confermato.
    const saved = session.save('pausa del playback');
    const snapshot = db.prepare('SELECT data FROM saves WHERE id = ?').get(saved.saveId);

    // Load: il playback scaglionato continua dal medesimo run.
    session.loadFromSave(JSON.parse(snapshot.data));
    expect((session as any).getPausedRunInfo()).toMatchObject({ simulationId: batch.simulationId, remaining: 1 });
    expect(session.getPendingActions()[0]).toMatchObject({ id: queued.id, status: 'processing' });
    const resumed = await (session as any).continueSimulation(batch.simulationId) as any;
    expect(resumed.type).toBe('awaiting_next');
    expect(resumed.event.headline).toBe('Seconda svolta del periodo');
    // Il salvataggio del primo checkpoint conserva il prossimo indice: dopo
    // Load la nuova pagina non riusa la revisione già letta (G22). F02: le
    // revisioni provengono dal contatore monotono — strettamente crescenti.
    const revisions = db.prepare('SELECT revision FROM simulation_checkpoints WHERE run_id = ? ORDER BY revision')
      .all(batch.simulationId).map((row: any) => row.revision);
    expect(revisions).toEqual([1, 2]);

    // Rewind di un run in pausa: ritorno all’ORIGINE del salto, ordini in coda
    // di nuovo disponibili e run scartato del ramo annullato (§12).
    jumpMode = 'multi';
    const { session: other } = createGame();
    const queued2 = other.queueAction('Direttiva annullabile');
    const batch2 = await other.processAllPendingActions(90) as any;
    expect(batch2.paused).toBe(true);
    const rewound = other.rewind();
    expect(rewound).not.toBeNull();
    expect(rewound.date).toBe('1951-01-01');
    expect(other.getRegion(`${WORLD_ID}_POL`).owner).toBe('POL');
    // L’ordine è di nuovo in coda, non consumato dal ramo annullato.
    expect(other.getPendingActions().map((a: any) => a.id)).toContain(queued2.id);
    expect(other.getPendingActions()[0].status).toBe('pending');
    // Il run del ramo annullato è invalidato e non è più proseguibile.
    expect((other as any).getPausedRunInfo()).toBeNull();
    const stale = db.prepare('SELECT status FROM simulation_runs WHERE id = ?').get(batch2.simulationId) as any;
    expect(stale.status).toBe('interrupted');
    // Un nuovo salto è di nuovo possibile.
    const again = await other.processAllPendingActions(90) as any;
    expect(again.paused).toBe(true); // orizzonte ampio: due eventi → di nuovo in pausa
    jumpMode = 'normal';
  });
});

describe('MAP-COMPLETE-ACTIONS P2/P3 — la coda elaborata si svuota (nessun accumulo)', () => {
  it('dopo l’avanzamento le azioni elaborate lasciano la coda autorevole (RAM e DB)', async () => {
    jumpMode = 'normal';
    const { gameId, session } = createGame();

    // Tre turni consecutivi: la coda non deve mai accumulare gli ordini chiusi.
    for (let turn = 0; turn < 3; turn++) {
      const queued = session.queueAction(`Direttiva di prova ${turn}`);
      expect(session.getPendingActions().map((a: any) => a.id)).toContain(queued.id);

      await session.processAllPendingActions(30);

      // Coda autorevole in RAM vuota…
      expect(session.getPendingActions()).toHaveLength(0);
      // …e nessuna riga residua nel DB (stessa verità).
      const rows = db.prepare('SELECT COUNT(*) AS n FROM pending_actions WHERE game_id = ?').get(gameId) as any;
      expect(rows.n).toBe(0);
    }

    // Il giocatore può ricreare la stessa azione: la coda non è una cronologia.
    const recreated = session.queueAction('Direttiva di prova 0');
    expect(session.getPendingActions().map((a: any) => a.id)).toEqual([recreated.id]);
    jumpMode = 'normal';
  });
});


describe('ARMY-MOVE — le truppe si muovono e i blocchi sono espliciti', () => {
  it('un ordine di movimento accettato senza move_unit sposta davvero l’unità', async () => {
    jumpMode = 'move_accepted';
    const { session } = createGame();
    const deu = session.getRegion(`${WORLD_ID}_DEU`);
    deu.borders = [`${WORLD_ID}_POL`];
    // Geometria minima: il centro della regione serve a materializzare il marker.
    deu.svgPath = 'M 100 100 L 200 100 L 200 200 L 100 200 Z';
    session.getRegion(`${WORLD_ID}_POL`).svgPath = 'M 300 300 L 400 300 L 400 400 L 300 400 Z';
    deu.objects.push({ id: 'unit-1', type: 'battalion', name: 'Battaglione Sud', owner: 'DEU', level: 1 });
    // La mappa fixture usa nomi russi: la risoluzione deterministica lavora sul
    // nome della sessione, quindi il test la rende leggibile senza toccare il world.
    session.getRegion(`${WORLD_ID}_POL`).name = 'Polonia';

    moveOrderText = 'Sposta il Battaglione Sud in Polonia';
    session.queueAction(moveOrderText);
    await session.processNextAction(30);

    expect(session.getRegion(`${WORLD_ID}_DEU`).objects.some((object: any) => object.id === 'unit-1')).toBe(false);
    const moved = session.getRegion(`${WORLD_ID}_POL`).objects.find((object: any) => object.id === 'unit-1');
    expect(moved).toBeTruthy();
    // La posizione aggiornata è materiale e registrata nel movimento.
    expect(moved.metadata?.previousRegionId).toBe(`${WORLD_ID}_DEU`);
    jumpMode = 'normal';
  });

  it('un movimento impossibile produce una motivazione esplicita, non silenzio', async () => {
    jumpMode = 'move_accepted';
    const { session } = createGame();
    const deu = session.getRegion(`${WORLD_ID}_DEU`);
    deu.borders = [`${WORLD_ID}_POL`];
    deu.objects.push({ id: 'unit-2', type: 'battalion', name: 'Battaglione Nord', owner: 'DEU', level: 1 });

    moveOrderText = 'Sposta il Battaglione Nord verso il confine settentrionale';
    session.queueAction(moveOrderText);
    await session.processNextAction(30);

    // L'unità resta ferma…
    expect(session.getRegion(`${WORLD_ID}_DEU`).objects.some((object: any) => object.id === 'unit-2')).toBe(true);
    // …e il gioco lo dice nei dispacci del turno.
    const events = session.getResults().at(-1).events.join(' | ');
    expect(events).toContain('Movimento non eseguito');
    jumpMode = 'normal';
  });
});


describe('Consegna delle discussioni durante il salto temporale', () => {
  it('riceve insieme le chat del batch alla data di arrivo e fa decorrere da lì il nuovo ultimatum', async () => {
    jumpMode = 'contacts_batch';
    try {
      const { session } = createGame();
      const delivered: any[] = [];
      session.setSSEBroadcaster((type: string, payload: any) => { if (type === 'chat_message') delivered.push(payload); });
      await session.processWorldAdvance(0);
      expect(session.getCurrentDate()).toBe('1951-02-20');
      const chats = session.getChats();
      expect(chats).toHaveLength(2);
      for (const chat of chats) {
        expect(session.getChatMessages(chat.id)).toEqual([
          expect.objectContaining({ gameDate: '1951-02-20', role: 'polity' }),
        ]);
        expect(chat.lastMessageGameDate).toBe('1951-02-20');
      }
      expect(delivered).toHaveLength(2);
      expect(delivered.every(payload => payload.message.gameDate === '1951-02-20')).toBe(true);
      const worldEvents = session.getResults().flatMap((result: any) => result.timelineEvents || [])
        .filter((event: any) => event.source === 'world');
      expect(worldEvents).toEqual(expect.arrayContaining([
        expect.objectContaining({ headline: 'La Polonia interpella la ФРГ', date: '1951-01-10' }),
        expect.objectContaining({ headline: 'La Francia invita la ФРГ', date: '1951-02-05' }),
      ]));
      expect(session.getCommitments().commitments).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'ultimatum', status: 'active', createdDate: '1951-02-20', deadline: '1951-03-22' }),
      ]));
    } finally { jumpMode = 'normal'; }
  });

  it('ferma il playback al contatto: la chat è utilizzabile e gli eventi successivi restano futuri', async () => {
    jumpMode = 'contacts_batch';
    try {
      const { session } = createGame();
      const result = await session.processWorldAdvance(60);
      expect(result).toMatchObject({ type: 'intervened', paused: false, newDate: '1951-01-10' });
      expect(session.getCurrentDate()).toBe('1951-01-10');
      expect(session.getPausedRunInfo()).toBeNull();
      expect(session.getChats()).toHaveLength(1);
      const chat = session.getChats()[0];
      expect(session.getChatMessages(chat.id)[0].gameDate).toBe('1951-01-10');
      expect(session.getRegion(`${WORLD_ID}_CZE`).owner).toBe('CZE');
      expect(session.getResults().flatMap((entry: any) => entry.events)).not.toContain('La Francia invita la ФРГ');
      await expect(session.sendChatMessage(chat.id, 'Accettiamo di discutere le modalità del confronto.')).resolves.toBeTruthy();
      expect(session.getChatMessages(chat.id).filter((message: any) => message.role === 'player')).toHaveLength(1);
    } finally { jumpMode = 'normal'; }
  });
});
