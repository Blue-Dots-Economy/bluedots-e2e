import { describe, expect, test } from 'vitest';
import {
  COORDINATOR_ROLE,
  OWNER_ROLE,
  coordinatorSql,
  organisationDid,
  organisationSql,
  ownAccountSql,
  seedOrganisations,
  sharedLoginSql,
  type OrganisationDeps,
} from './coordinator.js';
import type { KeycloakAdmin } from '../env/keycloak_setup.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PERSON = { username: 'someone', email: 'someone@bluedots.test', name: "Some O'One" };

/** Each insert answers the next uuid: parent org 1, its owner's account 2, its coordinators 3 and 4, child org 5, its coordinator 6. */
function fakeDeps(opts: { insert?: () => string; tree?: () => Promise<string> } = {}) {
  const grants: URLSearchParams[] = [];
  const execs: { service: string; command: readonly string[] }[] = [];
  const users: Parameters<KeycloakAdmin['createUser']>[1][] = [];
  let inserted = 0;
  const admin: KeycloakAdmin = {
    getClients: async () => [],
    updateClient: async () => {},
    createUser: async (_realm, user) => {
      users.push(user);
      return `kc-${users.length}`;
    },
    setPassword: async () => {},
    addRealmRole: async () => {},
  };
  const deps: OrganisationDeps = {
    exec: async (service, command) => {
      execs.push({ service, command });
      if (service === 'postgres' && command.at(-1)!.includes('user_identities')) return '';
      if (service === 'postgres') return opts.insert?.() ?? `${uuid(++inserted)}\n`;
      return command.some((c) => c.includes('org_tree')) ? (opts.tree?.() ?? '') : '';
    },
    admin,
    http: (async (_url: string, init?: RequestInit) => {
      grants.push(new URLSearchParams(String(init?.body)));
      return new Response(JSON.stringify({ access_token: `tok-${grants.length}`, expires_in: 300 }), { status: 200 });
    }) as unknown as typeof fetch,
    realm: 'bluedots',
    domain: 'seeker',
    keycloak: { baseUrl: 'http://kc', clientId: 'aggregator-portal', clientSecret: 'shh' },
  };
  return { deps, grants, execs, users };
}

describe('organisationDid', () => {
  test('encodes the port the way Signals expects the issuer DID', () => {
    expect(organisationDid('org-1')).toBe('did:web:localhost%3A3332:org-1');
  });
});

describe('the SQL', () => {
  test('puts an organisation under the given parent, or under the network', () => {
    const org = { slug: 's', name: 'S', owner: { login: 'owner' as const, ...PERSON } };

    expect(organisationSql(org, uuid(1))).toContain(`'${uuid(1)}'::uuid`);
    expect(organisationSql(org, null)).toContain("org_type = 'network_facilitator'");
  });

  test('creates an active coordinator serving the domain, with quotes escaped', () => {
    const sql = coordinatorSql(PERSON, uuid(1), 'seeker');

    expect(sql).toContain(`'coordinator', cc.id, '${uuid(1)}'::uuid, 'active'`);
    expect(sql).toContain("ARRAY['seeker']");
    expect(sql).toContain("'Some O''One'");
  });
});

describe("the owner's own account", () => {
  test("sits on the owner's contact and carries the organisation's name", () => {
    const sql = ownAccountSql({ slug: 's' }, uuid(1), 'seeker');

    expect(sql).toContain("'coordinator', owner.contact_id, org.id, 'active', 's-owner'");
    expect(sql).toContain('owner.id = org.org_owner');
  });
});

describe('seedOrganisations', () => {
  test("puts aggregator-dpg's own ids on each login, and no coordinator id on an owner", async () => {
    const { deps, users } = fakeDeps();

    const out = await seedOrganisations(deps);

    const attributes = Object.fromEntries(users.map((u) => [u.username, u.attributes]));
    expect(attributes['journey-owner']).toEqual({
      org_id: uuid(1),
      roles: [OWNER_ROLE, `acting:${uuid(2)}:${COORDINATOR_ROLE}`],
    });
    expect(attributes['journey-coordinator']).toMatchObject({ org_id: uuid(1), user_id: uuid(3), roles: [COORDINATOR_ROLE] });
    expect(attributes['journey-second-coordinator']).toMatchObject({ org_id: uuid(1), user_id: uuid(4) });
    expect(attributes['journey-child-owner']).toEqual({ org_id: uuid(5), roles: [OWNER_ROLE] });
    expect(attributes['journey-child-coordinator']).toMatchObject({ org_id: uuid(5), user_id: uuid(6) });
    expect(out.second_coordinator).toMatchObject({ orgId: uuid(1), coordinatorId: uuid(4) });
    expect(out.owner.coordinatorId).toBeUndefined();
  });

  test("gives the parent's owner a second account on the same login", async () => {
    const { deps, execs } = fakeDeps();

    const out = await seedOrganisations(deps);

    expect(out.owner_as_coordinator).toMatchObject({ orgId: uuid(1), coordinatorId: uuid(2), namesAccount: true });
    expect(await out.owner_as_coordinator.token()).toBe(await out.owner.token());
    // kc-1 is the owner, the first login created.
    const linked = execs.filter((e) => e.command.at(-1)!.includes('user_identities'));
    expect(linked.map((e) => e.command.at(-1))).toEqual([sharedLoginSql(uuid(2), 'kc-1')]);
  });

  test('puts the child under the parent and waits for the permission check to know both', async () => {
    const { deps, execs } = fakeDeps();

    await seedOrganisations(deps);

    const child = execs.find((e) => e.command.at(-1)!.includes("'journey-child-org'"))!;
    expect(child.command.at(-1)).toContain(`'${uuid(1)}'::uuid`);
    expect(execs.at(-1)!.command.slice(-3)).toEqual(['http://opa:8181/v1/data/org_tree', uuid(1), uuid(5)]);
  });

  test('reuses a login token until it nears expiry', async () => {
    const { deps, grants } = fakeDeps();

    const out = await seedOrganisations(deps);

    expect(await out.coordinator.token()).toBe(await out.coordinator.token());
    expect(grants.filter((g) => g.get('username') === 'journey-coordinator')).toHaveLength(1);
  });

  test('fails the boot when an insert returns no id, before any login exists', async () => {
    const { deps, users } = fakeDeps({ insert: () => '' });

    await expect(seedOrganisations(deps)).rejects.toThrow(/SEED_FAILED: the journey-org insert/);
    expect(users).toEqual([]);
  });

  test('fails the boot when the org tree is never loaded', async () => {
    const { deps } = fakeDeps({ tree: async () => Promise.reject(new Error('org tree not loaded')) });

    await expect(seedOrganisations(deps)).rejects.toThrow(/org tree not loaded/);
  });
});
