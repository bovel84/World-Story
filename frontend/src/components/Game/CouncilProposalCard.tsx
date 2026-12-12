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
  type CouncilProposalExecution,
  type CouncilProposalExecutionState,
  type CouncilProposalSignBody,
  type CouncilProposalStatus,
  type CouncilProposalView,
} from '../../services/api';
import {
  amountChanged,
  amountInput,
  displayedProposalAmountMld,
  isDebtRetirementProposal,
  measuredMaxExplanation,
  measuredQuote,
  parseAmountInput,
  proposalReasoning,
  quoteAllowsAmount,
} from './councilDebtRetirement';
import { formatDateOr } from '../../utils/format';
import { formatItalianDate, parseIsoDate } from './simulationCalendar';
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

/** Un giorno di gioco registrato e realmente esistente, in `GG/MM/AAAA`.
 *  Una data assente o impossibile (es. 31/02) non diventa un giorno: `''`. */
function registeredDay(value: string | null | undefined): string {
  const text = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
  const day = parseIsoDate(text);
  if (!day) return '';
  return `${String(day.day).padStart(2, '0')}/${String(day.month).padStart(2, '0')}/${day.year}`;
}

/**
 * Le sole etichette che la scheda può mostrare per `changedBy`. Un attore
 * sconosciuto non diventa testo libero del server: si omette, invece di
 * presentare un ruolo che il registro non ha dichiarato.
 */
const DECIDER_LABELS: Record<string, string> = {
  presidente: 'Presidente',
  tesoro: 'Ministro del Tesoro',
  lavori: 'Ministro dei Lavori',
  istruzione: 'Ministro dell’Istruzione',
  sanita: 'Ministro della Sanità',
  esteri: 'Ministro degli Esteri',
  interno: 'Ministro dell’Interno',
  guerra: 'Ministro della Guerra',
};

function councilDeciderLabel(changedBy: string | null | undefined): string | null {
  const key = String(changedBy ?? '').trim().toLowerCase();
  return DECIDER_LABELS[key] ?? null;
}

/**
 * La data REGISTRATA di una decisione chiusa: per la firma è quella dell'atto,
 * altrimenti la transizione del journal. Una data impossibile non diventa un
 * giorno e ricade sulla transizione quando esiste.
 */
function proposalDecisionDay(proposal: CouncilProposalView): string {
  const changed = registeredDay(proposal.changedDate) ? proposal.changedDate : '';
  if (proposal.status !== 'signed') return changed;
  const signed = proposal.execution?.signedDate;
  return registeredDay(signed) ? signed! : changed;
}

/**
 * P1 — la posizione del ministro accanto allo stato della sedia nel roster,
 * letta dallo STESSO journal della proposta (`CouncilProposalView`).
 *
 * La proposta è del ministro, quindi la sua posizione è «Favorevole» anche
 * dopo la firma del Presidente e dopo un rifiuto: il rifiuto è una decisione
 * del Presidente, non un ministro «contrario». Le date vengono solo da campi
 * registrati (creazione/ancora prima della firma, firma/transizione dopo) e
 * sono validate; se mancano, la frase resta senza data invece di inventarla.
 * «Firmato» non significa «eseguito».
 */
export function councilRosterStanceLabel(proposal: CouncilProposalView | null): string | null {
  if (!proposal) return null;
  if (proposal.status === 'signed') {
    const date = registeredDay(proposalDecisionDay(proposal));
    return date ? `Favorevole — atto firmato il ${date}` : 'Favorevole — atto firmato';
  }
  if (proposal.status === 'rejected') {
    const date = registeredDay(proposalDecisionDay(proposal));
    return date
      ? `Favorevole — proposta respinta dal Presidente il ${date}`
      : 'Favorevole — proposta respinta dal Presidente';
  }
  const date = registeredDay(proposal.createdDate) || registeredDay(proposal.anchor?.date);
  return date ? `Favorevole — proposta il ${date}` : 'Favorevole — proposta';
}

/**
 * La decisione già presa, con la sua data REGISTRATA (firma o transizione) e
 * l'attore che l'ha presa, se è un ruolo conosciuto. Non usa il preventivo
 * corrente: su una proposta chiusa quella data sarebbe un'altra istantanea,
 * non la storia della decisione.
 */
export function councilProposalDecidedContext(proposal: CouncilProposalView | null): string | null {
  if (!proposal || (proposal.status !== 'signed' && proposal.status !== 'rejected')) return null;
  const date = formatItalianDate(proposalDecisionDay(proposal));
  const label = proposal.status === 'signed' ? 'firmata' : 'respinta';
  const decider = councilDeciderLabel(proposal.changedBy);
  const by = decider ? ` dal ${decider}` : '';
  return date ? `Già decisa: ${label}${by} il ${date}.` : `Già decisa: ${label}${by}.`;
}

interface PendingSign {
  proposalId: string;
  body: CouncilProposalSignBody;
}

/**
 * Ciò che la scheda ha già applicato. La versione di una proposta cresce a ogni
 * comando accettato: una lettura che ne riporta una più vecchia è partita prima
 * ed è arrivata dopo, quindi non deve riscrivere lo schermo.
 *
 * Anche l'esecuzione è monotona: applicare una ricevuta non cambia la versione
 * della proposta, ma `applied` non può tornare a `queued` per via di una
 * lettura partita prima. Senza questo rango una GET vecchia cancellerebbe la
 * ricevuta visibile (e il contesto che la contiene).
 */
interface AppliedSnapshot {
  proposalId: string;
  version: number;
  rank: number;
  executionRank: number;
}

