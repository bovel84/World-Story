/**
 * Feedback veritiero delle attese — logica pura, testabile senza browser.
 * ======================================================================
 * Regole:
 *  - una percentuale esiste solo con `done` e `total` noti e finiti;
 *  - la fase mostrata è quella letterale del server, o un'etichetta neutra;
 *  - lo stato del job è tradotto solo per valori pubblici e conosciuti;
 *  - il tempo trascorso è tempo reale, mai una percentuale o un traguardo.
 */

const DEFAULT_WORLD_PHASE = 'Generazione del mondo…';

export interface WorldProgressInput {
  done?: number;
  total?: number;
  stage?: string;
}

/**
 * Traduce l'avanzamento del job mondo. `ratio: null` significa «non
 * determinato»: il loader deve restare indeterminato, non inventare 0/97%.
 */
export function worldGenerationProgress(progress: WorldProgressInput): { ratio: number | null; phase: string } {
  const done = progress.done;
  const total = progress.total;
  const known = typeof done === 'number' && Number.isFinite(done)
    && typeof total === 'number' && Number.isFinite(total) && total > 0;
  const ratio = known ? Math.min(1, Math.max(0, done / total)) : null;
  const stage = typeof progress.stage === 'string' ? progress.stage.trim() : '';
  return { ratio, phase: stage || DEFAULT_WORLD_PHASE };
}

/**
 * Fase esplicita del salto temporale dal solo stato pubblico del job.
 * Uno stato sconosciuto non produce testo: meglio tacere che fingere.
 */
export function turnJobPhase(status: string): string | null {
  switch (status) {
    case 'queued': return 'In coda: la simulazione attende l’avvio…';
    case 'running': return 'Simulazione in corso…';
    case 'completed': return 'Turno completato: lettura dell’esito…';
    default: return null;
  }
}

/** Secondi reali trascorsi; nessun arrotondamento verso l'alto. */
export function formatElapsed(ms: number): string {
  const value = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const totalSeconds = Math.floor(value / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes} min ${seconds} s` : `${seconds} s`;
}
