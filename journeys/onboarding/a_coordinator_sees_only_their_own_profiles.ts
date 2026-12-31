import { defineJourney } from '../../src/journey/define_journey.js';
import {
  createProfile,
  expectProfilesReached,
  expectVerificationReached,
} from '../../src/steps/index.js';

/**
 * `J31`. Two coordinators of one organisation each onboard a person. Signals
 * stores aggregator-dpg's own organisation and coordinator ids on a profile
 * and decides who reaches it from those two: a coordinator needs both to
 * match, and the owner's login, which names no coordinator, needs the
 * organisation only.
 */
export const aCoordinatorSeesOnlyTheirOwnProfiles = {
  ...defineJourney({
    id: 'J31',
    title: 'A coordinator sees only their own profiles and the organisation owner sees every one',
    capability: 'participant-onboarding',
    targets: ['blue_dot/ka-dhwd', 'purple_dot/alimco'],
    steps: [
      createProfile({ as: 'seeker', by: 'coordinator', called: 'first seeker' }),
      createProfile({ as: 'seeker', by: 'second_coordinator', called: 'second seeker' }),
      expectProfilesReached({ by: 'coordinator', sees: ['first seeker'], notSees: ['second seeker'] }),
      expectProfilesReached({ by: 'second_coordinator', sees: ['second seeker'], notSees: ['first seeker'] }),
      expectVerificationReached({ by: 'coordinator', sees: ['first seeker'], notSees: ['second seeker'] }),
      expectProfilesReached({ by: 'owner', sees: ['first seeker', 'second seeker'] }),
    ],
  }),
  requires: ['http', 'redis', 'postgres'] as const,
};