const STATUS_RANK: Record<CouncilProposalStatus, number> = {
  proposed: 0,
  approved: 1,
  rejected: 2,
  signed: 3,
};

const EXECUTION_RANK: Record<CouncilProposalExecutionState, number> = {
  unknown: 0,
  planned: 0,
  queued: 1,
  skipped: 2,
  applied: 3,
};

function snapshotOf(proposal: CouncilProposalView): AppliedSnapshot {
  return {
    proposalId: proposal.id,
    version: proposal.version,
    rank: STATUS_RANK[proposal.status],
    executionRank: EXECUTION_RANK[proposal.execution?.state ?? 'unknown'],
  };
}

/** `true` solo se `found` non fa regredire ciò che è già a schermo. */
function forwardRead(applied: AppliedSnapshot | null, found: CouncilProposalView): boolean {
  if (!applied) return true;
  if (applied.proposalId !== found.id) return false;
  if (found.version !== applied.version) return found.version > applied.version;
  if (EXECUTION_RANK[found.execution?.state ?? 'unknown'] < applied.executionRank) return false;
  return STATUS_RANK[found.status] >= applied.rank;
}

/**
 * Una lettura non può riportare indietro l'ancora o la coda. Vale per il
 * contesto che alimenta il Registro: una GET partita prima di un ritiro o di
 * una ricevuta non deve riscrivere cassa, prove e versione della coda.
 */
function contextForward(
  previous: CouncilProposalContextView | null,
  next: CouncilProposalContextView,
): boolean {
  if (!previous) return true;
  if (previous.branchId !== next.branchId) return true;
  if (next.worldRevision < previous.worldRevision || next.turn < previous.turn) return false;
  if (next.worldRevision === previous.worldRevision && next.turn === previous.turn
    && Number.isFinite(previous.queueVersion) && next.queueVersion < previous.queueVersion) {
    return false;
  }
  return true;
}

