import { describe, expect, test } from 'vitest';
import { COORDINATOR_ROLE, seedCoordinator } from './coordinator.js';
import type { KeycloakAdmin } from '../env/keycloak_setup.js';

const adminRecording = () => {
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
  return { admin, users, passwords };
};

describe('seedCoordinator', () => {
  test('creates the aggregator org as the harness service, then a coordinator for it', async () => {
    let url = '';
    let headers: Record<string, string> = {};
    let sent: Record<string, unknown> = {};
    const http = (async (u: string, init?: RequestInit) => {
      url = u;
      headers = init?.headers as Record<string, string>;
      sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ org_id: 'org_agg', created: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const { admin, users, passwords } = adminRecording();

    const out = await seedCoordinator(
      { http, signalsApi: 'http://signals', serviceToken: async () => 'svc', serviceOrgId: 'org_svc', admin, realm: 'bluedots' },
      { slug: 'journey-agg-abc', domains: ['seeker'] },
    );

    expect(url).toBe('http://signals/api/v1/admin/aggregator/upsert');
    expect(headers.authorization).toBe('Bearer svc');
    expect(headers['x-acting-org-id']).toBe('org_svc');
    expect(sent).toMatchObject({ slug: 'journey-agg-abc', external_id: 'journey-agg-abc', domains: ['seeker'] });
    // The portal client maps these two attributes into the token: the org
    // into signals_acting_orgs, the roles into the permission check.
    expect(users[0]!.attributes).toEqual({ signalstack_org_id: 'org_agg', roles: [COORDINATOR_ROLE] });
    expect(passwords).toEqual([out.password]);
    expect(out).toMatchObject({ orgId: 'org_agg', username: users[0]!.username });
  });

  test('keeps the email within the 64-character local part however long the slug', async () => {
    const http = (async () => new Response(JSON.stringify({ org_id: 'org_agg' }), { status: 200 })) as unknown as typeof fetch;
    const { admin, users } = adminRecording();

    await seedCoordinator(
      { http, signalsApi: 'http://signals', serviceToken: async () => 'svc', serviceOrgId: 'org_svc', admin, realm: 'r' },
      { slug: `journey-agg-${'x'.repeat(80)}`, domains: ['seeker'] },
    );

    expect(users[0]!.email!.split('@')[0]!.length).toBeLessThanOrEqual(64);
  });

  test('fails the boot when the org was not created, before any realm user exists', async () => {
    const http = (async () => new Response('{"error":"NOT_NETWORK_SERVICE"}', { status: 403 })) as unknown as typeof fetch;
    const { admin, users } = adminRecording();

    await expect(
      seedCoordinator(
        { http, signalsApi: 'http://signals', serviceToken: async () => 'svc', serviceOrgId: 'org_svc', admin, realm: 'bluedots' },
        { slug: 's', domains: [] },
      ),
    ).rejects.toThrow(/aggregator upsert 403/);
    expect(users).toEqual([]);
  });
});
