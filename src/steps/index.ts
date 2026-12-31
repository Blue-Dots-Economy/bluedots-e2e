/**
 * The step library.
 *
 * Steps belong to the library, never to a journey: the design's whole claim
 * is that scenario six costs no new TypeScript, which only holds if the
 * steps a scenario needs already exist here. Organised by the extension
 * points a step is allowed to reach -- actors, awaiters, projections --
 * with fixtures and generated clients underneath.
 */
export { createProfile } from './actors/create_profile.js';
export { changeLifecycle } from './actors/change_lifecycle.js';
export { editProfile } from './actors/edit_profile.js';
export { signUp } from './actors/sign_up.js';
export { logIn } from './actors/log_in.js';
export {
  startAWardProfile,
  askToSignOffTheWardProfile,
  signOffWithTheCode,
} from './actors/guardian_sign_off.js';
export {
  withdrawProfileConsent,
  giveProfileConsentAgain,
  expectProfileConsent,
} from './actors/consent_records.js';
export { submitSupportRequest } from './actors/submit_support_request.js';
export { registerAccount } from './actors/register_account.js';
export { createProfileAsSelf } from './actors/create_profile_as_self.js';
export {
  onboardAsCoordinator,
  expectFoundByPhone,
  expectRevealedToCoordinator,
} from './actors/coordinator.js';
export { applyTo } from './actors/apply_to.js';
export { moveProfile } from './actors/move_profile.js';
export { respondToRequest } from './actors/respond_to_request.js';
export { verifyProfile } from './actors/verify_profile.js';
export { editVerifiedField } from './actors/edit_verified_field.js';
export { waitUntilThisItemIndexed } from './awaiters/wait_for_indexing.js';
export { waitUntilThisItemRemoved } from './awaiters/wait_for_removal.js';
export { expectFoundInSearch } from './projections/search_results.js';
export { expectNotFoundInSearch } from './projections/not_in_search.js';
export { expectEmailDelivered } from './projections/email_delivered.js';
export { expectLifecycleStatus } from './projections/item_status.js';
export { expectVerificationStatus } from './projections/verification_status.js';
export {
  openVerificationScreen,
  removeTick,
  retryLastSave,
  saveOnStaleScreen,
  tickAllButRemoveOneRequired,
  tickOneRequiredDetail,
  tickRemainingDetails,
} from './actors/save_verification.js';
export {
  expectDetailState,
  expectOwnerSeesRecheck,
  expectPublicTicks,
  expectRequiredVerifiedCount,
} from './projections/verification_details.js';
export {
  expectAccountRefused,
  expectConnectionsReached,
  expectProfilesReached,
  expectVerificationReached,
} from './projections/org_reach.js';
export { expectNeedsReview } from './projections/needs_review.js';
export {
  expectFoundWhenOnlyVerified,
  expectMissingWhenOnlyVerified,
} from './projections/verified_search.js';
export { expectFoundInDiscover } from './projections/discover_feed.js';
export { expectSameParticipant } from './projections/participant_identity.js';
export { expectAlreadyRegistered } from './projections/known_identity.js';
export {
  expectContactDetailsRevealed,
  expectContactDetailsHidden,
} from './projections/contact_details.js';
