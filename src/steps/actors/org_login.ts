import type { StepContext } from '../../journey/define_journey.js';
import { requireContext } from '../../journey/state.js';
import type { OrgLogin, OrgLoginAccess } from '../../seed/coordinator.js';

/** How a report names each login. */
export const LOGIN_NAMES: Record<OrgLogin, string> = {
  coordinator: 'The coordinator',
  second_coordinator: 'The second coordinator',
  owner: 'The organisation owner',
  child_coordinator: "The child organisation's coordinator",
  child_owner: "The child organisation's owner",
};

/** The access of one seeded login. */
export function orgLogin(ctx: StepContext, login: OrgLogin): OrgLoginAccess {
  const auth = requireContext(ctx.auth, 'authentication');
  return requireContext(auth.orgLogins, 'logins of a seeded organisation')[login];
}
