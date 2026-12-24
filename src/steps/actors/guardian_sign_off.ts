import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext, requireState } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';
import { awaitEmailDelivered, captureMailBaseline } from '../../awaiters/mail.js';
import { buildItemState } from '../../fixtures/item_state.js';
import { ownerHeaders } from './owner_session.js';
import { readSent, sendAtCurrentVersion } from './consent_version.js';

/** The ward's age. Any age under 18 is a minor's; 15 is the one the app's own tests use. */
export const WARD_AGE = 15;

const CODE = /\b\d{6}\b/;
const CODE_DEADLINE_MS = 30_000;

/** The guardian who signed up and logged in: their account and session. */
async function guardianSession(ctx: StepContext) {
  const state = ctx.state as JourneyState;
  const signedUp = requireState(state, 'signedUp');
  if (!signedUp.userId) {
    throw new Error('STEP_FAILED: the guardian has not logged in, so there is no session to act in.');
  }
  return {
    signedUp,
    headers: await ownerHeaders(ctx, { email: signedUp.email, userId: signedUp.userId }),
  };
}

/**
 * A guardian, signed in as themselves, starts a profile for their ward. A
 * minor cannot hold an account, so the guardian's account holds the profile
 * and `subject_birth_year` says whose it is. It carries no consent: a minor's
 * profile is created as a draft and goes live only when the guardian signs
 * it off (`POST /guardian-sign-offs`), the way the app's profile form does.
 */
export const startAWardProfile = (spec: { domain: string }) =>
  step({
    label: `Started a ${spec.domain} profile for their ward`,
    run: async (ctx: StepContext) => {
      const target = requireContext(ctx.target, 'target');
      const state = ctx.state as JourneyState;
      const { headers } = await guardianSession(ctx);
      const { itemType, itemSchema } = target.schemaFor(spec.domain);
      const res = await ctx.http(`${ctx.endpoints.signalsApi}/api/v1/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({
          item_network: target.network,
          item_domain: spec.domain,
          item_type: itemType,
          item_state: {
            ...buildItemState(itemSchema as never, requireState(state, 'seed')),
            ...('age' in ((itemSchema.properties ?? {}) as object) ? { age: WARD_AGE } : {}),
          },
          subject_birth_year: new Date().getUTCFullYear() - WARD_AGE,
        }),
      });
      if (!res.ok) {
        throw new Error(`STEP_FAILED: starting the ward's profile answered ${res.status} ${await res.text()}`);
      }
      const created = (await res.json()) as { item_id?: string; item_type?: string; lifecycle_status?: string };
      if (!created.item_id) throw new Error("STEP_FAILED: the ward's profile was created with no item_id.");
      if (created.lifecycle_status !== undefined && created.lifecycle_status !== 'draft') {
        throw new Error(
          `STEP_FAILED: the ward's profile is ${created.lifecycle_status} before the guardian signed ` +
            `it off; a minor's profile must wait as a draft.`,
        );
      }
      state.itemKey = {
        network: target.network,
        domain: spec.domain,
        type: created.item_type ?? itemType,
        id: created.item_id,
      };
    },
  });

/**
 * The guardian asks to sign off the ward's profile. The first call is not
 * the sign-off: it answers `428 guardian_otp_required` and sends a code to
 * the guardian's own contact. The sign-off is the same body again with the
 * code (`signOffWithTheCode`), because the code is bound to that body.
 *
 * Sent first at a version that cannot be current, to pin that the document
 * version is checked before any code goes out (`409 consent_version_stale`),
 * then at the version that refusal names.
 */
export const askToSignOffTheWardProfile = () =>
  step({
    label: "Asked to sign off their ward's profile",
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const key = requireState(state, 'itemKey');
      const { headers } = await guardianSession(ctx);
      if (ctx.mail) state.mailBaseline = await captureMailBaseline(ctx.mail);

      const bodyAt = (version: number) => ({
        item_id: key.id,
        network: key.network,
        statements: [{ category: 'profile_creation', version }],
      });
      const sent = await sendAtCurrentVersion(
        async (version) =>
          readSent(
            await ctx.http(`${ctx.endpoints.signalsApi}/api/v1/guardian-sign-offs`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', ...headers },
              body: JSON.stringify(bodyAt(version)),
            }),
          ),
        'the guardian sign-off',
      );
      if (sent.status !== 428) {
        throw new Error(
          `STEP_FAILED: the first sign-off should ask for the guardian's code (428), it answered ` +
            `${sent.status} ${sent.text}`,
        );
      }
      const problem = JSON.parse(sent.text) as { code?: string; sent_to?: string };
      if (problem.code !== 'guardian_otp_required' || !problem.sent_to) {
        throw new Error(`STEP_FAILED: the 428 named no code sent: ${sent.text}`);
      }
      state.guardianSignOff = bodyAt(sent.version);
    },
  });

/**
 * The guardian enters the code they were emailed: the same body again with
 * `X-Guardian-OTP`. Answers 201 with every record written; the
 * profile_creation one is the guardian's.
 */
export const signOffWithTheCode = () =>
  step({
    label: "Signed off their ward's profile with the code",
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const body = requireState(state, 'guardianSignOff');
      const mail = requireContext(ctx.mail, 'a mail probe');
      const { signedUp, headers } = await guardianSession(ctx);

      const message = await awaitEmailDelivered(
        mail,
        { to: signedUp.email, bodyMatches: CODE },
        { baseline: requireState(state, 'mailBaseline'), deadlineMs: CODE_DEADLINE_MS },
      );
      const code = CODE.exec(message.text)?.[0] ?? CODE.exec(message.html)?.[0];
      if (!code) throw new Error('STEP_FAILED: the guardian code mail carried no code');

      const res = await ctx.http(`${ctx.endpoints.signalsApi}/api/v1/guardian-sign-offs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-guardian-otp': code, ...headers },
        body: JSON.stringify(body),
      });
      if (res.status !== 201) {
        throw new Error(`STEP_FAILED: signing off with the code answered ${res.status} ${await res.text()}`);
      }
      const signed = (await res.json()) as {
        records?: { category?: string; decision?: string; given_by?: string }[];
      };
      const profile = signed.records?.find((r) => r.category === 'profile_creation');
      if (profile?.decision !== 'given' || profile.given_by !== 'guardian') {
        throw new Error(
          `STEP_FAILED: the sign-off recorded no profile_creation consent given by the guardian: ` +
            JSON.stringify(signed.records ?? []),
        );
      }
    },
  });
