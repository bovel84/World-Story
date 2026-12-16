import { useId, useState } from 'react';
import { formatDateNumeric } from '../../utils/format';
import type { CouncilProposalDecideBody, CouncilProposalMeasure, CouncilProposalOfficeView, CouncilProposalView } from '../../services/api';
import { amountInput, isDebtRetirementProposal, parseAmountInput, proposalAmountMld, quoteAllowsAmount } from './councilDebtRetirement';
import { seatSpeaker } from './councilMeeting';
import { CABINET_SEATS, type CabinetSeat } from './seatDecisionBoards';
import './councilDocket.css';

export const isOpenProposal = (p: CouncilProposalView) =>
  (p.status === 'proposed' || p.status === 'approved') && p.review?.disposition !== 'withdrawn';

export function councilProposalStatusLabel(p: CouncilProposalView): string {
  if (p.status === 'signed') return 'Firmata';
  if (p.status === 'rejected') return 'Rifiutata';
  if (p.review?.disposition === 'withdrawn') return 'Ritirata';
  if (p.review?.disposition === 'unverified') return 'Da verificare';
  if (p.review?.disposition === 'needs_review') return 'Da riapprovare';
  return p.status === 'approved' ? 'Bozza approvata' : 'In attesa';
}

function minister(seat: string) {
  return CABINET_SEATS.includes(seat as CabinetSeat) ? seatSpeaker(seat as CabinetSeat) : 'Ministro';
}

export function selectCouncilJournalProposal(rows: readonly CouncilProposalView[], seat: string, id?: string | null) {
  return id ? rows.find(p => p.id === id) ?? null : rows.find(p => p.seat === seat && isOpenProposal(p)) ?? null;
}

function CostEffect({ proposal }: { proposal: CouncilProposalView }) {
  const quote = proposal.review?.quote;
  return <dl className="council-docket-fields">
    <div><dt>Costo</dt><dd>{quote?.cost ?? (!proposal.review ? proposal.content.cost : null) ?? 'Non verificato'}</dd></div>
    <div><dt>Durata</dt><dd>{quote?.duration ?? 'Non verificata'}</dd></div>
    <div><dt>Effetto atteso</dt><dd>{quote?.effect ?? proposal.content.expectedEffect ?? 'Non verificato'}</dd></div>
  </dl>;
}

export function CouncilProposalsList({ office, error, onRetry, onOpen }: {
  office: CouncilProposalOfficeView | null;
  error?: string | null;
  onRetry?: () => void;
  onOpen: (proposal: CouncilProposalView) => void;
}) {
  const rows = office?.proposals ?? [];
  const open = rows.filter(isOpenProposal);
  const closed = rows.filter(p => !isOpenProposal(p));
  const item = (p: CouncilProposalView) => <li key={p.id} data-proposal-id={p.id}>
    <button type="button" className="council-docket-row" onClick={() => onOpen(p)}>
      <strong>{p.content.title}</strong>
      <span>{minister(p.seat)} · {formatDateNumeric(p.createdDate) || p.createdDate} · {councilProposalStatusLabel(p)}</span>
      <span>{p.review?.quote?.cost ?? (!p.review ? p.content.cost : null) ?? 'Costo non verificato'}{p.content.expectedEffect ? ` · ${p.review?.quote?.effect ?? p.content.expectedEffect}` : ''}</span>
      {p.review && <small>{p.review.reason}</small>}
    </button>
  </li>;
  return <section className="council-docket" aria-label="Proposte">
    <header className="council-docket-header"><h3>Proposte</h3>{office && <span className="council-docket-chip">{office.pendingCount} in attesa</span>}</header>
    {office?.rule && <p>{office.rule}</p>}
    {error ? <p role="alert">{error} {onRetry && <button type="button" onClick={onRetry}>Riprova</button>}</p>
      : !office ? <p role="status">Lettura delle proposte…</p>
        : open.length === 0 ? <p>Nessuna proposta aperta.</p> : null}
    {open.length > 0 && <ul className="council-docket-list">{open.map(item)}</ul>}
    {!!office?.assessments.length && <details>
      <summary>Come propongono i ministri</summary>
      <ul className="council-docket-assessments">{office.assessments.map(entry =>
        <li key={entry.seat}><strong>{minister(entry.seat)}:</strong> {entry.reason}</li>)}</ul>
    </details>}
    {closed.length > 0 && <details>
      <summary>Registro delle proposte · {closed.length}</summary>
      <ul className="council-docket-list">{closed.map(item)}</ul>
    </details>}
  </section>;
}

type DecisionFields = Pick<CouncilProposalDecideBody, 'decision' | 'actionText' | 'amountMld'>;

