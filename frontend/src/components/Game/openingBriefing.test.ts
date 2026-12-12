/**
 * WS-GAME-OPENING — Il read model risponde alle cinque domande, senza inventare.
 */
import { describe, expect, it } from 'vitest';
import {
  deriveGameOpening, deriveNeighbors, deriveNationReadings, extractOpeningParagraphs, formatOpeningDate,
  rankWorldFacts, toOpeningSituationCards,
} from './openingBriefing';

const items = [
  { id: 'infra', severity: 'warning', label: 'Ricostruzione incompleta', detail: 'La rete limita lo sviluppo.' },
  { id: 'industry', severity: 'opportunity', label: 'Opportunità industriale' },
  { id: 'cohesion', severity: 'info', label: 'Coesione da curare' },
];

const input = {
  world: {
    name: 'Millennium Dawn',
    basePrompt: 'PRESET_MARKER_WORLD. La Guerra Fredda è finita, ma il nuovo ordine è instabile.\n\nL’Europa prepara una nuova espansione verso est e la Russia si trasforma.',
  },
  currentDate: '2000-01-01',
  nationalName: 'Bosnia ed Erzegovina',
  nationalAccount: {
    population: 3_800_000, annualGrowthRate: 1, monthlyBalance: -0.8,
    stability: 45, socialTension: 60, militaryPower: 12, debtRatioPct: 40,
  },
  relationships: { BIH: { SRB: 'hostile', HRV: 'neutral', EU: 'ally' } },
  relationshipNames: { SRB: 'Serbia', HRV: 'Croazia', EU: 'Unione Europea' },
  strategicAgenda: {
    powers: [{ polityId: 'USA', name: 'Stati Uniti', objectives: [{ id: 'o1', description: 'Stabilità nei Balcani', type: 'x', priority: 1, progress: 0, since: '', reviewDate: '', reason: '' }] }],
  },
  playerPolityId: 'BIH',
  council: [{ seat: 'lavori', label: 'Ministro dei Lavori', line: 'Ditemi dove e io vi dico cosa serve per partire.' }],
  items,
};

