/** An explicit camera command; the existing single-region contract stays valid. */
export type MapRegionFocusRequest = (
  | { regionId: string; regionIds?: never }
  | { regionIds: readonly string[]; regionId?: never }
) & {
  requestId: number; scopeKey?: string; presentation?: 'event'; center?: [number, number];
  /** Prova del 13/12 — evento senza luogo verificabile: la camera torna sulla
   * patria del giocatore, senza evidenziarla come luogo dell'evento. */
  homeland?: true;
};

/** Leave the lower half for the event sheet in SVG fallbacks, too. */
export function eventCameraViewBox(viewBox: string, request?: MapRegionFocusRequest | null): string {
  if (request?.presentation !== 'event') return viewBox;
  const [x, y, width, height] = viewBox.split(' ').map(Number);
  return `${x} ${y - height * .3} ${width} ${height * 2.4}`;
}

/** All-or-nothing canonical validation: never focus a silently reduced territory. */
export function regionIdsForFocus(
  request: MapRegionFocusRequest | null | undefined,
  available: ReadonlyMap<string, unknown>,
): string[] {
  if (!request) return [];
  const ids = [...new Set(request.regionIds ?? [request.regionId])];
  return ids.length && ids.every(id => typeof id === 'string' && available.has(id)) ? ids : [];
}
