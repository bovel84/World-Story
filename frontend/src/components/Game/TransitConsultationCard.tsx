/**
 * P3 — «Consultazione sui transiti»: la scheda breve DENTRO il thread
 * ==================================================================
 *
 * Carta e inchiostro della chat, nessuna imitazione di messaggio: la scheda è
 * un tavolo con termini tipizzati, non una nota di una delegazione. L'ordine è
 * quello richiesto dalla specifica: PRIMA i termini del motore, POI la replica
 * della controparte.
 *
 * La scheda non inventa nulla:
 *  - `state`/`stateLabel` sono quelli del server (offerta, controfferta,
 *    rifiutata, scaduta, confermata, chiusa);
 *  - «Conferma l'intesa» manda esattamente `supportedDays` e la versione letta;
 *    «Rifiuta» chiude senza impegno;
 *  - «Impegno registrato» compare una volta e SOLO con la prova reale del
 *    Registro; se la prova manca si dice che non è disponibile;
 *  - nessun comando, nessuna conferma e nessuna proposta su una consultazione
 *    storica archiviata o su un tavolo non scrivibile.
 */

import React, { useState } from 'react';
import type {
  ConsultationDuration,
  ConsultationOffer,
  ConsultationRead,
} from '../../services/api';
import { formatGameDate } from './chatTimeline';
import {
  CONSULTATION_DURATIONS,
  consultationBlockedNote,
  consultationCanDecide,
  consultationCanPropose,
  consultationCanReject,
  consultationCanWrite,
  consultationReceipt,
  consultationTerms,
  type ConsultationPending,
} from './transitConsultation';
import type { ConsultationBusy, ConsultationPhase } from '../../hooks/useTransitConsultation';

export interface TransitConsultationCardProps {
  /** Solo le trattative tra due nazioni hanno questo tavolo. */
  bilateral: boolean;
  /** La consultazione di una discussione archiviata è sempre storica. */
  archived: boolean;
  phase: ConsultationPhase;
  read: ConsultationRead | null;
  notice: string | null;
  error: string | null;
  pending: ConsultationPending | null;
  retryable: boolean;
  busy: ConsultationBusy | null;
  decisionTokenFor: (offer: ConsultationOffer) => string | null;
  onPropose: (days: ConsultationDuration) => void;
  onConfirm: (offer: ConsultationOffer) => void;
  onReject: (offer: ConsultationOffer) => void;
  onRetry: () => void;
}

const GROUP_NOTICE = 'La consultazione sui transiti è disponibile solo nelle trattative tra due nazioni.';

