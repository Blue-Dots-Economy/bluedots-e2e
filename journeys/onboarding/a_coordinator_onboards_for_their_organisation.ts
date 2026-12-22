import { defineJourney } from '../../src/journey/define_journey.js';
import {
  expectFoundByPhone,
  expectRevealedToCoordinator,
  onboardAsCoordinator,
} from '../../src/steps/index.js';

/**
 * `J27`. A coordinator onboards a person for their aggregator organisation
 * through Signals' own account and item routes, with their own token as
 * aggregator-dpg forwards it:
 *
 *  - `POST /accounts` creates the account, then `POST /items` with its
 *    `account_id` creates the profile in the organisation's custody;
 *  - `POST /accounts/search` finds the account by phone, with that profile
 *    and no profile fields;
 *  - `GET /items?item_id=&reveal=private_state` returns the private fields
 *    the coordinator wrote, which the same read without `reveal` masks.
 *
 * The org comes from the coordinator's token, not a header, and each call is
 * checked against the coordinator's roles. Every other profile in the suite
 * is written by the service caller, which covers neither.
 */
export const aCoordinatorOnboardsForTheirOrganisation = {
  ...defineJourney({
    id: 'J27',
    title: 'A coordinator onboards a person for their organisation and reads their details back',
    capability: 'participant-onboarding',
    targets: ['blue_dot/ka-dhwd', 'purple_dot/alimco'],
    steps: [
      onboardAsCoordinator({ as: 'seeker' }),
      expectFoundByPhone({ as: 'seeker' }),
      expectRevealedToCoordinator({ as: 'seeker' }),
    ],
  }),
  // Only HTTP: every assertion is on what the routes answer.
  requires: ['http'] as const,
};
