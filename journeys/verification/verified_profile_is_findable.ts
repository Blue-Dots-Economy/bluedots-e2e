import { defineJourney } from '../../src/journey/define_journey.js';
import {
  createProfile,
  editVerifiedField,
  expectFoundWhenOnlyVerified,
  expectMissingWhenOnlyVerified,
  expectVerificationStatus,
  verifyProfile,
  waitUntilThisItemIndexed,
} from '../../src/steps/index.js';

export const verifiedProfileIsFindable = {
  ...defineJourney({
    id: 'J29',
    title: 'A verified profile is findable as verified until its owner edits a verified field',
    capability: 'participant-onboarding',
    targets: ['blue_dot/ka-dhwd'],
    steps: [
      createProfile({ as: 'seeker', byCoordinator: true }),
      waitUntilThisItemIndexed(),
      verifyProfile(),
      expectVerificationStatus({ is: 'verified', because: 'the coordinator checked it' }),
      expectFoundWhenOnlyVerified(),
      editVerifiedField({ as: 'seeker' }),
      waitUntilThisItemIndexed(),
      expectVerificationStatus({ is: 'pending', because: 'a verified field changed' }),
      expectMissingWhenOnlyVerified({ because: 'a verified field changed' }),
    ],
  }),
  requires: ['http', 'redis', 'postgres'] as const,
};
