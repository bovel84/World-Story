/**
* World Story — Fase 6: Landing (schermata iniziale)
 * =====================================================
* Riferimento: docs/ref/pax_home.png — cielo stellato, orizzonte del pianeta,
* grande titolo e pulsante CTA sfumato centrale.
 *
* Componente autosufficiente: carica da solo l'elenco dei salvataggi (savesApi.list),
* filtra da solo gli snapshot interni del motore (`visibleSaves`).
* Stili: fine di frontend/src/index.css, sezione «Fase 6: Landing».
 *
* DELETE SAVES HOME: da qui un salvataggio si può anche **eliminare**, con la
* stessa conferma e gli stessi messaggi dell'archivio in-game
* (`useSaveDeletion` + `SaveDeleteConfirmDialog`): un solo meccanismo.
 */

import { useEffect, useState } from 'react';
import { savesApi } from '../../services/api';
import { BuildStatus } from './BuildStatus';
import { isReservedSave } from './reservedSaves';
import { SaveDeleteConfirmDialog } from './SaveDeleteConfirmDialog';
import {
  removeSaveFromList,
  saveDeleteLabel,
  useSaveDeletion,
  visibleSaves,
  saveTitle,
  type SaveSummary,
} from './saveDeletion';

export interface LandingProps {
/** Passaggio alla creazione di una nuova partita */
  onNewGame: () => void;
  /** Apri il menu di scelta del modello IA */
  onOpenModelSettings?: () => void;
  // DISATTIVATO: editor mappe (temporaneo)
  // /** Apri l'editor di mappe */
  // onOpenEditor: () => void;
  // /** Scelta di una mappa salvata dalla sezione «Le mie mappe» */
  // onSelectMap: (map: any) => void;
  /** Continuare la partita da un salvataggio (oggetto da savesApi.list) */
  onResumeSave: (save: any) => void;
  // DISATTIVATO: editor mappe (temporaneo)
  // /** Mappe salvate dell'utente (regions: {id, path, color}[]) */
  // savedMaps: any[];
}

