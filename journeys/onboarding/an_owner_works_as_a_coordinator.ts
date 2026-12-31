import { defineJourney } from '../../src/journey/define_journey.js';
import { createProfile, expectAccountRefused, expectProfilesReached } from '../../src/steps/index.js';

/**
 * `J34`. One person owns an organisation and has their own coordinator account
 * in it, on one login. The login's token says it is an owner's and lists that
 * account's roles; each call names the account when the person works as a
 * coordinator. Naming it gives them that coordinator's profiles only, naming
 * nothing leaves them the owner, and naming a colleague's account is refused.
 */
export const anOwnerWorksAsACoordinator = {
  ...defineJourney({
    id: 'J34',
    title: 'An owner working as their own coordinator account sees only the profiles that account looks after',
    capability: 'participant-onboarding',
    targets: ['blue_dot/ka-dhwd', 'purple_dot/alimco'],
    steps: [
      createProfile({ as: 'seeker', by: 'owner_as_coordinator', called: 'first seeker' }),
      createProfile({ as: 'seeker', by: 'coordinator', called: 'second seeker' }),
      expectProfilesReached({ by: 'owner_as_coordinator', sees: ['first seeker'], notSees: ['second seeker'] }),
      expectProfilesReached({ by: 'owner', sees: ['first seeker', 'second seeker'] }),
      expectAccountRefused({ by: 'owner', naming: 'coordinator', profile: 'second seeker' }),
    ],
  }),
  requires: ['http', 'redis', 'postgres'] as const,
};
