import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext } from '../../journey/state.js';
import { profileNamed } from '../projections/org_reach.js';
import type { OrgLogin } from '../../seed/coordinator.js';
import { LOGIN_NAMES, orgLogin } from './org_login.js';

type MoveResponse = { from_org_id?: string | null; to_org_id?: string; changed?: boolean };

/**
 * Hand a profile to another coordinator of the organisation that holds it.
 *
 * `POST /items/{id}/custodian`, as a service acting for that organisation:
 * Signals takes a move from a named service only, never from a coordinator.
 */
export const moveProfile = (spec: { profile: string; to: OrgLogin }) =>
  step({
    label: `The ${spec.profile} was moved to ${LOGIN_NAMES[spec.to].replace(/^The/, 'the')}`,
    run: async (ctx: StepContext) => {
      const auth = requireContext(ctx.auth, 'authentication');
      const { orgId, coordinatorId } = orgLogin(ctx, spec.to);
      const { key } = profileNamed(ctx, spec.profile);

      const res = await ctx.http(
        `${ctx.endpoints.signalsApi}/api/v1/items/${encodeURIComponent(key.id)}/custodian`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${await auth.serviceToken()}`,
            'x-acting-org-id': orgId,
          },
          body: JSON.stringify({ org_id: orgId, coordinator_id: coordinatorId }),
        },
      );
      const raw = await res.text();
      if (res.status !== 200) throw new Error(`STEP_FAILED: custodian move ${res.status} ${raw}`);

      const body = JSON.parse(raw) as MoveResponse;
      // from_org_id proves the profile was stored under aggregator-dpg's own
      // organisation id before the move.
      if (body.changed !== true || body.from_org_id !== orgId || body.to_org_id !== orgId) {
        throw new Error(
          `STEP_FAILED: the move should change the coordinator within organisation ${orgId}, it answered ${raw}`,
        );
      }
    },
  });
