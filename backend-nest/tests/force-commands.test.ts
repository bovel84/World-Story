import { describe, expect, it } from 'vitest';
import { forceActSentences, looksLikeForceOrder, isForceStateQuestion, parseForceIntent, italianNumber, equipmentRequests } from '../src/core/simulation/ForceCommands';

describe('ForceCommands — la lingua dell’ordine diventa operazione', () => {
  it('1: una domanda di stato non è un ordine e non crea proposte', () => {
    expect(isForceStateQuestion('Quanti uomini ho in armi, quanta riserva e quanti carri in deposito?')).toBe(true);
    expect(parseForceIntent('Quanti uomini ho in armi?')).toBeNull();
    expect(isForceStateQuestion('Dove sono i reparti e quanti aeromobili ho?')).toBe(true);
    expect(parseForceIntent('Rinforza la 1ª Brigata con 2.000 uomini')).not.toBeNull();
  });

  it('2: nuova divisione con uomini, pezzi e provincia', () => {
    const intent = parseForceIntent('Crea una nuova divisione con 18.000 uomini, 12.000 fucili e 60 carri a Milano');
    expect(intent).toEqual({
      kind: 'create', men: 18_000, place: 'Milano',
      equipment: [{ name: 'fucili', quantity: 12_000 }, { name: 'carri', quantity: 60 }],
    });
  });

  it('3: divisione senza nome resta senza nome; il nome si legge se c’è', () => {
    expect(parseForceIntent('Costituisci una divisione con 5.000 uomini dalla riserva')).toMatchObject({ kind: 'create', men: 5_000 });
    expect(parseForceIntent('Crea una divisione chiamata «Alpina» con 5.000 uomini')).toMatchObject({ kind: 'create', name: 'Alpina' });
  });

  it('4: concentra tutte le forze in una divisione', () => {
    expect(parseForceIntent('Concentra tutte le forze terrestri in un’unica divisione')).toEqual({ kind: 'mergeAll' });
    expect(parseForceIntent('Unifica tutti i reparti')).toEqual({ kind: 'mergeAll' });
  });

  it('5: dividila in due, con o senza quantità', () => {
    expect(parseForceIntent('Dividila in due parti uguali', { lastUnit: 'Divisione Milano' }))
      .toMatchObject({ kind: 'split', unit: 'Divisione Milano', parts: 2 });
    expect(parseForceIntent('Dividi la 1ª Brigata in due con 4.000 uomini')).toMatchObject({ kind: 'split', unit: '1ª Brigata', parts: 2, men: 4_000 });
  });

  it('6: sciogli, sposta, fondi', () => {
    expect(parseForceIntent('Sciogli la 2ª Brigata')).toMatchObject({ kind: 'dissolve', unit: '2ª Brigata' });
    expect(parseForceIntent('Scioglila', { lastUnit: '2ª Brigata' })).toMatchObject({ kind: 'dissolve', unit: '2ª Brigata' });
    expect(parseForceIntent('Sposta la 1ª Brigata a Milano')).toMatchObject({ kind: 'move', unit: '1ª Brigata', place: 'Milano', equipment: [] });
    expect(parseForceIntent('Sposta la 1ª Brigata a Milano e 100 fucili dal deposito')).toMatchObject({ kind: 'move', unit: '1ª Brigata', place: 'Milano', equipment: [{ name: 'fucili', quantity: 100 }] });
    expect(parseForceIntent('Fondi la 2ª Brigata nella 1ª Brigata')).toMatchObject({ kind: 'merge', from: '2ª Brigata', into: '1ª Brigata' });
  });

  it('7: produci/importa con quantità', () => {
    expect(parseForceIntent('Produci 100 fucili')).toEqual({ kind: 'produce', mode: 'build', equipment: 'fucili', quantity: 100 });
    expect(parseForceIntent('Importa 24 carri')).toEqual({ kind: 'produce', mode: 'buy', equipment: 'carri', quantity: 24 });
  });

  it('8: richiama e rinforza con uomini', () => {
    expect(parseForceIntent('Richiama 100.000 uomini dal bacino')).toEqual({ kind: 'recall', men: 100_000 });
    expect(parseForceIntent('Rinforza la 1ª Brigata con 2.000 uomini')).toMatchObject({ kind: 'reinforce', unit: '1ª Brigata', men: 2_000 });
  });

  it('9: numeri italiani e unità di misura', () => {
    expect(italianNumber('45.000')).toBe(45_000);
    expect(italianNumber('1.234,5')).toBe(1_235);
    expect(equipmentRequests('5.000 fucili e 30 carri')).toEqual([
      { name: 'fucili', quantity: 5_000 }, { name: 'carri', quantity: 30 },
    ]);
  });

  it('10: una frase senza verbo operativo non è un ordine', () => {
    expect(parseForceIntent('La situazione al confine è tesa')).toBeNull();
    expect(parseForceIntent('Il ministro riferisce che mancano fucili')).toBeNull();
  });

  it('11: «subito» non è il nome della divisione', () => {
    expect(parseForceIntent('Crea subito una divisione con 5.000 uomini a Milano')).toMatchObject({ kind: 'create', men: 5_000, place: 'Milano' });
    expect(parseForceIntent('Crea subito una divisione con 5.000 uomini a Milano')).not.toMatchObject({ name: 'subito' });
  });

  it('12: fusione con elenco e nome condiviso («1ª e 2ª Brigata»)', () => {
    expect(parseForceIntent('Fondi 1ª e 2ª Brigata')).toEqual({ kind: 'mergeMany', units: ['1ª Brigata', '2ª Brigata'] });
    expect(parseForceIntent('Fondi 1ª, 2ª e 3ª Brigata nella 4ª Brigata di fanteria')).toEqual({
      kind: 'mergeMany', units: ['1ª Brigata', '2ª Brigata', '3ª Brigata'], into: '4ª Brigata di fanteria',
    });
    expect(parseForceIntent('Fondi la 1ª Brigata corazzata nella 2ª Brigata corazzata')).toEqual({ kind: 'merge', from: '1ª Brigata corazzata', into: '2ª Brigata corazzata' });
    expect(parseForceIntent('Fondi tutte le brigate in una divisione')).toEqual({ kind: 'mergeAll' });
  });

  it('13: atto in prosa con testo incollato e intestazione', () => {
    const act = 'Riorganizzazione della forza terrestre\n\nArt. 1\nFusione 1ª e 2ª Brigata corazzata inDivisione Torino.\n\nProponenti: Ministro della Guerra';
    expect(forceActSentences(act)).toEqual(['Riorganizzazione della forza terrestre', 'Fusione 1ª e 2ª Brigata corazzata inDivisione Torino.']);
    expect(parseForceIntent(forceActSentences(act)[1])).toEqual({ kind: 'mergeMany', units: ['1ª Brigata corazzata', '2ª Brigata corazzata'], into: 'Divisione Torino' });
    expect(looksLikeForceOrder(act)).toBe(true);
    expect(looksLikeForceOrder('Sciogliere il Consiglio comunale di Roma')).toBe(false);
  });

  it('14: il costo dichiarato nell’atto di richiamo è letto con i decimali', () => {
    expect(parseForceIntent('Richiama 100.000 uomini dal bacino (costo 0,192 mld, effetto immediato).')).toEqual({ kind: 'recall', men: 100_000, costMld: 0.192 });
  });

  it('15: niente falsi ordini — atti politici e citazioni restano narrativi', () => {
    expect(looksLikeForceOrder('Fusione delle aziende di Stato in una nuova formazione societaria')).toBe(false);
    expect(looksLikeForceOrder('Si crea un’unità operativa per la protezione civile')).toBe(false);
    expect(parseForceIntent('L’atto richiama la legge 5/1990 e l’unità competente')).toBeNull();
  });

  it('16: «Rinomina «X» in «Y»» è un ordine di forza (nome modificabile nell’atto)', () => {
    expect(parseForceIntent('Rinomina «5ª Brigata di fanteria» in «5ª Divisione di fanteria».')).toEqual({
      kind: 'rename', from: '5ª Brigata di fanteria', into: '5ª Divisione di fanteria',
    });
    expect(looksLikeForceOrder('Rinomina «5ª Brigata di fanteria» in «5ª Divisione di fanteria».')).toBe(true);
  });
});