describe('WS-GAME-OPENING — deriveGameOpening', () => {
  it('risponde alle cinque domande d’apertura', () => {
    const opening = deriveGameOpening(input);
    // 1. DOVE SONO
    expect(opening.world.name).toBe('Millennium Dawn');
    expect(opening.world.dateLabel).toBe('1 GENNAIO 2000');
    expect(opening.world.narrative.worldOrder).toContain('Guerra Fredda');
    // 2. CHI GOVERNO
    expect(opening.nation.name).toBe('Bosnia ed Erzegovina');
    expect(opening.nation.readings.length).toBeGreaterThanOrEqual(4);
    // 3. COSA È SUCCESSO FINORA
    expect(opening.nation.identity).toBeTruthy();
    // 4. PROBLEMI/OPPORTUNITÀ
    expect(opening.inheritedSituation.length).toBe(3);
    expect(opening.inheritedSituation[0].symbol).toBe('problem');
    expect(opening.inheritedSituation[1].symbol).toBe('opportunity');
    // 5. COSA POSSO FARE
    expect(opening.entryPoints.map(point => point.id)).toEqual(['orders', 'map', 'advisor']);
  });

  it('preferisce il nome di presentazione senza la data di generazione (Task D)', () => {
    const opening = deriveGameOpening({
      ...input,
      world: {
        name: 'Millennium Dawn — 2000 - 12/11/2026',
        displayName: 'Millennium Dawn — 2000',
        basePrompt: 'PRESET_MARKER_WORLD.',
      },
    });
    expect(opening.world.name).toBe('Millennium Dawn — 2000');
    expect(opening.world.name).not.toContain('12/11/2026');
  });

  it('il mondo viene dal preset, non da conoscenza generica: nessun testo se il preset manca', () => {
    const opening = deriveGameOpening({ ...input, world: { name: 'X', basePrompt: '' } });
    expect(opening.world.narrative.worldOrder).toBe('');
    // Il marker del preset arriva, e non compare se non è nel preset.
    const fromPreset = deriveGameOpening(input).world.narrative.worldOrder;
    expect(fromPreset).toContain('PRESET_MARKER_WORLD');
    expect(fromPreset).not.toContain('MILLENNIUM_GENERIC_KNOWLEDGE');
  });

  it('espone la premessa grezza (§3) e applica il budget parole desktop/mobile (§4)', () => {
    expect(deriveGameOpening(input).world.premise).toContain('PRESET_MARKER_WORLD');
    const long = Array.from({ length: 500 }, (_, i) => `Parola${i}`).join(' ');
    const wide = deriveGameOpening({ ...input, world: { name: 'X', basePrompt: long } });
    const compact = deriveGameOpening({ ...input, world: { name: 'X', basePrompt: long } }, { compact: true });
    const words = (o: typeof wide) => o.world.narrative.worldOrder.split(/\s+/).filter(Boolean).length;
    expect(words(wide)).toBeLessThanOrEqual(220);
    expect(words(compact)).toBeLessThanOrEqual(160);
    expect(words(compact)).toBeLessThan(words(wide));
  });

  it('distingue i tre livelli: Mondo (preset) / Paese (motore) / Agenda (briefing)', () => {
    const opening = deriveGameOpening(input);
    expect(opening.world.narrative.worldOrder).toContain('PRESET_MARKER_WORLD'); // preset
    expect(opening.nation.readings.some(r => r.key === 'finances')).toBe(true); // motore
    expect(opening.firstQuestions.map(q => q.label)).toEqual(items.map(i => i.label)); // briefing
  });

  it('mostra problemi e opportunità solo se supportati dallo stato', () => {
    const noProblems = deriveGameOpening({ ...input, items: [{ id: 'o', severity: 'opportunity', label: 'Solo opportunità' }] });
    expect(noProblems.inheritedSituation.every(i => i.symbol === 'opportunity')).toBe(true);
    const empty = deriveGameOpening({ ...input, items: [] });
    expect(empty.inheritedSituation).toEqual([]);
  });

  it('il consiglio è al massimo tre voci e non introduce cifre', () => {
    const many = deriveGameOpening({
      ...input,
      council: [
        { seat: 'lavori', label: 'Lavori', line: 'Ditemi dove e io vi dico cosa serve per partire.' },
        { seat: 'tesoro', label: 'Tesoro', line: 'Facciamo i conti prima di promettere.' },
        { seat: 'esteri', label: 'Esteri', line: 'Ogni porta aperta è un’opzione in più.' },
        { seat: 'guerra', label: 'Guerra', line: 'La forza che rassicura è quella che non deve sparare.' },
      ],
    });
    expect(many.council).toHaveLength(3);
    for (const voice of many.council) expect(/\d/.test(voice.line)).toBe(false);
  });

  it('senza narrative dal server usa le sedie del motore come fallback', () => {
    const opening = deriveGameOpening({
      ...input,
      council: null,
      cabinetAddresses: [
        { seat: 'tesoro', label: 'Ministro del Tesoro', opening: 'Ho la responsabilità della cassa, del debito e del credito del paese. Ho 1 cosa da portare.' },
      ],
    });
    expect(opening.council).toHaveLength(1);
    expect(opening.council[0].line).toBe('Ho la responsabilità della cassa, del debito e del credito del paese.');
  });

  it('i vicini vengono dal motore, non inventati', () => {
    const neighbors = deriveNeighbors(input);
    expect(neighbors.map(n => n.name)).toEqual(expect.arrayContaining(['Serbia', 'Croazia', 'Unione Europea']));
    expect(neighbors.length).toBeLessThanOrEqual(5);
    expect(neighbors.find(n => n.name === 'Serbia')?.tone).toBe('warning');
    expect(neighbors.find(n => n.name === 'Unione Europea')?.tone).toBe('positive');
  });

  it('le letture del paese sono qualitative, non un dashboard', () => {
    const readings = deriveNationReadings(input);
    expect(readings.length).toBeGreaterThanOrEqual(4);
    expect(readings.length).toBeLessThanOrEqual(6);
    expect(readings.find(r => r.key === 'finances')?.value).toContain('margine');
  });

  it('mostra il governo ereditato dal motore (§7), senza numeri', () => {
    const readings = deriveNationReadings({
      ...input,
      government: { cohesion: 40, pressureIndex: 70, factions: [], dominantId: null, angriestId: null, headline: '', budget: {} } as never,
    });
    const gov = readings.find(r => r.key === 'government');
    expect(gov).toBeTruthy();
    expect(gov?.tone).toBe('warning');
    expect(readings.length).toBeLessThanOrEqual(6);
    // Le letture qualitative non portano cifre (la popolazione è l'eccezione, §7).
    for (const reading of readings.filter(r => r.key !== 'population')) {
      expect(/\d/.test(reading.value)).toBe(false);
    }
  });

  it('formatta la data in italiano e non inventa una data mancante', () => {
    expect(formatOpeningDate('2000-01-01')).toBe('1 GENNAIO 2000');
    expect(formatOpeningDate('')).toBe('');
    expect(formatOpeningDate(null)).toBe('');
  });

  it('I2: usa la narrativa del backend come fonte primaria (non rigenera il prologo)', () => {
    const opening = deriveGameOpening({
      ...input,
      narrative: { worldOrder: 'NARRATIVA_BACKEND', stakesForNation: 'STAKES_BACKEND' },
      nationFraming: 'QUADRO_BACKEND',
    });
    expect(opening.world.narrative.worldOrder).toBe('NARRATIVA_BACKEND');
    expect(opening.world.narrative.worldOrder).not.toContain('PRESET_MARKER_WORLD');
    expect(opening.world.narrative.stakesForNation).toBe('STAKES_BACKEND');
    expect(opening.nation.identity).toBe('QUADRO_BACKEND');
  });

  it('I4: il ranking worldFacts è deterministico, problemi prima, max 2–3', () => {
    const facts = [
      { id: 'f1', severity: 'info', label: 'Info' },
      { id: 'f2', severity: 'opportunity', label: 'Occasione' },
      { id: 'f3', severity: 'critical', label: 'Crisi' },
      { id: 'f4', severity: 'warning', label: 'Allerta' },
    ] as never;
    const cards = rankWorldFacts(facts, 3);
    expect(cards.map(card => card.id)).toEqual(['f3', 'f4', 'f2']);
    expect(rankWorldFacts(facts, 3)).toEqual(cards);
    const twenty = Array.from({ length: 20 }, (_, i) => ({ id: `x${i}`, severity: 'info', label: `n${i}` })) as never;
    expect(rankWorldFacts(twenty, 3)).toHaveLength(3);
  });

  it('Task D2: conserva i fatti del giocatore e ignora l’ID tecnico come nesso', () => {
    const facts = [
      { id: 'world-feed-ITA', severity: 'warning', label: 'Lo statuto di Gerusalemme', detail: 'Diplomazia' },
      { id: 'world-feed-own', severity: 'critical', label: 'Rivolta nelle campagne del nord', playerRelated: true },
      { id: 'world-feed-fra', severity: 'info', label: 'La Francia mobilita truppe al confine con l’Italia', detail: 'Scontri' },
    ] as never;
    const cards = rankWorldFacts(facts, 3, { playerPolityId: 'ITA', playerPolityName: 'Italia' });
    expect(cards.map(card => card.id)).toEqual(['world-feed-own', 'world-feed-fra']);
  });

  it('I5: OpeningSituationCard cambia solo la forma, severity e ordine invariati', () => {
    const cards = toOpeningSituationCards([
      { id: 'a', severity: 'warning', label: 'Agenda del consiglio: Forze armate', detail: 'Il comando militare sta esercitando pressione sulle priorità del governo.' },
      { id: 'b', severity: 'opportunity', label: 'Opportunità industriale' },
    ]);
    expect(cards[0].severity).toBe('warning');
    expect(cards[0].symbol).toBe('problem');
    expect(cards[0].title).toBe('Forze armate');
    expect(cards[0].body).toContain('pressione');
    expect(cards[1].severity).toBe('opportunity');
    expect(cards[1].symbol).toBe('opportunity');
  });
});

