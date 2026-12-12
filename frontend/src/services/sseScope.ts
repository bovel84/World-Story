/**
 * World Story — proprietà di una sottoscrizione SSE
 * ================================================
 * La connessione SSE è legata al gioco e al ramo che l'ha aperta. Dopo un
 * restore il ramo cambia: un evento tardivo della connessione precedente non
 * deve riaprire notizie, lettori o pause del ramo abbandonato.
 *
 * La proprietà si misura su **gioco + ramo**, non sul run: molti eventi non
 * dichiarano un run e un run nullo non è prova di abbandono. Allo stesso modo
 * uno scope vivo non ancora inizializzato (`null`) non autorizza a scartare
 * nulla: senza prova contraria l'evento resta valido.
 */

export interface SSEScope {
  gameId: string;
  branchId: string | null;
}

export function sseScopeAllows(bound: SSEScope, live: SSEScope | null | undefined): boolean {
  if (!live) return true;
  if (bound.gameId !== live.gameId) return false;
  // Un ramo non dichiarato da una delle due parti non prova un cambio di ramo.
  if (!bound.branchId || !live.branchId) return true;
  return bound.branchId === live.branchId;
}
