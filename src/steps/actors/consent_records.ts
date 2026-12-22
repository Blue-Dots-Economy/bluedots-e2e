import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext, requireState } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';
import { captureBaseline } from '../../awaiters/ingest.js';
import { ownerHeaders } from './owner_session.js';
import { readSent, sendAtCurrentVersion } from './consent_version.js';

type Decision = 'given' | 'withdrawn';
type Record_ = { category?: string; decision?: string; item_id?: string | null; is_current?: boolean };

/** The profile's owner, signed in as themselves. */
async function ownerOf(ctx: StepContext, as: string) {
  const state = ctx.state as JourneyState;
  const profile = requireState(state, 'profiles')[as];
  if (!profile) {
    throw new Error(`STEP_FAILED: this step needs a "${as}" profile, and this journey has not created one.`);
  }
  return { profile, headers: await ownerHeaders(ctx, { email: profile.email, userId: profile.userId }) };
}

function postConsent(ctx: StepContext, headers: Record<string, string>, body: Record<string, unknown>) {
  return ctx.http(`${ctx.endpoints.signalsApi}/api/v1/consent-records`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

/**
 * The owner withdraws their profile consent (`POST /consent-records`,
 * `decision: withdrawn`). A withdrawal withdraws the version held, so it
 * names none. The profile is hidden at once: a live one is paused, which
 * search hears about as any other pause. The ingest baseline is taken
 * before the write so the awaiter after it waits for that event.
 */
export const withdrawProfileConsent = (spec: { as: string }) =>
  step({
    label: `Withdrew consent for their ${spec.as.replace(/_/g, ' ')} profile`,
    run: async (ctx: StepContext) => {
      const { profile, headers } = await ownerOf(ctx, spec.as);
      const state = ctx.state as JourneyState;
      state.baseline = await captureBaseline(requireContext(ctx.probe, 'ingest probe'));
      const res = await postConsent(ctx, headers, {
        category: 'profile_creation',
        network: profile.key.network,
        item_id: profile.key.id,
        decision: 'withdrawn',
      });
      if (res.status !== 201) {
        throw new Error(`STEP_FAILED: withdrawing profile consent answered ${res.status} ${await res.text()}`);
      }
      const row = (await res.json()) as Record_;
      if (row.decision !== 'withdrawn' || row.item_id !== profile.key.id) {
        throw new Error(`STEP_FAILED: the withdrawal recorded something else: ${JSON.stringify(row)}`);
      }
    },
  });

/**
 * The owner gives their profile consent again. Sent first at a version that
 * cannot be current, so the stale-version refusal is pinned
 * (`409 consent_version_stale` naming `current_version`), then at that one.
 */
export const giveProfileConsentAgain = (spec: { as: string }) =>
  step({
    label: `Gave consent for their ${spec.as.replace(/_/g, ' ')} profile again`,
    run: async (ctx: StepContext) => {
      const { profile, headers } = await ownerOf(ctx, spec.as);
      const sent = await sendAtCurrentVersion(
        async (version) =>
          readSent(
            await postConsent(ctx, headers, {
              category: 'profile_creation',
              network: profile.key.network,
              item_id: profile.key.id,
              decision: 'given',
              version,
            }),
          ),
        'giving profile consent',
      );
      if (sent.status !== 201) {
        throw new Error(`STEP_FAILED: giving profile consent answered ${sent.status} ${sent.text}`);
      }
    },
  });

/**
 * Reads the profile's effective consent (`GET /consent-records?latest=true`)
 * as its owner and asserts the decision it holds.
 */
export const expectProfileConsent = (spec: { as: string; is: Decision }) =>
  step({
    label: `Read the ${spec.as.replace(/_/g, ' ')} profile's consent as ${spec.is}`,
    run: async (ctx: StepContext) => {
      const { profile, headers } = await ownerOf(ctx, spec.as);
      const query = new URLSearchParams({
        item_id: profile.key.id,
        category: 'profile_creation',
        latest: 'true',
      });
      const res = await ctx.http(`${ctx.endpoints.signalsApi}/api/v1/consent-records?${query}`, { headers });
      if (!res.ok) {
        throw new Error(`STEP_FAILED: reading the profile's consent answered ${res.status} ${await res.text()}`);
      }
      const { data } = (await res.json()) as { data?: Record_[] };
      const rows = (data ?? []).filter((r) => r.category === 'profile_creation' && r.item_id === profile.key.id);
      if (rows.length !== 1) {
        throw new Error(
          `STEP_FAILED: latest=true should give one profile_creation row for the profile, it gave ` +
            `${rows.length}: ${JSON.stringify(data)}`,
        );
      }
      const [row] = rows as [Record_];
      if (row.decision !== spec.is) {
        throw new Error(`STEP_FAILED: the profile's consent reads ${row.decision}, not ${spec.is}.`);
      }
      if (row.is_current !== (spec.is === 'given')) {
        throw new Error(
          `STEP_FAILED: a ${spec.is} row read is_current=${String(row.is_current)}; only a given row ` +
            `at today's version is current.`,
        );
      }
    },
  });
