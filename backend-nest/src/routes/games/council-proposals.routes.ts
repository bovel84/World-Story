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
import { withCanonicalTransaction } from '../../database';
import { gameRepository } from '../../repositories';
import { councilProposalRepository } from '../../repositories/council-proposal.repository';
import {
  CouncilTreasuryActError,
  TESORO_RETIREMENT_INTENT_KEY,
  TESORO_RETIREMENT_INTENT_NORMALIZED,
  formatTreasuryRetirementActionText,
  parseTreasuryRetirementActionText,
  registerTreasuryAct,
  type CouncilTreasuryActErrorCode,
} from '../../repositories/council-treasury-act.repository';
import { getSessionRegistry } from '../../session-registry';
import { CABINET_SEATS, type CabinetSeat } from '../../core/government/Cabinet';
import {
  COUNCIL_PROPOSAL_FIELD_MAX_CHARS,
  CouncilProposalConflictError,
  type CouncilProposalContent,
  type CouncilProposalCreateResult,
  type CouncilProposalErrorCode,
  type CouncilProposalSignResult,
} from '../../core/government/CouncilProposal';
import type { CouncilProposalContext } from '../../core/government/CouncilProposalView';
import {
  toExactCents,
  TREASURY_RETIREMENT_MIN_MLD,
} from '../../core/simulation/TreasuryDebtRetirement';
import {
  buildTesoroPreparationProposal,
  buildTesoroRetirementContent,
} from '../../core/government/CouncilProposalCase';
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
  // Il protocollo precedente omette `kind`: resta la preparazione storica.
  kind: z.enum(['debt_retirement']).optional(),
}).passthrough();

/** Decisione: versione CAS, anchor e — solo per `modify` — il payload del tipo. */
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
  // Solo il rimborso tipizzato si modifica per importo, al centesimo di mld.
  amountMld: z.number().finite().optional(),
}).passthrough();

