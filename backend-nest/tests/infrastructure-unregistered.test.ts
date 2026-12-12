/**
 * WS-SITUAZIONI — «Non registrato» non è «assente».
 *
 * Misura del 2026-12-07 su una copia del DB: 8 partite su 15 al turno 1 senza
 * profilo del giocatore (bootstrap fallito) mostravano «Porti posseduti:
 * nessuno» / «Fabbriche possedute: nessuna» mentre i conti nazionali
 * dichiaravano 6-9 porti e 11 fabbriche. Il registro di mappa era vuoto: la
 * capacità nazionale non era mai stata materializzata come inventario (il
 * percorso di caricamento non la materializza). Un registro vuoto è «non
 * registrato», non «nessun impianto»: il Consulente non deve ricevere un fatto
 * falso né vedersi censurare la frase «i nostri porti».
 */
import { describe, expect, it } from 'vitest';
import {
  buildVerifiedWorldSnapshot,
  nationalInfrastructureCount,
  unregisteredInfrastructure,
  type VerifiedWorldGameData,
} from '../src/core/government/VerifiedWorldSnapshot';
import {
  ADVISOR_FACT_POLICY,
  buildRealityAdvisorContext,
  buildRealityAdvisorPrompt,
  guardRealityAdvisorOutput,
  VERIFIED_FACT_POLICY,
  verifiedRequestCorrection,
} from '../src/core/government/RealityAdvisor';

/** Paese costiero: i conti nazionali contano porti e fabbriche, la mappa no. */
function country(accounts: Record<string, number> | null, coastal = true): VerifiedWorldGameData {
  return {
    id: 'unregistered', currentDate: '1951-02-01', currentTurn: 2,
    playerPolityId: 'UGA', playerPolityName: 'Uganda', polityNames: { UGA: 'Uganda' },
    world: { regions: { ug: { id: 'ug', name: 'Uganda', owner: 'UGA', coastal, borders: [], objects: [] } } },
    worldState: {
      ...(accounts ? { accounts: { UGA: { polityId: 'UGA', population: 5_000_000, ...accounts } } } : {}),
      resources: { stock: { money: 7.6, food: 8, debts: [] }, needs: { food: 10, fuel: 2 } },
      arsenal: { units: {} },
    },
    relationships: {}, actions: [], results: [], ongoingProcesses: [],
  };
}

const build = (accounts: Record<string, number> | null) =>
  buildVerifiedWorldSnapshot({ gameData: country(accounts), operationalRows: [] });

describe('infrastrutture non registrate nel VerifiedWorldSnapshot', () => {
  it('porti e fabbriche contati dai conti nazionali non diventano «nessuno»', () => {
    const snapshot = build({ ports: 9, factories: 11 });
    // L'inventario di mappa resta ciò che è: capacità ≠ inventario localizzato.
    expect(snapshot.infrastructure.ports).toEqual([]);
    expect(snapshot.infrastructure.factories).toEqual([]);
    // Ma il fatto non dichiara assente ciò che i conti contano.
    expect(snapshot.facts.ports.value).not.toBe('Porti posseduti: nessuno');
    expect(snapshot.facts.factories.value).not.toBe('Fabbriche possedute: nessuna');
    expect(snapshot.facts.ports.value).toContain('non registrat');
    expect(snapshot.facts.factories.value).toContain('non registrat');
    // Il conteggio dei conti è la stima dichiarata, non un'invenzione.
    expect(snapshot.facts.ports.value).toContain('9');
    expect(snapshot.facts.factories.value).toContain('11');
    // La fonte (l'inventario di mappa) è leggibile: non è un dato mancante.
    expect(snapshot.unavailable).not.toContain('infrastructure.ports');
    expect(snapshot.unavailable).not.toContain('infrastructure.factories');
    expect(unregisteredInfrastructure(snapshot, 'ports')).toBe(9);
    expect(unregisteredInfrastructure(snapshot, 'factories')).toBe(11);
  });

  it('con conti a zero il registro vuoto resta «nessuno»', () => {
    const snapshot = build({ ports: 0, factories: 0 });
    expect(snapshot.facts.ports.value).toBe('Porti posseduti: nessuno');
    expect(snapshot.facts.factories.value).toBe('Fabbriche possedute: nessuna');
    expect(unregisteredInfrastructure(snapshot, 'ports')).toBeNull();
  });

  it('senza conti nazionali leggibili il registro vuoto resta «nessuno»', () => {
    const snapshot = build(null);
    expect(snapshot.facts.ports.value).toBe('Porti posseduti: nessuno');
    expect(snapshot.facts.factories.value).toBe('Fabbriche possedute: nessuna');
  });

  it('un inventario registrato non è «non registrato»', () => {
    const game = country({ ports: 9 });
    game.world!.regions!.ug.objects = [{ id: 'p1', type: 'port', name: 'Porto di Entebbe', level: 1 }];
    const snapshot = buildVerifiedWorldSnapshot({ gameData: game, operationalRows: [] });
    expect(snapshot.facts.ports.value).toBe('Porti posseduti: Porto di Entebbe (Uganda)');
    expect(unregisteredInfrastructure(snapshot, 'ports')).toBeNull();
    // La capacità dei conti resta la stessa; cambia solo se è registrata.
    expect(nationalInfrastructureCount(snapshot, 'ports')).toBe(9);
  });
});

