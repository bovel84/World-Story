/**
 * World Story — Repositories
 * =======================
 */

export { mapRepository } from './map.repository';
export { ministerMemoryRepository } from './minister-memory.repository';
export type { MinisterMemoryBranchScope, MinisterMemoryScope } from './minister-memory.repository';
export { worldRepository } from './world.repository';
export { gameRepository } from './game.repository';
export type { PressureRecord } from './game.repository';
export type { CrisisStateRecord, CrisisSnapshot } from './game.repository';
export { relationshipRepository } from './relationship.repository';
export { chatRepository } from './chat.repository';
export { factionMemoryRepository, factionMemoryId } from './faction-memory.repository';
export { npcAgendaRepository } from './npc-agenda.repository';
export { commitmentRepository } from './commitment.repository';
export {
  chatTransitOfferRepository,
  snapshotConfirmedTransitOffersForRestore,
  TRANSIT_COMMITMENT_REGISTRY_BRANCH,
} from './chat-transit-offer.repository';
export type {
  TransitOffer,
  TransitOfferConfirmInput,
  TransitOfferDecisionResult,
  TransitOfferProposeInput,
  TransitOfferProposeResult,
  TransitOfferRejectInput,
  TransitOfferRestoreEntry,
  TransitOfferRestoreSnapshot,
  TransitOfferScope,
} from '../core/chat/TransitOffers';
export {
  captureTransitConsultationSnapshot,
  planTransitConsultationRestore,
  restoreTransitConsultationSnapshot,
  TransitConsultationSnapshotError,
  TRANSIT_CONSULTATION_SNAPSHOT_SCHEMA,
  TRANSIT_CONSULTATION_SNAPSHOT_VERSION,
} from './transit-consultation-snapshot.repository';
export type {
  TransitConsultationRestoreContext,
  TransitConsultationRestorePlan,
  TransitConsultationSnapshot,
  TransitConsultationSnapshotOffer,
} from './transit-consultation-snapshot.repository';
export { nationalAccountRepository } from './national-account.repository';
export type { AccountHistoryPoint } from './national-account.repository';
export { resourceRepository } from './resource.repository';
export type { ResourceStockRecord } from './resource.repository';
export { arsenalRepository } from './arsenal.repository';
export type { ArsenalRecord, ArsenalSnapshot } from './arsenal.repository';
export { naturalResourceRepository } from './natural-resource.repository';
export type { NaturalResourceRecord } from './natural-resource.repository';
export { productionRepository } from './production.repository';
export { operationalObjectRepository, OPERATIONAL_OBJECTS_SCHEMA } from './operational-object.repository';
export type { OperationalObjectKind, OperationalObjectRow, OperationalObjectsSnapshot } from './operational-object.repository';
export { militaryPersistenceRepository } from './military-persistence.repository';
export type { MilitaryReconstitutionWrite } from './military-persistence.repository';
export { modifiersRepository } from './modifiers.repository';
export type { ChatRecord, ChatSummary, ChatMessageRecord, ChatRole, ChatParticipant, GameChatSnapshot } from './chat.repository';
