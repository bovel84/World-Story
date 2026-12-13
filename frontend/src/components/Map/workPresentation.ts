/**
 * Opere — un solo catalogo codice → presentazione
 * ===============================================
 * Lo stesso codice può arrivare dal motore (`ft_road`, `ft_power`, …), da un
 * salvataggio legacy (`factory`, `railway`, …) o dal catalogo impianti
 * (`refinery`, `coal_power_plant`, …). Se ogni renderer avesse la propria
 * tabella, lo stesso oggetto cambierebbe nome, glifo e layer passando dalla
 * mappa SVG all'indice statico. Qui vivono una volta sola:
 *
 *  - l'etichetta italiana (mai un id tecnico al giocatore);
 *  - il glifo e il colore del contatore cartografico;
 *  - la forma/ingombro del ripiego SVG legacy;
 *  - la classe di layer (`city`, `military`, `infrastructure`, `strategic`).
 *
 * Il catalogo è **esplicito**: un codice non pubblicato resta neutro, non
 * viene indovinato dal nome dell'oggetto né da una sottostringa.
 */
import type { MapObject } from '../../types';

export type WorkLayer = 'city' | 'military' | 'infrastructure' | 'strategic' | 'special';
export type WorkSvgShape = 'circle' | 'rect' | 'triangle' | 'letter';

export interface WorkPresentation {
  /** Nome italiano mostrato a giocatore, ispettore e popup. */
  label: string;
  /** Glifo monocromatico del contatore MapLibre. */
  glyph: string;
  /** Colore del contatore (stile atlante). */
  color: string;
  /** Famiglia usata da layer, filtri e ripiego statico. */
  layer: WorkLayer;
  /** Forma del marker SVG legacy: le forme storiche restano riconoscibili. */
  shape: WorkSvgShape;
  /** Ingombro di base del marker SVG legacy. */
  size: number;
}

