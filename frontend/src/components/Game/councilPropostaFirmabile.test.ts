/**
 * La proposta deve arrivare FIRMABILE.
 *
 * Rilievo dell'autore (2026-12-14): «le proposte devono terminare con una
 * proposta da firmare; adesso ci vogliono troppe discussioni prima che il
 * modello generi la proposta».
 *
 * Tre invarianti:
 *  - la mossa scelta dal Consulente entra SUBITO nella Tavola, quindi nella
 *    bozza come Art. 1: si firma senza un altro giro di discussione;
 *  - la bozza segue la Tavola dopo ogni intervento, salvo che il Presidente
 *    l'abbia corretta a mano o abbia già tentato la firma (il suo testo resta);
 *  - «Prepara bozza comune» non avvia più una redazione: quando c'è una misura
 *    la bozza nasce subito dalla Tavola. Il giro dal modello resta solo come
 *    ripiego quando esistono posizioni ma nessuna misura.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  councilDraft, councilDraftRefresh, councilHasDraftableMeasure, createCouncilRoom, seedChosenRoad,
} from './councilRoom';
import { activeProposal } from './decisionWorkspace';
import type { CouncilIssue } from '../../services/api';

const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
const office = read('GovernmentOffice.tsx');

const issue: CouncilIssue = {
  id: 'issue-gerusalemme', title: 'Gerusalemme: mandato per lo statuto finale',
  question: 'Che mandato diamo al negoziato sullo statuto finale?',
  verifiedFacts: [], suggestedMinisters: ['esteri'], origin: 'advisor', sourceRefs: [], createdDate: '2000-01-01',
};
const move = {
  title: 'Capitale senza gesti',
  content: 'Mandiamo la delegazione a negoziare con l’obiettivo della sovranità su Gerusalemme Est.',
};
const room = () => createCouncilRoom({ id: 'room-g', scopeKey: 'g|b|3', initiatorMinister: 'esteri', sourceIssue: issue });

describe('la mossa scelta è subito la bozza da firmare', () => {
  it('senza mossa la Tavola non ha misure firmabili', () => {
    expect(councilHasDraftableMeasure(room())).toBe(false);
    expect(activeProposal(room().sharedBoard)).toBeNull();
  });

  it('con la mossa scelta la Tavola ha una misura PROPOSTA, non accettata', () => {
    const seeded = seedChosenRoad(room(), move, 'seed-1');
    expect(councilHasDraftableMeasure(seeded)).toBe(true);
    const measure = activeProposal(seeded.sharedBoard)!.measures.find(item => item.label === move.title)!;
    expect(measure.status).toBe('proposed');
    expect(measure.source).toBe('president');
  });

  it('la bozza è un atto leggibile con l’articolo, non un segnaposto', () => {
    const seeded = seedChosenRoad(room(), move, 'seed-1');
    const text = councilDraft(seeded, 3).text;
    expect(text).toContain('Art. 1');
    expect(text).toContain('Capitale senza gesti');
    expect(text).toContain('sovranità su Gerusalemme Est');
    expect(text).not.toContain('si definirà in seduta');
  });
});

describe('la bozza segue la Tavola finché il Presidente non la tocca', () => {
  it('dopo la semina la bozza si aggiorna dalla Tavola', () => {
    const seeded = seedChosenRoad(room(), move, 'seed-1');
    const fresh = councilDraftRefresh(seeded, null, 3);
    expect(fresh).not.toBeNull();
    expect(fresh!.text).toContain('Capitale senza gesti');
  });

  it('una bozza già allineata non viene riscritta a ogni intervento', () => {
    const seeded = seedChosenRoad(room(), move, 'seed-1');
    const current = councilDraft(seeded, 3);
    expect(councilDraftRefresh(seeded, current, 3)).toBeNull();
  });

  it('la correzione del Presidente non viene sovrascritta', () => {
    const seeded = seedChosenRoad(room(), move, 'seed-1');
    expect(councilDraftRefresh(seeded, { text: 'testo corretto dal Presidente', editedByPresident: true }, 3)).toBeNull();
  });

  it('una firma già tentata conserva il testo originale', () => {
    const seeded = seedChosenRoad(room(), move, 'seed-1');
    expect(councilDraftRefresh(seeded, { text: 'bozza in firma', signatureAttempted: true }, 3)).toBeNull();
  });

  it('senza misure firmabili non si crea una bozza vuota', () => {
    expect(councilDraftRefresh(room(), null, 3)).toBeNull();
  });
});

describe('la seduta è cablata: mossa scelta, bozza allineata, nessuna redazione in più', () => {
  it('aprire una mossa del Consulente la semina e ne ricava la bozza', () => {
    const start = office.indexOf('const openIssue =');
    const body = office.slice(start, office.indexOf('\n  };', start));
    expect(body).toContain('seedChosenRoad(room, chosenOption');
    expect(body).toContain('councilDraft(seeded');
    expect(body).toContain('signatureKey');
    // La scelta è condizionata: senza mossa scelta la stanza resta quella di prima.
    expect(body).toContain('const chosenOption = ');
  });

  it('ogni intervento riallinea la bozza dalla Tavola', () => {
    expect(office).toContain('councilDraftRefresh');
    // Il callback di avanzamento del giro riceve OGNI intervento concluso.
    const round = office.indexOf('operation.controller.signal, next => {');
    expect(round).toBeGreaterThan(-1);
    const body = office.slice(round, office.indexOf('visualSnapshot?.scopeKey', round));
    expect(body).toContain('syncDraft(next)');
  });

  it('la correzione a mano del Presidente è riconosciuta come sua', () => {
    expect(office).toContain('editedByPresident: true');
  });

  it('«Prepara bozza comune» parte dalla Tavola, prima di chiedere al modello', () => {
    const start = office.indexOf('const prepare =');
    const body = office.slice(start, office.indexOf('\n  };', start));
    const direct = body.indexOf('councilHasDraftableMeasure(activeRoom)');
    const model = body.indexOf('runRound(');
    expect(direct).toBeGreaterThan(-1);
    // Il giro dal modello resta solo come ripiego DOPO il percorso diretto.
    expect(model === -1 || model > direct).toBe(true);
  });
});
