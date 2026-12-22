import { defineJourney } from '../../src/journey/define_journey.js';
import { createProfile, expectSameParticipant } from '../../src/steps/index.js';

/**
 * `J9`. One person may hold profiles in two domains. Custody belongs to
 * each profile, not to the account, so a second domain no longer has to be
 * refused: the person keeps one account, and each profile is looked after
 * for its own domain.
 *
 * The risk this guards is the opposite of a refusal: the second domain's
 * upsert landing on a new account, which splits the person in two with no
 * error from either request.
 */
export const onePersonTwoDomains = {
  ...defineJourney({
    id: 'J9',
    title: 'One person can hold profiles in two domains',
    capability: 'participant-onboarding',
    targets: ['blue_dot/ka-dhwd'],
    steps: [
      createProfile({ as: 'seeker' }),
      createProfile({ as: 'provider', asParticipantOf: 'seeker' }),
      expectSameParticipant({ alsoOwnsProfilesIn: ['seeker', 'provider'] }),
    ],
  }),
  // No index involved: this is entirely about the write model.
  requires: ['http'] as const,
};
