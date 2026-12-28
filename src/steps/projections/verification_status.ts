import { step, type StepContext } from '../../journey/define_journey.js';
import { requireState } from '../../journey/state.js';
import { readVerificationScreen } from '../actors/verify_profile.js';

/** Assert the verification status the coordinator's screen shows for the profile. */
export const expectVerificationStatus = (spec: { is: 'verified' | 'pending'; because: string }) =>
  step({
    label: `The profile reads as ${spec.is === 'verified' ? 'Verified' : 'Pending'}, ${spec.because}`,
    run: async (ctx: StepContext) => {
      const key = requireState(ctx.state, 'itemKey');
      const { screen } = await readVerificationScreen(ctx);
      if (screen.status === spec.is) return;
      throw new Error(
        `STEP_FAILED: expected ${key.id} to read as ${spec.is} ${spec.because}, it reads as ` +
          `${screen.status}.`,
      );
    },
  });
