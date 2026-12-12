import { describe, it, expect } from 'vitest';
import { classifyDispatch, dispatchCategoryLabel } from './dispatchCategory';

describe('classifyDispatch', () => {
  it('riconosce una notizia di scontro armato', () => {
    expect(classifyDispatch('Terza battaglia di Kharkiv', 'Le truppe aprono un varco sul fronte.').key).toBe('war');
    expect(classifyDispatch('La flotta giapponese bombarda le isole').key).toBe('war');
  });

  it('riconosce diplomazia ed economia senza confonderle', () => {
    expect(classifyDispatch('Vertice di Ginevra', 'Le delegazioni firmano un trattato di non aggressione.').key).toBe('diplomacy');
    expect(classifyDispatch('Il marco perde valore', 'L’inflazione erode il bilancio industriale.').key).toBe('economy');
  });

  it('considera anche il dettaglio del dispaccio', () => {
    expect(classifyDispatch('Comunicato del governo', 'Il ministro degli esteri apre un negoziato.').key).toBe('diplomacy');
  });

  it('ricade sulla politica per i testi generici', () => {
    expect(classifyDispatch('Un nuovo gabinetto entra in carica').key).toBe('politics');
    expect(classifyDispatch('').key).toBe('politics');
    expect(dispatchCategoryLabel('war')).toBe('Scontri');
  });

  it('riconosce le notizie di servizio come Amministrazione (§11.3)', () => {
    // Sono i dispacci che il motore compone in `dispatchComposer.ts`: devono
    // restare distinguibili da una svolta politica (§11.3 della SPEC).
    expect(classifyDispatch('Il Tesoro rifinanzia il debito in scadenza nel 2029').key).toBe('administration');
    expect(classifyDispatch('Si esaurisce il giacimento di oil').key).toBe('administration');
    expect(classifyDispatch('Carenza di carburante: la produzione rallenta').key).toBe('administration');
  });

  it('una vera svolta politica NON diventa amministrazione', () => {
    // Guardia contro un pattern troppo largo: la parola «governo» compare in
    // entrambe le famiglie, ma un cambio di regime resta politica.
    expect(classifyDispatch('Un colpo di Stato rovescia la monarchia').key).toBe('politics');
    expect(classifyDispatch('Il parlamento approva la nuova costituzione').key).toBe('politics');
    // E una battaglia resta uno scontro, non un fatto di logistica.
    expect(classifyDispatch('Offensiva sul fronte orientale').key).toBe('war');
  });
});

describe('classifyDispatch — bilancio economico vs resoconto di vittime', () => {
  it('conferma Economia per un titolo di bilancio in disavanzo anche se il corpo nomina guerra e truppe', () => {
    expect(classifyDispatch(
      'Bilancio 2000 in disavanzo',
      'Le truppe restano al fronte e la guerra assorbe nuove spese.',
    ).key).toBe('economy');
    expect(classifyDispatch(
      'Bilancio statale in avanzo',
      'Il ministero della guerra annuncia tagli alle truppe.',
    ).key).toBe('economy');
  });

  it('riconosce il bollettino canonico del quadro dei conti come Economia anche col corpo di guerra', () => {
    expect(classifyDispatch(
      'Il quadro dei conti del periodo',
      'Le truppe restano al fronte e la guerra assorbe nuove spese.',
    ).key).toBe('economy');
    expect(classifyDispatch(
      'Il bilancio del periodo chiude in avanzo',
      'La spesa militare scende e le truppe rientrano.',
    ).key).toBe('economy');
  });

  it('un resoconto puro di vittime resta Scontri anche se il corpo parla di spese', () => {
    expect(classifyDispatch(
      'Bilancio delle vittime',
      'Le spese per i feriti e i caduti pesano sul periodo.',
    ).key).toBe('war');
    expect(classifyDispatch(
      'Il conto dei caduti',
      'Le perdite sono accertate e i feriti restano in cura.',
    ).key).toBe('war');
  });

  it('non trasforma un resoconto di scontri con bilancio delle vittime in Economia', () => {
    expect(classifyDispatch(
      'Battaglia di Kursk',
      'Il bilancio delle vittime è pesante: 20.000 caduti sul fronte.',
    ).key).toBe('war');
    expect(classifyDispatch(
      'Bilancio delle vittime',
      'Le truppe contano 20.000 caduti e migliaia di feriti.',
    ).key).toBe('war');
  });

  it('un calo di gettito è un fatto fiscale, non un resoconto di vittime', () => {
    // «perdite» da sola non basta: «perdite di gettito» sono entrate mancanti.
    expect(classifyDispatch('Bilancio in disavanzo: perdite di gettito').key).toBe('economy');
    expect(classifyDispatch(
      'Bilancio in disavanzo: perdite di gettito',
      'Le entrate calano e le spese restano al fronte.',
    ).key).toBe('economy');
    // Anche senza il sostantivo «bilancio» nel titolo la perdita fiscale resta
    // Economia, non scivola in Scontri per la parola «perdite».
    expect(classifyDispatch('Perdite di gettito nel bilancio 2000').key).toBe('economy');
  });

  it('lascia il rifinanziamento del Tesoro nella categoria di servizio', () => {
    expect(classifyDispatch(
      'Il Tesoro rifinanzia il bilancio del debito in scadenza nel 2029',
      'L’onere resta nel bilancio degli anni successivi.',
    ).key).toBe('administration');
    expect(classifyDispatch(
      'Il Tesoro rifinanzia una tranche di debito in scadenza',
      'Il titolo giunge a scadenza e viene rifinanziato al tasso corrente.',
    ).key).toBe('administration');
  });

  it('mantiene le altre categorie e il fallback generico', () => {
    expect(classifyDispatch('Trattato di pace', 'Le delegazioni firmano un accordo.').key).toBe('diplomacy');
    expect(classifyDispatch('Nuova legge sulla scuola', 'Il parlamento approva la riforma.').key).toBe('society');
    expect(classifyDispatch('Nota della redazione').key).toBe('politics');
  });
});
