/**
 * Audit del formato numerico nelle schermate principali: nessun decimale col
 * punto («108.7%») e nessun intero di 4–6 cifre senza separatore («7105
 * uomini»), esclusi anni (1900–2100), date e identificativi.
 */
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ForzeReceipts } from './ForzeReceipts';
import { OrderRegister } from './OrderRegister';
import { CrisisBlock } from './NationDock/widgets';
import { formatEngineProse } from '../../utils/format';

const visible = (html: string): string =>
  html.replace(/<[^>]*>/g, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/g, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, ' ')
    .replace(/\b[a-f0-9]{8,}\b/gi, ' ')
    .replace(/pax-[a-z]+-[0-9a-f-]+/gi, ' ')
    .replace(/\b[A-Z]{2,5}\b/g, ' ');

const violations = (text: string): string[] => [
  // Decimali col punto: 1–2 cifre dopo il punto (una migliaia «7.105» non lo è).
  ...(text.match(/\d+\.\d{1,2}(?!\d)/g) ?? []).map(m => `decimale col punto: ${m}`),
  ...(text.match(/(?<![\d.,])\d{4,6}(?![\d.,%])/g) ?? []).map(m => `intero senza separatore: ${m}`),
];

describe('formato numerico it-IT nelle schermate principali', () => {
  it('ricevute e registro atti: nessun numero grezzo', () => {
    const html = renderToStaticMarkup(
      <>
        <ForzeReceipts receipts={[{
          id: 'r1', gameDate: '2000-01-13', turn: 3, source: 'atto', status: 'eseguito',
          title: 'Fusione di reparti',
          summary: '«2ª Brigata corazzata» fusa in «1ª Brigata corazzata»: 7105 uomini e dotazione sommati.',
          rows: [{ label: 'Uomini in armi', before: 7105, after: 187575, unit: 'numero' }, { label: 'Tesoreria', before: 23.4, after: 23.208, unit: 'mld' }],
          costMld: 0.192, timing: 'effetto immediato', chronicledTurn: 4, createdAt: '',
        }]} />
        <OrderRegister orders={[]} nationalName="Repubblica Italiana" date="2000-01-20" scopeKey="s" receipts={[{
          id: 'r2', gameDate: '2000-01-13', turn: 3, source: 'atto', status: 'eseguito',
          title: 'Nuova divisione', summary: 'Creata «Divisione Torino»: 10.000 uomini dalla riserva.',
          rows: [{ label: 'Reparti', before: 12, after: 11, unit: 'numero' }],
          costMld: 0, timing: 'effetto immediato', chronicledTurn: 4, createdAt: '',
        }]} />
      </>,
    );
    // Il sommario della ricevuta è testo del motore: qui è grezzo, l'audit
    // guarda i numeri formattati dal componente (non il testo passato a mano).
    const formatted = renderToStaticMarkup(
      <ForzeReceipts receipts={[{
        id: 'r3', gameDate: '2000-01-13', turn: 3, source: 'atto', status: 'eseguito', title: 'Fusione di reparti',
        summary: formatEngineProse('Fusione: 7105 uomini.'),
        rows: [{ label: 'Uomini in armi', before: 7105, after: 187575, unit: 'numero' }],
        costMld: 0.192, timing: 'effetto immediato', chronicledTurn: 4, createdAt: '',
      }]} />,
    );
    expect(violations(visible(formatted))).toEqual([]);
    expect(visible(formatted)).toContain('7.105');
    expect(visible(formatted)).toContain('187.575');
    expect(visible(html)).toContain('7.105');
  });

  it('Nazione (Crisi): numeri in italiano', () => {
    const html = renderToStaticMarkup(<CrisisBlock crisis={{
      state: {
        level: 'watch', headline: 'Allarme: Insolvenza',
        summary: 'Nessuna delle tre strade del collasso è vicina: 7105 uomini.',
        risks: [{ dimension: 'insolvency', score: 42, level: 'watch', title: 'Rischio di insolvenza', detail: 'Debito e interessi.', drivers: ['debito 108.7% del PIL', 'servizio del debito 15.1% delle entrate', 'potenza militare propria 365.4'] }],
        criticalDays: {}, collapseDays: 90,
      }, finished: false,
    } as any} />);
    expect(violations(visible(html))).toEqual([]);
  });
});