/** «1951-01-01» → «1 gennaio 1951» */
function formatGameDate(value?: string): string {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Data/ora del salvataggio → «12 gennaio 2025, 14:32» */
function formatSavedAt(value?: string): string {
  if (!value) return '';
  // SQLite datetime('now') salva UTC senza suffisso — lo trattiamo come UTC
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(value) ? value.replace(' ', 'T') + 'Z' : value;
  const d = new Date(normalized);
  if (isNaN(d.getTime())) return String(value);
  return d.toLocaleString('it-IT', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export interface LandingSavesGridProps {
  saves: SaveSummary[];
  onResume: (save: SaveSummary) => void;
  /** Chiede la conferma: NON cancella nulla. */
  onRequestDelete: (save: SaveSummary) => void;
  /** Id in corso di eliminazione: la card è occupata. */
  deletingId?: string | null;
}

/**
 * Griglia «Continua partita»: presentazione pura. La card offre «▶ Gioca» e —
 * per i soli salvataggi dell'utente — «Elimina», che apre la conferma condivisa
 * (doppia difesa: gli snapshot riservati non hanno pulsante e il backend li
 * rifiuta comunque).
 */
export function LandingSavesGrid({ saves, onResume, onRequestDelete, deletingId = null }: LandingSavesGridProps) {
  return (
    <div className="landing-saves-grid">
      {saves.map((save) => {
        const busy = deletingId === save.id;
        const reserved = isReservedSave(save);
        return (
          <div
            key={save.id}
            className="landing-save-card"
            data-landing-save-card={save.id}
            aria-busy={busy || undefined}
          >
            <div className="landing-save-name">{saveTitle(save)}</div>
            {(save.nation || save.scenario) && (
              <div className="landing-save-identity">
                {save.nation && <b>{save.nation}</b>}
                {save.nation && save.scenario && ' · '}
                {save.scenario}
              </div>
            )}
            <div className="landing-save-meta">
              {typeof save.current_turn === 'number' && (
                <span className="landing-save-turn">Mossa {save.current_turn}</span>
              )}
              {save.current_date && <span>{formatGameDate(save.current_date)}</span>}
            </div>
            {save.saved_at && (
              <div className="landing-save-date">Salvato: {formatSavedAt(save.saved_at)}</div>
            )}
            <button type="button" className="landing-save-play" onClick={() => onResume(save)} disabled={busy}>
              ▶ Gioca
            </button>
            {!reserved && (
              <button
                type="button"
                className="save-picker-delete landing-save-delete"
                data-landing-save-delete={save.id}
                onClick={() => onRequestDelete(save)}
                disabled={busy}
                aria-label={saveDeleteLabel(save)}
              >
                {busy ? 'Eliminazione…' : 'Elimina'}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function Landing(props: LandingProps) {
  // DISATTIVATO: editor mappe (temporaneo) — onOpenEditor, onSelectMap, savedMaps
  const { onNewGame, onOpenModelSettings, onResumeSave } = props;

  const [saves, setSaves] = useState<SaveSummary[]>([]);
  const [savesLoaded, setSavesLoaded] = useState(false);
  // Stessa eliminazione dell'archivio in-game: conferma, stato occupato, esito.
  const deletion = useSaveDeletion((save) => setSaves((current) => removeSaveFromList(current, save.id)));

  // Carica i salvataggi al mount; stato vuoto/errore — sezione nascosta
  useEffect(() => {
    let cancelled = false;
    savesApi
      .list()
      .then((data) => {
        if (cancelled) return;
        // `visibleSaves` esclude gli snapshot interni (`__rewind__`, `__n__`, …)
        setSaves(visibleSaves(data?.saves));
        setSavesLoaded(true);
      })
      .catch((e) => {
        console.warn('[Landing] Impossibile caricare i salvataggi:', e);
        setSavesLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // DISATTIVATO: editor mappe (temporaneo) — elenco mappe per la sezione «Le mie mappe»
  // const maps = Array.isArray(savedMaps) ? savedMaps : [];

  // L'ultimo salvataggio (il più recente) viene elevato sopra la piega.
  const lastSave = saves.length > 0
    ? [...saves].sort((a, b) => String(b?.saved_at || '').localeCompare(String(a?.saved_at || '')))[0]
    : null;

  return (
    <div className="landing">
      {/* ===== Hero: cielo stellato + orizzonte del pianeta (pax_home.png) ===== */}
      <div className="landing-hero">
        <div className="landing-stars" />
        <div className="landing-planet" />

        <div className="landing-hero-content">
          <h1 className="landing-title">World Story</h1>
          <p className="landing-subtitle">Governa una nazione. Cambia una decisione. Osserva un mondo che ricorda.</p>

          <div className="landing-cta-row">
            <button className="landing-cta" onClick={onNewGame}>
              Nuova storia <span className="landing-cta-arrow">→</span>
            </button>
          </div>

          {lastSave && (
            <button
              type="button"
              className="landing-continue"
              onClick={() => onResumeSave(lastSave)}
              aria-label={`Continua la partita ${saveTitle(lastSave)}${lastSave.nation ? `, ${lastSave.nation}` : ''}`}
            >
              <span className="landing-continue-kicker">Continua</span>
              <span className="landing-continue-name">{saveTitle(lastSave)}</span>
              {(lastSave.nation || lastSave.scenario) && (
                <span className="landing-continue-identity">
                  {lastSave.nation}{lastSave.nation && lastSave.scenario ? ' · ' : ''}{lastSave.scenario}
                </span>
              )}
              <span className="landing-continue-meta">
                {typeof lastSave.current_turn === 'number' && `Mossa ${lastSave.current_turn}`}
                {lastSave.current_date && ` · ${formatGameDate(lastSave.current_date)}`}
              </span>
            </button>
          )}
          {!savesLoaded && (
            <span className="landing-saves-skeleton" aria-hidden="true">Caricamento salvataggi…</span>
          )}

          {onOpenModelSettings && (
            <button className="landing-tech-link" onClick={onOpenModelSettings}>
              Impostazioni tecniche
            </button>
          )}

          {/* Versione: voce discreta e verificabile, chiusa per default. */}
          <div className="landing-version">
            <BuildStatus />
          </div>
        </div>
      </div>

      {/* ===== Sezioni sotto l'hero ===== */}
      {/* DISATTIVATO: editor mappe (temporaneo) — condizione originale (saves.length > 0 || maps.length > 0) */}
      {(saves.length > 0 || deletion.notice !== '' || deletion.error !== '') && (
        <div className="landing-sections">
          {saves.length > 0 && (
            <section className="landing-section">
              <h2 className="landing-section-title">
                <svg className="line-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 19V5h6l2 3h10v3M3 19h16l3-8H6z" />
                </svg>{' '}Continua partita
              </h2>
              <LandingSavesGrid
                saves={saves}
                onResume={onResumeSave}
                onRequestDelete={deletion.request}
                deletingId={deletion.deletingId}
              />
            </section>
          )}

          {/* Esito dell'eliminazione: resta visibile anche quando l'ultimo
              salvataggio è sparito e la sezione non c'è più. */}
          {deletion.notice && <p className="landing-save-status ok" role="status">{deletion.notice}</p>}
          {deletion.error && <p className="landing-save-status error" role="alert">{deletion.error}</p>}

          {/* DISATTIVATO: editor mappe (temporaneo) — sezione «Le mie mappe»
          {maps.length > 0 && (
            <section className="landing-section">
              <h2 className="landing-section-title">🗺 Le mie mappe</h2>
              <div className="landing-maps-grid">
                {maps.map((map: any) => {
                  const regions = Array.isArray(map?.regions) ? map.regions : [];
                  return (
                    <div
                      key={map.id ?? map.name}
                      className="landing-map-card"
                      onClick={() => onSelectMap(map)}
                    >
                      <div className="landing-map-preview">
                        <svg viewBox="0 0 800 600" preserveAspectRatio="xMidYMid meet">
                          {regions.map((r: any) => (
                            <path
                              key={r.id}
                              d={r.path}
                              fill={r.color}
                              opacity={0.7}
                              stroke="#0a0a0f"
                              strokeWidth={1.5}
                            />
                          ))}
                        </svg>
                      </div>
                      <div className="landing-map-info">
                        <h4>{map.name}</h4>
                        <span>{regions.length} regioni</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
          */}
        </div>
      )}

      {/* Conferma esplicita: azione distruttiva, mai al primo clic. */}
      <SaveDeleteConfirmDialog
        save={deletion.pending}
        busy={deletion.deletingId !== null}
        onCancel={deletion.cancel}
        onConfirm={deletion.confirm}
      />
    </div>
  );
}
