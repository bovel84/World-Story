/**
 * World Story — mappa statica (ripiego senza WebGL)
 * =================================================
 * Disegna la geografia politica dal GeoJSON quando la mappa interattiva non può
 * partire. È un **read model**: mostra chi possiede cosa e consente di
 * selezionare una regione aprendo l'ispettore — l'unica mutazione che una mappa
 * può innescare in questo gioco.
 *
 * Non finge di essere MapLibre: niente zoom, niente layer tematici, niente
 * marker militari. Dichiara cosa manca (`webglUnavailableNotice`) invece di
 * lasciare il giocatore davanti a una schermata vuota.
 */
import React, { useMemo, useState } from 'react';
import type { Region } from '../../types';
import type { MilitaryUnitPayload } from '../../services/api';
import type { CanonicalFacilitySite } from './thematicMapModel';
import { StaticOperationalIndex, staticOperationalEntries } from './StaticOperationalIndex';
import { buildStaticMap } from './staticMapModel';
import { webglUnavailableNotice, type WebGLSupport } from './webglSupport';
import { eventCameraViewBox, regionIdsForFocus, type MapRegionFocusRequest } from './mapFocus';
import { focusViewBox } from '../Game/regionFocus';

/** A vista ampia la mappa statica resta leggibile: poche etichette, non un muro. */
const STATIC_LABEL_LIMIT = 24;

export interface StaticGeoMapProps {
  regions: readonly Region[];
  selectedRegionId?: string;
  onRegionClick?: (regionId: string) => void;
  changedRegionIds?: readonly string[];
  focusRegionRequest?: MapRegionFocusRequest | null;
  /** Inquadra senza evidenziare: il passo aperto non ha un luogo verificabile. */
  focusHighlight?: boolean;
  /** Ragione della indisponibilità: decide il messaggio, non il disegno. */
  reason?: WebGLSupport['reason'];
  /** Same canonical operational snapshot used by the interactive map. */
  militaryUnits?: readonly MilitaryUnitPayload[];
  worldFacilities?: readonly CanonicalFacilitySite[];
  playerPolityId?: string;
  onUnitClick?: (unitId: string) => void;
  /** Data del gioco: stessa regola sulla recenza/completamento della mappa. */
  currentDate?: string;
}

export const StaticGeoMap: React.FC<StaticGeoMapProps> = ({
  regions,
  selectedRegionId,
  onRegionClick,
  changedRegionIds,
  focusRegionRequest,
  focusHighlight = true,
  reason = 'context_failed',
  militaryUnits = [],
  worldFacilities = [],
  playerPolityId,
  onUnitClick,
  currentDate,
}) => {
  const [hovered, setHovered] = useState<string | null>(null);
  const operations = useMemo(() => playerPolityId
    ? staticOperationalEntries(regions, militaryUnits, worldFacilities, playerPolityId, currentDate)
    : [], [regions, militaryUnits, worldFacilities, playerPolityId, currentDate]);
  const model = useMemo(() => buildStaticMap(regions), [regions]);
  const changed = useMemo(() => new Set(changedRegionIds ?? []), [changedRegionIds]);
  const focus = useMemo(() => regionIdsForFocus(focusRegionRequest, new Map(model.paths.map(path => [path.id, path]))), [focusRegionRequest, model]);
  // L'inquadratura e la pittura sono due decisioni distinte: un passo senza
  // luogo conserva la camera e spegne bordo bianco ed etichetta di fuoco.
  const painted = useMemo(() => focusHighlight ? focus : [], [focus, focusHighlight]);
  const focused = useMemo(() => new Set(painted), [painted]);
  // A vista ampia il tetto vale anche per il focus: una sola etichetta, quella
  // della selezione reale o — se non c'è — la prima provincia messa a fuoco.
  // L'evidenziazione dei percorsi resta su tutto il focus.
  const focusLabelId = useMemo(() => painted.length
    ? model.paths.find(path => focused.has(path.id) && path.labelPoint)?.id ?? null
    : null, [painted, focused, model]);
  const viewBox = useMemo(() => focus.length ? eventCameraViewBox(focusViewBox(model.paths.map(path => ({ id: path.id, svgPath: path.path })), focus, 20), focusRegionRequest) : `0 0 ${model.width} ${model.height}`, [focus, model, focusRegionRequest]);

  if (model.paths.length === 0) {
    return (
      <div className="static-geo-map is-empty" role="status">
        <p>Mappa non disponibile: nessuna geometria disegnabile in questo mondo.</p>
      </div>
    );
  }

  return (
    <div className="static-geo-map" role="group" aria-label="Mappa politica statica">
      {/* Il messaggio è `role="status"`: annuncia la degradazione senza rubare
          il fuoco, e spiega che la partita continua. */}
      <p className="static-geo-map-notice" role="status">{webglUnavailableNotice(reason)}</p>
      <svg
        className="static-geo-map-canvas"
        viewBox={viewBox}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={`Mappa politica di ${model.paths.length} province`}
      >
        {model.paths.map(entry => {
          const isSelected = entry.id === selectedRegionId || focused.has(entry.id);
          const isChanged = changed.has(entry.id);
          return (
            <path
              key={entry.id}
              d={entry.path}
              fill={entry.color}
              fillOpacity={isSelected || hovered === entry.id ? 1 : 0.82}
              stroke={isSelected ? '#ffffff' : isChanged ? '#f0c419' : '#0a0a0f'}
              strokeWidth={isSelected ? 2 : isChanged ? 1.2 : 0.5}
              tabIndex={onRegionClick ? 0 : -1}
              role={onRegionClick ? 'button' : undefined}
              aria-label={`${entry.displayName} — ${entry.owner}`}
              onMouseEnter={() => setHovered(entry.id)}
              onMouseLeave={() => setHovered(null)}
              onClick={() => onRegionClick?.(entry.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onRegionClick?.(entry.id);
                }
              }}
            >
              <title>{`${entry.displayName} — ${entry.owner}`}</title>
            </path>
          );
        })}
        {model.paths.map(entry => {
          const selected = entry.id === selectedRegionId;
          // La soglia vale per le etichette ordinarie. Oltre il tetto resta la
          // selezione reale; senza selezione, al massimo una provincia a fuoco.
          const show = model.paths.length <= STATIC_LABEL_LIMIT
            || selected
            || (!selectedRegionId && entry.id === focusLabelId);
          if (!show || !entry.labelPoint) return null;
          return (
            <text
              key={`label:${entry.id}`}
              className="static-geo-map-label"
              data-static-region-label={entry.id}
              x={entry.labelPoint[0]}
              y={entry.labelPoint[1]}
              textAnchor="middle"
              aria-hidden="true"
            >{entry.displayName}</text>
          );
        })}
      </svg>
      <StaticOperationalIndex entries={operations} onRegionClick={onRegionClick} onUnitClick={onUnitClick} />
      {model.skipped > 0 && (
        <p className="static-geo-map-skipped" role="note">
          {model.skipped} {model.skipped === 1 ? 'provincia non disegnata' : 'province non disegnate'}: geometria illeggibile.
        </p>
      )}
    </div>
  );
};

export default StaticGeoMap;
