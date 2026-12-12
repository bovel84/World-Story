/**
 * World Story — A5: sequenza del ripristino di un checkpoint
 * ========================================================
 * Ripristinare un checkpoint significa **sostituire il ramo**: il futuro che
 * il giocatore stava vivendo non appartiene più alla partita. La cronaca però
 * vive di due scrittori (SSE e poll canonico) e il poll, per non perdere le
 * voci fuori pagina, conserva quelle già confermate: senza un reset esplicito
 * le notizie del ramo abbandonato restavano a schermo, e il bollettino poteva
 * riaprirsi su un evento mai vissuto.
 *
 * La sequenza giusta è quella già usata dal rewind (`resetForRewind`, che
 * azzera anteprime, coda del bollettino, memo degli annunci, archivio caldo e
 * GET in volo) ma con un vincolo d'ordine: si azzera **solo dopo** che la
 * fotografia ripristinata è diventata quella canonica del client, e **prima**
 * di ricaricare la cronaca. Su un fallimento — o su un retry dopo un
 * fallimento — la cronaca corrente resta intatta: il giocatore vede ancora il
 * ramo che aveva davanti.
 *
 * L'orchestratore è puro e riceve i passi dall'hook: così l'ordine e il
 * comportamento su errore si verificano senza un renderer DOM.
 */

export type RestoreCheckpointOutcome =
  | { status: 'restored' }
  | { status: 'failed'; error: unknown };

export interface RestoreCheckpointSteps<TRestored, TCanonical> {
  /** POST del ripristino: il server apre il ramo e restituisce l'ancora. */
  restore: () => Promise<TRestored>;
  /** GET canonica della partita: senza questa non c'è nulla da committare. */
  loadCanonical: (restored: TRestored) => Promise<TCanonical>;
  /**
   * Commit del ramo ripristinato: gioco, snapshot canonico del client e
   * invalidazione dei comandi in volo. Da qui in poi la fotografia è quella
   * nuova.
   */
  commitCanonical: (canonical: TCanonical, restored: TRestored) => void;
  /**
   * Reset completo della cronaca (lo stesso del rewind): righe, anteprime,
   * bollettino e archivio caldo. Mai un semplice `setFeedItems([])`.
   */
  resetFeed: () => void;
  /** Pausa canonica e mappa: dipendono dal ramo già committato. */
  warmBranch?: (canonical: TCanonical, restored: TRestored) => void | Promise<void>;
  /** Ricarica la cronaca dalla fotografia ripristinata. */
  reloadArchive: (canonical: TCanonical, restored: TRestored) => void | Promise<void>;
  /** Riga locale del ripristino, dopo che l'archivio è stato ricaricato. */
  recordHistory?: (restored: TRestored, canonical: TCanonical) => void;
}

/**
 * Esegue il ripristino nell'unico ordine ammesso:
 * restore → canonical → commit → **reset** → branch → reload → history.
 * Un errore in un passo precedente al commit lascia la cronaca intatta.
 */
export async function restoreCheckpointBranch<TRestored, TCanonical>(
  steps: RestoreCheckpointSteps<TRestored, TCanonical>,
): Promise<RestoreCheckpointOutcome> {
  try {
    const restored = await steps.restore();
    const canonical = await steps.loadCanonical(restored);
    steps.commitCanonical(canonical, restored);
    // Solo ora: il futuro del ramo scartato non deve sopravvivere, compreso il
    // bollettino; la ricarica qui sotto riparte da un archivio «caldo» letto.
    steps.resetFeed();
    await steps.warmBranch?.(canonical, restored);
    await steps.reloadArchive(canonical, restored);
    steps.recordHistory?.(restored, canonical);
    return { status: 'restored' };
  } catch (error) {
    return { status: 'failed', error };
  }
}