export const WORK_PRESENTATIONS: Readonly<Record<string, WorkPresentation>> = {
  // Città e capitali — il ripiego SVG conserva il contatore con la lettera.
  city: { label: 'Città', glyph: '●', color: '#ffffff', layer: 'city', shape: 'letter', size: 14 },
  capital: { label: 'Capitale', glyph: '★', color: '#ffd700', layer: 'city', shape: 'letter', size: 14 },

  // Reparti persistenti e formazioni.
  army: { label: 'Armata', glyph: 'Ⅱ', color: '#cf433d', layer: 'military', shape: 'circle', size: 10 },
  battalion: { label: 'Battaglione', glyph: 'Ⅰ', color: '#d95a47', layer: 'military', shape: 'circle', size: 10 },
  fleet: { label: 'Flotta', glyph: '≋', color: '#3978bb', layer: 'military', shape: 'circle', size: 12 },
  missile: { label: 'Missili', glyph: '➤', color: '#d7792a', layer: 'military', shape: 'triangle', size: 10 },
  mobilization: { label: 'Mobilitazione', glyph: '↟', color: '#b56b4f', layer: 'military', shape: 'circle', size: 10 },

  // Opere civili, industriali e di servizio. I codici `ft_*` sono quelli
  // realmente pubblicati dai cataloghi di scenario.
  port: { label: 'Porto', glyph: '⚓', color: '#3978bb', layer: 'infrastructure', shape: 'rect', size: 12 },
  factory: { label: 'Fabbrica', glyph: '⚙', color: '#c68a32', layer: 'infrastructure', shape: 'rect', size: 12 },
  power_plant: { label: 'Centrale elettrica', glyph: 'ϟ', color: '#b59b3b', layer: 'infrastructure', shape: 'rect', size: 12 },
  powerplant: { label: 'Centrale elettrica', glyph: 'ϟ', color: '#b59b3b', layer: 'infrastructure', shape: 'rect', size: 12 },
  university: { label: 'Università e ricerca', glyph: '◆', color: '#8b62ad', layer: 'infrastructure', shape: 'circle', size: 10 },
  infrastructure: { label: 'Lavori pubblici', glyph: '═', color: '#9a8060', layer: 'infrastructure', shape: 'rect', size: 12 },
  construction_site: { label: 'Cantiere', glyph: '⋯', color: '#b3aa8c', layer: 'infrastructure', shape: 'rect', size: 10 },
  construction: { label: 'Cantiere', glyph: '⋯', color: '#b3aa8c', layer: 'infrastructure', shape: 'rect', size: 10 },
  exchange: { label: 'Borsa merci', glyph: '⇄', color: '#9a7b3f', layer: 'infrastructure', shape: 'rect', size: 14 },
  clearing: { label: 'Bonifica e dissodamento', glyph: '▦', color: '#7f9560', layer: 'infrastructure', shape: 'rect', size: 12 },
  airport: { label: 'Aeroporto', glyph: '✈', color: '#708aa3', layer: 'infrastructure', shape: 'triangle', size: 10 },
  airfield: { label: 'Aviosuperficie', glyph: '✈', color: '#708aa3', layer: 'infrastructure', shape: 'triangle', size: 10 },
  railway: { label: 'Ferrovia', glyph: '═', color: '#9a8060', layer: 'infrastructure', shape: 'rect', size: 12 },
  rail: { label: 'Ferrovia', glyph: '═', color: '#9a8060', layer: 'infrastructure', shape: 'rect', size: 12 },
  road: { label: 'Strada', glyph: '═', color: '#9a8060', layer: 'infrastructure', shape: 'rect', size: 12 },
  dam: { label: 'Diga', glyph: '▬', color: '#6f8f9c', layer: 'infrastructure', shape: 'rect', size: 12 },
  hospital: { label: 'Ospedale', glyph: '✚', color: '#c05050', layer: 'infrastructure', shape: 'rect', size: 11 },
  mine: { label: 'Miniera', glyph: '◈', color: '#7d7466', layer: 'infrastructure', shape: 'circle', size: 9 },

  // Codici del catalogo impianti (`simulation/facilities.json`).
  ft_mine: { label: 'Miniera', glyph: '◈', color: '#7d7466', layer: 'infrastructure', shape: 'circle', size: 9 },
  ft_foundry: { label: 'Altoforno', glyph: '⚙', color: '#c68a32', layer: 'infrastructure', shape: 'rect', size: 12 },
  ft_farm: { label: 'Fattoria', glyph: '▦', color: '#7f9560', layer: 'infrastructure', shape: 'rect', size: 12 },
  ft_works: { label: 'Officina meccanica', glyph: '⚙', color: '#c68a32', layer: 'infrastructure', shape: 'rect', size: 12 },
  ft_road: { label: 'Strada', glyph: '═', color: '#9a8060', layer: 'infrastructure', shape: 'rect', size: 12 },
  ft_school: { label: 'Scuola', glyph: '◆', color: '#8b62ad', layer: 'infrastructure', shape: 'circle', size: 10 },
  ft_university: { label: 'Università e ricerca', glyph: '◆', color: '#8b62ad', layer: 'infrastructure', shape: 'circle', size: 10 },
  ft_hospital: { label: 'Ospedale', glyph: '✚', color: '#c05050', layer: 'infrastructure', shape: 'rect', size: 11 },
  ft_bridge: { label: 'Ponte', glyph: '▬', color: '#6f8f9c', layer: 'infrastructure', shape: 'rect', size: 12 },
  ft_water: { label: 'Acquedotto', glyph: '▬', color: '#6f8f9c', layer: 'infrastructure', shape: 'rect', size: 12 },
  ft_railway: { label: 'Ferrovia', glyph: '═', color: '#9a8060', layer: 'infrastructure', shape: 'rect', size: 12 },
  ft_factory: { label: 'Fabbrica', glyph: '⚙', color: '#c68a32', layer: 'infrastructure', shape: 'rect', size: 12 },
  ft_power: { label: 'Centrale elettrica', glyph: 'ϟ', color: '#b59b3b', layer: 'infrastructure', shape: 'rect', size: 12 },
  ft_housing: { label: 'Quartiere residenziale', glyph: '▣', color: '#9a8060', layer: 'infrastructure', shape: 'rect', size: 12 },
  // Caserme, fortificazioni e basi aeree sono installazioni **strategiche**:
  // restano infrastrutture territoriali, ma come le altre installazioni sono
  // gated dal filtro unità (`STRATEGIC_OBJECT_TYPES`).
  ft_barracks: { label: 'Caserma', glyph: '■', color: '#7f8793', layer: 'strategic', shape: 'rect', size: 12 },
  ft_fortification: { label: 'Fortificazione', glyph: '⬟', color: '#85806f', layer: 'strategic', shape: 'rect', size: 12 },
  ft_port: { label: 'Porto', glyph: '⚓', color: '#3978bb', layer: 'infrastructure', shape: 'rect', size: 12 },
  ft_airfield: { label: 'Aviosuperficie', glyph: '✈', color: '#708aa3', layer: 'infrastructure', shape: 'triangle', size: 10 },
  ft_airbase: { label: 'Base aerea', glyph: '✈', color: '#708aa3', layer: 'strategic', shape: 'triangle', size: 10 },

  // Tipi del catalogo moderno già pubblicati dagli asset canonici.
  refinery: { label: 'Raffineria', glyph: '⚙', color: '#c68a32', layer: 'infrastructure', shape: 'rect', size: 12 },
  steel_plant: { label: 'Acciaieria', glyph: '⚙', color: '#c68a32', layer: 'infrastructure', shape: 'rect', size: 12 },
  coal_power_plant: { label: 'Centrale a carbone', glyph: 'ϟ', color: '#b59b3b', layer: 'infrastructure', shape: 'rect', size: 12 },
  deep_water_port: { label: 'Porto in acque profonde', glyph: '⚓', color: '#3978bb', layer: 'infrastructure', shape: 'rect', size: 12 },
  international_airport: { label: 'Aeroporto internazionale', glyph: '✈', color: '#708aa3', layer: 'infrastructure', shape: 'triangle', size: 10 },
  polytechnic_university: { label: 'Politecnico', glyph: '◆', color: '#8b62ad', layer: 'infrastructure', shape: 'circle', size: 10 },

  // Installazioni strategiche (infrastruttura gated dal filtro unità).
  base: { label: 'Base', glyph: '■', color: '#7f8793', layer: 'strategic', shape: 'rect', size: 12 },
  airbase: { label: 'Base aerea', glyph: '✈', color: '#708aa3', layer: 'strategic', shape: 'triangle', size: 10 },
  naval_base: { label: 'Base navale', glyph: '⚓', color: '#32678e', layer: 'strategic', shape: 'rect', size: 12 },
  radar: { label: 'Radar', glyph: '◎', color: '#5a9b70', layer: 'strategic', shape: 'circle', size: 8 },
  fortification: { label: 'Fortificazione', glyph: '⬟', color: '#85806f', layer: 'strategic', shape: 'rect', size: 12 },
  missile_site: { label: 'Sito missilistico', glyph: '↑', color: '#a65d36', layer: 'strategic', shape: 'triangle', size: 10 },

  // Raggruppamenti operativi: né un reparto puro né un'opera territoriale.
  grouping: { label: 'Raggruppamento', glyph: '▣', color: '#8b6f9b', layer: 'special', shape: 'circle', size: 14 },
};

