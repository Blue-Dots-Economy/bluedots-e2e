import { describe, expect, test } from 'vitest';
import { COORDINATOR_ROLE, coordinatorSql, organisationDid, seedCoordinator, type CoordinatorDeps } from './coordinator.js';
import type { KeycloakAdmin } from '../env/keycloak_setup.js';

type Call = { url: string; init: RequestInit | undefined };

function fakeDeps(upsert: () => Response) {
  const calls: Call[] = [];
  const execs: { service: string; command: readonly string[] }[] = [];
  const users: Parameters<KeycloakAdmin['createUser']>[1][] = [];
  const passwords: string[] = [];
  const admin: KeycloakAdmin = {
    getClients: async () => [],
    updateClient: async () => {},
    createUser: async (_realm, user) => {
      users.push(user);
      return 'kc-user-1';
    },
    setPassword: async (_realm, _id, pw) => {
      passwords.push(pw);
    },
    addRealmRole: async () => {},
  };
  const http = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith('/api/v1/admin/aggregator/upsert')) return upsert();
    return new Response(JSON.stringify({ access_token: `tok-${calls.length}`, expires_in: 300 }), { status: 200 });
  }) as unknown as typeof fetch;
  const deps: CoordinatorDeps = {
    exec: async (service, command) => {
      execs.push({ service, command });
      return service === 'postgres' && command.at(-1)!.startsWith('WITH') ? 'org-1|user-1\n' : '';
    },
    admin,
    http,
    realm: 'bluedots',
    domain: 'seeker',
    signals: { baseUrl: 'http://signals', token: async () => 'svc', actingOrgId: 'org_svc' },
    keycloak: { baseUrl: 'http://kc', clientId: 'aggregator-portal', clientSecret: 'shh' },
  };
  return { deps, calls, execs, users, passwords };
}

const ok = () => new Response(JSON.stringify({ org_id: 'org_agg', created: true }), { status: 200 });

describe('organisationDid', () => {
  test('encodes the port the way Signals expects the issuer DID', () => {
    expect(organisationDid('org-1')).toBe('did:web:localhost%3A3332:org-1');
  });
});

describe('coordinatorSql', () => {
  test('creates an active coordinator under an aggregator organisation serving the domain', () => {
    const sql = coordinatorSql('seeker');
    expect(sql).toContain("'coordinator', cc.id, org.id, 'active'");
    expect(sql).toContain("ARRAY['seeker']");
    expect(sql).toContain("org_type = 'network_facilitator'");
  });
});

describe('seedCoordinator', () => {
  test('creates the Signals aggregator org as the harness service, then a coordinator for it', async () => {
    const { deps, calls, users, passwords } = fakeDeps(ok);

    const out = await seedCoordinator(deps);

    const upsert = calls.find((c) => c.url === 'http://signals/api/v1/admin/aggregator/upsert')!;
    const headers = upsert.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer svc');
    expect(headers['x-acting-org-id']).toBe('org_svc');
    expect(JSON.parse(String(upsert.init?.body))).toMatchObject({ external_id: 'user-1', domains: ['seeker'] });
    expect(users[0]!.attributes).toMatchObject({ user_id: 'user-1', signalstack_org_id: 'org_agg', roles: [COORDINATOR_ROLE] });
    expect(passwords).toHaveLength(1);
    expect(out.signalsOrgId).toBe('org_agg');
  });

  test('reuses the coordinator token until it nears expiry', async () => {
    const { deps, calls } = fakeDeps(ok);

    const out = await seedCoordinator(deps);
    const first = await out.token();
    const second = await out.token();

    expect(second).toBe(first);
    expect(calls.filter((c) => c.url.startsWith('http://kc/'))).toHaveLength(1);
  });

  test('fails the boot when the org was not created, before any realm user or DID exists', async () => {
    const { deps, users, execs } = fakeDeps(() => new Response('{"error":"NOT_NETWORK_SERVICE"}', { status: 403 }));

    await expect(seedCoordinator(deps)).rejects.toThrow(/aggregator upsert 403/);
    expect(users).toEqual([]);
    expect(execs.some((e) => e.service === 'aggregator-api')).toBe(false);
  });

  test('fails the boot when the upsert returns no org_id', async () => {
    const { deps, users } = fakeDeps(() => new Response(JSON.stringify({ created: true }), { status: 200 }));

    await expect(seedCoordinator(deps)).rejects.toThrow(/no org_id/);
    expect(users).toEqual([]);
  });
});