export const TransitConsultationCard: React.FC<TransitConsultationCardProps> = ({
  bilateral, archived, phase, read, notice, error, pending, retryable, busy,
  decisionTokenFor, onPropose, onConfirm, onReject, onRetry,
}) => {
  const [days, setDays] = useState<ConsultationDuration>(30);

  if (!bilateral) {
    return <p className="consultation-unavailable" role="note">{GROUP_NOTICE}</p>;
  }

  if (!read) {
    if (phase === 'loading' || phase === 'idle') {
      return (
        <div className="consultation-card consultation-loading" aria-busy="true">
          <span className="consultation-title">Consultazione sui transiti</span>
          <span className="consultation-loading-text">Lettura in corso…</span>
        </div>
      );
    }
    if (!notice && !error) return null;
    return (
      <div className="consultation-unavailable-block">
        {notice && <p className="consultation-unavailable" role="note">{notice}</p>}
        {error && (
          <div className="consultation-error" role="alert">
            <span>{error}</span>
            {retryable && (
              <button type="button" className="btn-consultation-retry" onClick={onRetry}>Riprova</button>
            )}
          </div>
        )}
        {!error && retryable && (
          <button type="button" className="btn-consultation-retry" onClick={onRetry}>Riprova</button>
        )}
      </div>
    );
  }

  const canWrite = consultationCanWrite(read, archived);
  const latest = read.latest;
  const decisionToken = latest ? decisionTokenFor(latest) : null;
  const blocked = consultationBlockedNote(read, archived);
  const showCompose = !pending && busy === null
    && consultationCanPropose(read, canWrite, decisionToken);
  const canDecide = !!latest && !pending && busy === null
    && consultationCanDecide(latest, canWrite, decisionToken);
  const canReject = !!latest && !pending && busy === null
    && consultationCanReject(latest, canWrite, decisionToken);
  // Su un'offerta ancora aperta i due gesti restano visibili anche quando il
  // token manca: disabilitati e spiegati, mai un comando inventato.
  const showsDecision = !!latest && canWrite
    && (latest.state === 'offered' || latest.state === 'countered');
  const missingToken = !!latest && canWrite
    && (latest.state === 'offered' || latest.state === 'countered') && !decisionToken;
  const terms = latest ? consultationTerms(latest) : null;
  const receipt = latest ? consultationReceipt(latest) : null;

  return (
    <section
      className={`consultation-card${archived ? ' archived' : ''}`}
      data-state={latest?.state ?? 'none'}
      aria-label="Consultazione sui transiti"
    >
      <header className="consultation-head">
        <h3 className="consultation-title">Consultazione sui transiti</h3>
        {latest && <span className="consultation-state">{latest.stateLabel}</span>}
      </header>

      {receipt ? (
        <div className={`consultation-receipt${receipt.kind === 'unknown' ? ' unknown' : ''}`} role="status">
          <strong className="consultation-receipt-title">{receipt.title}</strong>
          {receipt.detail && <span className="consultation-receipt-detail">{receipt.detail}</span>}
          <span className="consultation-receipt-note">{receipt.note}</span>
        </div>
      ) : latest && terms ? (
        <>
          {/* I termini vengono prima della parola della controparte. */}
          <div className="consultation-terms">
            <span className="consultation-term requested">{terms.requested}</span>
            {terms.supported && <span className="consultation-term supported">{terms.supported}</span>}
            <time className="consultation-when" dateTime={latest.anchor.date || undefined}>
              {formatGameDate(latest.anchor.date)}
            </time>
          </div>
          {latest.reply
            ? <blockquote className="consultation-reply">{latest.reply.reason}</blockquote>
            : <p className="consultation-reply consultation-reply-missing">La replica della controparte non è più disponibile.</p>}
        </>
      ) : (
        <p className="consultation-empty">Nessuna consultazione in corso su questo tavolo.</p>
      )}

      {blocked && <p className="consultation-blocked">{blocked}</p>}

      {missingToken && (
        <p className="consultation-token-note">
          Il server non ha fornito il token di questa proposta: proponi di nuovo i termini per poterli confermare.
        </p>
      )}

      {showsDecision && latest && (
        <div className="consultation-actions">
          <button
            type="button"
            className="btn-consultation-confirm"
            disabled={!canDecide}
            onClick={() => onConfirm(latest)}
          >
            Conferma l'intesa · {latest.supportedDays} giorni
          </button>
          <button
            type="button"
            className="btn-consultation-reject"
            disabled={!canReject}
            onClick={() => onReject(latest)}
          >
            Rifiuta
          </button>
        </div>
      )}

      {showCompose && (
        <fieldset className="consultation-compose">
          <legend>Nuova proposta di consultazione</legend>
          <div className="consultation-days">
            {CONSULTATION_DURATIONS.map(value => (
              <label key={value} className={`consultation-day${days === value ? ' selected' : ''}`}>
                <input
                  type="radio"
                  name="consultation-duration"
                  value={value}
                  checked={days === value}
                  onChange={() => setDays(value)}
                />
                <span>{value} giorni</span>
              </label>
            ))}
          </div>
          <button type="button" className="btn-consultation-propose" onClick={() => onPropose(days)}>
            Proponi la consultazione
          </button>
        </fieldset>
      )}

      {busy && (
        <p className="consultation-busy" role="status">
          {busy === 'propose' ? 'Invio della proposta…'
            : busy === 'confirm' ? 'Registrazione dell’impegno…'
              : busy === 'reject' ? 'Chiusura dell’offerta…' : 'Lettura della consultazione…'}
        </p>
      )}

      {error && (
        <div className="consultation-error" role="alert">
          <span>{error}</span>
          {retryable && (
            <button type="button" className="btn-consultation-retry" disabled={busy !== null} onClick={onRetry}>
              Riprova
            </button>
          )}
        </div>
      )}
      {notice && <p className="consultation-notice" role="note">{notice}</p>}

      {read.history.length > 0 && (
        <details className="consultation-history">
          <summary>Proposte precedenti ({read.history.length})</summary>
          <ul>
            {read.history.map(entry => (
              <li key={entry.id} className="consultation-history-item">
                <span className="consultation-history-state">{entry.stateLabel}</span>
                <span className="consultation-history-days">{entry.requestedDays} giorni richiesti</span>
                <time dateTime={entry.anchor.date || undefined}>{formatGameDate(entry.anchor.date)}</time>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
};

export default TransitConsultationCard;
