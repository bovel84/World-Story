/**
 * World Story — Map View Component
 * ============================
* Mappa interattiva con regioni SVG, zoom e pan.
 */

import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import type { Region, MapObject } from '../../types';
import type { MapLayer } from './mapModel';
import { eventCameraViewBox, regionIdsForFocus, type MapRegionFocusRequest } from './mapFocus';
import { focusViewBox } from '../Game/regionFocus';
import { visibleMapObject } from './militaryMapModel';
import { buildObjectInspector } from './mapObjectPresentation';
import { workPresentationForObject } from './workPresentation';
import { displayPlaceName, displayPolityName } from '../../utils/displayNames';

interface MapViewProps {
  regions: Region[];
  selectedRegionId?: string;
  onRegionClick?: (regionId: string) => void;
  changedRegionIds?: string[];
  width?: number;
  height?: number;
  /** MAP P3 — il fallback SVG supporta solo le viste di base. */
  activeLayer?: MapLayer;
  focusRegionRequest?: MapRegionFocusRequest | null;
  /** Inquadra senza evidenziare: il passo aperto non ha un luogo verificabile. */
  focusHighlight?: boolean;
  /** Data del gioco: la recenza dell'opera non è dedotta dal lotto. */
  currentDate?: string;
}

/** Viste che richiedono geometria GeoJSON/MapLibre per la resa tematica piena. */
const ADVANCED_SVG_LAYERS = new Set<MapLayer>(['military', 'economy', 'resources', 'infrastructure', 'diplomacy']);

