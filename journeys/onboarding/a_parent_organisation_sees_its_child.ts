import { defineJourney } from '../../src/journey/define_journey.js';
import { createProfile, expectProfilesReached } from '../../src/steps/index.js';

/**
 * `J33`. The parent's owner reaches a child organisation's profile, and the
 * child's owner does not reach the parent's. Signals keeps no org tree: it
 * asks OPA, which loaded the tree aggregator-dpg serves in its bundle, whether
 * the caller's organisation is above the profile's. So this holds only while
 * the ids on the profile are the ids in that tree. A tree that is missing, or
 * uses other ids, does not read as "not found" here: an owner opening the
 * profile gets 503 permissions_unavailable.
 *
 * Reach over a child belongs to the owner alone: the parent's coordinator does
 * not see the child's profile.
 */
export const aParentOrganisationSeesItsChild = {
  ...defineJourney({
    id: 'J33',
    title: 'The owner of a parent organisation sees a child organisation and not the other way round',
    capability: 'participant-onboarding',
    targets: ['blue_dot/ka-dhwd', 'purple_dot/alimco'],
    steps: [
      createProfile({ as: 'seeker', by: 'coordinator', called: 'parent seeker' }),
      createProfile({ as: 'seeker', by: 'child_coordinator', called: 'child seeker' }),
      expectProfilesReached({ by: 'owner', sees: ['parent seeker', 'child seeker'] }),
      expectProfilesReached({ by: 'child_owner', sees: ['child seeker'], notSees: ['parent seeker'] }),
      expectProfilesReached({ by: 'coordinator', sees: ['parent seeker'], notSees: ['child seeker'] }),
      expectProfilesReached({ by: 'child_coordinator', sees: ['child seeker'], notSees: ['parent seeker'] }),
    ],
  }),
  requires: ['http', 'redis', 'postgres'] as const,
};
