/**
 * World Story — EventFeed (Cronaca live)
 * ====================================
 * Feed degli eventi SEMPRE in vista, sovrapposto alla mappa:
 * accumula gli eventi di tutti i turni (azione del giocatore + simulazione
 * live del mondo) ed evidenzia quelli della nazione in focus.
 * Collapsabile in una linguetta per non ostacolare la vista.
 *
 * A2 — la lista è la proiezione di lettura (`feedProjection.ts`, A1), non un
 * `map` sulle righe grezze:
 *  - una sola riga per ID, una voce per contenuto equivalente (copie con ID
 *    diverso non si ripetono), varianti distinte dello stesso titolo/mese
 *    leggibili con la propria data e il proprio corpo;
 *  - titolo completo (niente `compactEventText`/ellissi) e riga metadati con
 *    data GG/MM/AAAA e badge categoria;
 *  - indicatore «NUOVO» e contatore derivano dallo stesso modello della HUD e
 *    del rail: a zero non c'è né badge né pallino.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibleDialog } from '../ui/AccessibleDialog';
import { publicNarrativeText } from '../../services/publicNarrative';
import { classifyFeedDispatch } from './dispatchCategory';
import {
  parseDispatchDate,
  projectFeed,
  type FeedVariant,
} from './feedProjection';
import { countUnread } from './feedUnread';
import { normalizeDispatchHeadline } from '../../hooks/feedIntegration';

export interface FeedItem {
  id: string;
  date?: string;
  text: string;
  /** Corpo completo del dispaccio, quando disponibile dalla timeline/LLM. */
  detail?: string;
  kind: 'timeline' | 'world' | 'live';
  /** B2 — regioni **attribuite a questo evento** dal motore (mai il diff del lotto). */
  regionIds?: string[];
  /** Letto dal giocatore: i dispacci nuovi arrivano senza questo flag. */
  read?: boolean;
  /**
   * Il testo dell'ordine da cui il dispaccio nasce, quando esiste.
   * È il «Perché è accaduto» (§3.2 punto 8 del piano maestro): un dispaccio
   * del mondo non ne ha, e la sezione non si mostra. Mai attribuire a un
   * dispaccio un ordine che non gli appartiene.
   */
  actionText?: string;
  /** ID canonici degli ordini del giocatore collegati dal motore (prova esplicita). */
  sourceActionIds?: string[];
}

const ARTICLE_SECTION: Record<FeedItem['kind'], string> = {
  timeline: 'Archivio internazionale',
  world: 'Edizione del mondo',
  live: 'Ultima ora',
};

/**
 * Data completa GG/MM/AAAA (la stessa forma civile della partita). Solo date
 * gregoriane valide: una data ignota o impossibile resta dichiarata «Archivio»
 * e non diventa gennaio.
 */
function formatFeedDate(value?: string): string {
  const date = parseDispatchDate(value);
  if (!date) return 'Archivio';
  return `${String(date.day).padStart(2, '0')}/${String(date.month).padStart(2, '0')}/${date.year}`;
}

/** Date sorgente aggiuntive delle copie equivalenti, senza ripetere quella principale. */
function extraSourceDates(variant: FeedVariant<FeedItem>): string[] {
  const main = parseDispatchDate(variant.item.date)?.iso;
  return variant.sourceDates.filter(date => date !== main);
}

interface EventFeedProps {
  items: FeedItem[];
  processing: boolean;
  focusedRegionName?: string;
  /** G4-C: inquadra le regioni **dell'evento** (anche più d'una) e chiude l'articolo. */
  onFocusRegion?: (regionIds: readonly string[]) => void;
  /** Segna un singolo dispaccio come letto (all'apertura dell'articolo). */
  onMarkRead?: (id: string) => void;
  /** Segna tutti i dispacci come letti. */
  onMarkAllRead?: () => void;
  /** La persona al comando compare sempre come la nazione governata. */
  playerPolityName?: string;
  /**
   * Conteggio da leggere già derivato da `useFeed` (stessa fonte di HUD e
   * rail). Se assente, il pannello usa lo stesso modello puro della cronaca.
   */
  unreadCount?: number;
}

