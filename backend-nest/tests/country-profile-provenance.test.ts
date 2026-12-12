/**
 * C9 (prima metà) — Il Dossier e il Consigliere possono dichiarare quando una
 * sezione del profilo iniziale è un fallback deterministico e non una stima
 * del modello.
 *
 * Misura 2026-12-07: EGY e MAR avevano `source=llm-estimate` con le note
 * «economy: fallback-deterministico»; nessun campo strutturato lo diceva, e
 * nemmeno il prompt poteva dirlo. La provenienza per sezione ora è un dato
 * (con i campi riparati) e il testo che la dichiara è pronto per Dossier e
 * Consigliere, anche per i profili legacy che hanno solo le note.
 */
import { describe, expect, it } from 'vitest';
import {
  buildCountryInitialProfile, generateCountryInitialProfile,
  countryMilitaryReadinessIsEstimate,
  countryProfileSections, describeCountryProfileProvenance, PROVENANCE_FIELD_LIST_MAX, PROVENANCE_FIELD_NAME_MAX,
  type CountryInitialProfile, type CountryProfileInput,
} from '../src/core/simulation/CountryInitialProfile';
import { buildRealityAdvisorContext, buildRealityAdvisorPrompt } from '../src/core/government/RealityAdvisor';
import { npcEstimatedMilitaryProfile } from '../src/core/simulation/NpcInitialProfiles';
import { buildPaxBriefingPrompt } from '../src/core/government/PaxBriefing';
import { buildVerifiedWorldSnapshot } from '../src/core/government/VerifiedWorldSnapshot';

const spec = (polityId = 'EGY'): CountryProfileInput => ({
  polityId, startDate: '2000-01-01',
  regions: [{ id: polityId, owner: polityId, population: 70_000_000, gdp: 100, militaryPower: 40, coastal: true, objects: [] }],
});

const readPrompt = (prompt: string) => JSON.parse(prompt) as { section: string; fallback: any; anchors: any };

/** Profilo LLM completo; `mutate` può rovinare un campo secondario. */
const completer = (mutate?: (section: string, raw: any) => any) => async (_system: string, prompt: string) => {
  const { section, fallback } = readPrompt(prompt);
  const raw = section === 'economy' ? { ...fallback, debtRatioPct: 25 }
    : section === 'national-state' ? { ...fallback, population: fallback.population ?? 60_000_000 }
      : { ...fallback };
  return JSON.stringify(mutate ? mutate(section, raw) : raw);
};

