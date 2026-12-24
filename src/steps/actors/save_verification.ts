import { randomUUID } from 'node:crypto';
import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext, requireState } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';
import { readVerificationScreen, type DetailState } from './verify_profile.js';

const TICKABLE: ReadonlySet<DetailState> = new Set(['not_checked', 'check_again']);

/**
 * Send one coordinator save of ticks and removed ticks, against the screen's ETag.
 *
 * @throws Error when the screen has no per-detail states or no ETag, or the save is refused.
 */
async function saveVerification(
  ctx: StepContext,
  pick: (fields: Record<string, { state: DetailState; required: boolean }>) => {
    verify: string[];
    revoke: string[];
  },
): Promise<{ verify: string[]; revoke: string[] }> {
  const state = ctx.state as JourneyState;
  const auth = requireContext(ctx.auth, 'authentication');
  const coordinatorToken = requireContext(auth.coordinatorToken, 'a coordinator login');
  const key = requireState(state, 'itemKey');

  const { screen, etag } = await readVerificationScreen(ctx);
  if (!screen.fields) {
    throw new Error('STEP_FAILED: the verification screen has no per-detail states to tick.');
  }
  if (!etag) {
    throw new Error('STEP_FAILED: the verification screen sent no ETag to save against.');
  }
  const lists = pick(screen.fields);
  if (lists.verify.length + lists.revoke.length === 0) {
    throw new Error('STEP_FAILED: the verification screen left nothing for this save to change.');
  }

  const res = await ctx.http(
    `${requireContext(ctx.endpoints.aggregatorApi, 'aggregator-api')}/v1/participants/${encodeURIComponent(key.id)}/verify`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await coordinatorToken()}`,
        'if-match': etag,
        'idempotency-key': randomUUID(),
      },
      body: JSON.stringify(lists),
    },
  );
  if (!res.ok) {
    throw new Error(`STEP_FAILED: verify ${res.status} ${await res.text()}`);
  }
  state.verificationFields = screen.required;
  return lists;
}

/** The coordinator ticks one required detail and saves part-way. */
export const tickOneRequiredDetail = () =>
  step({
    label: 'The coordinator ticked one required detail and saved part-way',
    run: async (ctx: StepContext) => {
      await saveVerification(ctx, (fields) => {
        const first = Object.entries(fields).find(([, f]) => f.required && TICKABLE.has(f.state));
        return { verify: first ? [first[0]] : [], revoke: [] };
      });
    },
  });

/** The coordinator ticks every filled detail not yet verified. */
export const tickRemainingDetails = (spec: { because: string }) =>
  step({
    label: `The coordinator ticked the remaining details, ${spec.because}`,
    run: async (ctx: StepContext) => {
      await saveVerification(ctx, (fields) => ({
        verify: Object.entries(fields)
          .filter(([, f]) => TICKABLE.has(f.state))
          .map(([name]) => name),
        revoke: [],
      }));
    },
  });

/** The coordinator removes the tick from one verified required detail. */
export const removeRequiredTick = () =>
  step({
    label: 'The coordinator removed the tick from a required detail',
    run: async (ctx: StepContext) => {
      const {
        revoke: [revoked],
      } = await saveVerification(ctx, (fields) => {
        const ticked = Object.entries(fields).find(
          ([, f]) => f.required && f.state === 'verified',
        );
        return { verify: [], revoke: ticked ? [ticked[0]] : [] };
      });
      (ctx.state as JourneyState).revokedField = revoked;
    },
  });