export function EventFeed({
  items,
  processing,
  focusedRegionName,
  onFocusRegion,
  onMarkRead,
  onMarkAllRead,
  playerPolityName,
  unreadCount,
}: EventFeedProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const stickBottomRef = useRef(true);
  const closeArticleRef = useRef<HTMLButtonElement>(null);
  const [openArticleRef, setOpenArticleRef] = useState<{ id: string; key: string } | null>(null);
  // Stessa forma del feed live: il prefisso «Evento N:» non crea una seconda
  // voce accanto alla conferma canonica.
  const projected = useMemo(
    () => items.map(item => ({ ...item, text: normalizeDispatchHeadline(item.text) })),
    [items],
  );
  const groups = useMemo(() => projectFeed(projected), [projected]);
  // Stesso conteggio di HUD/rail: `useFeed` passa il proprio `unreadFeedCount`;
  // senza prop, si applica la stessa funzione pura alla stessa lista.
  const unreadTotal = unreadCount ?? countUnread(projected);
  // L'articolo si risolve sempre dalla variante corrente della proiezione:
  // lista e articolo classificano la stessa evidenza e conservano i metadati
  // arricchiti (regione, ordine), anche se un poll ha aggiornato il corpo.
  const openArticle = useMemo(() => {
    if (!openArticleRef) return null;
    for (const group of groups) {
      const variant = group.variants.find(candidate => candidate.key === openArticleRef.key);
      if (variant) return variant.item;
    }
    return projected.find(item => item.id === openArticleRef.id) ?? null;
  }, [openArticleRef, groups, projected]);

  /**
   * Apertura di una voce della cronaca: marca tutte le copie equivalenti
   * (stesso contenuto, ID alias) e **non** le varianti distinte con lo stesso
   * titolo — quelle restano da leggere.
   */
  const openVariant = (variant: FeedVariant<FeedItem>) => {
    setOpenArticleRef({ id: variant.item.id, key: variant.key });
    for (const id of variant.sourceIds) onMarkRead?.(id);
  };

  // Auto-scroll: resta in coda (ultimi eventi in basso) solo se l'utente
  // non ha scrollato indietro manualmente.
  useEffect(() => {
    const el = listRef.current;
    if (el && stickBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [items]);

  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  // L'archivio è una scheda della scrivania di comando (come Chat,
  // Consulente e Ordini), non una finestra sovrapposta alla mappa.
  return (
      <section className="world-news-panel" aria-label="Dispacci del mondo">
      <div className="event-feed-header">
        <span className="event-feed-title">
          Dispacci del mondo
          <span className="event-feed-readonly">cronaca internazionale</span>
          {processing && <span className="feed-live-dot" title="Elaborazione in corso" />}
        </span>
        <span className="btn-feed-live" title="Il tempo avanza solo con un comando manuale">
          tempo manuale
        </span>
      </div>

      {(unreadTotal > 0 || groups.length > 0) && (
        <div className="event-feed-unread-bar">
          {unreadTotal > 0 ? (
            <span className="event-feed-unread-count" role="status">
              <span className="event-feed-unread-dot" aria-hidden="true" />
              {unreadTotal === 1 ? '1 dispaccio da leggere' : `${unreadTotal} dispacci da leggere`}
            </span>
          ) : (
            <span className="event-feed-unread-count read-all" role="status">Tutti i dispacci letti</span>
          )}
          {unreadTotal > 0 && onMarkAllRead && (
            <button type="button" className="event-feed-mark-all" onClick={onMarkAllRead}>
              Segna tutti come letti
            </button>
          )}
        </div>
      )}

      {focusedRegionName && (
        <div className="event-feed-focus">
In evidenza: <b>{focusedRegionName}</b>
        </div>
      )}

      <div className="event-feed-list" role="list" ref={listRef} onScroll={handleScroll}>
        {groups.length === 0 ? (
          <div className="event-feed-empty">
In attesa del prossimo dispaccio. Invia un ordine per registrare le sue conseguenze nel mondo.
          </div>
        ) : (
          groups.map((group) => {
            const headline = publicNarrativeText(group.title, playerPolityName) || 'Dispaccio senza titolo';
            const isFocus = !!focusedRegionName && headline.includes(focusedRegionName);

            // Un solo contenuto: la riga è l'articolo che si apre, con la sua
            // data e il suo corpo. Niente data massima del gruppo.
            if (group.variants.length === 1) {
              const variant = group.variants[0];
              const category = classifyFeedDispatch(variant.item);
              const title = publicNarrativeText(variant.item.text, playerPolityName)
                || 'Dispaccio senza titolo';
              const otherDates = extraSourceDates(variant);
              return (
                <div key={group.key} className="event-feed-group" role="listitem">
                  <button
                    type="button"
                    className={`event-feed-item kind-${variant.item.kind} cat-${category.key}${isFocus ? ' focused' : ''}${variant.unread ? ' unread' : ''}`}
                    onClick={() => openVariant(variant)}
                    aria-label={`${variant.unread ? 'Non letto. ' : ''}[${category.label}] Apri il dispaccio: ${title}`}
                  >
                    <span className="feed-item-meta">
                      <span className="feed-item-date">{formatFeedDate(variant.item.date)}</span>
                      <span className={`feed-item-badge cat-${category.key}`}>{category.label}</span>
                      {otherDates.length > 0 && (
                        <span className="feed-item-source-dates">
                          anche {otherDates.map(formatFeedDate).join(' · ')}
                        </span>
                      )}
                    </span>
                    <span className="feed-item-text">{title}</span>
                    {variant.unread && <span className="feed-item-new" title="Da leggere">NUOVO</span>}
                  </button>
                </div>
              );
            }

            // Più edizioni dello stesso titolo: una sola riga principale (la
            // più recente) con le date degli aggiornamenti; le edizioni
            // precedenti restano consultabili, non spariscono. Il conteggio
            // «da leggere» è per gruppo, come il badge e questa riga.
            const latest = [...group.variants].sort((a, b) => {
              const da = parseDispatchDate(a.item.date)?.iso || '';
              const db = parseDispatchDate(b.item.date)?.iso || '';
              return da.localeCompare(db);
            })[group.variants.length - 1] || group.variants[0];
            const category = classifyFeedDispatch(latest.item);
            const title = publicNarrativeText(latest.item.text, playerPolityName)
              || 'Dispaccio senza titolo';
            const groupDates = [...new Set([
              ...group.variants.flatMap(variant => variant.sourceDates),
              ...group.variants.map(variant => parseDispatchDate(variant.item.date)?.iso || ''),
            ].filter(Boolean))].sort();
            const mainIso = parseDispatchDate(latest.item.date)?.iso || '';
            const otherDates = groupDates.filter(date => date !== mainIso);
            const older = group.variants.filter(variant => variant.key !== latest.key);
            return (
              <div key={group.key} className="event-feed-group" role="listitem">
                <button
                  type="button"
                  className={`event-feed-item kind-${latest.item.kind} cat-${category.key}${isFocus ? ' focused' : ''}${group.unread ? ' unread' : ''}`}
                  onClick={() => openVariant(latest)}
                  aria-label={`${group.unread ? 'Non letto. ' : ''}[${category.label}] Apri il dispaccio: ${title}`}
                >
                  <span className="feed-item-meta">
                    <span className="feed-item-date">{formatFeedDate(latest.item.date)}</span>
                    <span className={`feed-item-badge cat-${category.key}`}>{category.label}</span>
                    {otherDates.length > 0 && (
                      <span className="feed-item-source-dates">
                        anche {otherDates.map(date => formatFeedDate(date)).join(' · ')}
                      </span>
                    )}
                  </span>
                  <span className="feed-item-text">{title}</span>
                  {group.unread && <span className="feed-item-new" title="Da leggere">NUOVO</span>}
                </button>
                {older.length > 0 && (
                  <details className="event-feed-updates">
                    <summary>{older.length} {older.length === 1 ? 'aggiornamento precedente' : 'aggiornamenti precedenti'}</summary>
                    <div className="event-feed-variants" role="group" aria-label={`Edizioni precedenti: ${headline}`}>
                      {older.map((variant) => {
                        const oldCategory = classifyFeedDispatch(variant.item);
                        const dateLabel = formatFeedDate(variant.item.date);
                        return (
                          <button
                            key={variant.key}
                            type="button"
                            className={`event-feed-variant cat-${oldCategory.key}${variant.unread ? ' unread' : ''}`}
                            onClick={() => openVariant(variant)}
                            aria-label={`${variant.unread ? 'Non letto. ' : ''}[${oldCategory.label}] Apri l'edizione del ${dateLabel}`}
                          >
                            <span className="feed-item-variant-meta">
                              <span className="feed-item-variant-date">{dateLabel}</span>
                              <span className={`feed-item-badge cat-${oldCategory.key}`}>{oldCategory.label}</span>
                            </span>
                            <span className="feed-item-variant-text">
                              {publicNarrativeText(variant.item.detail || variant.item.text, playerPolityName)}
                            </span>
                            {variant.unread && <span className="feed-item-new" title="Da leggere">NUOVO</span>}
                          </button>
                        );
                      })}
                    </div>
                  </details>
                )}
              </div>
            );
          })
        )}
      </div>

      {openArticle && (() => {
        const articleCategory = classifyFeedDispatch(openArticle);
        return (
        <AccessibleDialog
          open={true}
          onClose={() => setOpenArticleRef(null)}
          overlayClassName="article-overlay"
          className="newspaper-article"
          ariaLabelledBy="article-headline"
          initialFocusRef={closeArticleRef}
        >
            <header className="newspaper-article-header">
              <div className="newspaper-masthead">World Story · Archivio</div>
              <div className="newspaper-article-meta">
                <span>{ARTICLE_SECTION[openArticle.kind]}</span>
                <span className={`feed-item-badge cat-${articleCategory.key}`}>
                  {articleCategory.label}
                </span>
                <span>{formatFeedDate(openArticle.date)}</span>
              </div>
              <button ref={closeArticleRef} type="button" className="newspaper-article-close" onClick={() => setOpenArticleRef(null)}>
                Chiudi
              </button>
            </header>
            <div className="newspaper-article-body">
              <p className="newspaper-article-kicker">Corrispondenza</p>
              <h1 id="article-headline">{publicNarrativeText(openArticle.text, playerPolityName)}</h1>
              <div className="newspaper-article-rule" />
              {openArticle.detail ? (
                <p className="newspaper-article-why" role="note">
                  <span className="article-why-label">Perché è accaduto:</span>{' '}
                  {publicNarrativeText(openArticle.detail, playerPolityName)}
                </p>
              ) : null}
              {/* L'ordine da cui nasce il dispaccio: solo quando esiste davvero.
                  Un dispaccio del mondo non finge un ordine, e la sezione non
                  compare vuota. */}
              {openArticle.actionText ? (
                <p className="newspaper-article-order" role="note">
                  <span className="article-order-label">L'ordine:</span>{' '}
                  {publicNarrativeText(openArticle.actionText, playerPolityName)}
                </p>
              ) : null}
              {!openArticle.detail && !openArticle.actionText ? (
                <p className="newspaper-article-lead">
                  Non sono ancora disponibili ulteriori particolari su questo sviluppo.
                </p>
              ) : null}
              {openArticle.regionIds?.length ? (
                <div className="newspaper-article-actions">
                  <button
                    type="button"
                    className="btn-article-show-map"
                    onClick={() => {
                      // La geografia è quella attribuita a *questo* evento: se
                      // sono più regioni si inquadrano tutte, senza sceglierne
                      // una arbitraria; un ID non più valido non muove nulla.
                      onFocusRegion?.(openArticle.regionIds!);
                      setOpenArticleRef(null);
                    }}
                  >
                    Mostra sulla mappa
                  </button>
                </div>
              ) : null}
              <p className="newspaper-article-byline">World Story · Redazione internazionale</p>
            </div>
        </AccessibleDialog>
        );
      })()}
      </section>
  );
}
