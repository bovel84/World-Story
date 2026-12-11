/**
 * Task 2 — Il registro del Consiglio sull'API.
 * ============================================
 * Tre comandi e una lettura, tutti sullo stesso journal:
 *
 *  - `GET  /:id/government/council-proposals?seat=tesoro`
 *  - `POST /:id/government/council-proposals`
 *  - `POST /:id/government/council-proposals/:proposalId/decision`
 *  - `POST /:id/government/council-proposals/:proposalId/sign`
 *
 * Regole:
 *  - lo scope (partita, ramo head, sedia, mandato) e l'ancora
 *    (turno/data/revisione) sono derivati dalla sessione CALDA, mai dal client;
 *  - una generazione richiede anche la versione della coda, perché il ripristino
 *    la incrementa anche quando ramo/turno/revisione coincidono; una firma
 *    ripetuta NON la richiede, altrimenti il replay esatto si romperebbe;
 *  - il client può chiedere una sedia e, per `modify`, un testo d'azione; non
 *    può imporre fatti, costi, effetti, identità o date;
 *  - `sign` usa la `session.queueAction` ordinaria dentro la transazione del
 *    journal. Se la callback o l'aggiornamento del registro falliscono, la
 *    lista ordini in RAM torna allo snapshot precedente (come la rotta azioni);
 *    il journal è l'unica autorità di replay e non si aggiunge una seconda
 *    ricevuta;
 *  - gli errori del registro diventano frasi italiane sanificate, senza SQL.
 *
 * La rotta non chiama il provider e non ricostruisce una sessione fredda:
 * `getSessionOrThrow`/`findById` materializzerebbero stato. La partita si apre
 * con la normale `GET /games/:id`.
 */
import { Router } from 'express';
import { z } from 'zod';
import { gameRepository } from '../../repositories';
import { councilProposalRepository } from '../../repositories/council-proposal.repository';
import { getSessionRegistry } from '../../session-registry';
import { CABINET_SEATS, type CabinetSeat } from '../../core/government/Cabinet';
import {
  COUNCIL_PROPOSAL_FIELD_MAX_CHARS,
  CouncilProposalConflictError,
  type CouncilProposalContent,
  type CouncilProposalErrorCode,
  type CouncilProposalSignResult,
} from '../../core/government/CouncilProposal';
import {
  projectCouncilProposal,
  type CouncilProposalContext,
} from '../../core/government/CouncilProposalView';
import { buildTesoroPreparationProposal } from '../../core/government/CouncilProposalCase';
import type { GameSession } from '../../game-session';
import { validateBody } from '../validation';
import { respondRouteError } from './helpers';

const seatSchema = z.enum(CABINET_SEATS);

/** Generazione: l'ancora attesa, la sedia e la versione della coda. */
const createProposalSchema = z.object({
  seat: seatSchema,
  branchId: z.string().nullable(),
  turn: z.number().int().min(0),
  worldRevision: z.number().int().min(0),
  queueVersion: z.number().int().min(0),
}).passthrough();

/** Decisione: versione CAS, anchor e — solo per `modify` — il testo d'azione. */
const decideProposalSchema = z.object({
  seat: seatSchema,
  branchId: z.string().nullable(),
  turn: z.number().int().min(0),
  worldRevision: z.number().int().min(0),
  version: z.number().int().min(1),
  decision: z.enum(['modify', 'approve', 'reject']),
  // Stesso tetto del dominio (un campo ≤1200 caratteri): il testo non entra
  // più lungo di quanto il registro possa conservarne uno.
  actionText: z.string().max(COUNCIL_PROPOSAL_FIELD_MAX_CHARS).optional(),
}).passthrough();

/** Firma: nessun testo; la versione pre-firma e l'anchor esatto della firma. */
const signProposalSchema = z.object({
  seat: seatSchema,
  branchId: z.string().nullable(),
  turn: z.number().int().min(0),
  worldRevision: z.number().int().min(0),
  version: z.number().int().min(1),
}).passthrough();

