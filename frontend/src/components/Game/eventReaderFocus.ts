import type { MapRegionFocusRequest } from '../Map/mapFocus';
import {
  resolveEventLocation,
  type EventLocation,
  type EventLocationEvent,
  type EventLocationIndex,
} from './eventLocation';

/**
 * B1 — proprietà del focus del lettore.
 * ====================================
 * Regole (spec «Mappa — opere leggibili ed eventi nel luogo giusto»):
 *  - solo il lettore **visibile** possiede la mappa; teaser del feed e lettore
 *    chiuso non ricentrano nulla;
 *  - ogni passo aperto è una richiesta distinta anche a parità di revisione o
 *    di geografia (due eventi consecutivi non sono lo stesso comando);
 *  - un evento senza luogo verificabile non inventa un bersaglio e non
 *    conserva l'evidenziazione del passo precedente (l'inquadratura sì);
 *  - ogni comando conservato vale solo nel suo mondo/ramo/snapshot: un
 *    ripristino non eredita l'inquadratura della fotografia precedente;
 *  - alla chiusura resta l'ultima inquadratura del lettore: nessun vecchio
 *    comando manuale viene reinstaurato dalla sola chiusura;
 *  - il focus esplicito altrove (ispettore, scheda di governo, «Mostra sulla
 *    mappa», ricentro della patria a fine turno) resta un comando dell'utente.
 */

/** Identità monotona del passo aperto; `requestId` non torna mai indietro. */
export interface ReaderFocusIdentity { key: string; requestId: number }

/** Un passo del lettore si identifica con run + evento, mai con la revisione. */
export function readerFocusKey(
  visible: boolean,
  simulationId: string | null | undefined,
  eventId: string | null | undefined,
): string | null {
  if (!visible || !eventId) return null;
  return `${simulationId ?? ''}:${eventId}`;
}

/** Stesso passo ⇒ stessa identità; nuovo passo ⇒ nuovo `requestId`. */
export function nextFocusIdentity(previous: ReaderFocusIdentity | null, key: string | null): ReaderFocusIdentity {
  if (!key) return previous ?? { key: '', requestId: 0 };
  if (previous && previous.key === key) return previous;
  return { key, requestId: (previous?.requestId ?? 0) + 1 };
}

export interface ReaderEvent extends EventLocationEvent { id: string }

/**
 * Tutto ciò che descrive la pagina aperta, senza dire chi possiede la mappa:
 * la visibilità del dialog è una decisione separata (`displayedMapFocus`), così
 * chiudere e riaprire non cambia identità né inquadratura.
 */
export interface ReaderPageInput {
  simulationId?: string | null;
  event: ReaderEvent | null | undefined;
  index: EventLocationIndex;
  /** Identità del passo, da `nextFocusIdentity`. */
  requestId: number;
  scopeKey?: string;
  /** Regione-patria del giocatore: inquadratura di ripiego senza luogo. */
  homelandRegionId?: string | null;
}

export interface ReaderPageDecision {
  /** Chiave del passo aperto; `null` quando non esiste una pagina. */
  key: string | null;
  location: EventLocation | null;
  request: MapRegionFocusRequest | null;
}

/** Inquadratura dell'evento aperto: solo regioni verificate, nessun attore. */
export function describeReaderPage({
  simulationId, event, index, requestId, scopeKey, homelandRegionId,
}: ReaderPageInput): ReaderPageDecision {
  const key = readerFocusKey(Boolean(event), simulationId, event?.id);
  if (!key || !event) return { key: null, location: null, request: null };
  const location = resolveEventLocation(event, index);
  // Prova del 13/12 — senza luogo verificabile la mappa non resta sul luogo
  // del passo precedente (Berna mostrata su Israele): torna sulla patria.
  if (!location) {
    return {
      key, location: null,
      request: homelandRegionId
        ? { regionId: homelandRegionId, presentation: 'event', homeland: true, requestId, ...(scopeKey ? { scopeKey } : {}) }
        : null,
    };
  }
  return {
    key,
    location,
    request: {
      regionIds: location.regionIds,
      ...(location.center ? { center: location.center } : {}),
      presentation: 'event',
      requestId,
      ...(scopeKey ? { scopeKey } : {}),
    },
  };
}

export interface DisplayedFocusInput {
  /** Il lettore visibile possiede la mappa. */
  readerVisible: boolean;
  /** Richiesta derivata dall'evento aperto (anche quando il lettore è chiuso). */
  readerRequest: MapRegionFocusRequest | null;
  /** Comando esplicito dell'utente (ispettore, governo, patria a fine turno). */
  manualRequest: MapRegionFocusRequest | null;
  /** Ultima inquadratura del lettore: resta dopo la chiusura, senza ricentrare. */
  retainedRequest: MapRegionFocusRequest | null;
  /** Scope dei comandi manuali: anche un cambio di data/revisione li invalida. */
  scopeKey?: string;
  /** Il lettore invece avanza fra checkpoint dello stesso run. */
  readerScopeKey?: string;
}

/**
 * La mappa riceve **un solo** comando: lettore visibile, poi utente, poi resto.
 * Ogni comando vale solo nel suo scope: un'inquadratura conservata non
 * attraversa un ripristino di mondo/ramo/snapshot.
 */
export function displayedMapFocus({
  readerVisible, readerRequest, manualRequest, retainedRequest, scopeKey, readerScopeKey = scopeKey,
}: DisplayedFocusInput): MapRegionFocusRequest | null {
  const retained = retainedRequest?.scopeKey === readerScopeKey ? retainedRequest : null;
  if (readerVisible) return readerRequest?.scopeKey === readerScopeKey && readerRequest ? readerRequest : retained;
  return manualRequest?.scopeKey === scopeKey && manualRequest ? manualRequest : retained;
}

/**
 * L'inquadratura e la pittura sono decisioni distinte: un passo aperto **senza
 * luogo verificabile** conserva la camera ma spegne l'evidenziazione del passo
 * precedente. Un comando manuale dell'utente, invece, resta un comando pieno e
 * viene evidenziato come sempre.
 */
export function displayedFocusHighlights(input: DisplayedFocusInput): boolean {
  const { readerVisible, readerRequest, manualRequest, scopeKey, readerScopeKey = scopeKey } = input;
  if (!displayedMapFocus(input)) return false;
  if (!readerVisible && manualRequest && manualRequest.scopeKey === scopeKey) return true;
  // La patria di ripiego è un'inquadratura, non il luogo dell'evento.
  if (readerRequest?.homeland) return false;
  // Dopo la chiusura la pittura segue l'ultima pagina descritta, non la
  // richiesta conservata: un passo senza luogo non torna acceso.
  return Boolean(readerRequest && readerRequest.scopeKey === readerScopeKey);
}
