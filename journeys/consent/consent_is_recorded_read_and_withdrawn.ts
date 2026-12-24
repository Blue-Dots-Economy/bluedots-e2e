import { defineJourney } from '../../src/journey/define_journey.js';
import {
  createProfileAsSelf,
  expectLifecycleStatus,
  expectNotFoundInSearch,
  expectProfileConsent,
  giveProfileConsentAgain,
  registerAccount,
  waitUntilThisItemIndexed,
  withdrawProfileConsent,
} from '../../src/steps/index.js';

/**
 * `J28`. Consent is one insert-only record per decision
 * (`/consent-records`), and a person can take it back. Withdrawing profile
 * consent must hide the profile at once: a withdrawal that is recorded but
 * leaves the profile findable is the failure no unit suite sees, because
 * the record and the search index are two services apart.
 *
 * Giving it again is sent first at a version that is not current, which
 * must be refused (`409 consent_version_stale`) naming the current one. A
 * paused profile stays paused when consent is given again: only a draft is
 * promoted by consent, and resuming is the owner's own choice.
 */
export const consentIsRecordedReadAndWithdrawn = {
  ...defineJourney({
    id: 'J28',
    title: 'A person withdraws consent and their profile stops being findable',
    capability: 'consent-and-data-disclosure',
    targets: ['blue_dot/ka-dhwd', 'purple_dot/alimco'],
    steps: [
      registerAccount({ as: 'seeker' }),
      createProfileAsSelf({ as: 'seeker' }),
      waitUntilThisItemIndexed(),
      expectProfileConsent({ as: 'seeker', is: 'given' }),
      withdrawProfileConsent({ as: 'seeker' }),
      expectLifecycleStatus({ is: 'paused', because: 'its consent was withdrawn' }),
      waitUntilThisItemIndexed(),
      expectNotFoundInSearch({ because: 'its consent was withdrawn' }),
      expectProfileConsent({ as: 'seeker', is: 'withdrawn' }),
      giveProfileConsentAgain({ as: 'seeker' }),
      expectProfileConsent({ as: 'seeker', is: 'given' }),
      expectLifecycleStatus({ is: 'paused', because: 'consent alone does not resume a paused profile' }),
    ],
  }),
  requires: ['http', 'redis', 'postgres', 'mail'] as const,
};
