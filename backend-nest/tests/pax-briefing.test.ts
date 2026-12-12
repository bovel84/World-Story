/**
 * WS-CONSULENTE-PAX — Briefing in stile Pax Historia.
 *
 * Difende: il prompt reale (fonti del preset, mappa, cronaca, allerte gravi,
 * briefing precedente, baseline solo all'apertura), il parser tollerante
 * (fence `pax_briefing`, fence json, JSON nudo), il filtro cifre sulle mosse
 * (anni ammessi), la memoria compatta e il tetto tecnico unico di nove situazioni.
 */
import { describe, expect, it } from 'vitest';
import { buildVerifiedWorldSnapshot, type VerifiedWorldSnapshot } from '../src/core/government/VerifiedWorldSnapshot';
import type { PromptVariables } from '../src/prompts/types';
import {
  advisorBriefingEngine, buildPaxBriefingPrompt, hasForbiddenDigits, MAX_PAX_SITUATIONS, mergePaxBriefingMemory,
  parsePaxBriefing, PaxBriefingParseError, paxBriefingMemory,
} from '../src/core/government/PaxBriefing';
import { CABINET_SEATS } from '../src/core/government/Cabinet';

type Options = {
  relationships?: Record<string, Record<string, string>>;
  polityNames?: Record<string, string>;
  // `any[]`: il fixturista non ricostruisce il tipo di `VerifiedProject` per intero.
  ongoingProcesses?: any[];
  account?: Record<string, unknown>;
  stock?: Record<string, number>;
  date?: string;
  turn?: number;
  storylines?: Array<Record<string, unknown>>;
  decisions?: Array<Record<string, unknown>>;
};

function world(options: Options = {}): VerifiedWorldSnapshot {
  return buildVerifiedWorldSnapshot({
    gameData: {
      id: 'pax-briefing', playerPolityId: 'UGA', playerPolityName: 'Uganda', currentDate: options.date ?? '2000-06-01',
      ...(options.turn !== undefined ? { currentTurn: options.turn } : {}),
      world: { regions: { home: { id: 'home', name: 'Kampala', owner: 'UGA', coastal: false, objects: [] } } },
      worldState: {
        accounts: { UGA: options.account ?? { population: 10_000_000, socialTension: 65, stability: 20, monthlyBalance: -2, nominalGdpUsdBillions: 100, debtRatioPct: 40, debtServicePct: 5 } },
        resources: { stock: options.stock ?? { money: 1, food: 0.5, weapons: 1 }, needs: { food: 1 } },
        arsenal: { units: {} },
      },
      relationships: options.relationships ?? {},
      polityNames: options.polityNames,
      ongoingProcesses: options.ongoingProcesses ?? [],
    },
    commitments: [], operationalRows: [], foodCoverageMonths: 0.5,
    ...(options.storylines
      ? { storylines: options.storylines as unknown as Parameters<typeof buildVerifiedWorldSnapshot>[0]['storylines'] }
      : {}),
    ...(options.decisions
      ? { decisions: options.decisions as unknown as Parameters<typeof buildVerifiedWorldSnapshot>[0]['decisions'] }
      : {}),
  });
}

const vars = {
  STARTING_ROUND_DATE: '2000-01-01',
  ORIGIN_ROUND_DATE: '2000-06-01',
  TARGET_ROUND_DATE: '2000-07-01',
  ORIGIN_ROUND_GRAMMATICAL_DATE: 'giugno 2000',
  TARGET_ROUND_GRAMMATICAL_DATE: 'luglio 2000',
  CURRENT_ROUND_NUMBER: 3,
  WORLD_BEFORE_ROUND_ONE_TEXT: 'PRESET-XYZ',
  HISTORICAL_PRESET_SIMULATION_RULES: 'REGOLE-XYZ',
  DIFFICULTY_DESCRIPTION_JUMP_FORWARD: 'DIFFICOLTA-XYZ',
  PLAYER_POLITY: 'Uganda',
  PLAYER_POLITY_REGIONS: 'REGIONI-XYZ',
  PLAYER_POLITY_BATTALION_SUMMARIES: 'BATTAGLIONI-XYZ',
  PLAYER_ACTIONS_THIS_ROUND: 'AZIONI-TURNO-XYZ',
  PLAYER_EVERY_ACTION_NOT_PREVIOUS: 'AZIONI-XYZ',
  GRAND_MAP_DESCRIPTION: 'MAPPA-ESTESA-XYZ',
  GRAND_MAP_DESCRIPTION_NO_CITY: 'MAPPA-XYZ',
  STRATEGIC_STATE: 'STATO-XYZ',
  NPC_STRATEGIC_PROFILES: 'NPC-XYZ',
  ACTIVE_COMMITMENTS: 'IMPEGNI-XYZ',
  ALL_EVENTS_WITH_CONSOLIDATION: 'CRONACA-XYZ',
  CHATS_NON_CONSOLIDATED_ROUNDS: 'CHAT-XYZ',
  NON_CONSOLIDATED_ROUNDS_WITH_DATES: 'TURNI-XYZ',
  LANGUAGE: 'italiano',
} as unknown as PromptVariables;

