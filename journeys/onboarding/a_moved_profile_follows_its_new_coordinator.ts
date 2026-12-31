import { defineJourney } from '../../src/journey/define_journey.js';
import {
  applyTo,
  createProfile,
  expectConnectionsReached,
  expectProfilesReached,
  expectVerificationReached,
  moveProfile,
} from '../../src/steps/index.js';

/**
 * `J32`. A profile is handed to another coordinator of the same organisation.
 * A connection stores no organisation or coordinator, so its reach comes from
 * the profile and moves with it. The coordinator who loses the profile keeps
 * another one with a connection of its own, so "no longer sees it" is never
 * read off an empty list.
 */
export const aMovedProfileFollowsItsNewCoordinator = {
  ...defineJourney({
    id: 'J32',
    title: 'A moved profile and its connections are seen by the new coordinator and not the old one',
    capability: 'participant-onboarding',
    targets: ['blue_dot/ka-dhwd'],
    steps: [
      createProfile({ as: 'provider' }),
      createProfile({ as: 'seeker', by: 'coordinator', called: 'moving seeker' }),
      createProfile({ as: 'seeker', by: 'coordinator', called: 'staying seeker' }),
      createProfile({ as: 'seeker', by: 'second_coordinator', called: 'other seeker' }),
      applyTo({ action: 'apply', from: 'moving seeker', to: 'provider' }),
      applyTo({ action: 'apply', from: 'staying seeker', to: 'provider' }),
      applyTo({ action: 'apply', from: 'other seeker', to: 'provider' }),
      expectConnectionsReached({ by: 'coordinator', sees: ['moving seeker', 'staying seeker'], notSees: ['other seeker'] }),
      expectConnectionsReached({ by: 'second_coordinator', sees: ['other seeker'], notSees: ['moving seeker', 'staying seeker'] }),
      moveProfile({ profile: 'moving seeker', to: 'second_coordinator' }),
      expectProfilesReached({ by: 'coordinator', sees: ['staying seeker'], notSees: ['moving seeker', 'other seeker'] }),
      expectProfilesReached({ by: 'second_coordinator', sees: ['moving seeker', 'other seeker'], notSees: ['staying seeker'] }),
      expectVerificationReached({ by: 'coordinator', sees: ['staying seeker'], notSees: ['moving seeker'] }),
      expectVerificationReached({ by: 'second_coordinator', sees: ['moving seeker'], notSees: ['staying seeker'] }),
      expectConnectionsReached({ by: 'coordinator', sees: ['staying seeker'], notSees: ['moving seeker', 'other seeker'] }),
      expectConnectionsReached({ by: 'second_coordinator', sees: ['moving seeker', 'other seeker'], notSees: ['staying seeker'] }),
      expectConnectionsReached({ by: 'owner', sees: ['moving seeker', 'staying seeker', 'other seeker'] }),
    ],
  }),
  // mail: the person logs in with a code sent by email to act as themselves.
  requires: ['http', 'redis', 'postgres', 'mail'] as const,
};
