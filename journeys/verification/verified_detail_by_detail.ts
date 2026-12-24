import { defineJourney } from '../../src/journey/define_journey.js';
import {
  createProfile,
  editVerifiedField,
  expectDetailState,
  expectOwnerSeesRecheck,
  expectPublicTicks,
  expectRequiredVerifiedCount,
  expectVerificationStatus,
  removeRequiredTick,
  tickOneRequiredDetail,
  tickRemainingDetails,
  waitUntilThisItemIndexed,
} from '../../src/steps/index.js';

export const verifiedDetailByDetail = {
  ...defineJourney({
    id: 'J30',
    title: 'A coordinator verifies a profile detail by detail and sees the participant change one',
    capability: 'participant-onboarding',
    targets: ['blue_dot/ka-dhwd'],
    steps: [
      createProfile({ as: 'seeker', byCoordinator: true }),
      waitUntilThisItemIndexed(),
      tickOneRequiredDetail(),
      expectVerificationStatus({ is: 'pending', because: 'only part of it is checked' }),
      expectRequiredVerifiedCount({ verified: 1 }),
      tickRemainingDetails({ because: 'to finish the check' }),
      expectVerificationStatus({ is: 'verified', because: 'every required detail is ticked' }),
      expectPublicTicks({}),
      removeRequiredTick(),
      expectVerificationStatus({ is: 'pending', because: 'a required tick was removed' }),
      expectDetailState({
        detail: 'revokedField',
        is: 'not_checked',
        because: 'its tick was removed',
      }),
      tickRemainingDetails({ because: 'to tick it again' }),
      expectVerificationStatus({ is: 'verified', because: 'every required detail is ticked again' }),
      editVerifiedField({ as: 'seeker' }),
      waitUntilThisItemIndexed(),
      expectOwnerSeesRecheck({ as: 'seeker' }),
      expectDetailState({
        detail: 'editedField',
        is: 'check_again',
        because: 'the participant changed it',
      }),
      expectVerificationStatus({ is: 'pending', because: 'a verified required detail changed' }),
      expectPublicTicks({ exceptEdited: true }),
    ],
  }),
  requires: ['http', 'redis', 'postgres'] as const,
};