export function CouncilJournalProposal({ proposal, measure, busy, error, mode = 'seduta', onDecide, onSign }: {
  proposal: CouncilProposalView;
  measure?: CouncilProposalMeasure | null;
  busy?: boolean;
  error?: string | null;
  mode?: 'seduta' | 'tavola';
  onDecide: (data: DecisionFields) => Promise<boolean> | void;
  onSign: () => void;
}) {
  const editId = useId();
  const [edit, setEdit] = useState<{ value: string; version: number } | null>(null);
  const retirement = isDebtRetirementProposal(proposal.intentKey);
  const amount = retirement && edit ? parseAmountInput(edit.value) : null;
  const isOpen = isOpenProposal(proposal);
  const blocked = proposal.review?.disposition === 'unverified' || (!!proposal.review && !proposal.review.quote);
  const staleEdit = !!edit && edit.version !== proposal.version;
  const prior = proposal.review?.previousQuote;
  return <article className="council-docket council-docket-card" data-proposal-id={proposal.id} data-status={proposal.review?.disposition ?? proposal.status}
    aria-label={mode === 'tavola' ? 'Proposta attuale del registro' : 'Scheda proposta'}>
    <header className="council-docket-header">
      <h4>{proposal.content.title}</h4>
      <span className="council-docket-chip">{councilProposalStatusLabel(proposal)}</span>
    </header>
    <p className="council-docket-meta">{minister(proposal.seat)} · {formatDateNumeric(proposal.createdDate) || proposal.createdDate}{proposal.review?.origin === 'requested' ? ' · Su richiesta' : ''}</p>
    <p>{proposal.content.problem}</p>
    <p><strong>Misura:</strong> {proposal.content.action}</p>
    <CostEffect proposal={proposal} />
    <p><strong>Rischio:</strong> {proposal.content.risk}</p>
    {proposal.review && <p className="council-docket-note">
      <strong>{proposal.review.disposition === 'withdrawn' ? 'Motivo del ritiro' : 'Valutazione'} · {formatDateNumeric(proposal.review.evaluatedAt) || proposal.review.evaluatedAt}:</strong>{' '}{proposal.review.reason}
    </p>}
    {prior && proposal.review?.disposition === 'needs_review' && <p className="council-docket-note" role="status">
      <strong>Prima:</strong> {prior.cost ?? 'Costo non verificato'} · {prior.duration ?? 'Durata non verificata'} · {prior.effect ?? 'Effetto non verificato'}.
      Il quadro sopra è il preventivo attuale: occorre approvarlo di nuovo.
    </p>}
    {proposal.status === 'signed' && <p>{proposal.execution?.state === 'applied' ? 'Applicata: ricevuta nel Registro degli atti.'
      : 'Firmata: l’esito si legge nel Registro degli atti.'}</p>}
    {error && <p role="alert">{error}</p>}
    {isOpen && edit && <div className="council-docket-edit">
      <label htmlFor={editId}>{retirement ? 'Importo del rimborso (mld USD)' : 'Testo dell’atto'}</label>
      {retirement ? <input id={editId} inputMode="decimal" value={edit.value} onChange={event => setEdit({ ...edit, value: event.target.value })} />
        : <textarea id={editId} rows={3} maxLength={1200} value={edit.value} onChange={event => setEdit({ ...edit, value: event.target.value })} />}
      {retirement && measure && <small>Massimo misurato: {amountInput(measure.maxAmountMld)} mld USD</small>}
      {staleEdit && <p role="status">La proposta è cambiata. Il tuo testo resta qui: controlla il nuovo quadro prima di riapplicarlo.</p>}
      <div className="council-docket-actions">
        <button type="button" disabled={busy || (retirement ? !quoteAllowsAmount(amount, measure) : !edit.value.trim())} onClick={() => {
          void Promise.resolve(onDecide(retirement && amount != null ? { decision: 'modify', amountMld: amount }
            : { decision: 'modify', actionText: edit.value })).then(ok => { if (ok !== false) setEdit(null); });
        }}>Salva modifica</button>
        <button type="button" onClick={() => setEdit(null)} disabled={busy}>Annulla</button>
      </div>
    </div>}
    {isOpen && !edit && <div className="council-docket-actions">
      {proposal.status !== 'approved' && <button type="button" className="council-docket-primary" disabled={busy || blocked}
        onClick={() => { void onDecide({ decision: 'approve' }); }}>{proposal.review?.disposition === 'needs_review' ? 'Riapprova' : 'Approva'}</button>}
      <button type="button" disabled={busy || (retirement && !measure)}
        onClick={() => setEdit({ value: retirement ? amountInput(proposalAmountMld(proposal.content.action)) : proposal.content.action, version: proposal.version })}>Modifica</button>
      <button type="button" disabled={busy} onClick={() => { void onDecide({ decision: 'reject' }); }}>Rifiuta</button>
      {proposal.status === 'approved' && <button type="button" className="council-docket-primary" disabled={busy || blocked} onClick={onSign}>Firma</button>}
    </div>}
  </article>;
}
