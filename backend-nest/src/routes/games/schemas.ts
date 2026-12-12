/**
 * World Story — Schemi Zod dei body delle route games (Fase 6)
 * ===========================================================
 * Gli schemi descrivono solo i campi che un handler legge: `.passthrough()`
 * lascia passare campi aggiuntivi, così i client vecchi e i test esistenti
 * non vengono rotti. I vincoli di merito (tetti, whitelist, valuta, importi)
 * restano affidati al motore: qui si valida la *forma* della richiesta.
 */
import { z } from 'zod';

const nonEmpty = z.string().trim().min(1);

/** `POST /api/games` — creazione partita. */
export const createGameSchema = z
  .object({
    worldId: nonEmpty.optional(),
    world_id: nonEmpty.optional(),
    playerName: z.string().optional(),
    player_name: z.string().optional(),
    playerRegionId: nonEmpty.optional(),
    player_region_id: nonEmpty.optional(),
    playerColor: z.string().optional(),
    player_color: z.string().optional(),
    difficulty: z.string().optional(),
  })
  .passthrough()
  .refine(value => Boolean(value.worldId || value.world_id), {
    message: 'worldId (o world_id) è obbligatorio',
    path: ['worldId'],
  })
  .refine(value => Boolean(value.playerRegionId || value.player_region_id), {
    message: 'playerRegionId (o player_region_id) è obbligatorio',
    path: ['playerRegionId'],
  });

/** `POST /:id/actions/evaluate` — intent canonico del preflight. */
export const evaluateActionSchema = z
  .object({ intent: z.unknown() })
  .passthrough()
  .refine(value => value.intent !== undefined && value.intent !== null, {
    message: 'intent è obbligatorio',
    path: ['intent'],
  });

/** `POST /:id/actions/queue` — testo dell'ordine da accodare. */
export const queueActionSchema = z.object({
  text: nonEmpty,
  // MG02 µ4 — costruzione dichiarata: catalogo e detentori. Le quantità non si
  // accettano dal client: il costo è quello della distinta, e l'autorità di
  // commit resta del motore.
  work: z.object({
    workId: z.string().min(1),
    payerActorId: z.string().min(1),
    materialActorId: z.string().min(1),
    funded: z.boolean(),
    // WS-GOV-COUNCIL-HARDENING — la regione canonica dell'opera, decisa dal
    // Presidente nella riunione e rimandata insieme alla dichiarazione.
    regionId: z.string().min(1).optional(),
  }).optional(),
}).passthrough();

/** `POST /:id/actions/check-feasibility` e `POST /:id/action` / `enhance`. */
export const actionTextSchema = z.object({ text: z.string().optional() }).passthrough();

/** `POST /:id/actions/process` e `/:id/actions/process-all`. */
export const processActionSchema = z.object({ jump_days: z.number().optional() }).passthrough();

/** `POST /:id/advisor` e `/:id/advisor/stream` — dialogo del consigliere. */
export const advisorSchema = z
  .object({
    message: z.string().optional(),
    history: z.array(z.unknown()).max(100).optional(),
    advisorContext: z.object({ focusIssue: z.unknown().optional() }).optional(),
    sourceIssue: z.unknown().optional(),
    // WS-MINISTER-UX-05 — memoria del ministro inviata dal client: la rotta la
    // valida e la persiste (il contenuto è controllato in `normalizeMinisterMemory`).
    memory: z.array(z.unknown()).optional(),
  })
  .passthrough();

/** Reality advisor accepts only a discussion focus, never a client snapshot. */
export const realityAdvisorSchema = z.object({
  message: z.string().max(12000).optional(),
  history: z.array(z.unknown()).max(100).optional(),
  advisorContext: z.object({ focusIssue: z.unknown().optional() }).optional(),
  // WS-CONSULENTE-SITUAZIONI — Focus canonico di un approfondimento: SOLO
  // riferimenti strutturali (id + signalKeys/evidenceKeys). Titolo e sintesi del
  // client vengono scartati: il server ricostruisce la Strategic Situation.
  // WS-CONSULENTE-PAX — per una scheda `basis: 'story'` non ci sono chiavi: il
  // client rimanda titolo e sintesi come presentazione, il server la accetta.
  focusSituation: z.object({
    id: z.string().trim().min(1).max(160).optional(),
    signalKey: z.string().min(1).max(240).optional(),
    signalKeys: z.array(z.string().min(1).max(240)).max(5).optional(),
    evidenceKeys: z.array(z.string().min(1).max(240)).min(1).max(8).optional(),
    basis: z.literal('story').optional(),
    title: z.string().trim().min(1).max(240).optional(),
    summary: z.string().trim().min(1).max(600).optional(),
  }).optional(),
});

export const ministerOpeningSchema = z.object({ sourceIssue: z.unknown().optional(), situation: z.unknown().optional() });

/**
 * WS-GOV-MOBILE-FOCUS (A7) — `POST /:id/government/minister/:seat/render`:
 * la voce **read-only** della riunione. Il brief è verificato dal server
 * (`normalizeMinisterMeetingBrief`); la rotta non persiste alcuna memoria.
 */
export const meetingRenderSchema = z
  .object({ brief: z.unknown() })
  .passthrough();

/** `POST /:id/save` — nome opzionale del salvataggio. */
export const saveSchema = z.object({ name: z.string().optional() }).passthrough();

/** `POST /:id/time-skip` e `POST /:id/simulation-jobs` — salto temporale. */
export const timeSkipSchema = z
  .object({
    mode: z.enum(['next_event', 'fixed']).optional(),
    jump_days: z.number().optional(),
    idempotencyKey: z.string().max(128).optional(),
  })
  .passthrough();

/** `POST /:id/intervene` — ancora del checkpoint su cui interrompere. */
export const interveneSchema = z
  .object({
    simulationId: z.string().optional(),
    simulation_id: z.string().optional(),
    eventId: z.string().optional(),
    event_id: z.string().optional(),
    revision: z.number().int().optional(),
  })
  .passthrough();