export const MapView: React.FC<MapViewProps> = ({
  regions,
  selectedRegionId,
  onRegionClick,
  changedRegionIds = [],
  width = 2000,
  height = 1500,
  activeLayer = 'political',
  focusRegionRequest,
  focusHighlight = true,
  currentDate,
}) => {
  const [hoveredRegion, setHoveredRegion] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });

  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [dismissedFocus, setDismissedFocus] = useState<MapRegionFocusRequest | null | undefined>(null);
  const focusIds = useMemo(() => regionIdsForFocus(focusRegionRequest, new Map(regions.filter(region => region.svgPath).map(region => [region.id, region]))), [regions, focusRegionRequest]);
  // La camera segue la richiesta; l'evidenza (glow, bordo, etichetta di fuoco)
  // può essere sospesa senza cambiare identità della richiesta: nessun salto.
  const paintedIds = useMemo(() => (focusHighlight ? focusIds : []), [focusHighlight, focusIds]);
  const focused = useMemo(() => new Set(paintedIds), [paintedIds]);
  const viewBox = useMemo(() => focusIds.length && focusRegionRequest !== dismissedFocus
    ? eventCameraViewBox(focusViewBox(regions, focusIds, 40), focusRegionRequest) : `0 0 ${width} ${height}`, [regions, focusIds, focusRegionRequest, dismissedFocus, width, height]);
  useEffect(() => { if (focusRegionRequest) { setZoom(1); setPan({ x: 0, y: 0 }); } }, [focusRegionRequest]);

  // Gestore zoom con la rotella del mouse
  const handleWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? 0.9 : 1.1;
    setZoom(prev => Math.max(0.2, Math.min(5, prev * delta)));
  }, []);

  // Gestore inizio trascinamento
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button === 0) { // Left click
      setIsDragging(true);
      setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
    }
  }, [pan]);

  // Gestore trascinamento
  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (isDragging) {
      setPan({
        x: e.clientX - dragStart.x,
        y: e.clientY - dragStart.y,
      });
    }
  }, [isDragging, dragStart]);

  // Gestore fine trascinamento
  const handleMouseUp = useCallback(() => {
    setIsDragging(false);
  }, []);

  // Gestore clic sulla regione
  const handleRegionClick = (regionId: string) => {
    if (onRegionClick && !isDragging) {
      onRegionClick(regionId);
    }
  };

  // Reset zoom
  const resetView = () => {
    setDismissedFocus(focusRegionRequest);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Ingrandisci/riduci
  const zoomIn = () => setZoom(prev => Math.min(5, prev * 1.2));
  const zoomOut = () => setZoom(prev => Math.max(0.2, prev * 0.8));

  // Collect all objects from all regions for rendering on top.
  // Gli oggetti possono avere coordinate reali lat/lng (città del registro) o
  // legacy x/y SVG. Per quelli con solo lat/lng convertiamo nello spazio SVG
  // (proiezione equirettangolare, coerente con il viewBox 2000x1500) così
  // restano ancorati alla mappa e scalano con zoom/schermo.
  // Drag e hover aggiornano spesso il componente: coordinate e centroidi
  // dipendono dalle geometrie, non dalla posizione del puntatore.
  const centroids = useMemo(
    () => new Map(regions.map(region => [region.id, getCentroid(region.svgPath || '')])),
    [regions],
  );
  const allObjects = useMemo(() => regions.flatMap(r => (r.objects || []).filter(o => visibleMapObject(o, r.id)).map(o => {
    const country = String(r.flag || r.owner || '').toUpperCase();
    if (o.x !== undefined && o.y !== undefined) return { ...o, __country: country, __regionName: r.name };
    if (typeof o.lat === 'number' && typeof o.lng === 'number') {
      return {
        ...o,
        __country: country,
        __regionName: r.name,
        x: ((o.lng + 180) / 360) * width,
        y: ((90 - o.lat) / 180) * height,
      };
    }
    return null;
  }).filter((o): o is MapObject & { __country: string; __regionName: string } => !!o)), [regions, width, height]);

  // Render dell'oggetto (always on top)
  const renderObject = (obj: MapObject & { __country?: string; __regionName?: string }, regionColor?: string) => {
    // Un solo catalogo per tutti i renderer: il cantiere mostra il glifo di
    // ciò che diventa, un tipo non pubblicato resta neutro (mai un puntino
    // bianco che sulla carta chiara sembrerebbe una città).
    const icon = workPresentationForObject(obj);
    const borderColor = regionColor || icon.color;
    const label = displayPlaceName(obj.name, obj.__country);
    // Stesso modello della mappa interattiva: nome, luogo e stato leggibili
    // anche nel ripiego SVG (tooltip nativo del <title>).
    const inspector = buildObjectInspector(obj, {
      displayName: label,
      regionName: displayPlaceName(obj.__regionName || '', obj.__country),
      currentDate,
    });
    const inProgress = obj.type === 'construction_site' || obj.type === 'construction' || obj.type === 'mobilization';
    const dash = inProgress ? '3 2' : undefined;

    return (
      <g key={obj.id} transform={`translate(${obj.x}, ${obj.y})`} opacity={inProgress ? 0.8 : 1}>
        <title>{inspector.accessibleLabel}</title>
        {/* Glow effect */}
        {icon.shape !== 'letter' && (
          <circle r={icon.size + 4} fill={icon.color} fillOpacity={0.3} />
        )}

        {/* Letter-based city marker (like paxhistoria) */}
        {icon.shape === 'letter' && (
          <>
            {/* White circle with colored border */}
            <circle r={icon.size} fill="#ffffff" stroke={borderColor} strokeWidth={3} />
            {/* Letter inside */}
            <text
              x={0}
              y={1}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize={12}
              fontWeight="bold"
              fill={borderColor}
            >
              {label.charAt(0).toUpperCase()}
            </text>
          </>
        )}

        {/* Regular shapes (not letter) */}
        {icon.shape !== 'letter' && (
          <>
            {/* White outline for visibility */}
            <circle r={icon.size + 1} fill="none" stroke="#ffffff" strokeWidth={2.5} />

            {icon.shape === 'circle' && (
              <circle r={icon.size} fill={icon.color} stroke="#ffffff" strokeWidth={2} strokeDasharray={dash} />
            )}
            {icon.shape === 'rect' && (
              <rect x={-icon.size/2} y={-icon.size/2} width={icon.size} height={icon.size}
                fill={icon.color} stroke="#ffffff" strokeWidth={2} rx={2} strokeDasharray={dash} />
            )}
            {icon.shape === 'triangle' && (
              <polygon points={`0,-${icon.size} ${icon.size},${icon.size} -${icon.size},${icon.size}`}
                fill={icon.color} stroke="#ffffff" strokeWidth={2} strokeDasharray={dash} />
            )}
          </>
        )}

        {/* Label with background for visibility */}
        {obj.name && icon.shape !== 'letter' && (
          <g>
            <rect x={-40} y={icon.size + 2} width={80} height={14} fill="#000" fillOpacity={0.7} rx={3} />
            <text y={icon.size + 12} fill="#ffffff" fontSize={9}
              textAnchor="middle" fontWeight={600}>
              {label}
            </text>
          </g>
        )}
      </g>
    );
  };

  return (
    <div
      ref={containerRef}
      className="map-view-container"
      style={{
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        cursor: isDragging ? 'grabbing' : 'grab',
        background: '#0a0a12',
      }}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      data-map-layer={activeLayer}
    >
      {ADVANCED_SVG_LAYERS.has(activeLayer) && (
        <div className="map-thematic-notice" role="status" data-thematic-message>
          La vista tematica completa richiede geometrie GeoJSON/MapLibre: questo mondo usa il rendering SVG di base.
        </div>
      )}
      {/* Zoom Controls — z-index volutamente basso: gli elementi interni alla
          mappa non devono salire sopra la barra moduli (z-index 20) né rubarle
          il tocco; l'overlay di battaglia (fixed, z-index 1200) resta sopra. */}
      <div className="zoom-controls" style={{
        position: 'absolute',
        bottom: 20,
        right: 20,
        zIndex: 3,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}>
        <button onClick={zoomIn} style={zoomButtonStyle}>+</button>
        <button onClick={zoomOut} style={zoomButtonStyle}>−</button>
        <button onClick={resetView} style={zoomButtonStyle}>⟲</button>
        <div style={{...zoomButtonStyle, width: 40, fontSize: 12, cursor: 'default'}}>
          {Math.round(zoom * 100)}%
        </div>
      </div>

      {/* Mini-map indicator */}
      <div style={{
        position: 'absolute',
        top: 10,
        left: 10,
        color: '#666',
        fontSize: 11,
      }}>
        🖱️ Drag to pan • Scroll to zoom
      </div>

      <svg
        ref={svgRef}
        viewBox={viewBox}
        style={{
          width: '100%',
          height: '100%',
          transform: `scale(${zoom}) translate(${pan.x / zoom}px, ${pan.y / zoom}px)`,
          transformOrigin: 'center center',
          transition: isDragging ? 'none' : 'transform 0.1s ease-out',
        }}
      >
        {/* Background */}
        <rect x={0} y={0} width={width} height={height} fill="#0d0d14" />

        {/* Grid pattern - larger for zoomed view */}
        <pattern id="grid" width={100} height={100} patternUnits="userSpaceOnUse">
          <path d="M 100 0 L 0 0 0 100" fill="none" stroke="#1a1a28" strokeWidth={1}/>
        </pattern>
        <rect x={0} y={0} width={width} height={height} fill="url(#grid)" />

        {/* Regions */}
        {regions.map((region) => {
          const isSelected = region.id === selectedRegionId || focused.has(region.id);
          const isHovered = region.id === hoveredRegion;
          const isChanged = changedRegionIds.includes(region.id);
          // Nei mondi con poche regioni il nome è sempre utile; con molte
          // regioni (province) il nome appare solo su selezione o hover,
          // altrimenti zoomare diventa illeggibile.
          const showLabel = regions.length <= 20 || isSelected || isHovered;

          return (
            <g key={region.id}>
              {/* Glow for changed regions */}
              {isChanged && (
                <path
                  d={region.svgPath}
                  fill={region.color}
                  fillOpacity={0.5}
                  style={{ filter: 'blur(20px)', animation: 'pulse 1s ease-in-out infinite' }}
                />
              )}
              {/* Glow for selected */}
              {isSelected && (
                <path
                  d={region.svgPath}
                  fill={region.color}
                  fillOpacity={0.5}
                  style={{ filter: 'blur(15px)' }}
                />
              )}
              {region.occupation && <defs>
                <pattern id={`occupation-${encodeURIComponent(region.id)}`} width="8" height="8" patternUnits="userSpaceOnUse">
                  <rect width="8" height="8" fill={region.occupation.sovereignColor} />
                  <path d="M-1 1L1 -1M0 8L8 0M7 9L9 7" stroke={region.color} strokeWidth="3" />
                </pattern>
              </defs>}
              <path
                d={region.svgPath}
                data-region-id={region.id}
                fill={region.occupation ? `url(#occupation-${encodeURIComponent(region.id)})` : region.color}
                fillOpacity={isSelected ? 1.0 : isHovered ? 0.95 : 0.85}
                stroke={isSelected ? '#ffffff' : isHovered ? '#666666' : '#1a1a1a'}
                strokeWidth={isSelected ? 3 : isHovered ? 2 : 2}
                style={{
                  cursor: onRegionClick ? 'pointer' : 'default',
                  transition: 'all 0.15s ease',
                  filter: isSelected
                    ? 'drop-shadow(0 0 15px rgba(255,255,255,0.6))'
                    : isHovered
                      ? `drop-shadow(0 0 12px ${region.color})`
                      : 'none',
                }}
                onClick={() => handleRegionClick(region.id)}
                onMouseEnter={() => setHoveredRegion(region.id)}
                onMouseLeave={() => setHoveredRegion(null)}
              />

              {/* Region label — solo se la regione "merita" di parlare */}
              {showLabel && (
                <text
                  x={centroids.get(region.id)?.x ?? width / 2}
                  y={centroids.get(region.id)?.y ?? height / 2}
                  fill="#ffffff"
                  fontSize={18}
                  fontWeight={700}
                  textAnchor="middle"
                  pointerEvents="none"
                  style={{
                    textShadow: '0 0 10px #000, 0 0 5px #000, 1px 1px 2px #000',
                    opacity: 1,
                  }}
                >
                  {displayPlaceName(region.name, region.flag || region.owner)}
                </text>
              )}
            </g>
          );
        })}

        {/* Objects layer - always on top */}
        {allObjects.map(obj => renderObject(obj))}
      </svg>

      {/* Tooltip */}
      {hoveredRegion && (
        <div className="map-tooltip" style={tooltipStyle}>
          <strong>{(() => {
            const region = regions.find(r => r.id === hoveredRegion);
            return region ? displayPlaceName(region.name, region.flag || region.owner) : '';
          })()}</strong>
          <div style={{ fontSize: 12, color: '#aaa', marginTop: 4 }}>
            {regions.find(r => r.id === hoveredRegion)?.owner !== 'neutral' && (
              <>Proprietario: {(() => {
                const region = regions.find(r => r.id === hoveredRegion);
                return region ? displayPolityName(region.polityName || region.owner, region.owner) : '';
              })()}</>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

// Helper to get centroid of SVG path
function getCentroid(path: string): { x: number; y: number } | null {
  const nums = path.match(/-?\d+\.?\d*/g);
  if (!nums || nums.length < 2) return null;

  const points: number[] = nums.map(Number);
  let sumX = 0, sumY = 0, count = 0;

  for (let i = 0; i < points.length; i += 2) {
    sumX += points[i];
    sumY += points[i + 1] || 0;
    count++;
  }

  return count > 0 ? { x: sumX / count, y: sumY / count } : null;
}

const zoomButtonStyle: React.CSSProperties = {
  width: 36,
  height: 36,
  border: '1px solid #333',
  borderRadius: 8,
  background: '#1a1a24',
  color: '#fff',
  fontSize: 20,
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const tooltipStyle: React.CSSProperties = {
  position: 'absolute',
  top: 10,
  right: 10,
  background: 'rgba(0,0,0,0.85)',
  color: '#fff',
  padding: '10px 14px',
  borderRadius: 8,
  fontSize: 14,
  pointerEvents: 'none',
  border: '1px solid #333',
  zIndex: 3,
};

export default MapView;
