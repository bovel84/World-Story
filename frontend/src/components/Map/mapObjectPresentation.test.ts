/**
 * Opere leggibili — modello puro dell'ispettore di un oggetto mappa.
 *
 * Il difetto osservato nella demo: il tocco su un'opera apriva un popup con il
 * tipo tecnico inglese (`construction_site → factory`), senza regione né stato,
 * e l'etichetta accessibile del marker era altrettanto tecnica. Inoltre il
 * motore può non pubblicare `operational`: quel silenzio non è «non operativo».
 *
 * Qui si fissa il contratto:
 *  - nome, regione e stato sempre presenti e leggibili in italiano;
 *  - «completata»/«nuovo» solo con prova **oggetto-specifica** (`completedDate`),
 *    mai perché è cambiata l'intera provincia;
 *  - nessuna percentuale di avanzamento o data inventata.
 */
import { describe, expect, it } from 'vitest';
import { buildObjectInspector, objectTypeLabel, OBJECT_TYPE_LABELS } from './mapObjectPresentation';

const construction = {
  id: 'site-1',
  type: 'construction_site',
  name: 'Nuovo porto',
  metadata: {
    plannedType: 'port',
    status: 'under_construction',
    phase: 'foundations',
    startedDate: '2026-11-20',
    expectedDate: '2027-03-01',
  },
};

const operationalFactory = {
  id: 'plant-1',
  type: 'factory',
  name: 'Zuccherificio',
  metadata: { status: 'operational' },
};

describe('Opere — etichette di tipo leggibili', () => {
  it('traduce i tipi tecnici e non lascia mai un identificatore inglese al giocatore', () => {
    expect(objectTypeLabel('factory')).toBe('Fabbrica');
    expect(objectTypeLabel('port')).toBe('Porto');
    expect(objectTypeLabel('power_plant')).toBe('Centrale elettrica');
    expect(objectTypeLabel('university')).toBe('Università e ricerca');
    expect(objectTypeLabel('infrastructure')).toBe('Lavori pubblici');
    expect(objectTypeLabel('construction_site')).toBe('Cantiere');
    expect(objectTypeLabel('naval_base')).toBe('Base navale');
    // Sinonimi legacy dell'infrastruttura: nessuno diventa «non classificata».
    expect(objectTypeLabel('construction')).toBe('Cantiere');
    expect(objectTypeLabel('powerplant')).toBe('Centrale elettrica');
    expect(objectTypeLabel('railway')).toBe('Ferrovia');
    expect(objectTypeLabel('hospital')).toBe('Ospedale');
    // Ripiego neutro: un tipo sconosciuto non diventa una città né stampa l'id.
    expect(objectTypeLabel('kind_inesistente')).toBe('Opera non classificata');
    expect(objectTypeLabel('ft_mystery')).toBe('Opera non classificata');
    expect(OBJECT_TYPE_LABELS.construction_site).not.toContain('_');
  });

  it('conosce i codici reali del catalogo impianti del motore (ft_*), senza indovinare', () => {
    // I cataloghi di scenario pubblicano `ft_*`; un tipo noto non può
    // diventare «Opera non classificata» solo perché è tecnico.
    expect(objectTypeLabel('ft_road')).toBe('Strada');
    expect(objectTypeLabel('ft_university')).toBe('Università e ricerca');
    expect(objectTypeLabel('ft_power')).toBe('Centrale elettrica');
    expect(objectTypeLabel('ft_mine')).toBe('Miniera');
    expect(objectTypeLabel('ft_foundry')).toBe('Altoforno');
    expect(objectTypeLabel('ft_hospital')).toBe('Ospedale');
    expect(objectTypeLabel('ft_fortification')).toBe('Fortificazione');
    // Il tipo previsto di un cantiere usa lo stesso vocabolario.
    const model = buildObjectInspector({
      id: 'site-ft', type: 'construction_site', name: 'Nuova strada',
      metadata: { plannedType: 'ft_road' },
    }, { regionName: 'Lombardia' });
    expect(model.plannedLabel).toBe('Strada');
  });
});

describe('Opere — ispettore onesto di un cantiere', () => {
  const model = buildObjectInspector(construction, {
    displayName: 'Nuovo porto',
    regionName: 'Sardegna',
    currentDate: '2026-12-12',
  });

  it('dice nome, regione, stato e tipo previsto', () => {
    expect(model).toMatchObject({
      name: 'Nuovo porto',
      regionName: 'Sardegna',
      typeLabel: 'Cantiere',
      plannedLabel: 'Porto',
      state: 'Cantiere aperto',
      stateKind: 'in_progress',
    });
    expect(model.accessibleLabel).toBe(
      'Nuovo porto — Sardegna · Cantiere aperto · previsto: Porto',
    );
  });

  it('porta solo le righe pubblicate dall’oggetto, senza «Stato» duplicato', () => {
    expect(model.rows).toContainEqual({ label: 'Fase', value: 'Fondazioni' });
    expect(model.rows).toContainEqual({ label: 'Avvio', value: '20 nov 2026' });
    expect(model.rows).toContainEqual({ label: 'Previsione (non garantita)', value: '1 mar 2027' });
    expect(model.rows.some(row => row.label === 'Stato')).toBe(false);
    expect(model.rows.some(row => /percent|%/i.test(row.value))).toBe(false);
  });

  it('un cantiere sospeso lo dice, non finge avanzamento', () => {
    const paused = buildObjectInspector(
      { ...construction, metadata: { ...construction.metadata, status: 'paused' } },
      { regionName: 'Sardegna' },
    );
    expect(paused.state).toBe('Lavori sospesi');
    expect(paused.stateKind).toBe('in_progress');
  });

  it('un cantiere legacy (`construction`) resta in preparazione, non un’opera attiva', () => {
    const model = buildObjectInspector({
      id: 'legacy-site', type: 'construction', name: 'Lavori pubblici',
      metadata: { startedDate: '2026-12-01' },
    }, { regionName: 'Lombardia', currentDate: '2026-12-12' });
    expect(model).toMatchObject({ typeLabel: 'Cantiere', state: 'Cantiere aperto', stateKind: 'in_progress' });
    expect(model.change).toEqual({ kind: 'in_progress', date: '2026-12-01' });
  });

  it('una mobilitazione in formazione non diventa un reparto operativo', () => {
    const model = buildObjectInspector({
      id: 'leva-1', type: 'mobilization', name: 'Leva di fanteria',
      metadata: { plannedType: 'battalion' },
    }, { regionName: 'Lombardia' });
    expect(model).toMatchObject({
      typeLabel: 'Mobilitazione', plannedLabel: 'Battaglione',
      state: 'In formazione', stateKind: 'in_progress',
    });
  });
});