const block = (value: unknown) => '```pax_briefing\n' + JSON.stringify(value) + '\n```';

const intro = 'Eccellenza, il quadro è teso: la fronda in capitale cresce e il confine orientale si incendia.';

const sample = {
  intro,
  situations: [
    {
      title: 'Fronda a Kampala',
      description: 'I quadri dell’esercito parlano apertamente di un cambio al vertice e cercano sostegno nelle caserme della capitale.',
      kind: 'problem',
      ministers: ['interno', 'guerra'],
      options: [
        { title: 'Costringerli a scoprirsi', content: 'Convocare i comandanti sospetti a rapporto e osservare chi esita, chi porta scorte e chi cerca testimoni.' },
        { title: 'Stringere la morsa sui dissidenti', content: 'Limitare i permessi nelle caserme della capitale e affidare la sorveglianza dei depositi alla guardia presidenziale.' },
      ],
    },
    {
      title: 'Una minaccia che sale a est',
      description: 'Le colonne nemiche si concentrano oltre il confine orientale e i rapporti parlano di artiglieria in movimento.',
      kind: 'problem',
      ministers: ['esteri', 'guerra'],
      options: [
        { title: 'Mostrare i denti alla frontiera', content: 'Spostare il battaglione di riserva verso il confine e autorizzare una ricognizione corazzata oltre la pista di confine.' },
        { title: 'Aprire un canale con la capitale', content: 'Inviare un emissario al vicino orientale con una proposta di ritiro reciproco dalle alture contese.' },
        { title: 'Chiamare gli alleati', content: 'Chiedere ai partner regionali una dichiarazione congiunta e il transito di materiale sul loro territorio.' },
      ],
    },
  ],
};

const withOneNumericOption = {
  intro,
  situations: [
    {
      ...sample.situations[0],
      options: [
        { title: 'Arruolare in fretta', content: 'Arruoliamo 30 mila uomini nelle regioni del nord e mandiamo i nuovi reparti verso la capitale.' },
        { title: 'Stringere la morsa sui dissidenti', content: 'Limitare i permessi nelle caserme della capitale e affidare la sorveglianza dei depositi alla guardia presidenziale.' },
      ],
    },
    sample.situations[1],
  ],
};

const situation = (index: number) => ({
  title: `Questione ${index}`,
  description: 'Una tensione politica di lungo periodo che chiede una risposta rapida e credibile.',
  kind: 'problem',
  ministers: ['interno'],
  options: [
    { title: `Mossa ${index} A`, content: 'Convocare i prefetti delle regioni e chiedere un rapporto scritto entro il giorno successivo.' },
    { title: `Mossa ${index} B`, content: 'Inviare ispettori nelle province e sospendere i trasferimenti di fondi fino al loro ritorno.' },
  ],
});

