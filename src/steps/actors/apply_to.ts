import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext, requireState } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';
import { ownerHeaders } from './owner_session.js';

/** A created action, or the problem+json the route refused it with. */
type CreateResponse = { action_id?: string; code?: string; detail?: string };

/**
 * One participant asks another for something, as themselves.
 *
 * The whole reason the network exists, and the first thing in this suite
 * that needs a real second party: `POST /actions` from the owner's own
 * session records them as the initiator through the source item they own,
 * and the reveal at the end of the flow is granted to that person and no
 * one else. There is no "on behalf of" field: the owner comes from the
 * source item.
 *
 * The consent block is mandatory whenever the interaction declares
 * `reveals_pii_on_status` -- the route answers 422 consent_required before
 * creating anything -- because initiating IS the promise to share contact
 * details if the other side accepts.
 */
export const applyTo = (spec: { action: string; from: string; to: string }) =>
  step({
    label: `Asked the ${spec.to.replace(/_/g, ' ')} to ${spec.action.replace(/_/g, ' ')}, as the ${spec.from.replace(/_/g, ' ')}`,
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const probe = requireContext(ctx.probe, 'ingest probe');
      const profiles = requireState(state, 'profiles');

      const from = profiles[spec.from];
      const to = profiles[spec.to];
      if (!from || !to) {
        throw new Error(
          `STEP_FAILED: this step needs a "${spec.from}" and a "${spec.to}" profile, and this ` +
            `journey created ${Object.keys(profiles).join(', ') || 'neither'}.`,
        );
      }

      const owner = await ownerHeaders(ctx, from);

      // From the write model, not from GET /api/v1/items: an owner reads only
      // their own profiles there, so the counterparty's item reads as absent,
      // which is not the same thing as missing.
      const targetInstance = await probe.instanceUrl(to.key);
      if (!targetInstance) {
        throw new Error(
          `STEP_FAILED: the "${spec.to}" item has no row to read an instance url from, so ` +
            `the action body cannot name where it lives.`,
        );
      }

      // One object, so one action and a bare 201: an array is the batch form,
      // which answers 200 with a result per entry.
      const res = await ctx.http(`${ctx.endpoints.signalsApi}/api/v1/actions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...owner },
        body: JSON.stringify({
          action_type: spec.action,
          source_item: {
            item_network: from.key.network,
            item_domain: from.key.domain,
            item_type: from.key.type,
            item_id: from.key.id,
          },
          target_item: {
            item_network: to.key.network,
            item_domain: to.key.domain,
            item_type: to.key.type,
            item_id: to.key.id,
            item_instance_url: targetInstance,
          },
          // Empty on purpose where the interaction requires no fields; the
          // action's own requirement_schema is still enforced downstream, so
          // an interaction that DOES require some fails there rather than here.
          requirements_snapshot: {},
          // Server-resolved version, as everywhere else consent is accepted.
          consent: { acknowledged: true, version: 1 },
        }),
      });

      const body = (await res.json().catch(() => ({}))) as CreateResponse;

      if (res.status !== 201 || !body.action_id) {
        throw new Error(
          `STEP_FAILED: create action ${res.status} ${body.code ?? ''} ${body.detail ?? JSON.stringify(body)}`,
        );
      }

      state.actionId = body.action_id;
      state.connections = { ...state.connections, [spec.from]: body.action_id };
    },
  });
