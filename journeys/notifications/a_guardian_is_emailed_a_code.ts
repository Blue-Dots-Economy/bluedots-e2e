import { defineJourney } from '../../src/journey/define_journey.js';
import { askForAWardProfileCode, expectEmailDelivered, logIn, signUp } from '../../src/steps/index.js';

/**
 * `J22`. A minor cannot sign in, so a parent or guardian signs in and
 * creates the minor's profile on their own account. The code that confirms
 * it goes to the guardian, and it is the one message that, lost, leaves a
 * child with no profile and nothing to say why.
 *
 * The guardian signed up by email, so the code can only go by email and
 * nothing can leave as a text message. The code is matched by shape and
 * never printed.
 */
export const aGuardianIsEmailedACode = {
  ...defineJourney({
    id: 'J22',
    title: "A guardian is emailed a code to create their ward's profile",
    capability: 'notifications',
    targets: ['purple_dot/alimco', 'blue_dot/ka-dhwd'],
    steps: [
      signUp({ as: 'seeker' }),
      logIn(),
      askForAWardProfileCode({ domain: 'seeker' }),
      expectEmailDelivered({
        to: { signedUp: true },
        about: "a 6-digit code to create their ward's profile",
        subjectIncludes: 'your ward',
        bodyIncludes: ['Journey self seeker'],
        bodyMatches: /\b\d{6}\b/,
        recordedAs: 'guardian.otp.profile',
        recordedDomain: null,
      }),
    ],
  }),
  // postgres: acting as the person needs an api key bound to their user
  // row; mail: the login code and the assertion are read from Mailpit.
  requires: ['http', 'postgres', 'mail'] as const,
};