interface CouncilErrorShape {
  readonly status: number;
  readonly message: string;
}

const COUNCIL_ERRORS: Readonly<Record<CouncilProposalErrorCode, CouncilErrorShape>> = {
  invalid_scope: { status: 400, message: 'Dati della proposta non validi.' },
  invalid_anchor: { status: 400, message: 'Dati della proposta non validi.' },
  invalid_content: { status: 400, message: 'Dati della proposta non validi.' },
  invalid_intent_key: { status: 400, message: 'Dati della proposta non validi.' },
  invalid_id: { status: 400, message: 'Dati della proposta non validi.' },
  invalid_version: { status: 400, message: 'Dati della proposta non validi.' },
  invalid_actor: { status: 400, message: 'Dati della proposta non validi.' },
  invalid_decision: { status: 400, message: 'Dati della proposta non validi.' },
  content_not_allowed: { status: 400, message: 'Il testo si modifica solo con la decisione di modifica.' },
  not_found: { status: 404, message: 'Proposta non trovata.' },
  archived: { status: 409, message: 'Questa proposta appartiene a un registro archiviato: non è più modificabile.' },
  stale_version: { status: 409, message: 'La proposta è cambiata: ricarica e riprova.' },
  stale_anchor: { status: 409, message: 'La richiesta si riferisce a un turno o a una revisione superati.' },
  invalid_transition: { status: 409, message: 'La proposta non è in uno stato compatibile con questa azione.' },
  already_signed: { status: 409, message: 'La proposta è già stata firmata.' },
  duplicate_action: { status: 409, message: 'L’ordine è già collegato a un’altra proposta.' },
  enqueue_failed: { status: 409, message: 'Non è stato possibile accodare l’ordine.' },
  corrupt_record: { status: 500, message: 'Il registro della proposta non è leggibile.' },
};

function respondCouncilProposalError(res: any, error: unknown): boolean {
  if (!(error instanceof CouncilProposalConflictError)) return false;
  const shape = COUNCIL_ERRORS[error.code] ?? { status: 409, message: 'Dati della proposta non validi.' };
  res.status(shape.status).json({ error: shape.message, code: error.code });
  return true;
}

/**
 * Stesse letture calde della memoria del Consiglio: nessun `findById` sul mondo
 * (idrata regioni e può scrivere), nessuna ricostruzione di una sessione
 * fredda. Una partita non aperta è un `409` ritentabile.
 */
function warmCouncilSession(res: any, gameId: string): GameSession | null {
  const registry = getSessionRegistry();
  const bootstrap = registry.getBootstrapStatus(gameId);
  if (bootstrap?.status === 'initializing') {
    res.status(425).json({
      error: 'Inizializzazione della partita in corso',
      bootstrap_status: 'initializing',
    });
    return null;
  }
  if (bootstrap?.status === 'failed') {
    res.status(409).json({ error: bootstrap.error, bootstrap_status: 'failed' });
    return null;
  }
  if (!gameRepository.getBootstrapState(gameId)) {
    res.status(404).json({ error: 'Partita non trovata' });
    return null;
  }
  const session = registry.peekLoaded(gameId);
  if (!session) {
    res.status(409).json({
      error: 'Partita non ancora caricata in memoria: aprila prima di usare il Consiglio',
      code: 'session_cold',
      retryable: true,
    });
    return null;
  }
  return session;
}

/** Un salto in corso o in pausa non accetta nuovi comandi del Consiglio. */
function rejectBusyRun(res: any, session: GameSession): boolean {
  if (session.isSimulationInProgress()) {
    res.status(409).json({
      error: 'Una simulazione è in corso: il Consiglio attende la fine del turno',
      code: 'simulation_in_progress',
    });
    return true;
  }
  const paused = session.getPausedRunInfo();
  if (paused) {
    res.status(409).json({
      error: 'Un salto in pausa attende una decisione: Continua o Intervieni prima di usare il Consiglio',
      code: 'simulation_paused',
      simulationId: paused.simulationId,
    });
    return true;
  }
  return false;
}