/** Per una lettura piena: una proposta DIVERSA non è una regressione di questa. */
function loadForward(applied: AppliedSnapshot | null, found: CouncilProposalView): boolean {
  if (!applied) return true;
  if (applied.proposalId !== found.id) return true;
  return forwardRead(applied, found);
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

/**
 * Una lettura vuota mentre la firma esatta è sospesa non è una prova di
 * assenza: il journal può non aver ancora scritto il commit. La scheda resta
 * quella già firmata/approvata e lo dice in modo accessibile.
 */
const PENDING_SIGN_EMPTY_READ =
  'Il registro non restituisce la proposta collegata a questa firma: l’esito resta NON confermato. '
  + 'Verifica il registro o riprova la stessa firma: il registro non crea un secondo ordine.';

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
  retirement_unavailable: 'Il Tesoro non ha una misura di rimborso sostenibile con la cassa e i titoli correnti.',
  amount_above_quote: 'Il preventivo del Tesoro è cambiato: l’importo supera il tetto corrente. Rileggi la misura.',
  invalid_amount: 'L’importo del rimborso deve essere un centesimo di miliardo esatto.',
  amount_not_allowed: 'L’importo si modifica solo per la misura del Tesoro.',
  quote_unavailable: 'Il preventivo del Tesoro non è più disponibile: la firma non è stata registrata.',
  stock_missing: 'La cassa del Tesoro non è leggibile: la firma non è stata registrata.',
  act_not_retirement: 'L’atto non è un rimborso del debito.',
  act_text_mismatch: 'Il testo firmato non è più quello canonico dell’atto.',
  queue_missing: 'L’ordine firmato non è più in coda: la firma non è stata registrata.',
  queue_text_mismatch: 'L’ordine in coda è stato riscritto: la firma non è stata registrata.',
  effect_conflict: 'L’atto è già registrato con un importo diverso.',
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

/** La prova tipizzata: nessun numero è promesso in anticipo, solo la ricevuta. */
function executionProof(
  execution: CouncilProposalExecution | null,
  proposal: CouncilProposalView,
): string {
  if (!execution) return queueProof(proposal);
  if (execution.state === 'applied' && execution.receipt) {
    const receipt = execution.receipt;
    return `Applicato il ${formatItalianDate(receipt.appliedDate) || receipt.appliedDate}: `
      + `cassa da ${receipt.cashBeforeMld.toFixed(2).replace('.', ',')} a ${receipt.cashAfterMld.toFixed(2).replace('.', ',')} mld, `
      + `debito lordo da ${receipt.grossDebtBeforeMld.toFixed(2).replace('.', ',')} a ${receipt.grossDebtAfterMld.toFixed(2).replace('.', ',')} mld, `
      + `debito netto invariato a ${receipt.netDebtAfterMld.toFixed(2).replace('.', ',')} mld.`;
  }
  if (execution.state === 'applied') {
    return 'Risulta applicato, ma la ricevuta non è leggibile: nessun numero viene inventato.';
  }
  if (execution.state === 'skipped') {
    return 'Non applicato: la chiusura non ha registrato un pagamento.';
  }
  if (execution.state === 'queued') {
    return 'In coda: la firma ha accodato l’ordine. Nessun effetto è applicato finché non esiste una ricevuta.';
  }
  if (execution.state === 'unknown') {
    return 'Nessuna prova tipizzata dell’atto: non dichiariamo l’esecuzione.';
  }
  return 'Previsto, non ancora firmato.';
}

type ProposalPhase = 'idle' | 'loading' | 'ready' | 'unavailable' | 'error';

/** La vista che il padre conserva mentre la scheda cambia posto. */
export interface CouncilProposalCardMemoryRecord {
  /**
   * Il proprietario che ha scritto per ultimo questa vista. Una scheda
   * sostituita (home ↔ seduta) non può sovrascrivere il contesto della nuova.
   */
  owner: symbol;
  applied: AppliedSnapshot | null;
  proposal: CouncilProposalView | null;
  context: CouncilProposalContextView | null;
  draftAction: string;
  amountDraft: string;
  pendingSign: PendingSign | null;
  /** La lettura vuota non ha ancora confermato né smentito la firma esatta. */
  pendingEmpty: boolean;
  notice: string;
  phase: ProposalPhase;
  createdForScope: boolean;
}

export interface CouncilProposalCardMemory {
  records: Map<string, CouncilProposalCardMemoryRecord>;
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
  /**
   * Il contesto della stessa lettura: politica, preventivo e prove tipizzate.
   * Il Registro degli atti usa questa lettura, non una seconda memoria.
   */
  onContextChange?: (context: CouncilProposalContextView | null) => void;
  /**
   * Una rilettura richiesta dal padre (es. dopo il ritiro di un ordine). Non
   * crea nulla: serve a lasciare il Registro allineato allo scope corrente.
   */
  refreshToken?: number;
  /**
   * Memoria per scope posseduta dal padre: la scheda cambia posto (home ↔
   * seduta del Tesoro) senza perdere la richiesta esatta, le bozze non salvate
   * né regredire su una lettura partita prima. Un cambio di scope non la
   * eredita; il padre la svuota.
   */
  memory?: CouncilProposalCardMemory;
}

export function CouncilProposalCard({
  open,
  gameId,
  seat,
  scopeKey,
  onRefreshPendingActions,
  onProposalChange,
  onContextChange,
  refreshToken = 0,
  memory,
}: CouncilProposalCardProps) {
  const memoryKey = `${gameId}|${seat}|${scopeKey}`;
  const bootRef = useRef<CouncilProposalCardMemoryRecord | null | undefined>(undefined);
  if (bootRef.current === undefined) bootRef.current = memory?.records.get(memoryKey) ?? null;
  const boot = bootRef.current;
  const [phase, setPhase] = useState<ProposalPhase>(boot?.phase ?? 'idle');
  const [context, setContext] = useState<CouncilProposalContextView | null>(boot?.context ?? null);
  const [proposal, setProposal] = useState<CouncilProposalView | null>(boot?.proposal ?? null);
  const [draftAction, setDraftAction] = useState(boot?.draftAction ?? '');
  const [amountDraft, setAmountDraft] = useState(boot?.amountDraft ?? '');
  const [busy, setBusy] = useState<'creating' | 'deciding' | 'saving' | 'signing' | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(boot?.notice ?? '');
  const [pendingSign, setPendingSign] = useState<PendingSign | null>(boot?.pendingSign ?? null);
  const [pendingEmpty, setPendingEmpty] = useState(boot?.pendingEmpty ?? false);
  /** La vista corrente appartiene a questa chiave: evita di scrivere uno scope
   *  vecchio nella memoria del nuovo durante il render di transizione. */
  const [viewKey, setViewKey] = useState(memoryKey);

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const scopeRef = useRef(scopeKey);
  const epochRef = useRef(0);
  const readRef = useRef<AbortController | null>(null);
  /** L'identità di questa istanza: la memoria è condivisa, il proprietario no. */
  const ownerRef = useRef(Symbol('council-proposal-card'));
  /** La richiesta esatta sospesa, leggibile anche dentro una lettura asincrona. */
  const pendingSignRef = useRef<PendingSign | null>(boot?.pendingSign ?? null);
  /** Ciò che è già a schermo: nessuna lettura partita prima lo riporta indietro. */
  const appliedRef = useRef<AppliedSnapshot | null>(boot?.applied ?? null);
  /** L'ultimo contesto applicato: una lettura vecchia non lo sostituisce. */
  const contextRef = useRef<CouncilProposalContextView | null>(boot?.context ?? null);
  /** Bozze correnti leggibili dentro le letture asincrone senza cambiarne l'identità. */
  const proposalRef = useRef<CouncilProposalView | null>(boot?.proposal ?? null);
  const draftActionRef = useRef(boot?.draftAction ?? '');
  const amountDraftRef = useRef(boot?.amountDraft ?? '');
  /** Ordine di partenza delle riconciliazioni: solo la più recente si applica. */
  const reconcileSeqRef = useRef(0);
  const appliedReadRef = useRef(0);
  const createdForScopeRef = useRef<string | null>(boot?.createdForScope ? scopeKey : null);
  /** La creazione in corso: una seconda lettura la attende invece di duplicarla. */
  const creatingRef = useRef<{ scope: string; promise: Promise<CouncilProposalCreateView> } | null>(null);

  openRef.current = open;
  proposalRef.current = proposal;
  contextRef.current = context;
  draftActionRef.current = draftAction;
  amountDraftRef.current = amountDraft;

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
    if (!next) setPendingEmpty(false);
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
   * Il contesto è monotono (ancora e versione coda): una GET partita prima di
   * una ricevuta o di un ritiro non deve cancellare ciò che è già nel Registro.
   */
  const adoptContext = useCallback((read: CouncilProposalContextView): void => {
    if (!contextForward(contextRef.current, read)) return;
    contextRef.current = read;
    setContext(read);
  }, []);

  /** La coda di un comando accettato è autorevole: si applica senza regredire. */
  const mergeQueueVersion = useCallback((queueVersion: number): void => {
    const previous = contextRef.current;
    if (!previous) return;
    const merged = { ...previous, queueVersion };
    contextRef.current = merged;
    setContext(merged);
  }, []);

  /**
   * La bozza digitata è dell'utente finché non la salva o non cambia la
   * versione della proposta. Una rilettura della STESSA versione non la
   * cancella (né al cambio di posto della scheda né in background).
   */
  const draftHeldByUser = (next: CouncilProposalView): boolean => {
    const previous = proposalRef.current;
    if (!previous || previous.id !== next.id || previous.version !== next.version) return false;
    if (isDebtRetirementProposal(next.intentKey)) {
      return amountDraftRef.current !== amountInput(displayedProposalAmountMld(previous));
    }
    return draftActionRef.current !== previous.content.action;
  };

  const adoptProposalView = useCallback((next: CouncilProposalView, preserveDraft: boolean): void => {
    const keepDraft = preserveDraft && draftHeldByUser(next);
    proposalRef.current = next;
    setProposal(next);
    if (!keepDraft) {
      draftActionRef.current = next.content.action;
      amountDraftRef.current = amountInput(displayedProposalAmountMld(next));
      setDraftAction(next.content.action);
      setAmountDraft(amountInput(displayedProposalAmountMld(next)));
    }
  }, []);

  /** La scheda non mostra più una proposta: il ref segue lo stato (le bozze no). */
  const clearProposal = useCallback((): void => {
    proposalRef.current = null;
    setProposal(null);
  }, []);

  /**
   * Persistenza della vista nel padre. La memoria è per scope e ha un
   * proprietario: una scheda sostituita non può scrivere sopra la nuova.
   */
  const writeMemory = useCallback((overrides: Partial<CouncilProposalCardMemoryRecord> = {}): void => {
    if (!memory || viewKey !== memoryKey) return;
    const existing = memory.records.get(memoryKey);
    if (existing && existing.owner !== ownerRef.current) return;
    memory.records.set(memoryKey, {
      owner: ownerRef.current,
      applied: appliedRef.current,
      proposal,
      context,
      draftAction,
      amountDraft,
      pendingSign: pendingSignRef.current,
      pendingEmpty,
      notice,
      phase,
      createdForScope: createdForScopeRef.current === scopeKey,
      ...overrides,
    });
  }, [memory, memoryKey, viewKey, proposal, context, draftAction, amountDraft, pendingSign, pendingEmpty, notice, phase, scopeKey]);

  /**
   * Lettura canonica e, se il registro è vuoto, UNA creazione idempotente per
   * scope. `manual` è un click esplicito dell'utente: solo allora si ritenta
   * una creazione già tentata. Il flusso automatico non genera churn.
   */
  const load = useCallback(async (manual = false): Promise<void> => {
    if (!openRef.current || !gameId) return;
    const scope = scopeRef.current;
    const epoch = ++epochRef.current;
    const seq = ++reconcileSeqRef.current;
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
      const quote = measuredQuote(read.measure);
      const first = read.proposals[0] ?? null;
      if (first) {
        // Una lettura partita prima non riporta indietro una proposta già
        // firmata o una ricevuta già applicata. La vista (e le prove) restano
        // quelle più avanzate, non un'istantanea vecchia.
        if (!loadForward(appliedRef.current, first)) {
          setPhase('ready');
          return;
        }
        adoptContext(read);
        applyRead(seq, first);
        adoptProposalView(first, true);
        const wasPending = pendingSignRef.current?.proposalId === first.id;
        if (!pendingSignRef.current || wasPending) setPendingEmpty(false);
        if (wasPending && first.status === 'signed') {
          rememberPendingSign(null);
          setNotice('Il registro del Consiglio conferma la firma. «Firmata» non significa «eseguita».');
        } else if (wasPending && first.status === 'approved') {
          setNotice(PENDING_SIGN_STILL_DRAFT);
        }
        setPhase('ready');
        return;
      }
      const unresolved = pendingSignRef.current;
      if (unresolved) {
        // La firma esatta è sospesa: un elenco vuoto non è la prova che la
        // proposta non esista (il commit può essere solo in ritardo). Con la
        // stessa ancora si conserva la scheda; se l'ancora è avanzata la
        // lettura è la verità del nuovo mondo, ma la richiesta esatta resta
        // comandabile fuori dal blocco della proposta.
        const sameAnchor = read.branchId === unresolved.body.branchId
          && read.turn === unresolved.body.turn
          && read.worldRevision === unresolved.body.worldRevision;
        setPendingEmpty(true);
        if (!sameAnchor) {
          adoptContext(read);
          clearProposal();
        }
        setPhase('ready');
        return;
      }
      adoptContext(read);
      if (createdForScopeRef.current === scope && !manual) {
        // Una seconda lettura (es. l'effetto doppio di StrictMode) non crea
        // nulla: se una creazione è in corso, ne aspetta l'esito autorevole.
        const inflight = creatingRef.current;
        if (inflight && inflight.scope === scope) {
          try {
            const created = await inflight.promise;
            if (!current()) return;
            mergeQueueVersion(created.queueVersion);
            applyMutation(created.proposal);
            adoptProposalView(created.proposal, false);
            setPhase('ready');
          } catch (failure) {
            if (!current()) return;
            setError(councilErrorMessage(failure).text);
            setPhase('error');
          }
          return;
        }
        clearProposal();
        setPhase('ready');
        return;
      }
      // Nessun preventivo finito o scope incompleto: NON si crea la vecchia
      // preparazione. La scheda resta vuota e dichiara il motivo.
      const scopeReady = read.branchId !== undefined
        && Number.isInteger(read.turn)
        && Number.isInteger(read.worldRevision)
        && Number.isInteger(read.queueVersion);
      if (!quote || !scopeReady || read.strict === true) {
        createdForScopeRef.current = scope;
        clearProposal();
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
        // Esplicito: il server sa che questa è la misura misurata, non la
        // preparazione storica senza `kind`.
        kind: 'debt_retirement',
      });
      creatingRef.current = { scope, promise: creation };
      try {
        const created = await creation;
        if (!current()) return;
        mergeQueueVersion(created.queueVersion);
        applyMutation(created.proposal);
        adoptProposalView(created.proposal, false);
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
      if (failure instanceof ApiError && failure.code === 'retirement_unavailable') {
        clearProposal();
        setNotice('Il Tesoro non ha una misura di rimborso sostenibile con la cassa e i titoli correnti: nessuna proposta è stata creata.');
        setPhase('ready');
        return;
      }
      setError(councilErrorMessage(failure).text);
      setPhase('error');
    } finally {
      if (current()) setBusy(null);
    }
  }, [gameId, seat, live, applyMutation, applyRead, rememberPendingSign, adoptContext, adoptProposalView, clearProposal, mergeQueueVersion]);

  // Un cambio di partita/ramo/turno/mandato non conserva nulla della scheda
  // precedente. Lo stesso scope, invece, ritrova la vista e la firma esatta
  // quando la scheda cambia posto (home ↔ seduta del Tesoro).
  useEffect(() => {
    scopeRef.current = scopeKey;
    epochRef.current += 1;
    readRef.current?.abort();
    readRef.current = null;
    setViewKey(memoryKey);
    const stored = memory?.records.get(memoryKey) ?? null;
    if (stored) {
      // Questa istanza diventa il proprietario della vista: una scrittura in
      // ritardo della scheda sostituita non potrà più cancellarla.
      stored.owner = ownerRef.current;
      appliedRef.current = stored.applied;
      contextRef.current = stored.context;
      proposalRef.current = stored.proposal;
      draftActionRef.current = stored.draftAction;
      amountDraftRef.current = stored.amountDraft;
      setProposal(stored.proposal);
      setContext(stored.context);
      setDraftAction(stored.draftAction);
      setAmountDraft(stored.amountDraft);
      rememberPendingSign(stored.pendingSign);
      setPendingEmpty(stored.pendingEmpty);
      setNotice(stored.notice);
      setPhase(stored.phase);
      createdForScopeRef.current = stored.createdForScope ? scopeKey : null;
    } else {
      contextRef.current = null;
      proposalRef.current = null;
      draftActionRef.current = '';
      amountDraftRef.current = '';
      setProposal(null);
      setContext(null);
      setDraftAction('');
      setAmountDraft('');
      rememberPendingSign(null);
      setPendingEmpty(false);
      appliedRef.current = null;
      setNotice('');
      setPhase(open && gameId ? 'loading' : 'idle');
      createdForScopeRef.current = null;
    }
    reconcileSeqRef.current = 0;
    appliedReadRef.current = 0;
    setError('');
    setBusy(null);
    // A Governo chiuso la prossima apertura riparte da una lettura nuova: se il
    // journal non ha più una proposta attiva (es. ripristino) si può ritentare
    // UNA creazione idempotente, invece di restare con una scheda vuota.
    if (!open) createdForScopeRef.current = null;
    if (open && gameId) void load();
    return () => { epochRef.current += 1; readRef.current?.abort(); };
  }, [open, gameId, scopeKey, seat, memoryKey, memory, load, rememberPendingSign]);

  // La memoria del padre è la stessa vista, non una seconda autorità: si scrive
  // solo per la chiave che questa render ha già idratato e solo se questa
  // istanza ne è ancora la proprietaria.
  useEffect(() => { writeMemory(); }, [writeMemory]);

  useEffect(() => { onProposalChange?.(proposal); }, [proposal, onProposalChange]);
  useEffect(() => { onContextChange?.(context); }, [context, onContextChange]);

  // Rilettura richiesta dal padre (es. dopo il ritiro di un ordine): non crea
  // proposte, non firma, e non riporta indietro una versione già applicata.
  useEffect(() => {
    if (refreshToken > 0 && openRef.current && gameId) void load();
  }, [refreshToken, gameId, load]);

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
      if (!found) {
        // La stessa lettura vuota della scheda: se riguarda la firma sospesa non
        // è una prova di assenza, ma va detto in modo accessibile.
        if (pendingSignRef.current?.proposalId === proposalId) setPendingEmpty(true);
        return;
      }
      // Due GET sovrapposte possono rispondere fuori ordine: quella partita
      // prima della firma non tocca la scheda, quindi non cambia la proposta
      // mostrata, l'ancora del prossimo comando, né riabilita la firma.
      if (!forwardRead(appliedRef.current, found)) return;
      adoptContext(read);
      setPendingEmpty(false);
      applyRead(seq, found);
      adoptProposalView(found, true);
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
  }, [gameId, seat, live, applyRead, rememberPendingSign, adoptContext, adoptProposalView]);

  const quote = measuredQuote(context?.measure);
  const capExplanation = measuredMaxExplanation(quote);
  const retirement = isDebtRetirementProposal(proposal?.intentKey);
  // Solo una proposta ancora azionabile mostra il preventivo CORRENTE: una
  // firma o un rifiuto non è una simulazione di oggi e non deve far passare
  // per storica un'altra prima chiusura utile.
  const actionable = Boolean(proposal) && (proposal!.status === 'proposed' || proposal!.status === 'approved');
  // Senza preventivo corrente la firma di un rimborso non si tenta (il server
  // ricontrolla cassa e tetto) e nemmeno si approva: si aprirebbe una bozza che
  // la firma non può chiudere. Il rifiuto resta come via d'uscita.
  const retirementNoQuote = Boolean(proposal) && retirement && !quote;
  const canApprove = !retirementNoQuote;
  // L'importo mostrato viene dalla prova D1 o dal testo canonico: mai dal tetto
  // del preventivo, che per una scheda vecchia sarebbe una cifra inventata.
  const currentAmount = displayedProposalAmountMld(proposal);
  const parsedAmount = parseAmountInput(amountDraft);
  const amountTyped = amountDraft.trim();
  const amountDirty = Boolean(retirement && proposal && amountTyped !== '' && amountChanged(amountDraft, currentAmount));
  const amountCleared = Boolean(retirement && proposal && currentAmount !== null && amountTyped === '');
  const amountValid = parsedAmount !== null && quoteAllowsAmount(parsedAmount, quote);
  // Senza preventivo corrente un valore digitato diverso da quello registrato
  // non è salvabile: non deve poter passare come firma del valore mostrato.
  const amountInvalid = Boolean(retirement && proposal && amountTyped !== ''
    && (parsedAmount === null
      || (quote ? !quoteAllowsAmount(parsedAmount, quote) : amountChanged(amountDraft, currentAmount))));
  const amountBlocks = Boolean(retirement && proposal && (amountDirty || amountCleared || amountInvalid));
  const draftDirty = Boolean(proposal) && draftAction !== proposal!.content.action;
  const draftTrimmed = draftAction.trim();
  const draftValid = Boolean(draftTrimmed) && draftTrimmed.length <= COUNCIL_PROPOSAL_ACTION_MAX_CHARS;
  const actionBlocks = Boolean(proposal) && (draftDirty || !draftValid);
  const decisionBlocked = Boolean(proposal) && (retirement ? amountBlocks : actionBlocks);
  const editable = actionable;
  const canModify = retirement
    ? Boolean(amountDirty && amountValid)
    : Boolean(draftDirty && draftValid);

  const decide = async (decision: CouncilProposalDecision): Promise<void> => {
    if (!proposal || !context || busy !== null || pendingSign) return;
    const trimmed = draftAction.trim();
    // Nessun comando usa un valore digitato e non salvato; Approva usa solo la
    // proposta canonica già registrata.
    if (decision === 'modify' && !canModify) return;
    if (decision === 'approve' && decisionBlocked) return;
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
        ...(decision === 'modify'
          ? retirement ? { amountMld: parsedAmount! } : { actionText: trimmed }
          : {}),
      };
      const result = await gameApi.decideCouncilProposal(gameId, proposal.id, body);
      if (!live(scope)) return;
      mergeQueueVersion(result.queueVersion);
      applyMutation(result.proposal);
      adoptProposalView(result.proposal, false);
      setNotice(
        decision === 'approve'
          ? retirement
            ? 'Bozza approvata: l’importo si può correggere solo al centesimo e dentro il preventivo corrente. La firma è un comando separato: nulla è ancora in coda.'
            : 'Bozza approvata. Leggila, correggila se serve e firmala con un comando separato: nulla è ancora in coda.'
          : decision === 'reject'
            ? 'Proposta respinta: non può essere firmata.'
            : retirement
              ? 'Importo salvato: la firma userà questa stessa proposta, con l’importo aggiornato.'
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
    // Solo il valore SALVATO e valido si firma; il retry esatto conserva la
    // richiesta già partita e non viene bloccato da una bozza digitata dopo.
    if (!exact && decisionBlocked) return;
    const request: PendingSign = exact ?? {
      proposalId: proposal!.id,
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
    // La richiesta esatta si cattura PRIMA dell'await: se la scheda cambia
    // posto (home ↔ seduta) o si smonta mentre la POST è in volo, il padre ha
    // già la stessa richiesta da verificare e da rimandare identica.
    if (!exact) { setNotice(''); rememberPendingSign(null); }
    pendingSignRef.current = request;
    writeMemory(exact ? { pendingSign: request } : { pendingSign: request, pendingEmpty: false });
    setBusy('signing');
    setError('');
    try {
      const result = await gameApi.signCouncilProposal(gameId, request.proposalId, request.body);
      // La coda è canonica: la si rilegge anche se questa scheda non è più viva.
      void onRefreshPendingActions?.();
      if (!live(scope)) return;
      applyMutation(result.proposal);
      adoptProposalView(result.proposal, false);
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

  const cost = proposal ? declared(proposal.content.cost, 'Non misurato: la proposta non dichiara un costo.') : null;
  const effect = proposal ? declared(proposal.content.expectedEffect, 'Non misurato: la proposta non dichiara un effetto atteso.') : null;
  const execution: CouncilProposalExecution | null = proposal?.execution ?? null;
  const locked = busy !== null || pendingSign !== null;
  const checking = busy !== null;
  const showSign = proposal?.status === 'approved' && !pendingSign;
  const canCreateNow = quote !== null && context !== null && context.strict !== true;
  const legacyNoMeasure = Boolean(context) && context!.measure === undefined;
  const emptyReason = context?.strict
    ? 'La misura del rimborso non esiste in modalità strict: nessuna proposta viene creata.'
    : legacyNoMeasure
      ? 'Questo server non espone il preventivo misurato del Tesoro: nessuna proposta viene creata automaticamente. Le proposte già registrate restano leggibili.'
      : 'Il Tesoro non ha una misura di rimborso sostenibile con la cassa e i titoli correnti: nessuna proposta viene creata.';

  /**
   * La verifica della firma esatta non appartiene al blocco della proposta: se
   * una lettura vuota toglie la scheda, verifica/riprova/esci devono restare
   * raggiungibili (e l'errore dichiarato in modo accessibile).
   */
  const uncertain = pendingSign ? (
    <div className="council-proposal-uncertain" role="status" aria-live="polite">
      {pendingEmpty && (
        <p className="council-proposal-alert" id="council-proposal-pending-empty" role="alert">
          {PENDING_SIGN_EMPTY_READ}
        </p>
      )}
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
  ) : null;

  return (
    <section
      className="council-proposal-card"
      aria-labelledby="council-proposal-heading"
      aria-busy={busy !== null}
      data-proposal-id={proposal?.id ?? ''}
      data-status={proposal?.status ?? ''}
      data-version={proposal?.version ?? ''}
      data-seat={seat}
      data-execution-state={execution?.state ?? ''}
    >
      <header className="council-proposal-head">
        <p className="council-proposal-kicker">{retirement ? 'MISURA DEL TESORO' : 'PROPOSTA DEL TESORO'}</p>
        <h3 className="council-proposal-title" id="council-proposal-heading">
          {proposal ? proposal.content.title : retirement ? 'Rimborso del debito' : 'La prima proposta del Consiglio'}
        </h3>
        {proposal && (
          <p className="council-proposal-state">
            <span className={`council-proposal-badge council-proposal-badge-${proposal.status}`}>{STATUS_LABELS[proposal.status]}</span>
            <span className="council-proposal-meta">versione {proposal.version} · aggiornata il {formatDateOr(proposal.changedDate || proposal.createdDate, '—')}</span>
          </p>
        )}
      </header>

      {!proposal && phase === 'loading' && busy !== 'creating' && (
        <p className="council-proposal-note" role="status">Lettura della proposta del Tesoro…</p>
      )}
      {!proposal && phase === 'loading' && busy === 'creating' && (
        <p className="council-proposal-note" role="status">Preparazione della misura misurata del Tesoro…</p>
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
            {canCreateNow && !pendingSign && (
              <button type="button" onClick={() => void load(true)} disabled={locked}>Riprova la creazione</button>
            )}
          </div>
        </div>
      )}

      {phase === 'ready' && !proposal && (
        <div className="council-proposal-empty">
          <p className="council-proposal-note">
            {context ? emptyReason : 'Nessuna proposta attiva per questo turno.'}
          </p>
          <div className="council-proposal-actions">
            <button type="button" onClick={() => void load()} disabled={locked}>Rileggi la proposta</button>
            {canCreateNow && !pendingSign && (
              <button type="button" className="council-proposal-primary" onClick={() => void load(true)} disabled={locked}>
                Prepara la misura
              </button>
            )}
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

          {retirement && actionable && quote && (
            <div className="council-proposal-measure">
              <p className="council-proposal-measure-line">
                <strong>Prima chiusura utile:</strong> {formatItalianDate(quote.earliestDate) || quote.earliestDate}.
                {' '}Tetto corrente della modifica: {amountInput(quote.maxAmountMld)} mld.
              </p>
              {capExplanation && (
                <details className="council-proposal-cap">
                  <summary>Come si calcola il tetto</summary>
                  <p>{capExplanation}</p>
                </details>
              )}
              <details className="council-proposal-why">
                <summary>Perché?</summary>
                <p>{proposalReasoning(proposal, currentAmount)}</p>
              </details>
            </div>
          )}

          {editable && (retirement ? (
            <div className="council-proposal-edit council-proposal-amount">
              <label htmlFor="council-proposal-amount">
                {quote
                  ? 'Importo del rimborso in miliardi (modificabile al centesimo)'
                  : 'Importo del rimborso in miliardi (registrato, non modificabile)'}
              </label>
              <input
                id="council-proposal-amount"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={amountDraft}
                disabled={locked || !quote}
                aria-describedby="council-proposal-amount-help council-proposal-amount-error"
                onChange={event => setAmountDraft(event.target.value)}
              />
              <p className="council-proposal-help" id="council-proposal-amount-help">
                {quote
                  ? `Virgola o punto, due decimali. Minimo 0,01 mld; tetto corrente ${amountInput(quote.maxAmountMld)} mld. `
                    + `${proposal!.status === 'proposed' ? 'Salva con «Modifica»' : 'Salva con «Salva importo»'}: Approva e Firma usano solo il valore salvato.`
                  : legacyNoMeasure
                    ? 'Questo server non espone il preventivo misurato del Tesoro: l’importo non si modifica e la firma resta bloccata. La proposta resta leggibile e si può rifiutare.'
                    : 'Il preventivo corrente non è disponibile: l’importo non si modifica e la firma è bloccata finché il Tesoro non pubblica una misura. La proposta resta leggibile e si può rifiutare.'}
              </p>
              {amountInvalid && (
                <p className="council-proposal-alert" id="council-proposal-amount-error" role="alert">
                  {quote
                    ? `L’importo deve essere al centesimo, almeno 0,01 e non superare ${amountInput(quote.maxAmountMld)} mld.`
                    : 'Senza preventivo corrente l’importo non si modifica: la firma resta bloccata.'}
                </p>
              )}
            </div>
          ) : (
            <div className="council-proposal-edit">
              <label htmlFor="council-proposal-action">
                {proposal!.status === 'proposed' ? 'Azione della proposta (modificabile)' : 'Azione della bozza approvata (modificabile)'}
              </label>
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
                {' '}{proposal!.status === 'proposed' ? 'Salva con «Modifica».' : 'Salva con «Salva modifica».'}
              </p>
              <p className="council-proposal-count" id="council-proposal-action-count">
                {draftAction.length}/{COUNCIL_PROPOSAL_ACTION_MAX_CHARS} caratteri
              </p>
            </div>
          ))}

          {(proposal.status === 'signed' || proposal.status === 'rejected') && (
            <p className="council-proposal-decided">{councilProposalDecidedContext(proposal)}</p>
          )}

          {proposal.status === 'signed' && (
            <div className="council-proposal-signed">
              <p>
                Firmata{proposal.actionId ? ` · ordine ${proposal.actionId}` : ' · nessun ordine collegato'}.
                {retirement && currentAmount !== null ? ` Importo registrato: ${amountInput(currentAmount)} mld.` : ''}
                {' '}La proposta non è più modificabile.
              </p>
              <p className="council-proposal-note">{executionProof(execution, proposal)}</p>
            </div>
          )}

          {proposal.status === 'rejected' && (
            <p className="council-proposal-note">
              Proposta respinta: resta consultabile e non può essere firmata. Puoi rileggerla o aprire una seduta.
            </p>
          )}

          {!pendingSign && (
            <div className="council-proposal-actions">
              {proposal.status === 'proposed' && (
                <>
                  {canApprove && (
                    <button
                      type="button"
                      className="council-proposal-primary"
                      onClick={() => void decide('approve')}
                      disabled={locked || decisionBlocked}
                      aria-describedby={decisionBlocked ? 'council-proposal-unsaved' : undefined}
                    >
                      Approva la proposta
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void decide('modify')}
                    disabled={locked || !canModify}
                  >
                    Modifica
                  </button>
                  <button
                    type="button"
                    onClick={() => retirement ? setAmountDraft(amountInput(currentAmount)) : setDraftAction(proposal.content.action)}
                    disabled={locked || (retirement ? !amountBlocks : !draftDirty)}
                  >
                    Annulla modifica
                  </button>
                  <button type="button" onClick={() => void decide('reject')} disabled={locked}>
                    Rifiuta la proposta
                  </button>
                  {retirementNoQuote && (
                    <p className="council-proposal-help" id="council-proposal-approve-unavailable">
                      Senza preventivo corrente la proposta non può essere approvata: puoi respingerla o rileggerla.
                      {legacyNoMeasure ? ' Questo server non espone il preventivo misurato del Tesoro.' : ''}
                    </p>
                  )}
                  {(retirement ? (amountDirty || amountCleared) : draftDirty) && (
                    <p className="council-proposal-help" id="council-proposal-unsaved">
                      {retirement
                        ? retirementNoQuote
                          ? 'C’è un importo non salvato: senza preventivo corrente non si salva; puoi respingere la proposta.'
                          : 'C’è un importo non salvato: Approva resta disabilitata finché non lo salvi o annulli.'
                        : 'Ci sono modifiche non salvate: Approva resta disabilitata finché non le salvi o annulli.'}
                    </p>
                  )}
                </>
              )}
              {showSign && (retirement ? (
                <>
                  <button
                    type="button"
                    onClick={() => void decide('modify')}
                    disabled={locked || !canModify}
                  >
                    Salva importo
                  </button>
                  <button
                    type="button"
                    onClick={() => setAmountDraft(amountInput(currentAmount))}
                    disabled={locked || !amountBlocks}
                  >
                    Annulla modifica
                  </button>
                  <button
                    type="button"
                    className="council-proposal-primary"
                    onClick={() => void sign()}
                    disabled={locked || decisionBlocked || retirementNoQuote}
                    aria-describedby={
                      retirementNoQuote
                        ? 'council-proposal-amount-help'
                        : decisionBlocked ? 'council-proposal-unsaved' : undefined
                    }
                  >
                    Firma la bozza
                  </button>
                  {retirementNoQuote && (
                    <button type="button" onClick={() => void decide('reject')} disabled={locked}>
                      Rifiuta la bozza
                    </button>
                  )}
                  {(amountDirty || amountCleared) && (
                    <p className="council-proposal-help" id="council-proposal-unsaved">
                      {retirementNoQuote
                        ? 'C’è un importo non salvato o non valido: senza preventivo corrente non si salva e la firma resta bloccata. Puoi rifiutare la bozza.'
                        : 'C’è un importo non salvato o non valido: la firma resta disabilitata finché non lo salvi o annulli.'}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void decide('modify')}
                    disabled={locked || !canModify}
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
                    disabled={locked || decisionBlocked}
                    aria-describedby={decisionBlocked ? 'council-proposal-unsaved' : undefined}
                  >
                    Firma la bozza
                  </button>
                  {draftDirty && (
                    <p className="council-proposal-help" id="council-proposal-unsaved">
                      Ci sono modifiche non salvate: la firma è disabilitata finché non le salvi o le annulli.
                    </p>
                  )}
                </>
              ))}
              <button type="button" onClick={() => void load()} disabled={locked || busy !== null}>
                Rileggi
              </button>
            </div>
          )}

          {notice && !pendingSign && <p className="council-proposal-notice" role="status">{notice}</p>}
          {error && <p className="council-proposal-alert" role="alert">{error}</p>}
        </>
      )}
      {uncertain}
    </section>
  );
}

export default CouncilProposalCard;
