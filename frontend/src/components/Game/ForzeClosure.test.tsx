/**
 * P1 Forze — E2: i numeri della riconciliazione arrivano davvero a schermo.
 *
 * `renderToStaticMarkup` rende il componente reale, non una funzione isolata:
 * se un conteggio non compare nel markup, il test fallisce.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ArsenalResponse, OperatingPicturePayload, OperatingReconciliationPayload } from '../../services/api';
import { ForzeClosure } from './ForzeClosure';
import { ObjectsBoard } from './ObjectsBoard';

const reconciliation: OperatingReconciliationPayload = {
  source: 'persistent',
  counts: {
    formations: 10,
    armies: 10,
    units: 2,
    fronts: 0,
    fleets: 6,
    ships: 43,
    facilities: 75,
    factories: 44,
    shipyards: 25,
    researchCenters: 6,
    mines: 1,
    constructions: 1,
  },
  personnel: {
    total: 230_000,
    land: 224_160,
    crews: 5_840,
    unattributed: 0,
    armies: 10,
    units: 2,
    unitPersonnel: 0,
  },
  spend: { total: 1.91, land: 1.86, navy: 0.05, unattributed: 0 },
  readiness: { weightedPct: 70, doctrinePct: 80, unitsCounted: 2, personnelCounted: 15_000 },
  industry: {
    totalLines: 524,
    usedLines: 0,
    freeLines: 524,
    utilizationPct: 0,
    maintenanceLines: 0,
    blocked: false,
    saturated: false,
    basis: '75 impianti censiti',
  },
  naval: {
    ships: 43,
    fleets: 6,
    maintenanceShips: 7,
    underConstruction: 2,
    maintenanceLines: 0,
  },
  notes: ['Le linee di manutenzione sono capacità di cantiere, non scafi.'],
};

const picture: OperatingPicturePayload = {
  objects: [],
  chains: [],
  counts: {},
  conventions: [],
  reconciliation,
};

/** Domanda reale: 12 linee di manutenzione dentro le 12 usate, 512 libere. */
const demandPicture: OperatingPicturePayload = {
  ...picture,
  reconciliation: {
    ...reconciliation,
    industry: {
      ...reconciliation.industry,
      usedLines: 12,
      freeLines: 512,
      utilizationPct: 2.3,
      maintenanceLines: 12,
    },
    naval: { ...reconciliation.naval, maintenanceLines: 12 },
  },
};

const legacyPicture: OperatingPicturePayload = {
  ...picture,
  reconciliation: {
    ...reconciliation,
    source: 'derived',
    personnel: { ...reconciliation.personnel, total: 224_160, land: 224_160, crews: null },
    spend: { total: 1.86, land: 1.86, navy: null, unattributed: 0 },
    naval: { ...reconciliation.naval, maintenanceShips: null },
  },
};

describe('E2 — ForzeClosure rende i conti chiusi', () => {
  it('rende uomini, spesa, prontezza, conteggi, industria e marina', () => {
    const html = renderToStaticMarkup(<ForzeClosure picture={picture} />);
    expect(html).toContain('I conti delle forze, chiusi');
    // Uomini.
    expect(html).toContain('230.000');
    expect(html).toContain('224.160');
    expect(html).toContain('5.840');
    // Spesa.
    expect(html).toContain('1,910 mld');
    expect(html).toContain('1,860 mld');
    expect(html).toContain('0,050 mld');
    // Prontezza: due misure.
    expect(html).toContain('70,0%');
    expect(html).toContain('80,0%');
    expect(html).toContain('dottrina');
    // Conteggi reali.
    expect(html).toContain('10 reparti');
    expect(html).toContain('43 scafi in 6 flotte');
    expect(html).toContain('75 impianti = 44 fabbriche + 25 cantieri + 6 centri di ricerca');
    // Industria: 524 libere, non «0%».
    expect(html).toContain('524 linee libere su 524');
    expect(html).toContain('industria inattiva, non spenta');
    expect(html).not.toContain('INDUSTRIA AL 0%');
    // Manutenzione: gli scafi in manutenzione sono uno stato osservato, non
    // una linea di capacità; senza domanda non c'è la riga di industria.
    expect(html).toContain('7 scafi in manutenzione');
  });

  it('con domanda reale mostra le 12 linee di manutenzione dentro le usate', () => {
    const html = renderToStaticMarkup(<ForzeClosure picture={demandPicture} />);
    expect(html).toContain('12 linee usate su 524');
    expect(html).toContain('Linee di manutenzione');
    expect(html).toContain('512');
    expect(html).toMatch(/concorre alle linee usate/);
  });

  it('in legacy non stampa equipaggi o navi inventate', () => {
    const html = renderToStaticMarkup(<ForzeClosure picture={legacyPicture} />);
    expect(html).toContain('Equipaggi navali');
    expect(html).toContain('non separati');
    expect(html).not.toContain('5.840');
    expect(html).toContain('Scafi in manutenzione');
    expect(html).toContain('non pubblicati');
    expect(html).toContain('Partita legacy');
  });

  it('senza riconciliazione non rende nulla', () => {
    expect(renderToStaticMarkup(<ForzeClosure picture={null} />)).toBe('');
    expect(renderToStaticMarkup(<ForzeClosure picture={{ objects: [], chains: [], counts: {}, conventions: [] }} />)).toBe('');
  });
});

const arsenal: ArsenalResponse = {
  epoch: 'moderno',
  epochLabel: 'Età contemporanea',
  objects: picture,
  industrialCapacity: {
    total: 524,
    used: 0,
    free: 524,
    utilizationPct: 0,
    blocked: false,
    saturated: false,
  },
  capacity: { factories: 44, ports: 25, universities: 6 },
} as unknown as ArsenalResponse;

describe('E2 — il riepilogo della sala operativa non dice «industria al 0%»', () => {
  it('usa le linee libere e le spiega', () => {
    const html = renderToStaticMarkup(<ObjectsBoard arsenal={arsenal} />);
    expect(html).toContain('524 linee libere su 524');
    expect(html).toContain('industria inattiva, non spenta');
    expect(html).not.toContain('industria al 0%');
  });
});