interface FenceBody {
  readonly branchId: string | null;
  readonly turn: number;
  readonly worldRevision: number;
}

/** Ramo, turno e revisione devono essere quelli della sessione calda. */
function fenceMatches(context: CouncilProposalContext, body: FenceBody): boolean {
  return body.branchId === context.branchId
    && body.turn === context.turn
    && body.worldRevision === context.worldRevision;
}

function respondStaleContext(res: any): void {
  res.status(409).json({
    error: 'Il mondo è cambiato: ricarica il Consiglio e riprova.',
    code: 'council_proposal_stale_context',
  });
}

function currentAnchor(context: CouncilProposalContext) {
  return { turn: context.turn, date: context.date, worldRevision: context.worldRevision };
}

export function registerCouncilProposalRoutes(router: Router): void {
  router.get('/:id/government/council-proposals', (req, res) => {
    const rawSeat = req.query?.seat;
    const seat = typeof rawSeat === 'string' ? rawSeat.trim() : '';
    if (!(CABINET_SEATS as readonly string[]).includes(seat)) {
      res.status(400).json({ error: 'Sedia del Consiglio non valida', code: 'invalid_seat' });
      return;
    }
    const session = warmCouncilSession(res, req.params.id);
    if (!session) return;
    try {
      const context = session.getCouncilProposalContext(seat as CabinetSeat);
      res.json({
        seat: context.seat,
        branchId: context.branchId,
        turn: context.turn,
        date: context.date,
        worldRevision: context.worldRevision,
        queueVersion: context.queueVersion,
        proposals: context.proposals,
      });
    } catch (e) {
      respondRouteError(res, e, 'Lettura del registro del Consiglio non riuscita');
    }
  });

  router.post('/:id/government/council-proposals', (req, res) => {
    const body = validateBody(res, createProposalSchema, req.body);
    if (!body) return;
    const session = warmCouncilSession(res, req.params.id);
    if (!session) return;
    if (rejectBusyRun(res, session)) return;
    try {
      const context = session.getCouncilProposalContext(body.seat);
      if (!fenceMatches(context, body)) {
        respondStaleContext(res);
        return;
      }
      // Solo il primo caso supportato. Le altre sedie rispondono in italiano,
      // senza creare una scheda finta.
      if (body.seat !== 'tesoro') {
        res.status(409).json({
          error: 'Questa sedia non ha ancora una proposta supportata dal server.',
          code: 'council_proposal_seat_unsupported',
        });
        return;
      }
      // Il ripristino incrementa la versione della coda anche a parità di ramo,
      // turno e revisione: una generazione preparata nel futuro abbandonato non
      // deve entrare nel presente.
      if (body.queueVersion !== context.queueVersion) {
        res.status(409).json({
          error: 'La coda degli ordini è cambiata: ricarica il Consiglio e riprova.',
          code: 'council_proposal_stale_queue',
        });
        return;
      }
      const draft = buildTesoroPreparationProposal(context.metrics);
      if (!draft.ok) {
        res.status(409).json({
          error: 'Dati del Tesoro non disponibili: debito e saldo mensile non sono misurati.',
          code: 'council_proposal_facts_unavailable',
        });
        return;
      }
      const result = councilProposalRepository.create({
        scope: context.scope,
        anchor: currentAnchor(context),
        intentKey: draft.intentKey,
        content: draft.content,
      });
      res.json({
        proposal: projectCouncilProposal(result.proposal, session.getPendingActions()),
        created: result.created,
        queueVersion: session.getQueueVersion(),
      });
    } catch (e) {
      if (respondCouncilProposalError(res, e)) return;
      respondRouteError(res, e, 'Creazione della proposta del Consiglio non riuscita');
    }
  });

  router.post('/:id/government/council-proposals/:proposalId/decision', (req, res) => {
    const body = validateBody(res, decideProposalSchema, req.body);
    if (!body) return;
    const session = warmCouncilSession(res, req.params.id);
    if (!session) return;
    if (rejectBusyRun(res, session)) return;
    try {
      const context = session.getCouncilProposalContext(body.seat);
      if (!fenceMatches(context, body)) {
        respondStaleContext(res);
        return;
      }
      if (body.decision !== 'modify' && body.actionText !== undefined) {
        res.status(400).json({
          error: 'Il testo si modifica solo con la decisione di modifica.',
          code: 'content_not_allowed',
        });
        return;
      }

      let content: CouncilProposalContent | undefined;
      if (body.decision === 'modify') {
        if (typeof body.actionText !== 'string' || !body.actionText.trim()) {
          res.status(400).json({
            error: 'Il testo dell’azione è obbligatorio per la modifica.',
            code: 'invalid_body',
          });
          return;
        }
        // Rilettura interna (anche archiviata): serve a distinguere `archived`
        // da `not_found` e a sostituire SOLO il testo dell'azione. Titolo,
        // problema, rischio, costo ed effetto restano quelli conservati.
        const existing = councilProposalRepository.findAnyById(context.scope, req.params.proposalId);
        if (!existing) {
          res.status(404).json({ error: 'Proposta non trovata.', code: 'not_found' });
          return;
        }
        content = { ...existing.content, action: body.actionText };
      }

      const proposal = councilProposalRepository.decide({
        scope: context.scope,
        id: req.params.proposalId,
        version: body.version,
        anchor: currentAnchor(context),
        decision: body.decision,
        ...(content ? { content } : {}),
      });
      const queue = session.getPendingActions();
      res.json({
        proposal: projectCouncilProposal(proposal, queue),
        queueVersion: session.getQueueVersion(),
      });
    } catch (e) {
      if (respondCouncilProposalError(res, e)) return;
      respondRouteError(res, e, 'Decisione sulla proposta del Consiglio non riuscita');
    }
  });

  router.post('/:id/government/council-proposals/:proposalId/sign', (req, res) => {
    const body = validateBody(res, signProposalSchema, req.body);
    if (!body) return;
    const session = warmCouncilSession(res, req.params.id);
    if (!session) return;
    if (rejectBusyRun(res, session)) return;

    // Snapshot della coda RAM: `queueAction` può aver già aggiunto l'ordine
    // quando la transazione del journal fallisce. Il ripristino copre SOLO la
    // transazione: dopo il commit la lista RAM è quella vera e non si tocca.
    const queue = session.getPendingActions();
    const previous = queue.slice();
    let result: CouncilProposalSignResult;
    try {
      const context = session.getCouncilProposalContext(body.seat);
      if (!fenceMatches(context, body)) {
        respondStaleContext(res);
        return;
      }
      result = councilProposalRepository.sign(
        {
          scope: context.scope,
          id: req.params.proposalId,
          version: body.version,
          anchor: currentAnchor(context),
        },
        text => {
          // Percorso coda esistente, sincrono e dentro la transazione del
          // journal: nessuna seconda ricevuta, nessun secondo ID canonico.
          const action = session.queueAction(text);
          return { id: action.id };
        },
      );
    } catch (e) {
      queue.splice(0, queue.length, ...previous);
      if (respondCouncilProposalError(res, e)) return;
      respondRouteError(res, e, 'Firma della proposta del Consiglio non riuscita');
      return;
    }
    res.json({
      proposal: projectCouncilProposal(result.proposal, session.getPendingActions()),
      actionId: result.actionId,
      replayed: result.replayed,
      queueVersion: session.getQueueVersion(),
    });
  });
}