describe('C9 — provenienza per sezione del profilo iniziale', () => {
  it('una sezione stimata ma con un campo riparato dichiara la riparazione', async () => {
    const result = await generateCountryInitialProfile(spec(), completer((section, raw) =>
      section === 'economy' ? { ...raw, monthlyExpenses: 999_999 } : raw), { requireEstimate: true });
    expect(result.provenance.sections?.economy).toEqual({
      source: 'llm-estimate', fallbackFields: [], repairedFields: ['monthlyExpenses'],
    });
    expect(result.provenance.sections?.['national-state']?.source).toBe('llm-estimate');
    expect(result.provenance.sections?.['military-resources']?.source).toBe('llm-estimate');
    // Round 1 — la riga delle note nasce dal dato strutturato: una sola fonte
    // per la lista dei campi, niente secondo elenco da tenere allineato.
    expect(result.provenance.notes).toContain('economy: llm-estimate (campi deterministici riparati: monthlyExpenses)');
  });

  it('un profilo deterministico dichiara tutte le sezioni come fallback', async () => {
    const deterministic = buildCountryInitialProfile(spec());
    const sections = countryProfileSections(deterministic);
    for (const section of ['economy', 'national-state', 'military-resources'] as const) {
      expect(sections[section]?.source).toBe('fallback-deterministico');
    }
    expect(describeCountryProfileProvenance(deterministic)).toMatch(/deterministic/i);
    // Round 1 — con tutte le sezioni deterministiche basta una frase: nessun
    // elenco ripetuto per sezione.
    expect(describeCountryProfileProvenance(deterministic)).toMatch(/tutte le sezioni a valori deterministici/i);
    expect(describeCountryProfileProvenance(deterministic)).not.toContain(';');
  });

  it('la sezione militare è una stima? Solo allora la prontezza del profilo è una misura', () => {
    const base = buildCountryInitialProfile(spec());
    // Sezioni strutturate: la provenienza per sezione vince sulla fonte complessiva.
    const sectioned = (profileSource: CountryInitialProfile['provenance']['source'], military: 'llm-estimate' | 'fallback-deterministico'): CountryInitialProfile => ({
      ...base,
      provenance: {
        ...base.provenance, source: profileSource,
        sections: {
          economy: { source: 'llm-estimate', fallbackFields: [], repairedFields: [] },
          'national-state': { source: 'llm-estimate', fallbackFields: [], repairedFields: [] },
          'military-resources': { source: military, fallbackFields: [], repairedFields: [] },
        },
      },
    });
    expect(countryMilitaryReadinessIsEstimate(sectioned('llm-estimate', 'llm-estimate'))).toBe(true);
    expect(countryMilitaryReadinessIsEstimate(sectioned('historical+map', 'fallback-deterministico'))).toBe(false);
    expect(countryMilitaryReadinessIsEstimate(sectioned('deterministic', 'fallback-deterministico'))).toBe(false);
    // Profili vecchi senza sezioni: decide la fonte complessiva.
    const legacy = (profileSource: CountryInitialProfile['provenance']['source']): CountryInitialProfile => ({
      ...base, provenance: { ...base.provenance, source: profileSource, sections: undefined, notes: [] },
    });
    expect(countryMilitaryReadinessIsEstimate(legacy('llm-estimate'))).toBe(true);
    expect(countryMilitaryReadinessIsEstimate(legacy('historical+map'))).toBe(true);
    expect(countryMilitaryReadinessIsEstimate(legacy('deterministic'))).toBe(false);
    // Profili vecchi con la sola riga delle note: vale la nota.
    const noted = (line: string): CountryInitialProfile => ({
      ...base, provenance: { ...base.provenance, source: 'llm-estimate', sections: undefined, notes: [`military-resources: ${line}`] },
    });
    expect(countryMilitaryReadinessIsEstimate(noted('llm-estimate'))).toBe(true);
    expect(countryMilitaryReadinessIsEstimate(noted('fallback-deterministico'))).toBe(false);
    // Nessun profilo: nessuna stima, nessuna ancora.
    expect(countryMilitaryReadinessIsEstimate(null)).toBe(false);
  });

  it('Task 3 — il primo seed NPC accetta solo la sezione militare esplicitamente stimata', () => {
    const base = buildCountryInitialProfile(spec());
    const withMilitary = (
      military: 'llm-estimate' | 'fallback-deterministico',
      profileSource: CountryInitialProfile['provenance']['source'] = 'llm-estimate',
    ): CountryInitialProfile => ({
      ...base,
      provenance: {
        ...base.provenance, source: profileSource,
        sections: {
          economy: { source: 'llm-estimate', fallbackFields: [], repairedFields: [] },
          'national-state': { source: 'llm-estimate', fallbackFields: [], repairedFields: [] },
          'military-resources': { source: military, fallbackFields: [], repairedFields: [] },
        },
      },
    });
    const estimated = npcEstimatedMilitaryProfile(withMilitary('llm-estimate'), 'EGY', '2000-01-01');
    expect(estimated).toEqual({ startDate: '2000-01-01', readinessPct: base.military.readinessPct });
    // La sezione strutturata vince sulla fonte complessiva in entrambe le direzioni.
    expect(npcEstimatedMilitaryProfile(withMilitary('fallback-deterministico'), 'EGY', '2000-01-01')).toBeNull();
    expect(npcEstimatedMilitaryProfile(withMilitary('llm-estimate', 'historical+map'), 'EGY', '2000-01-01'))
      .not.toBeNull();
    // Regressione: profilo legacy senza sezioni, fonte complessiva
    // `historical+map`. Il vecchio gate lo trattava come stima; il seed NPC no.
    const legacy = (profileSource: CountryInitialProfile['provenance']['source']): CountryInitialProfile => ({
      ...base, provenance: { ...base.provenance, source: profileSource, sections: undefined, notes: [] },
    });
    expect(countryMilitaryReadinessIsEstimate(legacy('historical+map'))).toBe(true);
    expect(npcEstimatedMilitaryProfile(legacy('historical+map'), 'EGY', '2000-01-01')).toBeNull();
    expect(npcEstimatedMilitaryProfile(legacy('llm-estimate'), 'EGY', '2000-01-01')).toBeNull();
    // Guardie strict: polity e data d'inizio devono essere quelle della partita.
    expect(npcEstimatedMilitaryProfile(withMilitary('llm-estimate'), 'MAR', '2000-01-01')).toBeNull();
    expect(npcEstimatedMilitaryProfile(withMilitary('llm-estimate'), 'EGY', '1939-01-01')).toBeNull();
    // Le note di provenienza restano accettate (profili salvati prima del dato
    // strutturato): `countryProfileSections` le legge come sezione.
    const noted: CountryInitialProfile = {
      ...base,
      provenance: { ...base.provenance, source: 'llm-estimate', sections: undefined, notes: ['military-resources: llm-estimate'] },
    };
    expect(npcEstimatedMilitaryProfile(noted, 'EGY', '2000-01-01')).not.toBeNull();
    expect(npcEstimatedMilitaryProfile(null, 'EGY')).toBeNull();
  });

  it('un profilo legacy senza sezioni strutturate resta leggibile dalle note', () => {
    const legacy: CountryInitialProfile = {
      ...buildCountryInitialProfile(spec()),
      provenance: {
        source: 'llm-estimate', generatedAt: new Date().toISOString(), confidence: 'low',
        notes: [
          'Bootstrap LLM a sezioni sequenziali.',
          'economy: fallback-deterministico (nominalGdpUsdBillions, treasuryUsdBillions)',
          'national-state: llm-estimate',
          'military-resources: llm-estimate',
        ],
      },
    };
    expect(countryProfileSections(legacy).economy).toEqual({
      source: 'fallback-deterministico', fallbackFields: ['nominalGdpUsdBillions', 'treasuryUsdBillions'], repairedFields: [],
    });
    const note = describeCountryProfileProvenance(legacy);
    expect(note).toContain('economia');
    expect(note).toContain('nominalGdpUsdBillions');
    expect(note).not.toContain('militare');
  });

  it('review finale (item 8) — le liste di campi che finiscono nella prosa sono limitate e senza doppioni', async () => {
    // Un modello che restituisce trenta campi con nomi lunghi non deve
    // allargare il prompt del Dossier/Consigliere né ripetere lo stesso nome.
    const many = Array.from({ length: 30 }, (_, index) => index % 3 === 0
      ? 'monthlyExpenses'
      : `${'campo'.repeat(6)}${index}`);
    const profile: CountryInitialProfile = {
      ...buildCountryInitialProfile(spec()),
      provenance: {
        source: 'llm-estimate', generatedAt: new Date().toISOString(), confidence: 'medium',
        notes: [],
        sections: {
          economy: { source: 'fallback-deterministico', fallbackFields: many, repairedFields: [] },
          'national-state': { source: 'llm-estimate', fallbackFields: [], repairedFields: [] },
          'military-resources': { source: 'llm-estimate', fallbackFields: [], repairedFields: [] },
        },
      },
    };
    const note = describeCountryProfileProvenance(profile) ?? '';
    const listed = (note.match(/\(([^)]*)\)/) ?? ['', ''])[1].split(',').map(field => field.trim()).filter(Boolean);
    expect(listed).toHaveLength(PROVENANCE_FIELD_LIST_MAX);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.every(field => field.length <= PROVENANCE_FIELD_NAME_MAX)).toBe(true);
    // La stessa lista limitata finisce nella riga delle note di provenienza.
    const accepted = await generateCountryInitialProfile(spec(), completer());
    expect(accepted.provenance.notes.join(' ').length).toBeLessThan(2_000);
  });

  it('un profilo legacy interamente deterministico lo dichiara anche senza sezioni', () => {
    const deterministic = buildCountryInitialProfile(spec());
    const { sections: _sections, ...provenance } = deterministic.provenance;
    const note = describeCountryProfileProvenance({ ...deterministic, provenance });
    expect(note).toMatch(/valori deterministici/i);
  });

  it('un profilo interamente stimato senza riparazioni non produce una nota', async () => {
    const result = await generateCountryInitialProfile(spec(), completer(), { requireEstimate: true });
    expect(describeCountryProfileProvenance(result)).toBeNull();
  });

  it('il Consigliere riceve la dichiarazione nel prompt quando esiste', () => {
    const snapshot = buildVerifiedWorldSnapshot({
      gameData: {
        id: 'c9', playerPolityId: 'EGY', playerPolityName: 'Egitto', currentDate: '2000-06-01', currentTurn: 2,
        world: { regions: { home: { id: 'home', name: 'Il Cairo', owner: 'EGY', coastal: true, objects: [] } } },
        worldState: { accounts: { EGY: { population: 70_000_000, monthlyBalance: 0 } }, resources: { stock: { money: 1, food: 3 }, needs: { food: 1 } }, arsenal: { units: {} } },
        relationships: {},
      },
      commitments: [], operationalRows: [], foodCoverageMonths: 3,
    });
    const context = { ...buildRealityAdvisorContext(snapshot).advisorContext,
      countryProfileProvenance: 'Profilo iniziale — economia a valori deterministici (nominalGdpUsdBillions).' };
    const prompt = buildRealityAdvisorPrompt(context, 'Cosa merita attenzione?');
    expect(prompt).toContain('[PROVENIENZA DEL PROFILO INIZIALE');
    expect(prompt).toContain('nominalGdpUsdBillions');
    const without = buildRealityAdvisorPrompt(buildRealityAdvisorContext(snapshot).advisorContext, 'Cosa merita attenzione?');
    expect(without).not.toContain('[PROVENIENZA DEL PROFILO INIZIALE');

    // Round 1 — il ministro non paga il blocco: parla al giocatore, non al
    // Consigliere, e la provenienza delle cifre iniziali non gli serve.
    const minister = buildRealityAdvisorPrompt(context, 'Cosa merita attenzione?', [], undefined, 'minister');
    expect(minister).not.toContain('[PROVENIENZA DEL PROFILO INIZIALE');
    expect(minister).not.toContain('valori deterministici (nominalGdpUsdBillions)');

    // Anche il briefing `pax` (predefinito) può dirlo, senza costo quando è tutto stimato.
    const pax = buildPaxBriefingPrompt({ vars: {} as any, snapshot, opening: false,
      countryProfileProvenance: 'Profilo iniziale — economia a valori deterministici.' });
    expect(pax).toContain('Provenienza del profilo iniziale');
    expect(pax).toContain('economia a valori deterministici');
    const paxWithout = buildPaxBriefingPrompt({ vars: {} as any, snapshot, opening: false });
    expect(paxWithout).not.toContain('Provenienza del profilo iniziale');
  });
});
