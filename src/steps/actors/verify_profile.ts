import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext, requireState } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';

export type DetailState = 'verified' | 'check_again' | 'not_checked' | 'not_added';

export type VerificationScreen = {
  status: 'pending' | 'verified';
  required: string[];
  optional: string[];
  missing_required: string[];
  review_version: string | null;
  fields?: Record<string, { state: DetailState; required: boolean }>;
  needs_review?: boolean;
  required_verified?: number;
  required_total?: number;
};

/**
 * Read the coordinator's verification screen for the current profile.
 *
 * @returns The screen and its ETag, which the Verify click sends back as If-Match.
 * @throws Error when aggregator-api does not answer 200.
 */
export async function readVerificationScreen(
  ctx: StepContext,
): Promise<{ screen: VerificationScreen; etag: string | null }> {
  const auth = requireContext(ctx.auth, 'authentication');
  const coordinatorToken = requireContext(auth.coordinator, 'a coordinator login').token;
  const key = requireState(ctx.state, 'itemKey');
  const aggregatorApi = requireContext(ctx.endpoints.aggregatorApi, 'aggregator-api');
  const res = await ctx.http(
    `${aggregatorApi}/v1/participants/${encodeURIComponent(key.id)}/verification`,
    { headers: { authorization: `Bearer ${await coordinatorToken()}` } },
  );
  if (!res.ok) {
    throw new Error(`STEP_FAILED: verification screen ${res.status} ${await res.text()}`);
  }
  return { screen: (await res.json()) as VerificationScreen, etag: res.headers.get('etag') };
}

/** The coordinator who onboarded the profile verifies it through aggregator-api. */
export const verifyProfile = () =>
  step({
    label: 'The coordinator verified the profile',
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const auth = requireContext(ctx.auth, 'authentication');
      const coordinatorToken = requireContext(auth.coordinator, 'a coordinator login').token;
      const key = requireState(state, 'itemKey');

      const { screen, etag } = await readVerificationScreen(ctx);
      if (screen.missing_required.length > 0) {
        throw new Error(
          `STEP_FAILED: the profile is missing required verification fields ` +
            `${screen.missing_required.join(', ')}, so it cannot be verified.`,
        );
      }
      if (!etag && !screen.review_version) {
        throw new Error('STEP_FAILED: the verification screen named no version to verify against.');
      }

      const res = await ctx.http(
        `${requireContext(ctx.endpoints.aggregatorApi, 'aggregator-api')}/v1/participants/${encodeURIComponent(key.id)}/verify`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${await coordinatorToken()}`,
            ...(etag ? { 'if-match': etag } : {}),
          },
          body: JSON.stringify(etag ? {} : { review_version: screen.review_version }),
        },
      );
      if (!res.ok) {
        throw new Error(`STEP_FAILED: verify ${res.status} ${await res.text()}`);
      }
      state.verificationFields = screen.required;
    },
  });
