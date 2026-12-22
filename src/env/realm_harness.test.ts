import { describe, expect, test } from 'vitest';
import { addHarnessAccess } from './realm_harness.js';
import { E2E_CLIENT_ID } from './compose/stack_env.js';

type Mapper = { name: string; config: Record<string, string> };
type Client = { clientId: string; protocolMappers?: Mapper[]; [k: string]: unknown };
const clientsOf = (realm: Record<string, unknown>) => realm.clients as Client[];
const portalOf = (realm: Record<string, unknown>) =>
  clientsOf(realm).find((c) => c.clientId === 'aggregator-portal')!;
/** aggregator-dpg's export: the portal has its own mappers, none for Signals. */
const exported = () => ({
  clients: [
    { clientId: 'signals-ui' },
    {
      clientId: 'aggregator-portal',
      directAccessGrantsEnabled: false,
      protocolMappers: [
        { name: 'roles', config: { 'claim.name': 'roles' } },
        { name: 'aggregator-api-audience', config: { 'included.client.audience': 'aggregator-api' } },
      ],
    },
  ],
});

describe('addHarnessAccess', () => {
  test('adds the harness service client with client credentials only', () => {
    const { realm, mutations } = addHarnessAccess(exported(), { e2eClientSecret: 's3' });

    const added = clientsOf(realm).find((c) => c.clientId === E2E_CLIENT_ID)!;
    expect(added).toMatchObject({
      publicClient: false,
      secret: 's3',
      serviceAccountsEnabled: true,
      directAccessGrantsEnabled: false,
      standardFlowEnabled: false,
    });
    expect(mutations).toContainEqual(expect.stringContaining(E2E_CLIENT_ID));
  });

  test('gives the portal token what Signals needs to accept it forwarded', () => {
    const { realm, mutations } = addHarnessAccess(exported(), { e2eClientSecret: 's3' });
    const portal = portalOf(realm);
    const mappers = portal.protocolMappers!;

    // Signals refuses a forwarded token unless aud names signals-api, and
    // takes the coordinator's org from signals_acting_orgs.
    expect(mappers.map((m) => m.config['included.client.audience'])).toContain('signals-api');
    expect(mappers.find((m) => m.config['claim.name'] === 'signals_acting_orgs')!.config['user.attribute']).toBe(
      'signalstack_org_id',
    );
    // The portal's own claims, roles among them, are kept.
    expect(mappers.map((m) => m.name)).toContain('roles');
    expect(portal.directAccessGrantsEnabled).toBe(true);
    expect(mutations).toHaveLength(4);
  });

  test('leaves what the realm already has alone, and does not report it', () => {
    const once = addHarnessAccess(exported(), { e2eClientSecret: 's3' }).realm;

    const { realm, mutations } = addHarnessAccess(once, { e2eClientSecret: 'other' });

    expect(realm).toEqual(once);
    expect(mutations).toEqual([]);
  });

  test('refuses a realm with no portal client, rather than booting a stack that cannot forward', () => {
    expect(() => addHarnessAccess({ clients: [] }, { e2eClientSecret: 's3' })).toThrow(/REALM_UNUSABLE/);
  });

  test('does not mutate the input', () => {
    const input = exported();

    addHarnessAccess(input, { e2eClientSecret: 's3' });

    expect(input).toEqual(exported());
  });
});
