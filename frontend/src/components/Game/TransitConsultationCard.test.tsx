/**
 * P3 — l'avviso del tavolo resta visibile anche insieme a un errore
 * =================================================================
 *
 * Dopo il cambio di ancora un tentativo irrisolto si ritira con un avviso
 * («l'esito … non è verificabile»). Se la rilettura forzata fallisce, la scheda
 * mostra l'errore della lettura: l'avviso non deve sparire, perché è l'unica
 * spiegazione onesta di ciò che è successo al tentativo precedente.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TransitConsultationCard } from './TransitConsultationCard';
import { CONSULTATION_PENDING_NOTICES } from './transitConsultation';
import type { ConsultationRead } from '../../services/api';

const READ: ConsultationRead = {
  chat: { id: 'chat-1', counterpartyPolityId: 'FRA', counterpartyName: 'Francia' },
  playerPolityId: 'ITA',
  anchor: { branchId: 'branch-1', turn: 2, date: '1951-02-01', worldRevision: 2 },
  canWrite: true,
  writeBlockedReason: null,
  latest: null,
  history: [],
  historyLimit: 20,
  materialEffect: false,
};

const renderCard = (over: Record<string, unknown> = {}): string => renderToStaticMarkup(
  <TransitConsultationCard
    bilateral
    archived={false}
    phase="ready"
    read={READ}
    notice={null}
    error={null}
    pending={null}
    retryable={false}
    busy={null}
    decisionTokenFor={() => null}
    onPropose={() => {}}
    onConfirm={() => {}}
    onReject={() => {}}
    onRetry={() => {}}
    {...over}
  />,
);

describe('P3-C — avviso di esito non verificabile e errore insieme', () => {
  it('mostra l’avviso del tentativo ritirato anche quando la rilettura fallisce', () => {
    const html = renderCard({
      notice: CONSULTATION_PENDING_NOTICES.unverified.confirm,
      error: 'Consultazione non disponibile: riprova.',
      retryable: true,
    });
    expect(html).toContain('consultation-notice');
    expect(html).toContain('non è verificabile');
    expect(html).toContain('consultation-error');
  });

  it('senza avviso non inventa una nota', () => {
    expect(renderCard()).not.toContain('consultation-notice');
  });
});
