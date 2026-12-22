import { describe, expect, test } from 'vitest';
import { addHarnessAccess } from './realm_harness.js';
import { E2E_CLIENT_ID } from './compose/stack_env.js';

type Client = { clientId: string; [k: string]: unknown };
const clientsOf = (realm: Record<string, unknown>) => realm.clients as Client[];

describe('addHarnessAccess', () => {
  test('adds the harness service client with client credentials only', () => {
    const { realm, mutations } = addHarnessAccess(
      { clients: [{ clientId: 'signals-ui' }] },
      { e2eClientSecret: 's3' },
    );

    const added = clientsOf(realm).find((c) => c.clientId === E2E_CLIENT_ID)!;
    expect(added).toMatchObject({
      publicClient: false,
      secret: 's3',
      serviceAccountsEnabled: true,
      directAccessGrantsEnabled: false,
      standardFlowEnabled: false,
    });
    expect(mutations).toEqual([expect.stringContaining(E2E_CLIENT_ID)]);
  });

  test('leaves a client the realm already has alone, and does not report it', () => {
    const existing = { clientId: E2E_CLIENT_ID, secret: 'theirs' };

    const { realm, mutations } = addHarnessAccess({ clients: [existing] }, { e2eClientSecret: 's3' });

    expect(clientsOf(realm)).toEqual([existing]);
    expect(mutations).toEqual([]);
  });

  test('does not mutate the input', () => {
    const input = { clients: [{ clientId: 'signals-ui' }] };

    addHarnessAccess(input, { e2eClientSecret: 's3' });

    expect(input.clients).toHaveLength(1);
  });
});
