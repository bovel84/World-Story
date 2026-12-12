/**
 * Fase B — Profili iniziali degli NPC (task 1).
 * ============================================
 * Un solo punto puro per:
 *  - scegliere AL MASSIMO tre NPC rilevanti con una priorità stabile;
 *  - chiedere stime militari in UNA richiesta aggregata, con un'impronta
 *    SHA-256 degli input effettivi (mai di data di generazione o ID di storage);
 *  - leggere risposte parziali con tolleranza per riga: una riga rotta non
 *    invalida le altre, un ID duplicato viene scartato del tutto;
 *  - applicare una stima riusando la pipeline militare esistente, cambiando
 *    SOLO la sezione militare e conservando difesa/bilancio, note e sezioni
 *    civili.
 *
 * Le fixture sono giocattolo e dichiaratamente fittizie: nessun dato militare
 * reale, nessuna pianificazione operativa.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  buildCountryInitialProfile, countryMilitaryReadinessIsEstimate, militaryEstimateConstraints,
  militaryValidationReason, PROVENANCE_FIELD_LIST_MAX, validateCountryInitialProfile,
  type CountryInitialProfile, type CountryProfileInput,
} from '../src/core/simulation/CountryInitialProfile';
import {
  applyNpcMilitaryEstimate, buildNpcEstimatePrompt, NPC_ESTIMATE_CONTEXT_MAX_CHARS,
  NPC_ESTIMATE_REQUEST_LIMIT, NPC_ESTIMATE_SCHEMA_VERSION, NPC_MILITARY_ESTIMATE_NOTE,
  npcEstimateKey, parseNpcEstimates, selectNpcCandidates,
  type NpcEstimateBasis, type NpcSelectionInput,
} from '../src/core/simulation/NpcInitialProfiles';

/** JSON canonico indipendente dal modulo: chiavi ordinate in modo ricorsivo,
 * gli array restano nell'ordine. Serve a verificare l'impronta senza fidarsi
 * dell'helper di produzione. */
const canonicalJson = (value: unknown): string => JSON.stringify(value, (_key, v) =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : v);

const spec = (
  polityId = 'EGY',
  startDate = '2000-01-01',
  objects: Array<{ type: string; level: number }> = [{ type: 'factory', level: 2 }, { type: 'army', level: 2 }],
): CountryProfileInput => ({
  polityId, startDate, countryName: 'Egitto',
  regions: [{
    id: `${polityId}-home`, owner: polityId, population: 70_000_000, gdp: 100, militaryPower: 40, coastal: true,
    objects,
  }],
});

const baseFor = (polityId = 'EGY', startDate = '2000-01-01') => buildCountryInitialProfile(spec(polityId, startDate));

const basisFor = (overrides: Partial<NpcEstimateBasis> = {}): NpcEstimateBasis => {
  const polityId = String(overrides.polityId ?? 'EGY');
  const startDate = String(overrides.startDate ?? '2000-01-01');
  const baseline = overrides.baseline ?? baseFor(polityId, startDate);
  return {
    polityId,
    countryName: 'Egitto',
    startDate,
    context: 'Egitto 2000: stato maggiore regionale, economia aperta, confine orientale presidiato.',
    baseline,
    constraints: militaryEstimateConstraints(spec(polityId, startDate), baseline.population),
    ...overrides,
  };
};

