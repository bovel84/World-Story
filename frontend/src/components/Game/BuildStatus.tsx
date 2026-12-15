/**
 * Voce discreta «Versione» (Task A).
 * ==================================
 * Vive in fondo alla copertina, chiusa per default: non ruba spazio alla CTA.
 * Apre un riepilogo verificabile con ID/data della **bundle** e dell'**API**,
 * distinti, più lo stato di allineamento. Non fa richieste finché non viene
 * aperta e non inventa nulla se `/api/health` non risponde o non pubblica i
 * campi: lo dichiara.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  buildStatus,
  embeddedBuild,
  formatBuildDate,
  type BuildStatusView,
} from '../../buildMetadata';
import { healthApi } from '../../services/api';

export interface BuildStatusPanelProps {
  view: BuildStatusView;
  /** Notifica l'apertura/chiusura del disclosure (per caricare i dati). */
  onOpenChange?: (open: boolean) => void;
}

function BuildDate({ value }: { value: string | null }) {
  const formatted = formatBuildDate(value);
  return formatted ? <span className="build-status-date"> · {formatted}</span> : null;
}

/** Presentazione pura: nessuna fetch, nessuno stato. */
export function BuildStatusPanel({ view, onOpenChange }: BuildStatusPanelProps) {
  const frontendId = view.frontend.id === 'unknown' ? 'sconosciuta' : view.frontend.id;
  return (
    <details className="build-status" onToggle={(event) => onOpenChange?.(event.currentTarget.open)}>
      <summary className="build-status-summary">Versione</summary>
      <dl className="build-status-list">
        <div className="build-status-row">
          <dt>Interfaccia</dt>
          <dd>
            <span className="build-status-id">{frontendId}</span>
            <BuildDate value={view.frontend.builtAt} />
          </dd>
        </div>
        <div className="build-status-row">
          <dt>API</dt>
          <dd>
            {view.api ? (
              <>
                <span className="build-status-id">{view.api.backend ?? 'sconosciuta'}</span>
                <BuildDate value={view.api.backendAt} />
                {view.api.frontend && (
                  <span className="build-status-served"> (frontend servito: {view.api.frontend})</span>
                )}
              </>
            ) : (
              <span className="build-status-id">sconosciuta</span>
            )}
          </dd>
        </div>
        <div className="build-status-row">
          <dt>Stato</dt>
          <dd data-build-alignment={view.alignment}>
            <strong className="build-status-label">{view.label}</strong>
            <span className="build-status-detail"> — {view.detail}</span>
          </dd>
        </div>
      </dl>
    </details>
  );
}

export interface BuildStatusProps {
  /** Iniettabile nei test; default: `GET /api/health`. */
  loadHealth?: () => Promise<unknown>;
}

/**
 * Contenitore: interroga `/api/health` appena la copertina è visibile, così
 * quando si apre il pannello l'allineamento è già verificato; riprova
 * all'apertura se la verifica non era riuscita. Un timeout esplicito evita
 * che il pannello resti per sempre su «verifica in corso».
 */
export function BuildStatus({ loadHealth }: BuildStatusProps = {}) {
  const frontend = useMemo(() => embeddedBuild(), []);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<BuildStatusView | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // All'apertura si aggiorna sempre (una verifica vecchia non è una prova).
    if (!open && attempt > 0) return;
    let alive = true;
    const load = loadHealth ?? (() => healthApi.check());
    load()
      .then((payload) => {
        if (alive) setView(buildStatus(frontend, payload));
      })
      .catch(() => {
        if (alive) setView(buildStatus(frontend, null));
      });
    return () => {
      alive = false;
    };
  }, [open, attempt, frontend, loadHealth]);

  const retry = () => {
    setView(null);
    setAttempt(value => value + 1);
  };

  const shown: BuildStatusView = view ?? {
    frontend,
    api: null,
    alignment: 'unknown',
    label: 'verifica in corso',
    detail: 'Interrogazione di /api/health.',
  };

  return (
    <div className="build-status-wrap">
      <BuildStatusPanel view={shown} onOpenChange={openNow => { setOpen(openNow); if (openNow) setAttempt(value => value + 1); }} />
      {open && view && view.alignment !== 'match' && (
        <button type="button" className="build-status-retry" onClick={retry}>Riprova verifica</button>
      )}
    </div>
  );
}