/** Firma: nessun testo; la versione pre-firma e l'anchor esatto della firma. */
const signProposalSchema = z.object({
  seat: seatSchema,
  branchId: z.string().nullable(),
  turn: z.number().int().min(0),
  worldRevision: z.number().int().min(0),
  version: z.number().int().min(1),
  queueVersion: z.number().int().min(0).optional(),
  quoteFingerprint: z.string().max(128).optional(),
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
  review_required: { status: 409, message: 'La proposta deve essere verificata o approvata nuovamente.' },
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

/** La proposta è il rimborso tipizzato? L'intento conservato è già normalizzato. */
function isRetirementProposal(proposal: { readonly intentKey: string }): boolean {
  return proposal.intentKey === TESORO_RETIREMENT_INTENT_NORMALIZED;
}

/** Centesimi interi esatti del dominio: la stessa politica del motore puro. */
const MIN_AMOUNT_CENTS = Math.round(TREASURY_RETIREMENT_MIN_MLD * 100);

const TREASURY_ERRORS: Readonly<Record<CouncilTreasuryActErrorCode, CouncilErrorShape>> = {
  invalid_scope: { status: 409, message: 'La firma del Tesoro non appartiene a questa partita.' },
  invalid_action_id: { status: 409, message: 'L’ordine firmato non è riconoscibile.' },
  invalid_amount: { status: 400, message: 'Importo del rimborso non valido: serve un centesimo di miliardo.' },
  signed_act_not_found: { status: 409, message: 'La firma del Tesoro non è più quella del registro.' },
  act_not_signed: { status: 409, message: 'La proposta non è ancora firmata.' },
  act_not_treasury: { status: 409, message: 'L’atto non appartiene al Tesoro.' },
  act_not_retirement: { status: 409, message: 'L’atto non è un rimborso del debito.' },
  act_branch_mismatch: { status: 409, message: 'La firma appartiene a un altro ramo.' },
  act_text_mismatch: { status: 409, message: 'Il testo firmato non è più quello canonico dell’atto.' },
  queue_missing: { status: 409, message: 'L’ordine firmato non è più in coda: la firma non è stata registrata.' },
  queue_text_mismatch: { status: 409, message: 'L’ordine in coda è stato riscritto: la firma non è stata registrata.' },
  stock_missing: { status: 409, message: 'La cassa del Tesoro non è leggibile: la firma non è stata registrata.' },
  quote_unavailable: { status: 409, message: 'Il Tesoro non ha più una misura sostenibile: la firma non è stata registrata.' },
  retirement_unavailable: { status: 409, message: 'La misura del rimborso del Tesoro non è disponibile in modalità strict.' },
  amount_above_quote: { status: 409, message: 'Il preventivo del Tesoro è cambiato: l’importo approvato supera il tetto attuale.' },
  corrupt_record: { status: 500, message: 'La prova dell’atto del Tesoro non è leggibile.' },
  effect_conflict: { status: 409, message: 'L’atto è già registrato con un importo diverso.' },
};

/** Rifiuto client-safe della registrazione: nessun dettaglio SQL, nessuna coda toccata. */
function respondTreasuryActError(res: any, error: unknown): boolean {
  if (!(error instanceof CouncilTreasuryActError)) return false;
  const shape = TREASURY_ERRORS[error.code]
    ?? { status: 409, message: 'La firma del Tesoro non è stata registrata.' };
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

/**
 * Il rimborso tipizzato nasce solo da una misura sostenibile e non-strict. Se
 * il motore non la riconosce, la risposta è esplicita: nessuna scheda
 * segnaposto e nessuna riga nel registro.
 */
function createRetirementProposal(
  res: any,
  context: CouncilProposalContext,
): CouncilProposalCreateResult | null {
  if (context.strict || !context.measure) {
    res.status(409).json({
      error: context.strict
        ? 'La misura del rimborso del Tesoro non è disponibile in modalità strict.'
        : 'Il Tesoro non ha una misura di rimborso sostenibile con la cassa e i titoli correnti.',
      code: 'retirement_unavailable',
    });
    return null;
  }
  const measure = context.measure;
  const content = buildTesoroRetirementContent({
    amountMld: measure.amountMld,
    cashBeforeMld: measure.cashBeforeMld,
    grossDebtBeforeMld: measure.grossDebtBeforeMld,
    earliestDate: measure.earliestDate,
    actionText: formatTreasuryRetirementActionText(measure.amountMld),
  });
  if (!content) {
    res.status(409).json({
      error: 'Il Tesoro non ha una misura di rimborso sostenibile con la cassa e i titoli correnti.',
      code: 'retirement_unavailable',
    });
    return null;
  }
  return councilProposalRepository.create({
    scope: context.scope,
    anchor: currentAnchor(context),
    intentKey: TESORO_RETIREMENT_INTENT_KEY,
    content,
  });
}

/** Il protocollo precedente: la preparazione, con costo ed effetto dichiarati nulli. */
function createPreparationProposal(
  res: any,
  context: CouncilProposalContext,
): CouncilProposalCreateResult | null {
  const draft = buildTesoroPreparationProposal(context.metrics);
  if (!draft.ok) {
    res.status(409).json({
      error: 'Dati del Tesoro non disponibili: debito e saldo mensile non sono misurati.',
      code: 'council_proposal_facts_unavailable',
    });
    return null;
  }
  return councilProposalRepository.create({
    scope: context.scope,
    anchor: currentAnchor(context),
    intentKey: draft.intentKey,
    content: draft.content,
  });
}

export function registerCouncilProposalRoutes(router: Router): void {
  router.get('/:id/government/council-proposals', (req, res) => {
    const rawSeat = req.query?.seat;
    const seat = typeof rawSeat === 'string' ? rawSeat.trim() : '';
    if (rawSeat !== undefined && !(CABINET_SEATS as readonly string[]).includes(seat)) {
      res.status(400).json({ error: 'Sedia del Consiglio non valida', code: 'invalid_seat' });
      return;
    }
    const session = warmCouncilSession(res, req.params.id);
    if (!session) return;
    try {
      if (rawSeat === undefined) { res.json(session.getCouncilProposalOffice()); return; }
      const context = session.getCouncilProposalContext(seat as CabinetSeat);
      res.json({
        seat: context.seat,
        branchId: context.branchId,
        turn: context.turn,
        date: context.date,
        worldRevision: context.worldRevision,
        queueVersion: context.queueVersion,
        polityId: context.polityId,
        strict: context.strict,
        measure: context.measure,
        treasuryActs: context.treasuryActs,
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
      const result = body.kind === 'debt_retirement'
        ? createRetirementProposal(res, context)
        : createPreparationProposal(res, context);
      if (!result) return;
      res.json({
        proposal: session.projectCouncilProposalView(result.proposal),
        created: result.created,
        queueVersion: session.getQueueVersion(),
        measure: context.measure,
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
      if (body.decision !== 'modify' && body.amountMld !== undefined) {
        res.status(400).json({
          error: 'L’importo si modifica solo con la decisione di modifica.',
          code: 'amount_not_allowed',
        });
        return;
      }

      let content: CouncilProposalContent | undefined;
      if (body.decision === 'modify') {
        // Rilettura interna (anche archiviata): serve a distinguere `archived`
        // da `not_found` e a scegliere il payload del tipo corretto.
        const existing = councilProposalRepository.findAnyById(context.scope, req.params.proposalId);
        if (!existing) {
          res.status(404).json({ error: 'Proposta non trovata.', code: 'not_found' });
          return;
        }
        // Lo stato viene prima del payload: una riga archiviata non torna
        // modificabile nemmeno se il campo del tipo è malformato.
        if (!councilProposalRepository.findById(context.scope, req.params.proposalId)) {
          res.status(409).json({ error: COUNCIL_ERRORS.archived.message, code: 'archived' });
          return;
        }
        if (isRetirementProposal(existing)) {
          // Il rimborso non si modifica a testo libero: la sola leva è
          // l'importo, al centesimo e dentro il preventivo **corrente**.
          if (body.actionText !== undefined) {
            res.status(400).json({
              error: 'Il testo dell’azione non si modifica per questa misura: cambia l’importo.',
              code: 'content_not_allowed',
            });
            return;
          }
          if (body.amountMld === undefined) {
            res.status(400).json({
              error: 'L’importo è obbligatorio per la modifica del rimborso.',
              code: 'invalid_body',
            });
            return;
          }
          const cents = toExactCents(body.amountMld);
          if (cents === null || cents < MIN_AMOUNT_CENTS) {
            res.status(400).json({
              error: 'L’importo del rimborso deve essere un centesimo di miliardo esatto.',
              code: 'invalid_amount',
            });
            return;
          }
          if (context.strict || !context.measure) {
            res.status(409).json({
              error: 'Il Tesoro non ha una misura di rimborso sostenibile con la cassa e i titoli correnti.',
              code: 'retirement_unavailable',
            });
            return;
          }
          const maxCents = Math.round(context.measure.maxAmountMld * 100);
          if (cents > maxCents) {
            res.status(409).json({
              error: 'Il preventivo del Tesoro è cambiato: l’importo supera il tetto attuale.',
              code: 'amount_above_quote',
            });
            return;
          }
          const amountMld = cents / 100;
          const next = buildTesoroRetirementContent({
            amountMld,
            cashBeforeMld: context.measure.cashBeforeMld,
            grossDebtBeforeMld: context.measure.grossDebtBeforeMld,
            earliestDate: context.measure.earliestDate,
            actionText: formatTreasuryRetirementActionText(amountMld),
          });
          if (!next) {
            res.status(409).json({
              error: 'Il Tesoro non ha una misura di rimborso sostenibile con la cassa e i titoli correnti.',
              code: 'retirement_unavailable',
            });
            return;
          }
          content = next;
        } else {
          if (body.amountMld !== undefined) {
            res.status(400).json({
              error: 'L’importo si modifica solo per la misura del Tesoro.',
              code: 'amount_not_allowed',
            });
            return;
          }
          if (typeof body.actionText !== 'string' || !body.actionText.trim()) {
            res.status(400).json({
              error: 'Il testo dell’azione è obbligatorio per la modifica.',
              code: 'invalid_body',
            });
            return;
          }
          // Titolo, problema, rischio, costo ed effetto restano quelli
          // conservati: la modifica storica sostituisce solo il testo.
          content = { ...existing.content, action: body.actionText };
        }
      }

      const proposal = withCanonicalTransaction(() => {
        const updated = councilProposalRepository.decide({
          scope: context.scope, id: req.params.proposalId, version: body.version,
          anchor: currentAnchor(context), decision: body.decision, ...(content ? { content } : {}),
        });
        if (body.decision !== 'modify' || updated.review?.disposition !== 'unverified') return updated;
        const quote = session.councilOrderQuote(updated.content.action, updated.content.expectedEffect ?? '', body.seat === 'tesoro');
        if (!quote) return updated;
        return councilProposalRepository.applyReview({
          scope: context.scope, id: updated.id, version: updated.version, anchor: currentAnchor(context),
          review: { ...updated.review, quote, disposition: 'needs_review', reason: 'Misura modificata e verificata: approva la nuova bozza.' },
          content: { ...updated.content, cost: quote.cost, expectedEffect: quote.effect },
        });
      });
      res.json({
        proposal: session.projectCouncilProposalView(proposal),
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
      const selected = councilProposalRepository.findById(context.scope, req.params.proposalId);
      // Il fence della coda e del preventivo si applica quando il client li
      // dichiara (la UI nuova li manda sempre); i client legacy restano sul
      // contratto precedente. Il rimborso tipizzato ha già la sua verifica.
      if (body.queueVersion !== undefined && body.queueVersion !== context.queueVersion) {
        respondStaleContext(res); return;
      }
      const quoteFence = selected?.review && selected.status === 'approved' && selected.version === body.version
        && !isRetirementProposal(selected) && body.quoteFingerprint !== undefined;
      if (quoteFence && selected?.review) {
        const previousQuote = selected.review.quote;
        if (!previousQuote || body.quoteFingerprint !== previousQuote.fingerprint) {
          throw new CouncilProposalConflictError('review_required');
        }
        const now = session.councilOrderQuote(selected.content.action, selected.content.expectedEffect ?? '', body.seat === 'tesoro');
        if (now?.fingerprint !== previousQuote.fingerprint) {
          const updated = councilProposalRepository.applyReview({
            scope: context.scope, id: selected.id, version: body.version, anchor: currentAnchor(context),
            review: { ...selected.review, quote: now, previousQuote, evaluatedAt: context.date,
              disposition: now ? 'needs_review' : 'unverified',
              reason: now ? 'Il preventivo è cambiato: confronta e riapprova la misura.' : 'La verifica del motore non è più disponibile.' },
          });
          res.status(409).json({ code: 'review_required', error: updated.review?.reason,
            proposal: session.projectCouncilProposalView(updated), queueVersion: context.queueVersion });
          return;
        }
      }
      // L'intera mano è una sola transazione: journal, coda e registrazione
      // dell'atto del Tesoro. Un rifiuto della registrazione annulla la firma e
      // l'ordine; il catch qui sotto riporta anche la lista RAM allo snapshot.
      result = withCanonicalTransaction(() => {
        const signed = councilProposalRepository.sign(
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
        // Un replay esatto ha già registrato l'atto: non si rilegge l'importo
        // dalla coda e non si richiede un nuovo preventivo. Solo la prima
        // firma di un rimborso tipizzato registra l'effetto.
        if (!signed.replayed && isRetirementProposal(signed.proposal)) {
          // In strict una misura tipizzata non esiste: la prima firma si
          // rifiuta prima di registrare un effetto. Un replay esatto, invece,
          // non riapre il preventivo e resta la prova già registrata.
          if (context.strict) throw new CouncilTreasuryActError('retirement_unavailable');
          const amountMld = parseTreasuryRetirementActionText(signed.proposal.content.action);
          if (amountMld === null) throw new CouncilTreasuryActError('act_text_mismatch');
          registerTreasuryAct({
            gameId: context.gameId,
            branchId: context.branchId,
            polityId: context.polityId,
            actionId: signed.actionId,
            amountMld,
          });
        }
        return signed;
      });
    } catch (e) {
      queue.splice(0, queue.length, ...previous);
      if (respondCouncilProposalError(res, e)) return;
      if (respondTreasuryActError(res, e)) return;
      respondRouteError(res, e, 'Firma della proposta del Consiglio non riuscita');
      return;
    }
    res.json({
      proposal: session.projectCouncilProposalView(result.proposal),
      actionId: result.actionId,
      replayed: result.replayed,
      queueVersion: session.getQueueVersion(),
    });
  });
}
