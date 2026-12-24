import type { KeycloakAdmin } from '../env/keycloak_setup.js';

/**
 * A coordinator of an aggregator org, as aggregator-dpg would set one up: an
 * aggregator org in Signals, and a realm user whose `signalstack_org_id`
 * names it and whose `roles` the permission check reads. The journey signs
 * them in to the portal client and sends their token to Signals as
 * aggregator-dpg forwards it.
 */
export type Coordinator = {
  orgId: string;
  username: string;
  password: string;
};

/** The role the stub permission check grants profile onboarding, view and reveal to. */
export const COORDINATOR_ROLE = 'coordinator';

export type CoordinatorDeps = {
  http: typeof fetch;
  signalsApi: string;
  /** A current token for the harness's own service client. */
  serviceToken: () => Promise<string>;
  /** The harness's network_service org, which may create aggregator orgs. */
  serviceOrgId: string;
  admin: KeycloakAdmin;
  realm: string;
};

/**
 * Create the aggregator org through `POST /admin/aggregator/upsert`, the
 * route aggregator-dpg itself uses, and the coordinator's realm user.
 *
 * `slug` keeps a run's org apart from a previous run's on a reused stack.
 * `domains` is the dashboard's list; the routes under test scope by custody,
 * not by it.
 */
export async function seedCoordinator(
  deps: CoordinatorDeps,
  spec: { slug: string; domains: string[] },
): Promise<Coordinator> {
  const res = await deps.http(`${deps.signalsApi}/api/v1/admin/aggregator/upsert`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${await deps.serviceToken()}`,
      'x-acting-org-id': deps.serviceOrgId,
    },
    body: JSON.stringify({
      external_id: spec.slug,
      name: `Journey aggregator ${spec.slug}`,
      slug: spec.slug,
      domains: spec.domains,
    }),
  });
  if (!res.ok) {
    throw new Error(`SEED_FAILED: aggregator upsert ${res.status} ${await res.text()}`);
  }
  const { org_id: orgId } = (await res.json()) as { org_id?: string };
  if (!orgId) throw new Error('SEED_FAILED: the aggregator upsert returned no org_id');

  // Fixed, not derived from the slug: every stack imports a fresh realm, so
  // the name cannot collide, and a slug built from a long seed overflows the
  // 64-character limit on an email's local part, which Keycloak rejects.
  const username = 'journey-coordinator';
  const password = `journey-coordinator-${spec.slug}-pw`;
  const userId = await deps.admin.createUser(deps.realm, {
    username,
    email: `${username}@example.test`,
    firstName: 'Journey',
    lastName: 'Coordinator',
    attributes: { signalstack_org_id: orgId, roles: [COORDINATOR_ROLE] },
  });
  await deps.admin.setPassword(deps.realm, userId, password);

  return { orgId, username, password };
}
