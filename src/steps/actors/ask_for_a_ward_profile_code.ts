import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';
import { captureMailBaseline } from '../../awaiters/mail.js';
import { actingAsSignedUp } from './acting_as_signed_up.js';

/** A minor's age, in years, for a ward the guardian is about to create. */
export const WARD_AGE = 15;

/**
 * A guardian, signed in as themselves, starts a profile for their ward. The
 * guardian's account will own the profile, so the code that confirms it is
 * sent to the guardian's own verified contact: here an email address, as
 * the person signed up by email.
 */
export const askForAWardProfileCode = (spec: { domain: string }) =>
  step({
    label: `Asked for a code to create their ward's ${spec.domain.replace(/_/g, ' ')} profile`,
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const target = requireContext(ctx.target, 'target');
      const { apiKey } = await actingAsSignedUp(ctx);

      if (ctx.mail) state.mailBaseline = await captureMailBaseline(ctx.mail);

      const res = await ctx.http(
        `${ctx.endpoints.signalsApi}/api/v1/consent/u18/profile-consent/precreate/issue`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
          body: JSON.stringify({
            network: target.network,
            item_domain: spec.domain,
            subject_birth_year: new Date().getUTCFullYear() - WARD_AGE,
          }),
        },
      );
      if (!res.ok) {
        throw new Error(`STEP_FAILED: asking for the ward's code answered ${res.status} ${await res.text()}`);
      }
      const body = (await res.json()) as { otpSent?: boolean };
      if (body.otpSent !== true) {
        throw new Error("STEP_FAILED: the ward's profile was started but no code was sent");
      }
    },
  });
