/**
 * WS-CONSIGLIO-INTERFACCIA — la prima proposta del Tesoro in Governo.
 * ==================================================================
 * Perché esiste: la proposta canonica vive già nel journal del server e la coda
 * degli ordini è l'autorità sugli atti pendenti. Questa scheda le collega
 * all'Ufficio del Governo **senza** una seconda memoria: legge la proposta dal
 * server, mostra i soli campi pubblicati e, quando il Presidente firma, usa il
 * comando del registro (`sign`) per accodare l'ordine con la coda esistente.
 *
 * Regole:
 *  - lo scope (partita, ramo, turno, revisione, versione coda) arriva dalla
 *    lettura del server; il client non compone né ancora né fatti;
 *  - una sola creazione idempotente per scope, dopo la lettura corrente: un
 *    riapri/refresh rilegge la stessa proposta e non ne crea un'altra;
 *  - approvare NON firma e NON accoda: rende modificabile il testo dell'azione.
 *    La firma è un comando separato, esplicito e senza effetto automatico;
 *  - un esito incerto della firma non diventa un successo locale: la richiesta
 *    esatta resta disponibile e la riconciliazione è una rilettura del server;
 *  - costo ed effetto atteso restano `null` = «non misurato». Non si inventano
 *    cifre, stati o esiti; «firmata» non significa «eseguita»;
 *  - un server vecchio che non conosce la rotta (404) non rompe il Consulente,
 *    il Consiglio o gli atti legacy: la scheda lo dice e si ritira.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  gameApi,
  type CouncilProposalContextView,
  type CouncilProposalCreateView,
  type CouncilProposalDecision,
  type CouncilProposalDecideBody,
  type CouncilProposalSignBody,
  type CouncilProposalStatus,
  type CouncilProposalView,
} from '../../services/api';
import './councilProposalCard.css';

/**
 * Stesso tetto del dominio server per un campo della proposta. Il client lo
 * ripete per dare un errore immediato, non per allargare il contratto.
 */
export const COUNCIL_PROPOSAL_ACTION_MAX_CHARS = 1200;

const STATUS_LABELS: Record<CouncilProposalStatus, string> = {
  proposed: 'In attesa di decisione',
  approved: 'Bozza approvata, da firmare',
  rejected: 'Respinta',
  signed: 'Firmata',
};

/** L'etichetta breve della sedia nel roster, derivata dalla STESSA proposta. */
export function councilRosterStateLabel(proposal: CouncilProposalView | null): string | null {
  if (!proposal) return null;
  if (proposal.status === 'proposed') return 'proposta in attesa';
  if (proposal.status === 'approved') return 'bozza approvata';
  if (proposal.status === 'rejected') return 'proposta respinta';
  return 'proposta firmata';
}

interface PendingSign {
  proposalId: string;
  version: number;
  body: CouncilProposalSignBody;
}

/**
 * Ciò che la scheda ha già applicato. La versione di una proposta cresce a ogni
 * comando accettato: una lettura che ne riporta una più vecchia è partita prima
 * ed è arrivata dopo, quindi non deve riscrivere lo schermo.
 */
interface AppliedSnapshot {
  proposalId: string;
  version: number;
  rank: number;
}

const STATUS_RANK: Record<CouncilProposalStatus, number> = {
  proposed: 0,
  approved: 1,
  rejected: 2,
  signed: 3,
};

function snapshotOf(proposal: CouncilProposalView): AppliedSnapshot {
  return { proposalId: proposal.id, version: proposal.version, rank: STATUS_RANK[proposal.status] };
}

/** `true` solo se `found` non fa regredire ciò che è già a schermo. */
function forwardRead(applied: AppliedSnapshot | null, found: CouncilProposalView): boolean {
  if (!applied) return true;
  if (applied.proposalId !== found.id) return false;
  if (found.version !== applied.version) return found.version > applied.version;
  return STATUS_RANK[found.status] >= applied.rank;
}

interface CouncilErrorInfo {
  text: string;
  /** La richiesta era ancorata a un mondo che il server non considera più attuale. */
  stale: boolean;
  /**
   * `true` quando il server ha risposto e la richiesta NON è stata applicata;
   * `false` quando l'esito è ignoto (rete assente, 5xx senza codice).
   */
  definitive: boolean;
}

