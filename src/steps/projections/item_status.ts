import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext, requireState } from '../../journey/state.js';

/**
 * Assert what the write model says the profile's status is.
 *
 * Read from Postgres, not through the API. The old item read was live-only,
 * so a draft and a retired profile both read as "not returned at all" --
 * J4 and J10 failed against it for that reason. GET /api/v1/items answers
 * only for a caller who owns or holds the profile, so it is no neutral
 * witness either.
 *
 * Separate from the search assertions on purpose: "not in search" and "not
 * live" are different claims, and a journey checking only search would pass
 * against an item that never committed.
 */
export const expectLifecycleStatus = (spec: { is: string; because: string }) =>
  step({
    label: `Left the profile ${spec.is}, ${spec.because}`,
    run: async (ctx: StepContext) => {
      const probe = requireContext(ctx.probe, 'a database probe');
      const key = requireState(ctx.state, 'itemKey');

      const status = await probe.lifecycleStatus(key);
      if (status === null) {
        throw new Error(
          `STEP_FAILED: there is no items row for ${key.id} at all, so its status ` +
            `cannot be checked -- the upsert reported it written.`,
        );
      }

      if (status !== spec.is) {
        throw new Error(
          `STEP_FAILED: expected ${key.id} to be ${spec.is} ${spec.because}, it is ${status}.`,
        );
      }
    },
  });
