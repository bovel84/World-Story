/**
 * World Story — Task C round 2: proprietà dei flag di lavoro
 * =========================================================
 * `loading`, `isProcessingTurn` e la fase del job sono flag **globali**: li
 * alza chi avvia un avanzamento, ma il diritto di spegnerli non può dipendere
 * dal solo «il comando è ancora corrente». Quella guardia, secca, lascia i
 * flag accesi per sempre quando la partita viene sostituita (load, restore,
 * rewind, uscita al menu) mentre la richiesta è appesa: il `finally` del
 * tentativo vecchio vede il token invalidato e non spegne nulla.
 *
 * Qui vive la sola decisione: ogni avanzamento **possiede** i flag che ha
 * acceso (`claim` → id) e solo lui può spegnerli (`release`). Una risposta
 * vecchia non cancella quindi l'avanzamento più nuovo; e la sostituzione
 * esplicita della partita libera i flag appartenenti alla vita precedente
 * (`releaseForForeignLifecycle`), così la nuova fotografia non eredita lo
 * spinner di quella abbandonata.
 *
 * Lo stato è di modulo (non un `useRef` dell'hook): la sostituzione della
 * partita può smontare e rimontare la schermata, e l'identità dell'operazione
 * deve sopravvivere al rimontaggio.
 */
import { create } from 'zustand';

export interface AdvanceLatchOwner {
  id: number;
  /** Vita della partita a cui l'operazione appartiene. */
  lifecycle: string;
}

interface AdvanceLatchState {
  /** Contatore monotono: nessun id viene riusato. */
  seq: number;
  owner: AdvanceLatchOwner | null;
  /** Accende i flag di lavoro e ne rivendica la proprietà. */
  claim: (lifecycle: string) => number;
  /** True se `id` possiede ancora i flag: solo il proprietario li spegne. */
  release: (id: number) => boolean;
  /** True se i flag accesi appartengono a una vita precedente della partita. */
  releaseForForeignLifecycle: (lifecycle: string) => boolean;
}

export const useAdvanceLatchStore = create<AdvanceLatchState>((set, get) => ({
  seq: 0,
  owner: null,
  claim: (lifecycle) => {
    const id = get().seq + 1;
    set({ seq: id, owner: { id, lifecycle } });
    return id;
  },
  release: (id) => {
    const owner = get().owner;
    // Un avanzamento più nuovo (o nessuno) possiede i flag: non si toccano.
    if (!owner || owner.id !== id) return false;
    set({ owner: null });
    return true;
  },
  releaseForForeignLifecycle: (lifecycle) => {
    const owner = get().owner;
    if (!owner || owner.lifecycle === lifecycle) return false;
    set({ owner: null });
    return true;
  },
}));
