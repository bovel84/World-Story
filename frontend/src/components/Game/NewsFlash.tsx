import { useRef, useState, type RefObject } from 'react';
import { AccessibleDialog } from '../ui/AccessibleDialog';
import type { FeedItem } from './EventFeed';
import { publicNarrativeText } from '../../services/publicNarrative';
import { classifyFeedDispatch } from './dispatchCategory';
import { compactEventText } from './compactEventText';
import { formatDateNumeric } from '../../utils/format';

interface NewsFlashProps {
  item: FeedItem | null;
  pendingCount: number;
  onClose: () => void;
  onNext: () => void;
  onOpenArchive: () => void;
  /** Lettura esplicita: solo «Leggi tutto» la richiede, mai la dismissione. */
  onRead?: (id: string) => void;
  playerPolityName?: string;
  locationLabel?: string;
}

export interface NewsFlashContentProps {
  item: FeedItem;
  pendingCount: number;
  onClose: () => void;
  onNext: () => void;
  onOpenArchive: () => void;
  onRead?: (id: string) => void;
  playerPolityName?: string;
  locationLabel?: string;
  closeButtonRef?: RefObject<HTMLButtonElement>;
}

const SECTION: Record<FeedItem['kind'], string> = {
  timeline: 'Archivio internazionale',
  world: 'Notizia dal mondo',
  live: 'Ultima ora',
};

/**
 * Contenuto del bollettino, senza portal: il dialog modale lo avvolge e i test
 * possono renderizzarne il markup reale senza un DOM.
 */
export function NewsFlashContent({
  item,
  pendingCount,
  onClose,
  onNext,
  onOpenArchive,
  onRead,
  playerPolityName,
  locationLabel,
  closeButtonRef,
}: NewsFlashContentProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const category = classifyFeedDispatch(item);
  // Il titolo è quello completo del dispaccio: nessun troncamento. Solo il
  // corpo resta comprimibile, perché è la parte che «Leggi tutto» espande.
  const headline = publicNarrativeText(item.text.replace(/^Evento \d+:\s*/, ''), playerPolityName);
  const fullDetail = item.detail
    ? publicNarrativeText(item.detail, playerPolityName)
    : 'Non sono ancora disponibili ulteriori particolari su questo sviluppo.';
  const detail = compactEventText(fullDetail, 240);
  const expanded = expandedId === item.id;
  const canExpand = detail.shortened;

  const expand = () => {
    const next = !expanded;
    setExpandedId(next ? item.id : null);
    // «Leggi tutto» è una lettura esplicita della variante annunciata; il
    // semplice avviso automatico no (chiuderlo non marca nulla).
    if (next) onRead?.(item.id);
  };

  return (
    <>
        <header className="news-flash-header">
          <span className="news-flash-kicker">{SECTION[item.kind]}</span>
          <span className={`feed-item-badge cat-${category.key}`}>{category.label}</span>
          <span className="news-flash-date">{formatDateNumeric(item.date, 'Data non disponibile')}</span>
          {locationLabel && <span className="simulation-reader-location">{locationLabel}</span>}
        </header>
        <div className="news-flash-body">
          <span className="news-flash-mark" aria-hidden="true">▤</span>
          <h2 id="news-flash-title">{headline}</h2>
          <p>{expanded ? fullDetail : detail.text}</p>
          {canExpand && (
            <button type="button" className="news-flash-more" aria-expanded={expanded}
              onClick={expand}>
              {expanded ? 'Mostra meno' : 'Leggi tutto'}
            </button>
          )}
          {/* §3.2/8: l'ordine da cui nasce il dispaccio, quando esiste. Nel
              focolaio centrale il giocatore vede subito la causa che ha voluto;
              un dispaccio del mondo non ne ha e il blocco non compare. */}
          {item.actionText ? (
            <details className="news-flash-order" role="note">
              <summary>L'ordine che ha generato la notizia</summary>
              <p>{publicNarrativeText(item.actionText, playerPolityName)}</p>
            </details>
          ) : null}
        </div>
        <footer className="news-flash-footer">
          <button type="button" className="news-flash-archive" onClick={onOpenArchive}>Apri archivio</button>
          <span className="news-flash-pending">{pendingCount > 1 ? `${pendingCount - 1} aggiornamenti dopo questo` : 'Aggiornamento corrente'}</span>
          <div className="news-flash-actions">
            <button ref={closeButtonRef} type="button" className="news-flash-close" onClick={onClose}>Chiudi</button>
            {pendingCount > 1 && <button type="button" className="news-flash-next" onClick={onNext}>Prossima notizia →</button>}
          </div>
        </footer>
    </>
  );
}

/**
 * Presenta solo un dispaccio appena arrivato: non legge la timeline e non può
 * quindi anticipare eventi futuri. L'archivio completo resta nella HUD.
 *
 * Chiudere o saltare l'avviso non è leggere: la lettura avviene solo
 * all'apertura dell'articolo o con un «Leggi tutto» esplicito.
 */
export function NewsFlash({ item, pendingCount, onClose, onNext, onOpenArchive, onRead, playerPolityName, locationLabel }: NewsFlashProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  if (!item) return null;

  return (
    <AccessibleDialog
      open={true}
      onClose={onClose}
      overlayClassName="news-flash-overlay"
      className="news-flash"
      ariaLabelledBy="news-flash-title"
      initialFocusRef={closeButtonRef}
      closeOnBackdrop={false}
    >
      <NewsFlashContent
        item={item}
        pendingCount={pendingCount}
        onClose={onClose}
        onNext={onNext}
        onOpenArchive={onOpenArchive}
        onRead={onRead}
        playerPolityName={playerPolityName}
        locationLabel={locationLabel}
        closeButtonRef={closeButtonRef}
      />
    </AccessibleDialog>
  );
}

export default NewsFlash;