/** Ripiego neutro: un codice non pubblicato non diventa una città né un'opera attiva. */
export const NEUTRAL_WORK: WorkPresentation = {
  label: 'Opera non classificata', glyph: '◇', color: '#8d939c',
  layer: 'special', shape: 'circle', size: 8,
};

export function workPresentation(code: string | null | undefined): WorkPresentation | null {
  if (!code) return null;
  return WORK_PRESENTATIONS[code] ?? null;
}

export function workTypeLabel(code: string): string {
  return workPresentation(code)?.label ?? NEUTRAL_WORK.label;
}

/** Layer di appartenenza: un codice ignoto non è mai infrastruttura. */
export function workLayer(code: string): WorkLayer {
  return workPresentation(code)?.layer ?? NEUTRAL_WORK.layer;
}

/** Opere civili/industriali che rispondono «dove sono le capacità territoriali». */
export function isInfrastructureWork(code: string): boolean {
  return workLayer(code) === 'infrastructure';
}

/** Installazioni strategiche: opere territoriali, ma gated dal filtro unità. */
export function isStrategicWork(code: string): boolean {
  return workLayer(code) === 'strategic';
}

/** Opera del territorio: infrastruttura civile oppure installazione strategica. */
export function isMapWork(code: string): boolean {
  const layer = workLayer(code);
  return layer === 'infrastructure' || layer === 'strategic';
}

export function codesForLayer(layer: WorkLayer): string[] {
  return Object.entries(WORK_PRESENTATIONS)
    .filter(([, presentation]) => presentation.layer === layer)
    .map(([code]) => code);
}

/**
 * Presentazione di un oggetto mappa. Un cantiere/mobilitazione mostra il glifo
 * di **ciò che sta diventando** (tipo previsto pubblicato), non il proprio
 * simbolo generico; la forma e l'hitbox restano quelle del catalogo.
 */
export function workPresentationForObject(
  object: Pick<MapObject, 'type'> & { metadata?: Record<string, unknown> | null },
): WorkPresentation {
  const planned = typeof object.metadata?.plannedType === 'string' ? object.metadata.plannedType : '';
  if (planned && (object.type === 'construction_site' || object.type === 'construction' || object.type === 'mobilization')) {
    const plannedPresentation = workPresentation(planned);
    if (plannedPresentation) return plannedPresentation;
  }
  return workPresentation(object.type) ?? NEUTRAL_WORK;
}
