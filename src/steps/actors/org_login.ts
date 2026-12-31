import type { StepContext } from '../../journey/define_journey.js';
import { requireContext } from '../../journey/state.js';
import type { OrgLogin, OrgLoginAccess } from '../../seed/coordinator.js';

/** How a report names each login. */
export const LOGIN_NAMES: Record<OrgLogin, string> = {
  coordinator: 'The coordinator',
  second_coordinator: 'The second coordinator',
  owner: 'The organisation owner',
  owner_as_coordinator: 'The owner working as a coordinator',
  child_coordinator: "The child organisation's coordinator",
  child_owner: "The child organisation's owner",
};

/** The access of one seeded login. */
export function orgLogin(ctx: StepContext, login: OrgLogin): OrgLoginAccess {
  const auth = requireContext(ctx.auth, 'authentication');
  return requireContext(auth.orgLogins, 'logins of a seeded organisation')[login];
}

/**
 * The headers that authenticate a call as a login. An owner working as their
 * own coordinator account also names it, in the header each service reads:
 * the first is Signals', the second aggregator-dpg's.
 */
export async function orgLoginHeaders(ctx: StepContext, login: OrgLogin): Promise<Record<string, string>> {
  const { token, coordinatorId, namesAccount } = orgLogin(ctx, login);
  return {
    authorization: `Bearer ${await token()}`,
    ...(namesAccount && coordinatorId
      ? { 'x-acting-coordinator-id': coordinatorId, 'x-acting-account': coordinatorId }
      : {}),
  };
}
