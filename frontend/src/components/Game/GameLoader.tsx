/**
 * World Story — Game Loader Component
 * =================================
 * Fase 6: loader a schermo intero sui riferimenti pax_game_ui.png / pax_ingame.png /
* pax_game_ui3.png dell'originale Pax Historia: «globo» centrato con
* anello pulsante, testo della fase sotto e sottile barra di avanzamento.
* Tema scuro mantenuto: sfondo #0a0a0f, accenti sfumati #667eea → #f093fb.
*
* P1A: nessuna fase scorre a timer. La fase arriva dal server; la percentuale
* compare solo con un denominatore reale; il tempo trascorso è dichiarato come
* tempo, non come avanzamento.
*
* Uso:
*   <GameLoader title="Creazione del mondo…" phase="Preparazione della mappa…" progress={0.5} />
*   <GameLoader title="Caricamento del mondo…" phase="Preparazione del Dossier nazionale…" />
 */

import React from 'react';
import { WaitElapsed } from './WaitElapsed';

export interface GameLoaderProps {
/** Riga grande sotto il globo (es. «Stiamo creando la tua partita…») */
  title?: string;
/** Riga piccola della fase sotto la barra di avanzamento */
  phase?: string;
/** Avanzamento 0..1; se assente — animazione indeterminata della barra */
  progress?: number;
}

export const GameLoader: React.FC<GameLoaderProps> = ({
  title = 'Caricamento…',
  phase,
  progress,
}) => {
  const determinate = typeof progress === 'number' && Number.isFinite(progress);
  const pct = determinate ? Math.min(1, Math.max(0, progress as number)) : 0;
  const percent = Math.round(pct * 100);

  return (
    <div className="gl-loader">
      {/* Sfondo stellare: due strati di punti con cicli di lampeggio diversi */}
      <div className="gl-stars gl-stars--a" />
      <div className="gl-stars gl-stars--b" />

      <div className="gl-content">
        {/* Globo: anello pulsante + sfera con meridiani */}
        <div className="gl-globe-wrap">
          <div className="gl-globe-halo" />
          <div className="gl-globe">
            <div className="gl-globe-meridian gl-globe-meridian--eq" />
            <div className="gl-globe-meridian gl-globe-meridian--n1" />
            <div className="gl-globe-meridian gl-globe-meridian--n2" />
            <div className="gl-globe-meridian gl-globe-meridian--v1" />
            <div className="gl-globe-meridian gl-globe-meridian--v2" />
          </div>
        </div>

        <div className="gl-live" role="status" aria-live="polite">
          <div className="gl-title">{title}</div>

          <div
            className={
              'gl-progress' + (determinate ? '' : ' gl-progress--indeterminate')
            }
            role="progressbar"
            aria-label={determinate ? `Avanzamento: ${percent}%` : 'Avanzamento in corso'}
            aria-valuemin={determinate ? 0 : undefined}
            aria-valuemax={determinate ? 100 : undefined}
            aria-valuenow={determinate ? percent : undefined}
          >
            {determinate ? (
              <div
                className="gl-progress-fill"
                style={{ width: `${percent}%` }}
              />
            ) : (
              <div className="gl-progress-runner" />
            )}
          </div>

          {determinate && <div className="gl-percent">{percent}%</div>}
          {phase && <div className="gl-phase">{phase}</div>}
        </div>

        {/* Fuori dalla live region: il tempo cambia ogni secondo e non deve
            essere annunciato dai lettori di schermo. */}
        <WaitElapsed className="gl-elapsed" />
      </div>
    </div>
  );
};

export default GameLoader;
