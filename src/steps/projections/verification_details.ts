import { step, type StepContext } from '../../journey/define_journey.js';
import { requireState } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';
import { readVerificationScreen, type DetailState } from '../actors/verify_profile.js';
import { probeSearch, survivingField } from './search_results.js';
import { ownerHeaders } from '../actors/owner_session.js';

const LABEL: Record<DetailState, string> = {
  verified: 'Verified',
  check_again: 'Updated · check again',
  not_checked: 'Not checked',
  not_added: 'Not added',
};

/** Assert the coordinator's screen counts this many required details as verified. */
export const expectRequiredVerifiedCount = (spec: { verified: number }) =>
  step({
    label: `The coordinator sees ${spec.verified} of the required details verified`,
    run: async (ctx: StepContext) => {
      const { screen } = await readVerificationScreen(ctx);
      const total = screen.required.length;
      if (screen.required_verified === spec.verified && screen.required_total === total) return;
      throw new Error(
        `STEP_FAILED: expected "${spec.verified} of ${total} verified", the screen says ` +
          `"${screen.required_verified} of ${screen.required_total}".`,
      );
    },
  });

/**
 * Assert the state the coordinator's screen shows for the detail an earlier step acted on.
 * A detail to check again must also put the profile in Needs Review.
 */
export const expectDetailState = (spec: {
  detail: 'revokedField' | 'editedField';
  is: DetailState;
  because: string;
}) =>
  step({
    label: `The coordinator sees that detail as "${LABEL[spec.is]}", ${spec.because}`,
    run: async (ctx: StepContext) => {
      const field = requireState(ctx.state, spec.detail);
      const { screen } = await readVerificationScreen(ctx);
      const shown = screen.fields?.[field]?.state;
      if (shown !== spec.is) {
        throw new Error(
          `STEP_FAILED: expected ${field} to read "${LABEL[spec.is]}" ${spec.because}, ` +
            `the screen shows ${shown ?? 'no state for it'}.`,
        );
      }
      if (spec.is === 'check_again' && screen.needs_review !== true) {
        throw new Error(
          `STEP_FAILED: ${field} reads "${LABEL[spec.is]}" but the profile is not marked as ` +
            `needing review, so it would not be in the Needs Review tab.`,
        );
      }
    },
  });

/**
 * Assert the participant's own profile read names the edited detail as
 * waiting for a check, with the status it should keep or take. Asks to reveal
 * private fields, as the participant's own app does: the list comes only with
 * them.
 */
export const expectOwnerSeesRecheck = (spec: { as: string; is: 'pending' | 'verified' }) =>
  step({
    label: `The ${spec.as.replaceAll('_', ' ')} sees the changed detail waiting for their coordinator`,
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const field = requireState(state, 'editedField');
      const profile = requireState(state, 'profiles')[spec.as];
      if (!profile) {
        throw new Error(`STEP_FAILED: no "${spec.as}" profile in this journey to read.`);
      }
      const res = await ctx.http(
        `${ctx.endpoints.signalsApi}/api/v1/items/${encodeURIComponent(profile.key.id)}?include=verification&reveal=private_state`,
        { headers: await ownerHeaders(ctx, profile) },
      );
      if (!res.ok) {
        throw new Error(`STEP_FAILED: own profile read ${res.status} ${await res.text()}`);
      }
      const body = (await res.json()) as {
        verification?: { status?: string; pending_recheck?: string[] };
      };
      const recheck = body.verification?.pending_recheck ?? [];
      if (!recheck.includes(field)) {
        throw new Error(
          `STEP_FAILED: the participant changed ${field}, but their profile read lists ` +
            `[${recheck.join(', ')}] as waiting for the coordinator.`,
        );
      }
      if (body.verification?.status !== spec.is) {
        throw new Error(
          `STEP_FAILED: after ${field} changed the profile should read as ${spec.is}, ` +
            `it reads as ${body.verification?.status}.`,
        );
      }
    },
  });

const LEFT_OUT = { editedField: 'that changed', revokedField: 'whose tick was removed' } as const;

/** Assert the public search result ticks every verification detail, less one an earlier step took the tick from. */
export const expectPublicTicks = (spec: { without?: 'editedField' | 'revokedField' }) =>
  step({
    label: spec.without
      ? `The public card ticks every verified detail except the one ${LEFT_OUT[spec.without]}`
      : 'The public card ticks every verified detail',
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const left = spec.without ? requireState(state, spec.without) : null;
      const { screen } = await readVerificationScreen(ctx);
      const expected = [...screen.required, ...screen.optional]
        .filter((f) => f !== left)
        .sort((a, b) => a.localeCompare(b));

      const written = requireState(state, 'itemState');
      const field = await survivingField(ctx, written);
      const { search, key, where } = await probeSearch(ctx);
      const page = await search({ field, value: written[field] });
      const hit = page.items.find((i) => i.item_id === key.id);
      if (!hit) {
        throw new Error(`STEP_FAILED: ${key.id} is not in ${where} search, so it has no card.`);
      }
      const ticked = [...(hit.verified_fields ?? [])].sort((a, b) => a.localeCompare(b));
      if (ticked.join(',') === expected.join(',')) return;
      throw new Error(
        `STEP_FAILED: expected the card to tick [${expected.join(', ')}], ` +
          `search returned [${ticked.join(', ')}].`,
      );
    },
  });
