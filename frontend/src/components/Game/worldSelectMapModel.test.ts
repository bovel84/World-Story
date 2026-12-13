import { describe, expect, it } from 'vitest';
import { resolveSelectMapCountry } from './worldSelectMapModel';

/**
 * C — mappa di scelta del paese.
 *
 * Il server pubblica i nomi canonici in `template.countries`; la mappa
 * geografica porta invece le etichette Natural Earth (in russo/inglese) e i
 * codici moderni. Nella sola selezione di uno scenario con registro:
 *  - il nome del server vince sul tooltip della mappa;
 *  - un codice moderno ritirato (es. MNE) non è una nuova nazione: mappa
 *    sull'owner storico e mostra il nome di quello;
 *  - fuori da quel template non esistono sinonimi globali.
 */
describe('resolveSelectMapCountry — nomi del server e codici ritirati', () => {
  it('il nome canonico del server vince sul nome interno/inglese della mappa', () => {
    const view = resolveSelectMapCountry(
      { code: 'ITA', name: 'Италия', nameEn: 'Italy' },
      { availableCodes: ['ITA'], countryNames: { ITA: 'Repubblica Italiana' } },
    );
    expect(view.name).toBe('Repubblica Italiana');
  });

  it('senza nome del server mantiene il ripiego storico (nameEn tradotto)', () => {
    expect(resolveSelectMapCountry({ code: 'ITA', name: 'Италия', nameEn: 'Italy' }, { availableCodes: ['ITA'] }).name)
      .toBe('Italia');
  });

  it('un codice moderno ritirato mappa sull’owner storico e non su una nuova nazione', () => {
    const view = resolveSelectMapCountry(
      { code: 'MNE', name: 'Черногория', nameEn: 'Montenegro' },
      {
        availableCodes: ['SRB', 'ITA'],
        countryNames: { SRB: 'Repubblica Federale di Jugoslavia', ITA: 'Repubblica Italiana' },
        retiredCodes: { MNE: 'SRB', KOS: 'SRB' },
      },
    );
    expect(view.polityCode).toBe('SRB');
    expect(view.name).toBe('Repubblica Federale di Jugoslavia');
    expect(view.selectable).toBe(true);
    // La mappa moderna resta la sorgente della geometria.
    expect(view.sourceCode).toBe('MNE');
  });

  it('se il nome canonico dell’owner manca, un codice ritirato non torna al nome moderno', () => {
    const view = resolveSelectMapCountry(
      { code: 'MNE', name: 'Черногория', nameEn: 'Montenegro' },
      { availableCodes: ['SRB'], retiredCodes: { MNE: 'SRB' } },
    );
    expect(view.polityCode).toBe('SRB');
    expect(view.name).toBe('SRB');
    expect(view.name).not.toBe('Montenegro');
  });

  it('un codice ritirato non usa il nome canonico del codice moderno', () => {
    const view = resolveSelectMapCountry(
      { code: 'MNE', name: 'Черногория', nameEn: 'Montenegro' },
      {
        availableCodes: ['SRB'],
        retiredCodes: { MNE: 'SRB' },
        // Anche se il server pubblicasse per errore il nome del codice moderno,
        // la geometria ritirata non può mostrarlo.
        countryNames: { MNE: 'Montenegro' },
      },
    );
    expect(view.polityCode).toBe('SRB');
    expect(view.name).toBe('SRB');
  });

  it('senza retired_codes del template il codice moderno resta se stesso: nessun sinonimo globale', () => {
    const view = resolveSelectMapCountry(
      { code: 'MNE', name: 'Черногория', nameEn: 'Montenegro' },
      { availableCodes: ['MNE'], countryNames: { MNE: 'Montenegro' } },
    );
    expect(view.polityCode).toBe('MNE');
    expect(view.name).toBe('Montenegro');
    expect(view.selectable).toBe(true);
  });

  it('un territorio non selezionabile resta non selezionabile e mostra il suo nome canonico', () => {
    const view = resolveSelectMapCountry(
      { code: 'TLS', name: 'Восточный Тимор', nameEn: 'East Timor' },
      {
        availableCodes: ['ITA', 'SRB'],
        countryNames: { TLS: 'Timor Est (Amministrazione transitoria delle Nazioni Unite)' },
      },
    );
    expect(view.polityCode).toBe('TLS');
    expect(view.selectable).toBe(false);
    expect(view.name).toBe('Timor Est (Amministrazione transitoria delle Nazioni Unite)');
  });

  it('selezionare l’owner storico evidenzia tutte le geometrie che gli appartengono', () => {
    const view = resolveSelectMapCountry(
      { code: 'KOS', name: 'Косово', nameEn: 'Kosovo' },
      {
        availableCodes: ['SRB'],
        selectedCode: 'SRB',
        retiredCodes: { KOS: 'SRB', MNE: 'SRB' },
        countryNames: { SRB: 'Repubblica Federale di Jugoslavia' },
      },
    );
    expect(view.selected).toBe(true);
  });
});
