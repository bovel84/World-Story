/**
 * World Story — Menù di gioco (fuori dal dossier)
 * ==============================================
 * Un solo pulsante nella barra HUD che raccoglie le azioni globali di partita:
 * salvataggio, caricamento, modifica del mondo e del modello IA. Prima vivevano
 * in fondo al Dossier Nazione, dove finivano confusi con i dati della nazione;
 * qui restano sempre raggiungibili senza aprire alcun modulo.
 *
 * Componente autosufficiente: non chiama API, invoca solo i callback delle props.
 */

import React, { useEffect, useRef, useState } from 'react';

export interface GameMenuProps {
  /** Apre il modale di salvataggio. */
  onSave: () => void;
  /** Apre il selettore dei salvataggi da caricare. */
  onLoad: () => void;
  /** Apre l'editor del prompt del mondo. */
  onEditWorld: () => void;
  /** Apre le impostazioni del modello IA. */
  onEditModel: () => void;
  /** WS-GAME-OPENING — riapre il dossier di apertura della partita. */
  onReviewOpening?: () => void;
  /** Blocca il menù durante l'elaborazione del turno. */
  disabled?: boolean;
}

export const GameMenu: React.FC<GameMenuProps> = ({
  onSave,
  onLoad,
  onEditWorld,
  onEditModel,
  onReviewOpening,
  disabled = false,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Chiusura al clic esterno e con Esc: il menù è un popover, non un modale.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const choose = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  return (
    <div className="game-menu" ref={rootRef}>
      <button
        type="button"
        className="hud-icon-btn game-menu-btn"
        onClick={() => setOpen(value => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Salva, carica e impostazioni"
        title="Salva, carica e impostazioni"
        disabled={disabled}
      >
        <svg className="line-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M12 3v2.2M12 18.8V21M4.2 7.5l1.9 1.1M17.9 15.4l1.9 1.1M4.2 16.5l1.9-1.1M17.9 8.6l1.9-1.1M3 12h2.2M18.8 12H21M7.5 4.2l1.1 1.9M15.4 17.9l1.1 1.9M16.5 4.2l-1.1 1.9M8.6 17.9l-1.1 1.9"/></svg>
      </button>
      {open && (
        <div className="game-menu-dropdown" role="menu" aria-label="Salva, carica e impostazioni">
          <button type="button" role="menuitem" className="game-menu-item" onClick={choose(onSave)}>
            <svg className="line-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/></svg> Salva
          </button>
          <button type="button" role="menuitem" className="game-menu-item" onClick={choose(onLoad)}>
            <svg className="line-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M3 7h6l2 2h10v10H3z"/></svg> Carica
          </button>
          <span className="game-menu-sep" role="separator" />
          <button type="button" role="menuitem" className="game-menu-item" onClick={choose(onEditWorld)}>
            <svg className="line-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/></svg> Mondo
          </button>
          {onReviewOpening && (
            <button type="button" role="menuitem" className="game-menu-item" onClick={choose(onReviewOpening)}>
              <svg className="line-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 5h7a2 2 0 0 1 2 2v12a2 2 0 0 0-2-2H4zM20 5h-7a2 2 0 0 0-2 2v12a2 2 0 0 1 2-2h7z"/></svg> Rivedi introduzione
            </button>
          )}
          <button type="button" role="menuitem" className="game-menu-item" onClick={choose(onEditModel)}>
            <svg className="line-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V4zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1V4z"/></svg> Modello
          </button>
        </div>
      )}
    </div>
  );
};

export default GameMenu;