describe('Fase B — selezione e contratto delle stime NPC', () => {
  it('selects up to three owned NPCs in stable priority order', () => {
    const input: NpcSelectionInput = {
      playerPolityId: 'PLAYER',
      ownedPolityIds: ['PLAYER', 'ZZZ-STORY', 'AAA-STORY', 'ZZZ-NEIGH', 'MID-NEIGH', 'HOSTILE-ONE', 'ALLY-ONE', 'NEUTRAL-ONE'],
      // Un partecipante può comparire due volte nel preset: una polity, un candidato.
      storylinePolityIds: ['ZZZ-STORY', 'AAA-STORY', 'PLAYER', 'MISSING-STORY', 'ZZZ-STORY'],
      neighbourPolityIds: ['ZZZ-NEIGH', 'MID-NEIGH', 'PLAYER', 'MISSING-NEIGH'],
      // Una polity può essere insieme vicina e alleata/ostile: rank più alto, mai due volte.
      alliedPolityIds: ['ALLY-ONE', 'MID-NEIGH'],
      hostilePolityIds: ['HOSTILE-ONE', 'ZZZ-STORY'],
    };

    const picked = selectNpcCandidates(input);
    // filone del preset → vicino → alleato/ostile; a pari livello ID crescente.
    expect(picked).toEqual(['AAA-STORY', 'ZZZ-STORY', 'MID-NEIGH']);
    // Limite duro: mai un quarto NPC.
    expect(picked).toHaveLength(3);
    // Giocatore, neutrali e polity assenti dal mondo non entrano; nessun duplicato.
    expect(picked).not.toContain('PLAYER');
    expect(picked).not.toContain('NEUTRAL-ONE');
    expect(picked).not.toContain('MISSING-STORY');
    expect(picked).not.toContain('MISSING-NEIGH');
    expect(new Set(picked).size).toBe(picked.length);
    for (const polityId of picked) expect(input.ownedPolityIds).toContain(polityId);

    // Senza candidati rilevanti non si aggiunge nessuno per riempire il tetto.
    expect(selectNpcCandidates({
      playerPolityId: 'PLAYER', ownedPolityIds: ['PLAYER', 'NEUTRAL-ONE'],
    })).toEqual([]);
    // Con meno di tre candidati valgono comunque i rank: alleati e ostili dopo i vicini.
    expect(selectNpcCandidates({
      playerPolityId: 'PLAYER',
      ownedPolityIds: ['PLAYER', 'HOSTILE-ONE', 'ALLY-ONE', 'NEUTRAL-ONE'],
      hostilePolityIds: ['HOSTILE-ONE'],
      alliedPolityIds: ['ALLY-ONE'],
    })).toEqual(['ALLY-ONE', 'HOSTILE-ONE']);
  });

  it('isolates invalid, duplicate and unrequested entries', () => {
    const requested = [
      basisFor({ polityId: 'EGY' }),
      basisFor({ polityId: 'JOR', countryName: 'Giordania' }),
      basisFor({ polityId: 'ISR', countryName: 'Israele' }),
    ];
    const military = (overrides: Record<string, unknown> = {}) => ({ ...baseFor().military, ...overrides });
    const raw = [
      'Ecco le stime richieste:',
      '```json',
      '{',
      '  "estimates": [',
      `    {"polityId":"EGY","military":${JSON.stringify(military({ readinessPct: 12 }))}},`,
      `    {"polityId":"XXX","military":${JSON.stringify(military())}},`,
      '    {"polityId":"JOR","military":"non-un-oggetto"},',
      '    {"polityId":"ISR","military":null},',
      `    {"polityId":"ISR","military":${JSON.stringify(military({ readinessPct: 70 }))}},`,
      '    "riga-non-oggetto"',
      '  ]',
      '}',
      '```',
    ].join('\n');

    const estimates = parseNpcEstimates(raw, requested);
    // Un ID richiesto duplicato viene scartato del tutto (non dipende dall'ordine),
    // un ID non richiesto viene ignorato, una riga rotta non uccide le altre.
    expect([...estimates.keys()]).toEqual(['EGY']);
    expect(estimates.get('EGY')).toMatchObject({ activePersonnel: baseFor().military.activePersonnel, readinessPct: 12 });
    expect(estimates.has('JOR')).toBe(false);
    expect(estimates.has('ISR')).toBe(false);
    expect(estimates.has('XXX')).toBe(false);

    // Una risposta illeggibile vale "nessuna stima", non un errore: si parte
    // con i profili deterministici.
    expect(parseNpcEstimates('nessun JSON qui', requested).size).toBe(0);
    // Un ID richiesto assente non inventa una riga.
    expect(parseNpcEstimates('{"estimates":[]}', requested).size).toBe(0);
  });

  it('keeps authored data and civilian budget', () => {
    const input = spec();
    const base = baseFor();
    const before = JSON.parse(JSON.stringify(base)) as CountryInitialProfile;
    const estimate = { ...base.military, readinessPct: 12, trainingPct: 13, qualityPct: 14, logisticsPct: 15, defenceBurdenPct: 29 };

    const applied = applyNpcMilitaryEstimate(base, estimate, input);
    expect(applied).not.toBeNull();
    const result = applied!;

    // Solo la sezione militare cambia; il resto è authored/deterministico.
    expect(result.military.readinessPct).toBe(12);
    expect(result.military.trainingPct).toBe(13);
    expect(result.military.qualityPct).toBe(14);
    expect(result.military.logisticsPct).toBe(15);
    expect(result.military.defenceBurdenPct).toBe(base.military.defenceBurdenPct);
    expect(result.economy).toEqual(base.economy);
    expect(result.society).toEqual(base.society);
    expect(result.infrastructure).toEqual(base.infrastructure);
    expect(result.resources).toEqual(base.resources);
    expect(result.mapBaseline).toEqual(base.mapBaseline);
    expect(result.population).toBe(base.population);
    expect(result.provenance.source).toBe(base.provenance.source);
    expect(result.provenance.generatedAt).toBe(base.provenance.generatedAt);
    expect(result.provenance.notes.slice(0, base.provenance.notes.length)).toEqual(base.provenance.notes);
    expect(result.provenance.notes).toContain(NPC_MILITARY_ESTIMATE_NOTE);
    expect(result.provenance.sections?.economy).toEqual(base.provenance.sections?.economy);
    expect(result.provenance.sections?.['national-state']).toEqual(base.provenance.sections?.['national-state']);
    expect(result.provenance.sections?.['military-resources']?.source).toBe('llm-estimate');
    // La difesa/bilancio non è una stima del modello: la provenienza lo dice.
    expect(result.provenance.sections?.['military-resources']?.fallbackFields).toContain('defenceBurdenPct');
    expect(countryMilitaryReadinessIsEstimate(base)).toBe(false);
    expect(countryMilitaryReadinessIsEstimate(result)).toBe(true);
    expect(validateCountryInitialProfile(result, input)).not.toBeNull();

    // Base immutata: il chiamante può tenere il profilo deterministico.
    expect(base).toEqual(before);
    expect(countryMilitaryReadinessIsEstimate(base)).toBe(false);

    // Nessuna stima inventata quando la riga manca o non è conforme.
    expect(applyNpcMilitaryEstimate(base, undefined, input)).toBeNull();
    expect(applyNpcMilitaryEstimate(base, { estimates: [] }, input)).toBeNull();
    expect(applyNpcMilitaryEstimate(base, { ...base.military, activePersonnel: 999_999_999 }, input)).toBeNull();
    expect(applyNpcMilitaryEstimate(base, { ...base.military, readinessPct: '45' }, input)).toBeNull();
    expect(base).toEqual(before);
  });

  it('rejects a foreign wrapper ID and unusable equipment profiles', () => {
    const input = spec();
    const base = baseFor();
    const estimate = { ...base.military, readinessPct: 12 };
    const wrapped = (polityId: string) => ({ polityId, military: estimate });

    // La riga dichiara un'altra polity: non si applica alla base.
    expect(applyNpcMilitaryEstimate(base, wrapped('JOR'), input)).toBeNull();
    expect(applyNpcMilitaryEstimate(base, wrapped('ZZZ'), input)).toBeNull();
    // La polity della base, anche con spazi e maiuscole normalizzati, è ammessa.
    expect(applyNpcMilitaryEstimate(base, wrapped(' egy '), input)).not.toBeNull();

    // Un equipmentProfile mancante o malformato è una risposta rotta, non
    // «nessun mezzo»: il ripiego resta il profilo deterministico.
    expect(applyNpcMilitaryEstimate(base, { ...estimate, equipmentProfile: undefined }, input)).toBeNull();
    expect(applyNpcMilitaryEstimate(base, { ...estimate, equipmentProfile: 'fucili' }, input)).toBeNull();
    expect(applyNpcMilitaryEstimate(base, { ...estimate, equipmentProfile: ['fucili'] }, input)).toBeNull();
    expect(applyNpcMilitaryEstimate(base, { ...estimate, equipmentProfile: null }, input)).toBeNull();
    // Un oggetto vuoto è invece una scelta esplicita e valida: nessun mezzo.
    const empty = applyNpcMilitaryEstimate(base, { ...estimate, equipmentProfile: {} }, input);
    expect(empty).not.toBeNull();
    expect(empty!.military.equipmentProfile).toEqual({});
  });

  it('keeps defence provenance within the cap and never repeats the estimate note', () => {
    const input = spec();
    const base = baseFor();
    const estimate = { ...base.military, readinessPct: 12 };

    // Anche con una lista di provenienza già piena, `defenceBurdenPct` resta
    // dichiarato entro il tetto: non viene troncato dall'accodamento.
    const crowded: CountryInitialProfile = {
      ...base,
      provenance: {
        ...base.provenance,
        sections: {
          ...base.provenance.sections,
          'military-resources': {
            source: 'fallback-deterministico',
            fallbackFields: Array.from({ length: PROVENANCE_FIELD_LIST_MAX }, (_, i) => `campo_${i}`),
            repairedFields: [],
          },
        },
      },
    };
    const first = applyNpcMilitaryEstimate(crowded, estimate, input);
    expect(first).not.toBeNull();
    const fields = first!.provenance.sections?.['military-resources']?.fallbackFields ?? [];
    expect(fields).toContain('defenceBurdenPct');
    expect(fields.length).toBeLessThanOrEqual(PROVENANCE_FIELD_LIST_MAX);

    // Riapplicare la stima non duplica né la nota né il campo di provenienza.
    const second = applyNpcMilitaryEstimate(first!, estimate, input);
    expect(second).not.toBeNull();
    expect(second!.provenance.notes.filter(note => note === NPC_MILITARY_ESTIMATE_NOTE)).toHaveLength(1);
    expect(second!.provenance.sections?.['military-resources']?.fallbackFields
      .filter(field => field === 'defenceBurdenPct')).toHaveLength(1);
  });

  it('keys depend on effective scenario inputs, not transient game IDs', () => {
    const baseline = baseFor();
    const at = (generatedAt: string): NpcEstimateBasis => basisFor({
      baseline: { ...baseline, provenance: { ...baseline.provenance, generatedAt } },
    });
    const current = at('2026-01-01T00:00:00.000Z');
    const key = npcEstimateKey(current);

    // Impronta SHA-256 versionata degli input espliciti del prompt.
    expect(key).toMatch(/^npc-estimate:v1:[0-9a-f]{64}$/);
    // La chiave è lo SHA-256 del JSON CANONICO del prompt (chiavi ordinate),
    // mai dell'ordine in cui il chiamante ha costruito gli oggetti.
    expect(key).toBe(`npc-estimate:v${NPC_ESTIMATE_SCHEMA_VERSION}:${createHash('sha256')
      .update(canonicalJson(JSON.parse(buildNpcEstimatePrompt([current])))).digest('hex')}`);

    // Data di generazione e ID di storage non sono input della stima.
    expect(npcEstimateKey(at('2027-06-11T09:30:00.000Z'))).toBe(key);
    expect(npcEstimateKey({ ...current, gameId: 'game-abc', savedAt: 'x' } as unknown as NpcEstimateBasis)).toBe(key);

    // Cambio di data, contesto o versione del profilo → chiave diversa: nessun riuso improprio.
    const moved = (startDate: string): NpcEstimateBasis => basisFor({
      startDate, baseline: buildCountryInitialProfile(spec('EGY', startDate)),
    });
    expect(npcEstimateKey(moved('1990-01-01'))).not.toBe(key);
    expect(npcEstimateKey(basisFor({ context: `${current.context} Unione doganale con il vicino.` }))).not.toBe(key);
    expect(npcEstimateKey(basisFor({ baseline: { ...baseline, version: 2 } as unknown as CountryInitialProfile }))).not.toBe(key);
  });

  it('digests canonical sorted-key JSON so key order is not an input', () => {
    const baseline = baseFor();
    // Stessi valori, chiavi in ordine diverso: nessun input effettivo cambia.
    const reordered: CountryInitialProfile = {
      ...baseline,
      military: Object.fromEntries(Object.entries(baseline.military).reverse()) as CountryInitialProfile['military'],
    };
    expect(Object.keys(reordered.military)).not.toEqual(Object.keys(baseline.military));
    expect(npcEstimateKey(basisFor({ baseline: reordered }))).toBe(npcEstimateKey(basisFor({ baseline })));
    expect(npcEstimateKey(basisFor({ baseline: reordered }))).toBe(
      `npc-estimate:v${NPC_ESTIMATE_SCHEMA_VERSION}:${createHash('sha256')
        .update(canonicalJson(JSON.parse(buildNpcEstimatePrompt([basisFor({ baseline: reordered })])))).digest('hex')}`,
    );
  });

  it('asks only for bounded aggregated game attributes', () => {
    const bases = [
      basisFor({ polityId: 'EGY' }),
      basisFor({ polityId: 'JOR', countryName: 'Giordania' }),
      basisFor({ polityId: 'ISR', countryName: 'Israele' }),
      basisFor({ polityId: 'TUR', countryName: 'Turchia' }),
    ];
    const prompt = JSON.parse(buildNpcEstimatePrompt(bases)) as Record<string, any>;

    expect(prompt.schemaVersion).toBe(NPC_ESTIMATE_SCHEMA_VERSION);
    // Massimo tre richiesti in una sola richiesta aggregata.
    expect(prompt.requested.map((entry: any) => entry.polityId)).toEqual(['EGY', 'JOR', 'ISR']);
    expect(prompt.requested).toHaveLength(NPC_ESTIMATE_REQUEST_LIMIT);
    expect(prompt.response).toEqual({ estimates: [{ polityId: 'string', military: 'object' }] });
    const rules = (prompt.rules as string[]).join(' ');
    expect(rules).toMatch(/piani operativi/);
    expect(rules).toMatch(/coordinate/);
    expect(rules).toMatch(/posizioni/);
    expect(rules).toMatch(/aggregat/i);
    // Il profilo deterministico resta l'ordine di grandezza; il derivato non si chiede.
    expect(prompt.requested[0].baselineMilitary.activePersonnel).toBeGreaterThan(0);
    expect(prompt.requested[0].baselineMilitary.averageFormationSize).toBeUndefined();
    expect(prompt.requested[0].anchors.population).toBe(baseFor().population);

    // Il contesto di scenario è limitato: nessuna crescita del prompt.
    const long = JSON.parse(buildNpcEstimatePrompt([basisFor({ context: 'x'.repeat(5_000) })])) as Record<string, any>;
    expect(long.requested[0].context.length).toBeLessThanOrEqual(NPC_ESTIMATE_CONTEXT_MAX_CHARS);
    expect(long.requested[0].context.length).toBeGreaterThan(0);
  });

  it('carries the real coastal and land constraints from the validation helpers', () => {
    // Formazioni authored molto sopra il pavimento di 1000, più flotta e
    // missili: il totale di mappa non è il tetto delle formazioni.
    const coastalSpec = spec('EGY', '2000-01-01', [
      { type: 'army', level: 1_500 },
      { type: 'battalion', level: 250 },
      { type: 'fleet', level: 500 },
      { type: 'missile', level: 300 },
    ]);
    const coastalBase = buildCountryInitialProfile(coastalSpec);
    const coastal = militaryEstimateConstraints(coastalSpec, coastalBase.population);

    expect(coastalBase.mapBaseline.forces).toBe(2_550);
    expect(coastal.maxFormations).toBe(1_750);
    // Il pavimento authored (armate + battaglioni) è un vincolo dichiarato.
    expect(coastal.minFormations).toBe(1_750);
    expect(coastal.population).toBe(coastalBase.population);
    expect(coastal.maxActivePersonnel).toBe(Math.floor(coastalBase.population * 0.05));
    expect(coastal.maxTotalPersonnel).toBe(Math.floor(coastalBase.population * 0.2));
    expect(coastal.maxDefenceBurdenPct).toBe(30);
    expect(coastal.landlocked).toBe(false);
    expect(coastal.allowedEquipmentIds).toContain('fregate');

    // I tetti sono davvero quelli accettati dal firewall, non numeri decorativi.
    const atCap = {
      ...coastalBase.military,
      formations: coastal.maxFormations,
      averageFormationSize: coastalBase.military.activePersonnel / coastal.maxFormations,
    };
    expect(militaryValidationReason(atCap, coastalSpec, coastalBase.population)).toBeNull();
    const overCap = {
      ...atCap,
      formations: coastal.maxFormations + 1,
      averageFormationSize: coastalBase.military.activePersonnel / (coastal.maxFormations + 1),
    };
    expect(militaryValidationReason(overCap, coastalSpec, coastalBase.population)).toBe('invalid_formations');
    expect(militaryValidationReason(
      { ...coastalBase.military, activePersonnel: coastal.maxActivePersonnel + 1 }, coastalSpec, coastalBase.population,
    )).toBe('active_share_exceeded');
    expect(militaryValidationReason(
      { ...coastalBase.military, defenceBurdenPct: coastal.maxDefenceBurdenPct + 1 }, coastalSpec, coastalBase.population,
    )).toBe('invalid_defence_burden');

    // Un paese senza sbocco al mare non riceve mezzi navali, anche quando la
    // provincia della mappa è marcata costiera: la geografia viene dallo
    // stesso helper della validazione.
    const landSpec = spec('CHE', '2000-01-01', [{ type: 'army', level: 2 }]);
    landSpec.regions[0].coastal = true;
    const landBase = buildCountryInitialProfile(landSpec);
    const land = militaryEstimateConstraints(landSpec, landBase.population);
    expect(land.landlocked).toBe(true);
    // Due armate authored: pavimento 2, tetto del firewall 1000.
    expect(land.minFormations).toBe(2);
    expect(land.maxFormations).toBe(1_000);
    expect(land.allowedEquipmentIds).not.toContain('fregate');
    expect(land.allowedEquipmentIds).toContain('fucili');

    // Il prompt porta i vincoli reali così come sono: Task 2 li fornisce.
    const prompt = JSON.parse(buildNpcEstimatePrompt([
      basisFor({ polityId: 'EGY', baseline: coastalBase, constraints: coastal }),
      basisFor({ polityId: 'CHE', baseline: landBase, constraints: land }),
    ])) as Record<string, any>;
    expect(prompt.requested[0].anchors).toEqual({
      population: coastal.population,
      epoch: expect.any(String),
      landlocked: false,
      maxActivePersonnel: coastal.maxActivePersonnel,
      maxTotalPersonnel: coastal.maxTotalPersonnel,
      minFormations: 1_750,
      maxFormations: 1_750,
      maxDefenceBurdenPct: 30,
      allowedEquipmentIds: coastal.allowedEquipmentIds,
    });
    expect(prompt.requested[1].anchors.landlocked).toBe(true);
    expect(prompt.requested[1].anchors.allowedEquipmentIds).toEqual(land.allowedEquipmentIds);
  });

  it('rejects an NPC estimate under the authored formation floor and keeps the exact floor', () => {
    // Polity sintetica con oggetti di mappa authored: 6 armate + 4 battaglioni
    // dichiarano un pavimento di 10 formazioni di terra. Il tetto resta 1000
    // (`formationsCap`), il pavimento è il conteggio authored.
    const authoredSpec = spec('SINT', '2000-01-01', [
      { type: 'army', level: 6 },
      { type: 'battalion', level: 4 },
      { type: 'factory', level: 2 },
    ]);
    const base = buildCountryInitialProfile(authoredSpec);
    const authoredFloor = 10;
    // Il profilo deterministico non scende mai sotto gli oggetti di mappa.
    expect(base.military.formations).toBeGreaterThanOrEqual(authoredFloor);

    // Riga di stima valida per tutto il resto (personale intero e coerente,
    // mezzi ammessi, percentuali del profilo): l'unica variabile è `formations`.
    const row = (formations: number) => ({
      ...base.military,
      formations,
      activePersonnel: formations * 400,
      reservePersonnel: 0,
      averageFormationSize: 400,
      equipmentProfile: { fucili: formations * 300 },
    });

    // La stima propone 9 formazioni contro le 10 authored: contraddice gli
    // oggetti di mappa e viene rifiutata, senza inventare un valore.
    expect(applyNpcMilitaryEstimate(base, row(authoredFloor - 1), authoredSpec)).toBeNull();
    // Il firewall condiviso non cambia: il percorso del giocatore accetta
    // ancora la stessa riga (il pavimento authored è una regola solo NPC).
    expect(militaryValidationReason(row(authoredFloor - 1), authoredSpec, base.population)).toBeNull();
    // Il pavimento esatto è ammesso: nessun valore perso, nessuno aggiunto.
    const atFloor = applyNpcMilitaryEstimate(base, row(authoredFloor), authoredSpec);
    expect(atFloor).not.toBeNull();
    expect(atFloor!.military.formations).toBe(authoredFloor);
    expect(atFloor!.military.activePersonnel).toBe(4_000);
    expect(atFloor!.provenance.sections?.['military-resources']?.source).toBe('llm-estimate');
    // Il profilo di base resta intatto anche dopo il rifiuto.
    expect(base.military.formations).toBeGreaterThanOrEqual(authoredFloor);
  });

  it('carries the authored formation floor as a minimum and keys on it', () => {
    // Due preset con lo STESSO tetto (1000: il pavimento authored non lo
    // supera) ma pavimento diverso: nessun oggetto di terra vs una armata.
    const noArmy = spec('SINT', '2000-01-01', [{ type: 'factory', level: 2 }]);
    const oneArmy = spec('SINT', '2000-01-01', [{ type: 'factory', level: 2 }, { type: 'army', level: 1 }]);
    const baseline = buildCountryInitialProfile(noArmy);
    const empty = militaryEstimateConstraints(noArmy, baseline.population);
    const armed = militaryEstimateConstraints(oneArmy, baseline.population);
    expect(empty.minFormations).toBe(0);
    expect(armed.minFormations).toBe(1);
    // Il tetto NON cambia: la differenza di chiave dipende dal solo pavimento.
    expect(empty.maxFormations).toBe(1_000);
    expect(armed.maxFormations).toBe(1_000);
    expect({ ...empty, minFormations: 1 }).toEqual(armed);

    const withFloor = (minFormations: number): NpcEstimateBasis => basisFor({
      polityId: 'SINT', baseline, constraints: { ...empty, minFormations },
    });
    const low = withFloor(0);
    const high = withFloor(1);
    const key = npcEstimateKey(low);
    // Pavimento diverso a parità di ogni altro input → impronta diversa.
    expect(npcEstimateKey(high)).not.toBe(key);
    expect(npcEstimateKey(withFloor(0))).toBe(key);

    // Il prompt porta ENTRAMBI i limiti e le regole chiedono di rispettarli.
    const promptOf = (basis: NpcEstimateBasis) => JSON.parse(buildNpcEstimatePrompt([basis])) as Record<string, any>;
    const anchors = (basis: NpcEstimateBasis) => promptOf(basis).requested[0].anchors;
    expect(anchors(low)).toMatchObject({ minFormations: 0, maxFormations: 1_000 });
    expect(anchors(high)).toMatchObject({ minFormations: 1, maxFormations: 1_000 });
    expect({ ...anchors(high), minFormations: 0 }).toEqual(anchors(low));
    const rules = (promptOf(high).rules as string[]).join(' ');
    expect(rules).toMatch(/minFormations/);
    expect(rules).toMatch(/maxFormations/);
  });
});
