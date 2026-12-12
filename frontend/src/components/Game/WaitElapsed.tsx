/**
 * WaitElapsed — tempo trascorso onesto durante un'attesa reale.
 * ============================================================
 * Mostra solo il tempo effettivamente passato dall'inizio dell'operazione:
 * nessuna percentuale, nessun traguardo simulato, nessuna richiesta di rete e
 * nessun retry. Il timer si aggiorna ogni secondo (ben entro i cinque secondi
 * richiesti) e non produce annunci per ogni tick: `role="timer"` con
 * `aria-live="off"` è consultabile ma non parla.
 *
 * Il conteggio riparte da zero quando il componente viene smontato o quando
 * cambia `operationKey`: una nuova operazione non eredita il tempo della
 * precedente. Se l'operazione è già iniziata altrove (per esempio il giocatore
 * ha lasciato e riaperto la chat), `startedAt` conserva il suo inizio reale.
 */
import { useEffect, useRef, useState } from 'react';
import { formatElapsed } from './waitFeedback';

export interface WaitElapsedProps {
  /** Identità dell'operazione in corso: cambiarla azzera il conteggio. */
  operationKey?: string | number;
  /** Istante reale (ms) in cui l'operazione è iniziata, se già noto. */
  startedAt?: number;
  className?: string;
}

const TICK_MS = 1_000;

function elapsedSince(startedAt: number): number {
  return Math.max(0, Date.now() - startedAt);
}

export function WaitElapsed({ operationKey, startedAt, className }: WaitElapsedProps) {
  const knownStart = typeof startedAt === 'number' && Number.isFinite(startedAt);
  const startedAtRef = useRef(knownStart ? startedAt! : Date.now());
  const [elapsedMs, setElapsedMs] = useState(() => elapsedSince(startedAtRef.current));

  useEffect(() => {
    // `startedAt` può arrivare dallo stato dell'operazione e resta stabile tra
    // i render: un rimontaggio riprende il tempo reale invece di azzerarlo.
    startedAtRef.current = typeof startedAt === 'number' && Number.isFinite(startedAt)
      ? startedAt
      : Date.now();
    const tick = () => setElapsedMs(elapsedSince(startedAtRef.current));
    tick();
    const timer = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(timer);
  }, [operationKey, startedAt]);

  return (
    <span
      className={'wait-elapsed' + (className ? ` ${className}` : '')}
      role="timer"
      aria-live="off"
      data-wait-elapsed
    >
      Tempo trascorso: {formatElapsed(elapsedMs)}
    </span>
  );
}

export default WaitElapsed;