describe('PaxBriefing — prompt in stile Pax', () => {
  it('il prompt contiene tutte le fonti e la procedura di Pax', () => {
    const p = buildPaxBriefingPrompt({ vars, snapshot: world(), opening: false, previous: { date: '2000-05-01', turn: 3, situations: [{ title: 'Fronda a Kampala', description: 'd', optionTitles: ['Stanarli'] }] } });
    for (const s of ['MAPPA-XYZ', 'CRONACA-XYZ', 'CHAT-XYZ', 'PRESET-XYZ', 'STATO-XYZ', 'AZIONI-XYZ', 'Fronda a Kampala', '[Allerte del motore]', '```pax_briefing']) expect(p).toContain(s);
    expect(p).toMatch(/fino a nove/i);
    expect(p).not.toMatch(/da sei a nove/i);
    expect(p).not.toContain('VERIFIED FACT');
  });

  it('lega le questioni al paese giocato e a una selezione finita (Task D)', () => {
    const p = buildPaxBriefingPrompt({ vars, snapshot: world(), opening: false });
    expect(p).toContain('Ogni questione deve riguardare Uganda');
    expect(p).toContain('un nesso esplicito con Uganda');
    expect(p).toMatch(/non superare le nove situazioni/i);
    expect(p).toContain('proponi meno situazioni');
  });

  it('i filoni entrano solo se includono la polity del giocatore (Task D)', () => {
    const snapshot = world({
      storylines: [
        {
          id: 'difesa-kampala', title: 'La difesa di Kampala', domain: 'interno', parties: ['UGA'],
          state: 'aperto', pressure: 2, summary: 'I quadri dell’esercito cercano sostegno nelle province.',
        },
        {
          id: 'statuto-gerusalemme', title: 'Lo statuto di Gerusalemme', domain: 'esteri', parties: ['ISR', 'SAU'],
          state: 'aperto', pressure: 3, summary: 'La sovranità sulla città è contesa e simbolica.',
        },
      ],
    });
    const p = buildPaxBriefingPrompt({ vars, snapshot, opening: false });
    expect(p).toContain('La difesa di Kampala');
    expect(p).not.toContain('Lo statuto di Gerusalemme');
  });

  it('D2: lo snapshot è già scoped; parties è un metadato opzionale, non una condizione di ingresso', () => {
    const snapshot = world({
      storylines: [
        {
          id: 'scoped-senza-parti', title: 'Il nodo scoped', domain: 'interno',
          state: 'aperto', pressure: 2, summary: 'Un nodo già proiettato per il giocatore.',
        },
        {
          id: 'parti-vuote', title: 'Senza parti', domain: 'interno', parties: [],
          state: 'aperto', pressure: 2, summary: 'Un metadato assente non è un’estraneità.',
        },
        {
          id: 'altrove', title: 'Il nodo altrove', domain: 'esteri', parties: ['KEN'],
          state: 'aperto', pressure: 3, summary: 'Questo filone appartiene esplicitamente a un altro paese.',
        },
      ],
    });
    const p = buildPaxBriefingPrompt({ vars, snapshot, opening: false });
    expect(p).toContain('Il nodo scoped');
    expect(p).toContain('Senza parti');
    expect(p).not.toContain('Il nodo altrove');
  });

  it('la baseline storica entra solo all\'apertura', () => {
    expect(buildPaxBriefingPrompt({ vars, snapshot: world(), opening: true, historicalBaseline: 'BASE-XYZ' })).toContain('BASE-XYZ');
    expect(buildPaxBriefingPrompt({ vars, snapshot: world(), opening: false, historicalBaseline: 'BASE-XYZ' })).not.toContain('BASE-XYZ');
  });

  it('apertura: la baseline entra cruda, senza la gerarchia delle fonti (D1)', () => {
    const p = buildPaxBriefingPrompt({ vars, snapshot: world(), opening: true, historicalBaseline: 'BASE-XYZ' });
    // Il testo della baseline sì; il protocollo del vecchio percorso no.
    expect(p).toContain('[Storia del paese prima della partita]');
    expect(p).toContain('BASE-XYZ');
    expect(p).not.toContain('Gerarchia delle fonti');
    expect(p).not.toContain('HISTORICAL BASELINE');
  });

  it('la forma chiede due o tre frasi e il controllo finale le conta', () => {
    const p = buildPaxBriefingPrompt({ vars, snapshot: world(), opening: false });
    expect(p).toContain('2–3 frasi, 15–25 parole');
    expect(p).toMatch(/ogni descrizione abbia due o tre frasi e non superi le 25 parole/i);
  });

  it('altre proposte: elenca le situazioni già presentate e chiede da 2 a 4 nuove', () => {
    const p = buildPaxBriefingPrompt({ vars, snapshot: world(), opening: false, additional: true, current: { date: 'x', turn: 4, situations: [{ title: 'Già vista', description: 'd', optionTitles: [] }] } });
    expect(p).toContain('Già vista');
    expect(p).toMatch(/da due a quattro/i);
  });

  it('non contiene i protocolli del vecchio briefing (D1)', () => {
    const p = buildPaxBriefingPrompt({ vars, snapshot: world(), opening: true, historicalBaseline: 'BASE-XYZ' });
    for (const forbidden of ['VERIFIED FACT POLICY', '[CURRENT STRATEGIC SIGNALS', 'COUNCIL PROPOSAL ANCHORS', 'council_issue', 'advisor_situation']) {
      expect(p).not.toContain(forbidden);
    }
  });

  it('le allerte gravi del motore entrano in linguaggio naturale', () => {
    const p = buildPaxBriefingPrompt({ vars, snapshot: world(), opening: false });
    expect(p).toContain('[Allerte del motore]');
    expect(p).toMatch(/ogni allerta grave deve diventare una delle situazioni/i);
  });

  it('D6: solo le allerte gravi non-decisione entrano, con la riga del segnale', () => {
    const snapshot = world({
      relationships: { UGA: { KEN: 'hostile' } },
      polityNames: { KEN: 'Kenya' },
      storylines: [{
        id: 'filone-minore', title: 'Filone minore', domain: 'interno', parties: ['UGA'],
        state: 'aperto', pressure: 1, summary: 'Un malumore di basso profilo.',
      }],
      decisions: [{
        id: 'decisione-1', title: 'Atto approvato', status: 'resolved',
        resolution: 'Firmato in Consiglio', resolvedDate: '2000-06-20',
      }],
    });
    const p = buildPaxBriefingPrompt({ vars, snapshot, opening: false });
    const alerts = p.slice(p.indexOf('[Allerte del motore]')).split('\n\n[')[0];
    expect(alerts).toContain('- Kenya: rapporto ostile con Kenya');
    expect(alerts).not.toContain('Nessuna allerta grave');
    expect(alerts).not.toContain('Filone minore');
    expect(alerts).not.toContain('decisione presa');
  });

  it('la forma chiede la prima persona plurale con esempi coerenti', () => {
    const p = buildPaxBriefingPrompt({ vars, snapshot: world(), opening: false });
    expect(p).toContain('«Convochiamo…»');
    expect(p).toContain('«Inviamo…»');
    expect(p).not.toContain('«Convocare…»');
    expect(p).not.toContain('«Inviare…»');
  });

  it('i filoni del preset entrano senza il protocollo council_issue (D1)', () => {
    const snapshot = buildVerifiedWorldSnapshot({
      gameData: {
        id: 'pax-storylines', playerPolityId: 'UGA', playerPolityName: 'Uganda', currentDate: '2000-06-01', currentTurn: 3,
        world: { regions: { home: { id: 'home', name: 'Kampala', owner: 'UGA', coastal: false, objects: [] } } },
        worldState: { accounts: { UGA: { stability: 20 } }, resources: { stock: { food: 1 }, needs: { food: 1 } } },
      },
      commitments: [], operationalRows: [],
      storylines: [{
        id: 'fronda-kampala', title: 'La fronda delle caserme', domain: 'interno', parties: ['UGA'],
        state: 'aperto', pressure: 2, summary: 'I quadri dell’esercito cercano sostegno nelle province.',
        trajectory: 'La tensione sale se nessuno la devia.', triggers: ['nomina del capo di stato maggiore'],
      }],
    });
    const p = buildPaxBriefingPrompt({ vars, snapshot, opening: false });
    expect(p).toContain('[Filoni del preset]');
    expect(p).toContain('La fronda delle caserme');
    expect(p).not.toContain('council_issue');
    expect(p).not.toContain('storyline:');
  });
});

