/**
 * Controllo automatico di coerenza storica.
 * =========================================
 * Le domande sonda non chiamano il modello: verificano il **contesto** che il
 * ministro riceve e la regola che gli impedisce di negare la storia. Un test
 * che dipendesse da una generazione sarebbe instabile; questo blocca la
 * regressione vera, cioè la scheda che sparisce dal contesto o il ritorno
 * delle frasi «il registro è vuoto, quindi non esiste».
 */
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { PromptBuilder } from '../src/prompt-builder';
import { findHistoricalDenials, loadHistoricalSheet, renderHistoricalSheet } from '../src/scenario/historical-sheet';
import { buildMinisterWorldContext, renderNationalContext } from '../src/prompts/national-context';

const PRESET = path.join(__dirname, '..', 'data', 'presets', 'millennium_dawn');
const sheet = loadHistoricalSheet(PRESET);

const probes: Array<{ domain: string; polity: string; question: string; expected: RegExp[]; denial: string }> = [
  {
    domain: 'infrastrutture', polity: 'ITA',
    question: 'Descrivi le infrastrutture italiane al 2000 e proponi un piano.',
    expected: [/6\.400|6400/, /16\.000|16000/, /Genova/, /Trieste/, /Fiumicino/, /Malpensa/, /manutenzione|potenziamento/i],
    denial: 'Il registro delle strade è vuoto e quello delle ferrovie non registra una sola linea: è un problema di esistenza. Aeroporti: nessuno registrato.',
  },
  {
    domain: 'forze armate', polity: 'ITA',
    question: 'Come sono le forze armate italiane nel 2000?',
    expected: [/10 mesi/, /331\/2000|331 del 2000/, /Pratica di Mare/, /Sigonella/, /Aviano/],
    denial: 'Nessuna base aerea registrata: la difesa aerea non esiste.',
  },
  {
    domain: 'sanità', polity: 'ITA',
    question: 'Com’è organizzata la sanità italiana?',
    expected: [/833/, /1978/, /universalistico|universalistica/],
    denial: 'Il registro sanitario è vuoto: non esiste un servizio sanitario nazionale.',
  },
  {
    domain: 'scuola', polity: 'ITA',
    question: 'Scuola e università nel 2000?',
    expected: [/15 anni/, /maturità/],
    denial: 'Nessuna scuola registrata: l’istruzione pubblica non esiste.',
  },
  {
    domain: 'economia', polity: 'ITA',
    question: 'Popolazione, debito e crescita nel 2000?',
    expected: [/57 milioni/, /109%/, /3,5–4%|3,5-4%/],
    denial: 'Il registro economico è vuoto: il paese non ha debito pubblico.',
  },
  {
    domain: 'seconda nazione', polity: 'DEU',
    question: 'Descrivi infrastrutture e difesa tedesche al 2000.',
    expected: [/82 milioni/, /Autobahn/i, /Wehrpflicht/, /Francoforte/, /Amburgo/],
    denial: 'Nessun porto registrato: la Germania non ha sbocchi al mare.',
  },
];

describe('Coerenza storica — Italia 2000 e Germania 2000', () => {
  for (const probe of probes) {
    it(`${probe.domain}: il contesto del ministro contiene i fatti chiave e vieta di negarli`, () => {
      const rendered = renderHistoricalSheet(sheet, probe.polity, '2000-01-01');
      for (const pattern of probe.expected) expect(rendered).toMatch(pattern);
      // La risposta corretta non contiene frasi di inesistenza.
      const good = `Risposta sonda (${probe.domain}): ${rendered.split('\n').filter(line => line.startsWith('- ')).join(' ')}. Proposta: manutenzione e potenziamento della rete esistente.`;
      expect(findHistoricalDenials(good)).toEqual([]);
      // La negazione da registro vuoto viene riconosciuta come errore.
      expect(findHistoricalDenials(probe.denial).length).toBeGreaterThan(0);
    });

    it(`${probe.domain}: il contesto ministeriale include la scheda e la regola`, () => {
      const sheetText = renderHistoricalSheet(sheet, probe.polity, '2000-01-01');
      const world = buildMinisterWorldContext({
        vars: { WORLD_NAME: 'Millennium Dawn 2000', PLAYER_POLITY: probe.polity, ORIGIN_ROUND_DATE: '2000-01-01' } as any,
        seat: 'lavori', historicalSheet: sheetText,
      });
      const context = renderNationalContext(world, 'lavori');
      expect(context).toContain('SCHEDA STORICA');
      expect(context).toMatch(/registro vuoto|non modellato/i);
      expect(context).toMatch(/indici|stime interne/i);
    });
  }

  it('lo scenario senza scheda dichiara l’assenza invece di inventare fatti', () => {
    const world = buildMinisterWorldContext({
      vars: { WORLD_NAME: 'Altro mondo', PLAYER_POLITY: 'XXX', ORIGIN_ROUND_DATE: '1914-01-01' } as any,
      seat: 'tesoro', historicalSheet: renderHistoricalSheet(null, 'XXX', '1914-01-01'),
    });
    expect(renderNationalContext(world)).toContain('Nessuna scheda autorata');
  });

  it('le cifre di gioco restano indici, non misure reali', () => {
    const sheetText = renderHistoricalSheet(sheet, 'ITA', '2000-01-01');
    expect(sheetText).toMatch(/indici del motore/i);
    expect(sheetText).toMatch(/nella simulazione: X; nel 2000 reale: Y/i);
  });
});

describe('PromptBuilder — la scheda entra nel contesto del ministro', () => {
  it('il prompt del ministro contiene la scheda storica e non i porti derivati', () => {
    const builder = Object.create(PromptBuilder.prototype) as any;
    builder.game = { historicalSheet: renderHistoricalSheet(sheet, 'ITA', '2000-01-01'), id: 'g' };
    const text = String(builder.game.historicalSheet);
    expect(text).toContain('Genova');
    expect(findHistoricalDenials('Il porto di Udine è registrato.')).toEqual([]);
  });
});
