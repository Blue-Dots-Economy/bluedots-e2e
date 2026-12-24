import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext, requireState } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';
import { captureBaseline } from '../../awaiters/ingest.js';

/** The participant changes one required verification field on their own profile. */
export const editVerifiedField = (spec: { as: string }) =>
  step({
    label: `The ${spec.as.replaceAll('_', ' ')} edited a field the coordinator verified`,
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const keys = requireContext(ctx.keys, 'participant credentials');
      const probe = requireContext(ctx.probe, 'ingest probe');
      const fields = requireState(state, 'verificationFields');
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
          `STEP_FAILED: none of the required verification fields (${fields.join(', ')}) ` +
            `holds a free-text value this step can change.`,
        );
      }
      const value = `${String(profile.itemState[field])}-edited`;

      state.baseline = await captureBaseline(probe);
      const apiKey = await keys.issueFor(profile.userId, `actor-${spec.as}`);
      const url = `${ctx.endpoints.signalsApi}/api/v1/items/${encodeURIComponent(profile.key.id)}`;
      const read = await ctx.http(url, { headers: { 'x-api-key': apiKey } });
      const etag = read.headers.get('etag');
      if (!read.ok || !etag) {
        throw new Error(`STEP_FAILED: own profile read ${read.status}, ETag ${etag} ${await read.text()}`);
      }
      const res = await ctx.http(url, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/merge-patch+json',
          'if-match': etag,
          'x-api-key': apiKey,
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
