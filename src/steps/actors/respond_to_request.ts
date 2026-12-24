import { step, type StepContext } from '../../journey/define_journey.js';
import { requireState } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';
import { ownerHeaders } from './owner_session.js';

/** The changed action, or the problem+json the route refused it with. */
type StatusResponse = { action_status?: string; code?: string; detail?: string };

/**
 * The receiving party answers, as themselves.
 *
 * From the receiver's own session: `POST /actions/{id}/status` lets an owner
 * answer for the side whose item they own, so the TARGET item's owner is
 * the one who accepts. Accepting is also the receiver's own consent to
 * reveal their contact details, which is why the consent block is here as
 * well as on the initiating side.
 */
export const respondToRequest = (spec: { as: string; status: string }) =>
  step({
    label: `The ${spec.as.replace(/_/g, ' ')} ${spec.status.replace(/_/g, ' ')} the request`,
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const actionId = requireState(state, 'actionId');
      const responder = requireState(state, 'profiles')[spec.as];
      if (!responder) {
        throw new Error(
          `STEP_FAILED: no "${spec.as}" profile in this journey, so nobody can answer as one.`,
        );
      }

      const owner = await ownerHeaders(ctx, responder);

      const res = await ctx.http(
        `${ctx.endpoints.signalsApi}/api/v1/actions/${encodeURIComponent(actionId)}/status`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...owner },
          body: JSON.stringify({
            action_status: spec.status,
            consent: { acknowledged: true, version: 1 },
          }),
        },
      );

      const body = (await res.json().catch(() => ({}))) as StatusResponse;
      if (!res.ok) {
        throw new Error(
          `STEP_FAILED: status change ${res.status} ${body.code ?? ''} ` +
            `${body.detail ?? JSON.stringify(body)}`,
        );
      }
      if (body.action_status !== spec.status) {
        throw new Error(
          `STEP_FAILED: the action is ${body.action_status ?? 'missing'}, not ${spec.status}, ` +
            `after a ${res.status}.`,
        );
      }
    },
  });