describe('il Consulente non tratta «non registrato» come assenza', () => {
  it('non corregge una richiesta sui porti che i conti nazionali contano', () => {
    const unregistered = build({ ports: 9, factories: 11 });
    expect(verifiedRequestCorrection(unregistered, 'Possiamo ampliare i nostri porti?')).toBeNull();
    // Un paese senza porti nei conti resta corretto.
    const absent = build({ ports: 0, factories: 0 });
    expect(verifiedRequestCorrection(absent, 'Possiamo ampliare i nostri porti?')).toContain('non risultano porti');
  });

  it('non censura la prosa del Consulente quando i porti sono solo non registrati', () => {
    const context = buildRealityAdvisorContext(build({ ports: 9, factories: 11 })).advisorContext;
    expect(guardRealityAdvisorOutput(context, 'Possiamo ampliare i nostri porti.')).toBe('Possiamo ampliare i nostri porti.');
    // Assenza reale: la frase resta bloccata.
    const absent = buildRealityAdvisorContext(build({ ports: 0, factories: 0 })).advisorContext;
    expect(guardRealityAdvisorOutput(absent, 'Possiamo ampliare i nostri porti.')).toContain('Non ho un dato verificato');
  });

  it('un paese senza sbocco al mare riceve la correzione geografica anche con capacità nei conti', () => {
    const landlocked = buildVerifiedWorldSnapshot({ gameData: country({ ports: 9 }, false), operationalRows: [] });
    expect(unregisteredInfrastructure(landlocked, 'ports')).toBe(9);
    expect(landlocked.infrastructure.ports).toEqual([]);
    const correction = verifiedRequestCorrection(landlocked, 'Possiamo ampliare i nostri porti?');
    expect(correction).toContain('senza accesso al mare');
    // La capacità non è localizzata: non si afferma né l'assenza né l'esistenza di porti.
    expect(correction).not.toContain('non risultano porti');
    // Con la geografia a zero conti la chiusura resta quella di sempre.
    const dry = buildVerifiedWorldSnapshot({ gameData: country({ ports: 0 }, false), operationalRows: [] });
    const absent = verifiedRequestCorrection(dry, 'Possiamo ampliare i nostri porti?');
    expect(absent).toContain('senza accesso al mare');
    expect(absent).toContain('non risultano porti');
  });

  it('il prompt porta il fatto «non registrato» con il conteggio dei conti', () => {
    const prompt = buildRealityAdvisorPrompt(buildRealityAdvisorContext(build({ ports: 9, factories: 11 })).advisorContext, 'Domanda');
    expect(prompt).toContain('Porti posseduti: nessun porto registrato sulla mappa');
    expect(prompt).toContain('i conti nazionali ne contano 9');
    expect(prompt).toContain('Fabbriche possedute: nessun impianto registrato sulla mappa');
    expect(prompt).toContain('i conti nazionali ne contano 11');
    // La policy di verifica distingue il registro vuoto dall'assenza.
    expect(prompt).toContain('non registrat');
  });

  it('la deroga «non registrato» è limitata ai tipi contati dai conti nazionali', () => {
    // Il fatto e la guardia possono dire «capacità non localizzata» solo per
    // porti e fabbriche; per le altre infrastrutture un inventario vuoto è
    // assenza registrata, e la policy condivisa con i ministri lo deve dire.
    expect(VERIFIED_FACT_POLICY).toMatch(/porti e fabbriche[^.]*non sono localizzati/i);
    expect(VERIFIED_FACT_POLICY).toMatch(/altra infrastruttura[^.]*non esiste/i);
    // La policy dei ministri non cresce: il prompt ministro ha pochi token di margine.
    expect(VERIFIED_FACT_POLICY.length).toBeLessThanOrEqual(4_473);
  });

  it('i ministri ricevono la regola scoped, il Consulente anche la spiegazione', () => {
    const context = buildRealityAdvisorContext(build({ ports: 9, factories: 11 })).advisorContext;
    const ministerPrompt = buildRealityAdvisorPrompt(context, 'Domanda', [], undefined, 'minister');
    expect(ministerPrompt).toMatch(/ogni altra infrastruttura assente NON esiste/i);
    expect(ministerPrompt).not.toContain('NON REGISTRATI');
    // La spiegazione estesa resta nel solo prompt del Consulente.
    const advisorPrompt = buildRealityAdvisorPrompt(context, 'Domanda');
    expect(advisorPrompt).toContain('NON REGISTRATI');
    expect(advisorPrompt.length).toBeGreaterThan(0);
    expect(ADVISOR_FACT_POLICY.length).toBeLessThan(5_379 + 1);
  });
});
