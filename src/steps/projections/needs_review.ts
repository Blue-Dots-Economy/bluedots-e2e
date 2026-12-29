import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext, requireState } from '../../journey/state.js';

const PAGE = 200;

type Dashboard = {
  by_domain?: Record<string, { items?: { profile_item_id?: string }[]; next_cursor?: string | null }>;
};

/** Assert whether the coordinator's Needs Review tab lists this journey's profile. */
export const expectNeedsReview = (spec: { listed: boolean; because: string }) =>
  step({
    label: `The coordinator's Needs Review tab ${spec.listed ? 'lists' : 'does not list'} the profile, ${spec.because}`,
    run: async (ctx: StepContext) => {
      const auth = requireContext(ctx.auth, 'authentication');
      const coordinator = requireContext(auth.coordinator, 'a coordinator login');
      const key = requireState(ctx.state, 'itemKey');
      const query = new URLSearchParams({
        domain: key.domain,
        verification: 'needs_review',
        refresh: 'true',
        limit: String(PAGE),
      });
      const res = await ctx.http(
        `${requireContext(ctx.endpoints.aggregatorApi, 'aggregator-api')}/v1/dashboard?${query}`,
        { headers: { authorization: `Bearer ${await coordinator.token()}` } },
      );
      if (!res.ok) throw new Error(`STEP_FAILED: dashboard ${res.status} ${await res.text()}`);

      const slice = ((await res.json()) as Dashboard).by_domain?.[key.domain];
      const listed = (slice?.items ?? []).some((i) => i.profile_item_id === key.id);
      if (!listed && !spec.listed && slice?.next_cursor) {
        throw new Error(`STEP_FAILED: the Needs Review tab has more than ${PAGE} profiles, so its absence cannot be shown.`);
      }
      if (listed === spec.listed) return;
      throw new Error(
        `STEP_FAILED: ${key.id} should ${spec.listed ? '' : 'not '}be in the Needs Review tab ` +
          `${spec.because}, it ${listed ? 'is' : 'is not'}.`,
      );
    },
  });
