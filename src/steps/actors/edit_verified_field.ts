import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext, requireState } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';
import { captureBaseline } from '../../awaiters/ingest.js';
import { ownerHeaders } from './owner_session.js';

/** The participant changes one verified field on their own profile, required unless `optional`. */
export const editVerifiedField = (spec: { as: string; optional?: boolean }) =>
  step({
    label: `The ${spec.as.replaceAll('_', ' ')} edited ${spec.optional ? 'an optional' : 'a required'} field the coordinator verified`,
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const probe = requireContext(ctx.probe, 'ingest probe');
      const fields = requireState(state, spec.optional ? 'optionalVerificationFields' : 'verificationFields');
      const profile = requireState(state, 'profiles')[spec.as];
      if (!profile) {
        throw new Error(`STEP_FAILED: no "${spec.as}" profile in this journey to edit.`);
      }

      const field = fields.find(
        (f) =>
          typeof profile.itemState[f] === 'string' &&
          String(profile.itemState[f]).startsWith('journey'),
      );
      if (!field) {
        throw new Error(
          `STEP_FAILED: none of the ${spec.optional ? 'optional' : 'required'} verification fields (${fields.join(', ')}) ` +
            `holds a free-text value this step can change.`,
        );
      }
      const value = `${String(profile.itemState[field])}-edited`;

      const owner = await ownerHeaders(ctx, profile);
      state.baseline = await captureBaseline(probe);
      const url = `${ctx.endpoints.signalsApi}/api/v1/items/${encodeURIComponent(profile.key.id)}`;
      const read = await ctx.http(url, { headers: owner });
      const etag = read.headers.get('etag');
      if (!read.ok || !etag) {
        throw new Error(`STEP_FAILED: own profile read ${read.status}, ETag ${etag} ${await read.text()}`);
      }
      const res = await ctx.http(url, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/merge-patch+json',
          'if-match': etag,
          ...owner,
        },
        body: JSON.stringify({ item_state: { [field]: value } }),
      });
      if (!res.ok) {
        throw new Error(`STEP_FAILED: edit ${res.status} ${await res.text()}`);
      }

      const itemState = { ...profile.itemState, [field]: value };
      state.editedField = field;
      state.itemState = itemState;
      state.profiles = { ...state.profiles, [spec.as]: { ...profile, itemState } };
    },
  });
