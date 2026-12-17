/**
 * Ancoraggio storico — la scheda paese è la base di verità, il registro di
 * gioco è una simulazione sopra di essa. Un registro vuoto significa «non
 * modellato», mai «inesistente».
 */
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import {
  HISTORICAL_GROUNDING_RULES,
  findHistoricalDenials,
  historicalSheetFor,
  loadHistoricalSheet,
  renderHistoricalSheet,
  stripDerivedInfrastructureFacts,
} from '../src/scenario/historical-sheet';

const PRESET = path.join(__dirname, '..', 'data', 'presets', 'millennium_dawn');

describe('Scheda storica di scenario', () => {
  it('carica Italia e Germania al 2000 con i fatti chiave e la provenienza', () => {
    const sheet = loadHistoricalSheet(PRESET);
    expect(sheet?.asOf).toBe('2000-01-01');
    const italy = historicalSheetFor(sheet, 'ITA');
    expect(italy?.infrastructure.motorways).toMatch(/6\.400|6400/);
    expect(italy?.infrastructure.seaPorts).toContain('Genova');
    expect(italy?.military.conscription).toMatch(/10 mesi/);
    expect(italy?.health).toMatch(/833\/1978|1978/);
    expect(historicalSheetFor(sheet, 'DEU')?.infrastructure.airports).toContain('Francoforte');
    expect(sheet?.provenance).toMatch(/storici/i);
    // Copertura per scenario: ogni nazione giocabile è documentata o dichiarata
    // in attesa; nessuna terza possibilità, nessun silenzio.
    const map = JSON.parse(require('node:fs').readFileSync(path.join(PRESET, 'map-identity.json'), 'utf8'));
    const playable = Object.entries(map.entities as Record<string, { playable?: boolean }>)
      .filter(([, value]) => value.playable === true).map(([code]) => code).sort();
    const documented = Object.keys(sheet?.countries ?? {});
    expect(documented).toContain('ITA');
    expect(documented).toContain('USA');
    expect(new Set([...documented, ...(sheet?.pending ?? [])]).size).toBe(playable.length);
    expect([...documented, ...(sheet?.pending ?? [])].sort()).toEqual(playable);
    expect(documented.filter(code => (sheet?.pending ?? []).includes(code))).toEqual([]);
    expect(sheet?.pending.length).toBeLessThanOrEqual(playable.length);
  });

  it('una scheda assente non inventa nulla e lo dichiara', () => {
    expect(loadHistoricalSheet(path.join(PRESET, 'non-esiste'))).toBeNull();
    expect(renderHistoricalSheet(null, 'ITA', '2000-01-01')).toContain('non disponibile');
  });

  it('rende i fatti con le regole di priorità e il divieto di inesistenza', () => {
    const text = renderHistoricalSheet(loadHistoricalSheet(PRESET), 'ITA', '2000-01-01') ?? '';
    expect(text).toMatch(/ITALIA/);
    expect(text).toMatch(/autostrade/i);
    expect(text).toContain(HISTORICAL_GROUNDING_RULES.split('\n')[0]);
    expect(text).toMatch(/registro vuoto|non modellato/i);
    expect(text).toMatch(/indici|stime interne/i);
  });
});

describe('Regola dei registri vuoti e cifre di gioco', () => {
  it('riconosce le frasi di inesistenza tratte da un registro vuoto', () => {
    const denials = findHistoricalDenials(
      'Il registro delle strade è vuoto e quello delle ferrovie non registra una sola linea: è un problema di esistenza. '
      + 'Aeroporti: nessuno registrato. Nessuna base aerea registrata.',
    );
    expect(denials).toHaveLength(4);
    expect(findHistoricalDenials('La rete autostradale esiste: 6.400 km, da potenziare.')).toEqual([]);
  });

  it('non espone come entità reali le infrastrutture derivate dalla capacità nazionale', () => {
    const facts = {
      ports: { label: 'Porti posseduti', rawValue: ['derived-port-udine', 'derived-port-roma'], sourceRef: 'infrastructure.ports' },
      factories: { label: 'Fabbriche possedute', rawValue: ['factory-milano'], sourceRef: 'infrastructure.factories' },
      population: { label: 'Popolazione', rawValue: 57_000_000, sourceRef: 'worldState.accounts.ITA.population' },
    };
    const filtered = stripDerivedInfrastructureFacts(facts as any);
    expect(filtered.ports).toBeUndefined();
    expect(filtered.factories).toBeDefined();
    expect(filtered.population).toBeDefined();
  });
});
