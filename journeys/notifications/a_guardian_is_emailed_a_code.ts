import { defineJourney } from '../../src/journey/define_journey.js';
import {
  askToSignOffTheWardProfile,
  expectEmailDelivered,
  expectLifecycleStatus,
  logIn,
  signOffWithTheCode,
  signUp,
  startAWardProfile,
} from '../../src/steps/index.js';

/**
 * `J22`. A minor cannot hold an account, so a parent or guardian signs in
 * as themselves, starts their ward's profile, and signs it off
 * (`POST /guardian-sign-offs`). The sign-off waits on a code emailed to the
 * guardian; lost, the profile stays a draft for good with nothing to say
 * why. The code is matched by shape and never printed.
 *
 * The guardian has an email address and no phone, so the guardian policy
 * can only choose email and nothing can leave as a text message.
 *
 * The mail must be `guardian.otp.profile` ("Your ward has requested to
 * create a profile on ..."), the copy the retired precreate route sent. A
 * bare code with no reason (`guardian.otp.generic`) asks a parent to
 * approve something they cannot see.
 */
export const aGuardianIsEmailedACode = {
  ...defineJourney({
    id: 'J22',
    title: "A guardian is emailed a code to sign off their ward's profile",
    capability: 'notifications',
    targets: ['purple_dot/alimco', 'blue_dot/ka-dhwd'],
    steps: [
      signUp({ as: 'seeker' }),
      logIn(),
      startAWardProfile({ domain: 'seeker' }),
      askToSignOffTheWardProfile(),
      expectEmailDelivered({
        to: { signedUp: true },
        about: "a 6-digit code to sign off their ward's profile",
        bodyMatches: /\b\d{6}\b/,
        recordedAs: 'guardian.otp.profile',
        recordedDomain: null,
      }),
      signOffWithTheCode(),
      expectLifecycleStatus({ is: 'live', because: 'the guardian signed it off' }),
    ],
  }),
  // postgres for the lifecycle read; mail for the login code, the guardian
  // code and the assertion, all read from Mailpit.
  requires: ['http', 'postgres', 'mail'] as const,
};
