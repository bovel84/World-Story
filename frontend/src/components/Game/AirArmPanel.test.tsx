/**
 * P1 Forze — Aeronautica: resa e accessibilità (Task F2)
 * ====================================================
 * La scheda deve essere leggibile da tastiera e da screen reader: tabella con
 * intestazioni di colonna e di riga, didascalia nascosta, nota collegata. Non
 * deve contenere pulsanti o azioni finte: il motore non le supporta.
 *
 * Il test è **statico** (nessun browser): verifica la struttura HTML e la
 * presenza della regola responsive nel foglio di stile. La prova 390/1280 è
 * rimandata al browser E2E quando l'ambiente lo consente.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AirArmPanel } from './AirArmPanel';
import type { AirArmView } from './airArm';
import { ObjectsBoard } from './ObjectsBoard';
import type { ArsenalResponse } from '../../services/api';

const view: AirArmView = {
  items: [
    { id: 'caccia_3', label: 'Caccia di 3ª generazione', category: 'Aerei da combattimento', total: 22, inDepot: 18, assigned: 4 },
    { id: 'aew', label: 'Aerei AEW&C', category: 'ISR', total: 2, inDepot: 2, assigned: 0 },
  ],
  total: 24,
  inDepot: 20,
  assigned: 4,
  hasSplit: true,
  legacyAssigned: true,
  note: '4 aeromobili risultano assegnati a reparti di terra da un salvataggio precedente: restano dove sono e non vengono copiati.',
};

describe('Forze F2 — Aeronautica accessibile', () => {
  it('rende una tabella con intestazioni, didascalia e nota; nessuna azione finta', () => {
    const html = renderToStaticMarkup(AirArmPanel({ view }));
    expect(html).toContain('aria-labelledby="air-arm-title"');
    expect(html).toContain('id="air-arm-note"');
    expect(html).toContain('<table');
    expect(html).toContain('class="visually-hidden"');
    expect(html).toContain('scope="col"');
    expect(html).toContain('scope="row"');
    expect(html).toContain('Totale aeromobili');
    expect(html).toContain('In deposito');
    expect(html).toContain('A terra');
    expect(html).toContain('18');
    expect(html).toContain('22');
    expect(html).toContain('assegnati a reparti di terra');
    expect(html).not.toContain('<button');
    expect(html).not.toMatch(/Addestra|Riorganizza|Arruola|Smantella/);
    // Nessun dato inventato di squadriglie, personale o spesa.
    expect(html).not.toMatch(/squadrigl|personale|spesa/i);
  });

  it('senza separazione deposito/assegnato non mostra colonne indovinate', () => {
    const html = renderToStaticMarkup(AirArmPanel({
      view: { ...view, hasSplit: false, inDepot: null, assigned: null, legacyAssigned: false, note: 'Il payload non separa deposito e assegnazioni: la scheda mostra solo il totale nazionale.' },
    }));
    expect(html).not.toContain('>Deposito<');
    expect(html).not.toContain('>A terra<');
    expect(html).toContain('Totale');
    expect(html).toContain('non separa deposito');
  });

  it('la scheda compare come settore dentro Forze, senza un sesto modulo', () => {
    const picture = {
      counts: {}, conventions: [], chains: [], objects: [],
    };
    const arsenal = {
      epochLabel: 'Era moderna',
      objects: picture,
      industrialCapacity: { total: 0, used: 0, free: 0, blocked: false, saturated: false, utilizationPct: 0 },
      capacity: { factories: 0, ports: 0, universities: 0 },
      catalog: [
        { id: 'caccia_3', name: 'Caccia di 3ª generazione', domain: 'aria', category: 'Aerei da combattimento' },
        { id: 'aew', name: 'Aerei AEW&C', domain: 'aria', category: 'ISR' },
      ],
      units: { caccia_3: 22, aew: 2 }, stockpile: { caccia_3: 18, aew: 2 }, assigned: { caccia_3: 4 },
    } as unknown as ArsenalResponse;
    const html = renderToStaticMarkup(<ObjectsBoard arsenal={arsenal} />);
    expect(html).toContain('Aeronautica');
    expect(html).toContain('Apri il dettaglio');
    expect(html).not.toContain('Apri 2 oggetti');
    // La tile non apre un modulo separato: resta dentro la sala Forze.
    expect(html).toContain('obj-board');
  });

  it('il foglio di stile ha la regola mobile per la tabella dell’Aeronautica', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../../index.css'), 'utf8');
    expect(css).toContain('.air-arm-table');
    expect(css).toContain('.air-arm-table-wrap');
    const mobile = css.slice(css.indexOf('@media (max-width: 640px)'));
    expect(mobile).toContain('.air-arm-table th');
  });
});