describe('WS-OPENING-PRESET-REGRESSION — Test B: fallback locale dal contratto GET /games/:id', () => {
  // La forma restituita da `gameApi.get()` dopo il fix: camelCase e record canonico.
  const worldFromGameResponse = {
    id: 'ws_preset_world',
    name: 'Preset fixture',
    description: 'Mondo di prova',
    startDate: '1946-01-01',
    basePrompt: 'BASE_PROMPT_MARKER: il paese si rialza dalle macerie e cerca un posto nel nuovo ordine.',
    simulationRules: 'SIMULATION_RULES_MARKER: le crisi impiegano mesi.',
  };

  it('con openingNarrative = null la premessa è già quella del preset, non un vuoto', () => {
    const opening = deriveGameOpening({ ...input, world: worldFromGameResponse, narrative: null });
    expect(opening.world.premise).not.toBe('');
    expect(opening.world.premise).toContain('BASE_PROMPT_MARKER');
    expect(opening.world.narrative.worldOrder).toContain('BASE_PROMPT_MARKER');
    // Il fallback locale non inventa uno stato vuoto quando il dato canonico c'è.
    expect(opening.world.narrative.worldOrder).not.toContain('Il mondo non ha ancora una descrizione');
  });

  it('simulationRules non va perso nel passaggio dal contratto al read model', () => {
    const opening = deriveGameOpening({ ...input, world: worldFromGameResponse, narrative: null });
    expect(opening.world.simulationRules).toContain('SIMULATION_RULES_MARKER');
    expect(opening.world.premise).toContain('BASE_PROMPT_MARKER');
  });
});

describe('WS-GAME-OPENING — extractOpeningParagraphs', () => {
  it('estrae pochi paragrafi, senza lore completo né markdown', () => {
    const paragraphs = extractOpeningParagraphs('# Titolo\n\nPrimo paragrafo abbastanza lungo da restare nel prologo.\n\n- Secondo blocco, **con enfasi** e una lista.', 4, 100);
    expect(paragraphs.length).toBeGreaterThan(0);
    expect(paragraphs.length).toBeLessThanOrEqual(4);
    expect(paragraphs.join(' ')).not.toContain('#');
    expect(paragraphs.join(' ')).not.toContain('**');
    expect(paragraphs.join(' ')).not.toContain('- Secondo');
  });

  it('è deterministica', () => {
    const a = extractOpeningParagraphs('Uno. Due. Tre.\n\nQuattro. Cinque.');
    const b = extractOpeningParagraphs('Uno. Due. Tre.\n\nQuattro. Cinque.');
    expect(a).toEqual(b);
  });
});