/**
 * La bozza approvata è ancora nel registro: la POST di firma può essere solo in
 * ritardo, quindi la richiesta esatta resta disponibile e va detto che non può
 * duplicare l'ordine. Cancellarla qui promuoverebbe un esito non confermato.
 */
const PENDING_SIGN_STILL_DRAFT =
  'Il registro mostra ancora la bozza approvata: la firma non risulta registrata. '
  + '«Riprova la stessa firma» rimanda la richiesta identica: non può creare un secondo ordine.';

/** Uscire dalla verifica non dichiara nulla: nessun successo e nessun fallimento. */
const PENDING_SIGN_EXIT =
  'Verifica chiusa senza riprovare: se la firma era passata, l’ordine è già in coda. '
  + 'Firmare di nuovo manda la stessa proposta e il registro non crea un secondo ordine.';

const ERROR_TEXT: Record<string, string> = {
  stale_version: 'La proposta è cambiata: rileggi prima di riprovare.',
  stale_anchor: 'Il turno o la revisione sono cambiati: rileggi la proposta.',
  council_proposal_stale_context: 'Il mondo è cambiato: rileggi la proposta prima di riprovare.',
  council_proposal_stale_queue: 'La coda degli ordini è cambiata: rileggi la proposta.',
  invalid_transition: 'Lo stato della proposta non consente questa azione: rileggi.',
  already_signed: 'La proposta risulta già firmata: rileggi il registro.',
  not_found: 'Questa proposta non è più nel registro attivo.',
  archived: 'Questa proposta appartiene a un registro archiviato e non è più modificabile.',
  duplicate_action: 'L’ordine è già collegato a un’altra proposta.',
  enqueue_failed: 'Non è stato possibile accodare l’ordine: la firma non è passata.',
  council_proposal_facts_unavailable: 'I dati del Tesoro non sono misurati: nessuna proposta è stata creata.',
  council_proposal_seat_unsupported: 'Questa sedia non ha ancora una proposta supportata dal server.',
  session_cold: 'La partita non è ancora caricata in memoria: riapri il Governo tra poco.',
  simulation_in_progress: 'Una simulazione è in corso: il Consiglio attende la fine del turno.',
  simulation_paused: 'Un salto è in pausa: scegli Continua o Intervieni prima di usare il Consiglio.',
  invalid_seat: 'Sedia del Consiglio non valida.',
  invalid_body: 'Il testo non è valido: controlla la lunghezza e i caratteri.',
  content_not_allowed: 'Il testo si modifica solo con la decisione di modifica.',
};