describe('PaxBriefing — parser', () => {
  it('parsePaxBriefing mappa situazioni e proposte story', () => {
    const r = parsePaxBriefing(world(), 'Ecco.\n```pax_briefing\n' + JSON.stringify(sample) + '\n```');
    expect(r.reply).toBe(sample.intro);
    expect(r.situations).toHaveLength(2);
    expect(r.situations.every(s => s.basis === 'story' && s.signalKeys.length === 0)).toBe(true);
    expect(r.issues).toHaveLength(2);
    expect(r.issues[0]).toMatchObject({ basis: 'story', situationId: r.situations[0].id, question: sample.situations[0].description, verifiedFacts: [] });
    expect(r.issues[0].origin).toBe('advisor');
    expect(r.issues[0].createdDate).toBe('2000-06-01');
    expect(r.situations[0].summary).toBe(sample.situations[0].description);
    expect(r.situations[0].importance).toBe(2);
  });

  it('accetta fence json e JSON nudo con prosa attorno', () => {
    expect(parsePaxBriefing(world(), '```json\n' + JSON.stringify(sample) + '\n```').situations).toHaveLength(2);
    expect(parsePaxBriefing(world(), 'Premessa ' + JSON.stringify(sample) + ' fine').situations).toHaveLength(2);
  });

  it('un blocco esca senza situazioni non vince sul briefing vero', () => {
    const text = '```json\n{"intro":"x"}\n```\n\n```json\n' + JSON.stringify(sample) + '\n```';
    expect(parsePaxBriefing(world(), text).situations).toHaveLength(2);
  });

  it('filtro cifre: anni ammessi, altre cifre no', () => {
    expect(hasForbiddenDigits('Come nel 1999, mobilitiamo la riserva')).toBe(false);
    for (const t of ['Chiediamo al G8', 'Spostiamo il 1° Corpo', 'Arruoliamo 30 mila uomini']) expect(hasForbiddenDigits(t)).toBe(true);
  });

  it('una situazione con cifre nella descrizione si scarta del tutto (§5.1.4)', () => {
    const numericDescription = {
      ...sample.situations[0],
      description: 'I quadri parlano di 30 mila uomini pronti nelle caserme della capitale.',
    };
    const r = parsePaxBriefing(world(), JSON.stringify({ intro, situations: [numericDescription, sample.situations[1]] }));
    expect(r.situations.map(s => s.title)).toEqual([sample.situations[1].title]);
    expect(r.issues.map(i => i.question)).toEqual([sample.situations[1].description]);
    expect(JSON.stringify(r)).not.toContain('30 mila');

    const withYear = {
      ...sample.situations[0],
      description: 'Come nel 1999, i quadri dell’esercito cercano sostegno nelle caserme della capitale.',
    };
    expect(parsePaxBriefing(world(), JSON.stringify({ intro, situations: [withYear] })).situations).toHaveLength(1);
  });

  it('sei mosse valide: se ne tengono cinque e la proposta resta (§5.2)', () => {
    const words = ['Prima', 'Seconda', 'Terza', 'Quarta', 'Quinta', 'Sesta'];
    const many = {
      intro,
      situations: [{
        ...sample.situations[0],
        options: words.map(word => ({
          title: `Mossa ${word}`,
          content: 'Convocare i prefetti delle regioni e chiedere un rapporto scritto entro il giorno successivo.',
        })),
      }],
    };
    const r = parsePaxBriefing(world(), JSON.stringify(many));
    expect(r.situations).toHaveLength(1);
    expect(r.situations[0].options).toHaveLength(5);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]!.options!.map(option => option.title))
      .toEqual(['Mossa Prima', 'Mossa Seconda', 'Mossa Terza', 'Mossa Quarta', 'Mossa Quinta']);
  });

  it('una mossa malformata si scarta, le altre restano (§5.2)', () => {
    // Tre mosse, la seconda troppo corta: restano le altre due e la proposta vive.
    const three = {
      intro,
      situations: [{
        ...sample.situations[0],
        options: [
          { title: 'Costringerli a scoprirsi', content: 'Convocare i comandanti sospetti a rapporto e osservare chi esita, chi porta scorte e chi cerca testimoni.' },
          { title: 'Mossa corta', content: 'Troppo b' },
          { title: 'Stringere la morsa sui dissidenti', content: 'Limitare i permessi nelle caserme della capitale e affidare la sorveglianza dei depositi alla guardia presidenziale.' },
        ],
      }],
    };
    const r = parsePaxBriefing(world(), JSON.stringify(three));
    expect(r.situations).toHaveLength(1);
    expect(r.situations[0].options?.map(option => option.title))
      .toEqual(['Costringerli a scoprirsi', 'Stringere la morsa sui dissidenti']);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0].options).toHaveLength(2);
  });

  it('una situazione con meno di due mosse valide resta senza proposta', () => {
    const r = parsePaxBriefing(world(), JSON.stringify(withOneNumericOption));
    expect(r.situations).toHaveLength(2);
    expect(r.situations[0].options).toBeUndefined();
    expect(r.issues.find(i => i.situationId === r.situations[0].id)).toBeUndefined();
    expect(r.issues).toHaveLength(1);
  });

  it('ministri invalidi → interno; tetto tecnico retrocompatibile; zero → PaxBriefingParseError', () => {
    const invalid = {
      intro,
      situations: [{ ...sample.situations[0], ministers: ['mago', 'nessuno'] }],
    };
    const one = parsePaxBriefing(world(), JSON.stringify(invalid));
    expect(one.issues[0].suggestedMinisters).toEqual(['interno']);
    expect(one.situations[0].basis).toBe('story');

    expect(MAX_PAX_SITUATIONS).toBe(12);
    const many = { intro, situations: Array.from({ length: 13 }, (_, index) => situation(index)) };
    expect(parsePaxBriefing(world(), JSON.stringify(many)).situations).toHaveLength(12);

    // Zero situazioni non è un briefing: il chiamante ha il fallback deterministico.
    expect(() => parsePaxBriefing(world(), '```pax_briefing\n{"intro":"x","situations":[]}\n```')).toThrow(PaxBriefingParseError);
    expect(() => parsePaxBriefing(world(), 'Nessun blocco, solo prosa.')).toThrow(PaxBriefingParseError);
  });

  it('i ministri validi sono filtrati e deduplicati su CABINET_SEATS', () => {
    const raw = { intro, situations: [{ ...sample.situations[0], ministers: ['interno', 'mago', 'interno', 'guerra'] }] };
    const r = parsePaxBriefing(world(), JSON.stringify(raw));
    expect(r.issues[0].suggestedMinisters).toEqual(['interno', 'guerra']);
    expect(CABINET_SEATS).toContain('interno');
  });

  it('i campi accessori malformati degradano, la scheda story resta', () => {
    const raw = { intro, situations: [{ ...sample.situations[0], kind: 'opportunita', ministers: 'interno', options: 'niente' }] };
    const r = parsePaxBriefing(world(), JSON.stringify(raw));
    expect(r.situations).toHaveLength(1);
    expect(r.situations[0].kind).toBe('problem');
    expect(r.situations[0].options).toBeUndefined();
    expect(r.issues).toHaveLength(0);
  });

  it('memoria: titoli, descrizioni e titoli delle mosse; merge con tetto dodici', () => {
    const snapshot = world({ turn: 5 });
    const result = parsePaxBriefing(snapshot, block(sample));
    const memory = paxBriefingMemory(snapshot, result);
    expect(memory).toMatchObject({ date: '2000-06-01', turn: 5 });
    expect(memory.situations[0]).toEqual({
      title: sample.situations[0].title,
      description: sample.situations[0].description,
      optionTitles: ['Costringerli a scoprirsi', 'Stringere la morsa sui dissidenti'],
    });

    expect(mergePaxBriefingMemory(null, memory)).toEqual(memory);

    const current = {
      date: '2000-05-01', turn: 4,
      situations: Array.from({ length: 11 }, (_, index) => ({ title: `Vecchia ${index}`, description: 'd', optionTitles: [] })),
    };
    const merged = mergePaxBriefingMemory(current, memory);
    // Tetto dodici sulle più recenti: cadono le situazioni più vecchie, non le nuove.
    expect(merged.situations).toHaveLength(12);
    expect(merged.date).toBe(memory.date);
    expect(merged.turn).toBe(memory.turn);
    expect(merged.situations[0].title).toBe('Vecchia 1');
    expect(merged.situations[9].title).toBe('Vecchia 10');
    expect(merged.situations[10].title).toBe(sample.situations[0].title);
    expect(merged.situations[11].title).toBe(sample.situations[1].title);
  });

  it('advisorBriefingEngine legge ADVISOR_BRIEFING_ENGINE', () => {
    expect(advisorBriefingEngine({ ADVISOR_BRIEFING_ENGINE: 'pax' })).toBe('pax');
    expect(advisorBriefingEngine({ ADVISOR_BRIEFING_ENGINE: 'legacy' })).toBe('legacy');
    expect(advisorBriefingEngine({})).toBe('pax');
  });
});
