import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import db from '../database';

import {
  normalizeCouncilIntentKey, normalizeCouncilProposalActor, normalizeCouncilProposalAnchor,
  normalizeCouncilProposalBranchScope, normalizeCouncilProposalContent, normalizeCouncilProposalScope,
  normalizeCouncilProposalVersion, type CouncilProposal,
} from '../core/government/CouncilProposal';
import { councilProposalReviewSchema } from '../core/government/CouncilProposalReview';
import { councilProposalRepository } from './council-proposal.repository';

type SnapshotRow = Pick<CouncilProposal, 'intentKey' | 'content' | 'version'
  | 'createdBy' | 'createdDate' | 'changedBy' | 'changedDate' | 'review'>
  & Pick<CouncilProposal['scope'], 'seat' | 'mandate'>
  & Omit<CouncilProposal['anchor'], 'worldRevision'>
  & { status: Exclude<CouncilProposal['status'], 'signed'> };

export interface CouncilProposalSnapshot { version: 1; rows: SnapshotRow[] }

const codec = z.object({
  version: z.literal(1),
  rows: z.array(z.object({
    seat: z.string(), mandate: z.string(), intentKey: z.string(),
    content: z.unknown(), status: z.enum(['proposed', 'approved', 'rejected']), version: z.number(),
    turn: z.number(), date: z.string(), createdBy: z.string(), createdDate: z.string(),
    changedBy: z.string(), changedDate: z.string(), review: councilProposalReviewSchema.optional(),
  })),
});

/** ID fisici, fence del ramo e revisioni del mondo non fanno parte dell'hash semantico. */
export function captureCouncilProposalSnapshot(gameId: string, branchId: string | null): CouncilProposalSnapshot {
  return {
    version: 1,
    rows: councilProposalRepository.listByBranch(gameId, branchId).flatMap(p => p.status === 'signed' ? [] : [{
      seat: p.scope.seat, mandate: p.scope.mandate, intentKey: p.intentKey,
      content: p.content, status: p.status, version: p.version,
      turn: p.anchor.turn, date: p.anchor.date,
      createdBy: p.createdBy, createdDate: p.createdDate, changedBy: p.changedBy, changedDate: p.changedDate,
      ...(p.review ? { review: p.review } : {}),
    }]),
  };
}

/** Il chiamante può includere questa operazione nella transazione di ripristino complessiva. */
export function restoreCouncilProposalSnapshot(
  raw: unknown,
  target: { gameId: string; fromBranchId: string | null; branchId: string | null; worldRevision: number; turn: number; date: string },
): void {
  const branch = normalizeCouncilProposalBranchScope(target.gameId, target.branchId);
  const snapshot = raw === undefined ? { rows: [] } : codec.parse(raw);
  const sameBranch = (target.fromBranchId ?? null) === (branch.branchId ?? null);
  db.transaction(() => {
    // Il futuro abbandonato resta in archivio: le firme sono prova in
    // `council_treasury_acts`/registro azioni e non rivivono come proposte.
    councilProposalRepository.archiveScope(branch.gameId, target.fromBranchId);
    const insert = db.prepare(`
      INSERT INTO council_proposals
        (id, game_id, branch_id, seat, mandate, intent_key, content_json, review_json, status, version,
         anchor_turn, anchor_date, anchor_world_revision, created_by, created_date, changed_by,
         changed_date, last_decision, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'restore', ?, ?)
    `);
    const now = new Date().toISOString();
    for (const row of snapshot.rows) {
      const scope = normalizeCouncilProposalScope({ ...branch, seat: row.seat, mandate: row.mandate });
      // L'ancora è il punto ripristinato, non il turno di nascita della riga:
      // altrimenti ogni decisione successiva sarebbe «contesto cambiato».
      const anchor = normalizeCouncilProposalAnchor({ turn: target.turn, date: target.date, worldRevision: target.worldRevision });
      const createdDate = normalizeCouncilProposalAnchor({ ...anchor, date: row.createdDate }).date;
      const changedDate = normalizeCouncilProposalAnchor({ ...anchor, date: row.changedDate }).date;
      insert.run(randomUUID(), scope.gameId, scope.branchId ?? '', scope.seat, scope.mandate,
        normalizeCouncilIntentKey(row.intentKey), JSON.stringify(normalizeCouncilProposalContent(row.content)),
        row.review ? JSON.stringify(row.review) : null, row.status, normalizeCouncilProposalVersion(row.version),
        anchor.turn, anchor.date, anchor.worldRevision, normalizeCouncilProposalActor(row.createdBy, scope.seat),
        createdDate, normalizeCouncilProposalActor(row.changedBy, scope.seat), changedDate,
        now, now);
    }
  }).immediate();
}