describe('Opere — stato esistente e prove oggetto-specifiche', () => {
  it('un’opera senza stato pubblicato è «esistente», mai «operativa» per deduzione', () => {
    const model = buildObjectInspector({ id: 'f', type: 'factory', name: 'Fabbrica' }, {
      regionName: 'Lombardia', currentDate: '2026-12-12',
    });
    expect(model.state).toBe('Opera esistente');
    expect(model.stateKind).toBe('existing');
    expect(model.completedDate).toBeNull();
    expect(model.change).toBeNull();
  });

  it('lo stato operativo si mostra solo quando l’oggetto lo pubblica', () => {
    const model = buildObjectInspector(operationalFactory, {
      regionName: 'Lombardia', currentDate: '2026-12-12',
    });
    expect(model.state).toBe('Opera esistente e operativa');
    expect(model.stateKind).toBe('existing');
  });

  it('una provincia cambiata non basta: senza prova sull’oggetto nessun «nuovo/completato»', () => {
    // L’ispettore non accetta `changedRegionIds`: non esiste un input dal quale
    // dedurre un cambiamento dell’oggetto. Questa è la garanzia strutturale.
    const model = buildObjectInspector(operationalFactory, { regionName: 'Lombardia' });
    expect(model.change).toBeNull();
    expect(model.accessibleLabel).not.toMatch(/nuov|completat/i);
  });

  it('la data di completamento è una prova oggetto-specifica e resta nel popup', () => {
    const model = buildObjectInspector({
      ...operationalFactory,
      metadata: { status: 'operational', phase: 'completed', completedDate: '2026-12-01' },
    }, { regionName: 'Lombardia', currentDate: '2026-12-12' });
    expect(model.completedDate).toBe('2026-12-01');
    expect(model.state).toBe('Completata il 1 dic 2026');
    expect(model.stateKind).toBe('completed');
    expect(model.rows).toContainEqual({ label: 'Completata', value: '1 dic 2026' });
    // Recente: l’evidenza può decorare il marker.
    expect(model.change).toEqual({ kind: 'completed', date: '2026-12-01' });
    expect(model.accessibleLabel).toContain('Completata il 1 dic 2026');
  });

  it('un completamento vecchio resta un fatto, ma non è più «nuovo»', () => {
    const model = buildObjectInspector({
      ...operationalFactory,
      metadata: { status: 'operational', completedDate: '2025-01-10' },
    }, { regionName: 'Lombardia', currentDate: '2026-12-12', completionWindowDays: 30 });
    expect(model.stateKind).toBe('completed');
    expect(model.state).toContain('Completata il');
    expect(model.change).toBeNull();
  });

  it('senza data corrente non si dichiara «nuovo»: manca la prova di recenza', () => {
    const model = buildObjectInspector({
      ...operationalFactory,
      metadata: { status: 'operational', completedDate: '2026-12-01' },
    }, { regionName: 'Lombardia' });
    expect(model.stateKind).toBe('completed');
    expect(model.change).toBeNull();
  });

  it('una data futura o illeggibile non viene usata per decorare il marker', () => {
    for (const completedDate of ['2027-06-01', '2026-02-31', 'presto', 42]) {
      const model = buildObjectInspector({
        ...operationalFactory, metadata: { status: 'operational', completedDate },
      }, { regionName: 'Lombardia', currentDate: '2026-12-12' });
      expect(model.change).toBeNull();
    }
    expect(buildObjectInspector({
      ...operationalFactory, metadata: { status: 'operational', completedDate: '2027-06-01' },
    }, { regionName: 'Lombardia', currentDate: '2026-12-12' }).completedDate).toBeNull();
  });

  it('una città non riceve stato né tipo industriale', () => {
    const model = buildObjectInspector({ id: 'c', type: 'city', name: 'Roma', pop: 4.2 }, {
      displayName: 'Roma', regionName: 'Lazio', currentDate: '2026-12-12',
    });
    expect(model).toMatchObject({ typeLabel: 'Città', state: '', stateKind: 'existing', change: null });
    expect(model.accessibleLabel).toBe('Roma — Lazio');
    expect(model.rows).toEqual([]);
  });
});
