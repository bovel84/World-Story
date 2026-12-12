/**
 * Task C round 2 — proprietà dei flag di lavoro dell'avanzamento.
 *
 * I flag (`loading`, `isProcessingTurn`, fase del job) sono globali, ma il
 * diritto di spegnerli è di **una sola operazione**: quella che li ha accesi.
 * Questi test usano lo store vero e la sequenza reale degli eventi —
 * richiesta appesa, sostituzione della partita, risposte fuori ordine.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { useAdvanceLatchStore } from './advanceLatch';

const lifeA = 'game-1|branch-a|1';
const lifeB = 'game-1|branch-a|2';

beforeEach(() => {
  useAdvanceLatchStore.setState({ seq: 0, owner: null });
});

describe('advanceLatch — chi possiede i flag di lavoro', () => {
  it('la risposta vecchia di un salto appeso spegne comunque i propri flag', () => {
    const stale = useAdvanceLatchStore.getState().claim(lifeA);
    // Sostituzione esplicita della partita mentre la richiesta è appesa:
    // nessuno ha ancora acceso i flag nuovi.
    useAdvanceLatchStore.getState().releaseForForeignLifecycle(lifeB);

    // La risposta arriva dopo l'invalidazione: i flag erano suoi, li spegne.
    expect(useAdvanceLatchStore.getState().owner).toBeNull();
    expect(useAdvanceLatchStore.getState().release(stale)).toBe(false);
  });

  it('la risposta del salto vecchio non spegne l’avanzamento nuovo', () => {
    const stale = useAdvanceLatchStore.getState().claim(lifeA);
    const fresh = useAdvanceLatchStore.getState().claim(lifeB);

    // `release` del vecchio è un no-op: i flag ora sono del nuovo.
    expect(useAdvanceLatchStore.getState().release(stale)).toBe(false);
    expect(useAdvanceLatchStore.getState().owner).toEqual({ id: fresh, lifecycle: lifeB });

    // Il nuovo, quando finisce, li spegne davvero.
    expect(useAdvanceLatchStore.getState().release(fresh)).toBe(true);
    expect(useAdvanceLatchStore.getState().owner).toBeNull();
  });

  it('la sostituzione della partita libera i flag della vita precedente, non quelli della corrente', () => {
    useAdvanceLatchStore.getState().claim(lifeA);
    expect(useAdvanceLatchStore.getState().releaseForForeignLifecycle(lifeB)).toBe(true);
    expect(useAdvanceLatchStore.getState().owner).toBeNull();

    // Stessa vita: nessuna pulizia, i flag restano dell'operazione in corso.
    const current = useAdvanceLatchStore.getState().claim(lifeB);
    expect(useAdvanceLatchStore.getState().releaseForForeignLifecycle(lifeB)).toBe(false);
    expect(useAdvanceLatchStore.getState().owner).toEqual({ id: current, lifecycle: lifeB });
    expect(useAdvanceLatchStore.getState().release(current)).toBe(true);
  });

  it('un doppio rilascio non spegne i flag di un’operazione successiva', () => {
    const first = useAdvanceLatchStore.getState().claim(lifeA);
    expect(useAdvanceLatchStore.getState().release(first)).toBe(true);
    const second = useAdvanceLatchStore.getState().claim(lifeA);
    expect(useAdvanceLatchStore.getState().release(first)).toBe(false);
    expect(useAdvanceLatchStore.getState().owner).toEqual({ id: second, lifecycle: lifeA });
  });
});