function councilErrorMessage(error: unknown): CouncilErrorInfo {
  if (error instanceof ApiError) {
    const code = error.code ?? '';
    const stale = code === 'stale_version' || code === 'stale_anchor'
      || code === 'council_proposal_stale_context' || code === 'council_proposal_stale_queue';
    // Un codice macchina è una risposta esplicita del server; un 5xx senza
    // codice può essere un proxy che ha perso la risposta dopo il commit.
    const definitive = Boolean(code) || error.status < 500;
    return {
      text: ERROR_TEXT[code] ?? 'Il registro del Consiglio ha rifiutato la richiesta. Riprova.',
      stale,
      definitive,
    };
  }
  return { text: 'Il registro del Consiglio non risponde ora. Riprova.', stale: false, definitive: false };
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function declared(value: string | null, missing: string): { text: string; unknown: boolean } {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed ? { text: trimmed, unknown: false } : { text: missing, unknown: true };
}

function queueProof(proposal: CouncilProposalView): string {
  if (proposal.queueState === 'processing') {
    return 'La coda dichiara l’ordine in elaborazione. Nessun effetto applicato è ancora provato.';
  }
  if (proposal.queueState === 'pending') {
    return 'La coda contiene l’ordine collegato: è in attesa, non ancora eseguito.';
  }
  if (proposal.status === 'signed') {
    return 'Nessuna prova di coda per questo ordine: non dichiariamo né esecuzione né fallimento.';
  }
  return '';
}

export interface CouncilProposalCardProps {
  /** La scheda legge solo a Ufficio aperto: niente richieste da chiuso. */
  open: boolean;
  gameId: string;
  seat: string;
  /** Partita + ramo + turno + mandato: un cambio invalida letture e richieste. */
  scopeKey: string;
  /**
   * Rilettura canonica della coda (`GET /actions/queue`). Non accoda: è
   * l'unico modo con cui la scheda sincronizza il vero Registro degli atti.
   */
  onRefreshPendingActions?: () => Promise<void>;
  /** La proposta della stessa lettura, per l'etichetta della sedia nel roster. */
  onProposalChange?: (proposal: CouncilProposalView | null) => void;
}

export function CouncilProposalCard({
  open,
  gameId,
  seat,
  scopeKey,
  onRefreshPendingActions,
  onProposalChange,
}: CouncilProposalCardProps) {
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ready' | 'unavailable' | 'error'>('idle');
  const [context, setContext] = useState<CouncilProposalContextView | null>(null);
  const [proposal, setProposal] = useState<CouncilProposalView | null>(null);
  const [draftAction, setDraftAction] = useState('');
  const [busy, setBusy] = useState<'creating' | 'deciding' | 'saving' | 'signing' | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pendingSign, setPendingSign] = useState<PendingSign | null>(null);

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const scopeRef = useRef(scopeKey);
  const epochRef = useRef(0);
  const readRef = useRef<AbortController | null>(null);
  /** La richiesta esatta sospesa, leggibile anche dentro una lettura asincrona. */
  const pendingSignRef = useRef<PendingSign | null>(null);
  /** Ciò che è già a schermo: nessuna lettura partita prima lo riporta indietro. */
  const appliedRef = useRef<AppliedSnapshot | null>(null);
  /** Ordine di partenza delle riconciliazioni: solo la più recente si applica. */
  const reconcileSeqRef = useRef(0);
  const appliedReadRef = useRef(0);
  const createdForScopeRef = useRef<string | null>(null);
  /** La creazione in corso: una seconda lettura la attende invece di duplicarla. */
  const creatingRef = useRef<{ scope: string; promise: Promise<CouncilProposalCreateView> } | null>(null);

  openRef.current = open;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const live = useCallback((scope: string): boolean => (
    mountedRef.current && openRef.current && scopeRef.current === scope
  ), []);

  const rememberPendingSign = useCallback((next: PendingSign | null): void => {
    pendingSignRef.current = next;
    setPendingSign(next);
  }, []);

  /** Applica una lettura accettata, ricordando il suo ordine di partenza. */
  const applyRead = useCallback((seq: number, found: CouncilProposalView): void => {
    if (seq > appliedReadRef.current) appliedReadRef.current = seq;
    appliedRef.current = snapshotOf(found);
  }, []);

  /** Applica l'esito di un comando: le letture già partite sono superate. */
  const applyMutation = useCallback((next: CouncilProposalView): void => {
    appliedReadRef.current = reconcileSeqRef.current;
    appliedRef.current = snapshotOf(next);
  }, []);

  /**
   * Lettura canonica e, se il registro è vuoto, UNA creazione idempotente per
   * scope. `manual` è un click esplicito dell'utente: solo allora si ritenta
   * una creazione già tentata. Il flusso automatico non genera churn.
   */
  const load = useCallback(async (manual = false): Promise<void> => {
    if (!openRef.current || !gameId) return;
    const scope = scopeRef.current;
    const epoch = ++epochRef.current;
    const controller = new AbortController();
    readRef.current?.abort();
    readRef.current = controller;
    const current = (): boolean => !controller.signal.aborted
      && epoch === epochRef.current
      && live(scope);
    setPhase('loading');
    setError('');
    try {
      const read = await gameApi.councilProposals(gameId, seat, controller.signal);
      if (!current()) return;
      setContext(read);
      const first = read.proposals[0] ?? null;
      if (first) {
        applyMutation(first);
        setProposal(first);
        setDraftAction(first.content.action);
        setPhase('ready');
        return;
      }
      if (createdForScopeRef.current === scope && !manual) {
        // Una seconda lettura (es. l'effetto doppio di StrictMode) non crea
        // nulla: se una creazione è in corso, ne aspetta l'esito autorevole.
        const inflight = creatingRef.current;
        if (inflight && inflight.scope === scope) {
          try {
            const created = await inflight.promise;
            if (!current()) return;
            setContext(previous => previous ? { ...previous, queueVersion: created.queueVersion } : previous);
            applyMutation(created.proposal);
            setProposal(created.proposal);
            setDraftAction(created.proposal.content.action);
            setPhase('ready');
          } catch (failure) {
            if (!current()) return;
            setError(councilErrorMessage(failure).text);
            setPhase('error');
          }
          return;
        }
        setProposal(null);
        setPhase('ready');
        return;
      }
      createdForScopeRef.current = scope;
      setBusy('creating');
      const creation = gameApi.createCouncilProposal(gameId, {
        seat,
        branchId: read.branchId,
        turn: read.turn,
        worldRevision: read.worldRevision,
        queueVersion: read.queueVersion,
      });
      creatingRef.current = { scope, promise: creation };
      try {
        const created = await creation;
        if (!current()) return;
        setContext(previous => previous ? { ...previous, queueVersion: created.queueVersion } : previous);
        applyMutation(created.proposal);
        setProposal(created.proposal);
        setDraftAction(created.proposal.content.action);
        setPhase('ready');
      } finally {
        if (creatingRef.current?.promise === creation) creatingRef.current = null;
      }
    } catch (failure) {
      if (!current() || isAbort(failure)) return;
      if (failure instanceof ApiError && failure.status === 404) {
        setPhase('unavailable');
        return;
      }
      setError(councilErrorMessage(failure).text);
      setPhase('error');
    } finally {
      if (current()) setBusy(null);
    }
  }, [gameId, seat, live, applyMutation]);

  // Un cambio di partita/ramo/turno/mandato non conserva nulla della scheda
  // precedente: niente stato approvato o firma di un altro mondo.
  useEffect(() => {
    scopeRef.current = scopeKey;
    epochRef.current += 1;
    readRef.current?.abort();
    readRef.current = null;
    setProposal(null);
    setContext(null);
    setDraftAction('');
    rememberPendingSign(null);
    appliedRef.current = null;
    reconcileSeqRef.current = 0;
    appliedReadRef.current = 0;
    setError('');
    setNotice('');
    setBusy(null);
    setPhase(open && gameId ? 'loading' : 'idle');
    // A Governo chiuso la prossima apertura riparte da una lettura nuova: se il
    // journal non ha più una proposta attiva (es. ripristino) si può ritentare
    // UNA creazione idempotente, invece di restare con una scheda vuota.
    if (!open) createdForScopeRef.current = null;
    if (open && gameId) void load();
    return () => { epochRef.current += 1; readRef.current?.abort(); };
  }, [open, gameId, scopeKey, seat, load, rememberPendingSign]);

  useEffect(() => { onProposalChange?.(proposal); }, [proposal, onProposalChange]);

  /**
   * Riconciliazione: rilegge la STESSA proposta e la prova di coda. Non firma,
   * non accoda, non applica una bozza utente a una proposta diversa.
   */
  const reconcile = useCallback(async (proposalId: string, scope: string): Promise<void> => {
    const seq = ++reconcileSeqRef.current;
    try {
      const read = await gameApi.councilProposals(gameId, seat);
      if (!live(scope) || seq <= appliedReadRef.current) return;
      const found = read.proposals.find(candidate => candidate.id === proposalId) ?? null;
      if (!found) return;
      // Due GET sovrapposte possono rispondere fuori ordine: quella partita
      // prima della firma non tocca la scheda, quindi non cambia la proposta
      // mostrata, l'ancora del prossimo comando, né riabilita la firma.
      if (!forwardRead(appliedRef.current, found)) return;
      applyRead(seq, found);
      setContext(read);
      setProposal(found);
      if (found.status !== 'approved') setDraftAction(found.content.action);
      if (found.status === 'signed') {
        rememberPendingSign(null);
        setError('');
        setNotice('Il registro del Consiglio conferma la firma. «Firmata» non significa «eseguita».');
      } else if (found.status === 'approved' && pendingSignRef.current?.proposalId === found.id) {
        // La bozza è ancora nel registro: la POST può essere solo in ritardo.
        // Non si cancella la richiesta esatta, non si promuove nulla a successo.
        setNotice(PENDING_SIGN_STILL_DRAFT);
      }
    } catch {
      // La riconciliazione è una lettura: se fallisce, la richiesta esatta resta
      // visibile e nessuno stato locale viene promosso a successo.
    }
  }, [gameId, seat, live, applyRead, rememberPendingSign]);

  const decide = async (decision: CouncilProposalDecision): Promise<void> => {
    if (!proposal || !context || busy !== null || pendingSign) return;
    const trimmed = draftAction.trim();
    if (decision === 'modify' && (!trimmed || trimmed.length > COUNCIL_PROPOSAL_ACTION_MAX_CHARS || !draftDirty)) return;
    const scope = scopeRef.current;
    const version = proposal.version;
    epochRef.current += 1;
    setBusy(decision === 'modify' ? 'saving' : 'deciding');
    setError('');
    setNotice('');
    if (decision !== 'modify') rememberPendingSign(null);
    try {
      const body: CouncilProposalDecideBody = {
        seat,
        branchId: context.branchId,
        turn: context.turn,
        worldRevision: context.worldRevision,
        version,
        decision,
        ...(decision === 'modify' ? { actionText: trimmed } : {}),
      };
      const result = await gameApi.decideCouncilProposal(gameId, proposal.id, body);
      if (!live(scope)) return;
      setContext(previous => previous ? { ...previous, queueVersion: result.queueVersion } : previous);
      applyMutation(result.proposal);
      setProposal(result.proposal);
      setDraftAction(result.proposal.content.action);
      setNotice(
        decision === 'approve'
          ? 'Bozza approvata. Leggila, correggila se serve e firmala con un comando separato: nulla è ancora in coda.'
          : decision === 'reject'
            ? 'Proposta respinta: non può essere firmata.'
            : 'Modifica salvata: la firma userà questa versione.',
      );
    } catch (failure) {
      if (!live(scope)) return;
      const info = councilErrorMessage(failure);
      setError(info.text);
      // La modifica digitata NON viene scartata: si rilegge solo con un click.
      if (info.stale && decision === 'modify') {
        setNotice('La tua modifica resta qui, non applicata: rileggi la proposta prima di salvare di nuovo.');
      }
    } finally {
      if (live(scope)) setBusy(null);
    }
  };

  /**
   * Firma esplicita. `exact` è la richiesta salvata dopo un esito incerto: si
   * rimanda identica (stesso id, versione e ancora), così il server la
   * riconosce come replay e non crea un secondo ordine.
   */
  const sign = async (exact?: PendingSign): Promise<void> => {
    if (!context || busy !== null) return;
    if (!exact && !proposal) return;
    const request: PendingSign = exact ?? {
      proposalId: proposal!.id,
      version: proposal!.version,
      body: {
        seat,
        branchId: context.branchId,
        turn: context.turn,
        worldRevision: context.worldRevision,
        version: proposal!.version,
      },
    };
    const scope = scopeRef.current;
    epochRef.current += 1;
    setBusy('signing');
    setError('');
    if (!exact) { setNotice(''); rememberPendingSign(null); }
    try {
      const result = await gameApi.signCouncilProposal(gameId, request.proposalId, request.body);
      // La coda è canonica: la si rilegge anche se questa scheda non è più viva.
      void onRefreshPendingActions?.();
      if (!live(scope)) return;
      applyMutation(result.proposal);
      setProposal(result.proposal);
      setDraftAction(result.proposal.content.action);
      rememberPendingSign(null);
      setNotice(result.replayed
        ? 'La firma era già registrata: l’ordine è lo stesso, non ne è stato creato un altro.'
        : 'Proposta firmata e ordine aggiunto al Registro degli atti. «Firmata» non significa ancora «eseguita».');
      void reconcile(request.proposalId, scope);
    } catch (failure) {
      const info = councilErrorMessage(failure);
      if (!info.definitive) {
        // Esito ignoto: nessun successo locale. Si rilegge la coda e la stessa
        // proposta, e la richiesta esatta resta disponibile per il retry.
        void onRefreshPendingActions?.();
        if (live(scope)) {
          rememberPendingSign(request);
          setNotice('Esito della firma non confermato: verifica il registro. Se la firma è passata, l’ordine è già in coda.');
          void reconcile(request.proposalId, scope);
        }
      } else if (live(scope)) {
        // Il server ha risposto: la firma non è passata con questa richiesta.
        rememberPendingSign(null);
        setError(info.text);
        void reconcile(request.proposalId, scope);
      }
    } finally {
      if (live(scope)) setBusy(null);
    }
  };

  if (!open || !gameId) return null;

  const draftDirty = Boolean(proposal) && draftAction !== proposal!.content.action;
  const draftTrimmed = draftAction.trim();
  const draftValid = Boolean(draftTrimmed) && draftTrimmed.length <= COUNCIL_PROPOSAL_ACTION_MAX_CHARS;
  const cost = proposal ? declared(proposal.content.cost, 'Non misurato: la proposta non dichiara un costo.') : null;
  const effect = proposal ? declared(proposal.content.expectedEffect, 'Non misurato: la proposta non dichiara un effetto atteso.') : null;
  const locked = busy !== null || pendingSign !== null;
  const checking = busy !== null;
  const showSign = proposal?.status === 'approved' && !pendingSign;

  return (
    <section
      className="council-proposal-card"
      aria-labelledby="council-proposal-heading"
      aria-busy={busy !== null}
      data-proposal-id={proposal?.id ?? ''}
      data-status={proposal?.status ?? ''}
      data-version={proposal?.version ?? ''}
      data-seat={seat}
    >
      <header className="council-proposal-head">
        <p className="council-proposal-kicker">PROPOSTA DEL TESORO</p>
        <h3 className="council-proposal-title" id="council-proposal-heading">
          {proposal ? proposal.content.title : 'La prima proposta del Consiglio'}
        </h3>
        {proposal && (
          <p className="council-proposal-state">
            <span className={`council-proposal-badge council-proposal-badge-${proposal.status}`}>{STATUS_LABELS[proposal.status]}</span>
            <span className="council-proposal-meta">versione {proposal.version} · {proposal.changedDate || proposal.createdDate}</span>
          </p>
        )}
      </header>

      {phase === 'loading' && busy !== 'creating' && (
        <p className="council-proposal-note" role="status">Lettura della proposta del Tesoro…</p>
      )}
      {phase === 'loading' && busy === 'creating' && (
        <p className="council-proposal-note" role="status">Preparazione della prima proposta del Tesoro…</p>
      )}

      {phase === 'unavailable' && (
        <p className="council-proposal-note" role="status">
          Il registro delle proposte non è disponibile su questo server. Il Primo Consulente, il Consiglio e il
          registro degli atti restano utilizzabili come prima.
        </p>
      )}

      {phase === 'error' && (
        <div className="council-proposal-error" role="alert">
          <p>{error || 'Il registro del Consiglio non risponde ora. Riprova.'}</p>
          <div className="council-proposal-actions">
            <button type="button" onClick={() => void load()} disabled={locked}>Rileggi la proposta</button>
            <button type="button" onClick={() => void load(true)} disabled={locked}>Riprova la creazione</button>
          </div>
        </div>
      )}

      {phase === 'ready' && !proposal && (
        <div className="council-proposal-empty">
          <p className="council-proposal-note">
            Nessuna proposta attiva per questo turno. La creazione è idempotente: non vengono aperti più registri.
          </p>
          <div className="council-proposal-actions">
            <button type="button" onClick={() => void load()} disabled={locked}>Rileggi la proposta</button>
            <button type="button" className="council-proposal-primary" onClick={() => void load(true)} disabled={locked}>
              Prepara la proposta
            </button>
          </div>
        </div>
      )}

      {proposal && phase !== 'unavailable' && (
        <>
          <dl className="council-proposal-facts">
            <div>
              <dt>Problema</dt>
              <dd data-unknown={false}>{proposal.content.problem}</dd>
            </div>
            <div>
              <dt>Azione proposta</dt>
              <dd data-unknown={false}>{proposal.content.action}</dd>
            </div>
            <div className="council-proposal-declarations">
              <div>
                <dt>Costo proposto</dt>
                <dd data-unknown={cost!.unknown}>{cost!.text}</dd>
              </div>
              <div>
                <dt>Effetto atteso</dt>
                <dd data-unknown={effect!.unknown}>{effect!.text}</dd>
              </div>
            </div>
            <div>
              <dt>Rischio</dt>
              <dd data-unknown={false}>{proposal.content.risk}</dd>
            </div>
          </dl>
          <p className="council-proposal-caveat">
            Costo ed effetto sono ciò che la proposta <em>dichiara</em>, non misure già applicate. La firma accoda
            un ordine: non esegue il turno e non garantisce l’esito.
          </p>

          {showSign && (
            <div className="council-proposal-edit">
              <label htmlFor="council-proposal-action">Azione della bozza approvata (modificabile)</label>
              <textarea
                id="council-proposal-action"
                value={draftAction}
                maxLength={COUNCIL_PROPOSAL_ACTION_MAX_CHARS}
                rows={4}
                disabled={locked}
                aria-describedby="council-proposal-action-help council-proposal-action-count"
                onChange={event => setDraftAction(event.target.value)}
              />
              <p className="council-proposal-help" id="council-proposal-action-help">
                La firma usa il testo <strong>salvato</strong>: se hai modifiche non salvate, salva o annulla prima di firmare.
              </p>
              <p className="council-proposal-count" id="council-proposal-action-count">
                {draftAction.length}/{COUNCIL_PROPOSAL_ACTION_MAX_CHARS} caratteri
              </p>
            </div>
          )}

          {proposal.status === 'signed' && (
            <div className="council-proposal-signed">
              <p>
                Firmata{proposal.actionId ? ` · ordine ${proposal.actionId}` : ' · nessun ordine collegato'}.
                {' '}La proposta non è più modificabile.
              </p>
              <p className="council-proposal-note">{queueProof(proposal)}</p>
            </div>
          )}

          {proposal.status === 'rejected' && (
            <p className="council-proposal-note">
              Proposta respinta: resta consultabile e non può essere firmata. Puoi rileggerla o aprire una seduta.
            </p>
          )}

          {pendingSign && (
            <div className="council-proposal-uncertain" role="status">
              <p>
                {notice || 'Esito della firma non confermato: verifica il registro prima di riprovare.'}
              </p>
              <div className="council-proposal-actions">
                <button type="button" onClick={() => void reconcile(pendingSign.proposalId, scopeRef.current)} disabled={checking}>
                  Verifica la firma
                </button>
                <button type="button" className="council-proposal-primary" onClick={() => void sign(pendingSign)} disabled={checking}>
                  Riprova la stessa firma
                </button>
                <button
                  type="button"
                  onClick={() => {
                    // Uscire non dichiara nulla: nessun successo, nessun fallimento.
                    rememberPendingSign(null);
                    setNotice(PENDING_SIGN_EXIT);
                  }}
                  disabled={checking}
                >
                  Esci senza riprovare
                </button>
              </div>
            </div>
          )}

          {!pendingSign && (
            <div className="council-proposal-actions">
              {proposal.status === 'proposed' && (
                <>
                  <button type="button" className="council-proposal-primary" onClick={() => void decide('approve')} disabled={locked}>
                    Approva la proposta
                  </button>
                  <button type="button" onClick={() => void decide('reject')} disabled={locked}>
                    Rifiuta la proposta
                  </button>
                </>
              )}
              {showSign && (
                <>
                  <button
                    type="button"
                    onClick={() => void decide('modify')}
                    disabled={locked || !draftDirty || !draftValid}
                  >
                    Salva modifica
                  </button>
                  <button
                    type="button"
                    onClick={() => setDraftAction(proposal.content.action)}
                    disabled={locked || !draftDirty}
                  >
                    Annulla modifiche
                  </button>
                  <button
                    type="button"
                    className="council-proposal-primary"
                    onClick={() => void sign()}
                    disabled={locked || draftDirty || !draftValid}
                    aria-describedby={draftDirty ? 'council-proposal-unsaved' : undefined}
                  >
                    Firma la bozza
                  </button>
                  {draftDirty && (
                    <p className="council-proposal-help" id="council-proposal-unsaved">
                      Ci sono modifiche non salvate: la firma è disabilitata finché non le salvi o le annulli.
                    </p>
                  )}
                </>
              )}
              <button type="button" onClick={() => void load()} disabled={locked || busy !== null}>
                Rileggi
              </button>
            </div>
          )}

          {notice && !pendingSign && <p className="council-proposal-notice" role="status">{notice}</p>}
          {error && <p className="council-proposal-alert" role="alert">{error}</p>}
        </>
      )}
    </section>
  );
}

export default CouncilProposalCard;
