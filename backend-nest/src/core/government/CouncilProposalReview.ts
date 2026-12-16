import { z } from 'zod';

const detail = z.string().trim().min(1).max(400);
const quote = z.object({
  fingerprint: z.string().min(1).max(128),
  cost: detail.nullable(),
  duration: detail.nullable(),
  effect: detail.nullable(),
  legacyCost: z.object({ amountMld: z.number().finite().nonnegative(), timeDays: z.number().finite().nonnegative(),
    category: z.enum(['militare', 'infrastruttura', 'sociale', 'ricerca', 'industria', 'commercio', 'diplomazia', 'amministrazione', 'generale']),
    label: detail, basis: detail }).optional(),
});

export const councilProposalReviewSchema = z.object({
  origin: z.enum(['spontaneous', 'requested']),
  subjectKey: detail,
  priority: z.number().int().min(0).max(3),
  evaluatedAt: detail,
  evidence: z.array(detail).max(12),
  /** Semantica del segnale, non la data né la formulazione italiana. */
  evidenceKey: detail,
  disposition: z.enum(['current', 'needs_review', 'unverified', 'withdrawn']),
  reason: detail,
  quote: quote.nullable(),
  previousQuote: quote.nullable().optional(),
  policyVersion: z.number().int().positive(),
});

export type CouncilProposalReview = z.infer<typeof councilProposalReviewSchema>;
export type CouncilProposalQuote = z.infer<typeof quote>;
