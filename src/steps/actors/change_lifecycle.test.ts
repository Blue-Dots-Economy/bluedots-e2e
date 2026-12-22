import { describe, expect, test } from 'vitest';
import { changeLifecycle } from './change_lifecycle.js';
import type { StepContext } from '../../journey/define_journey.js';
import type { IngestProbe } from '../../awaiters/ingest.js';

const probe: IngestProbe = {
  lastStreamId: async () => '1-0',
  dlqLength: async () => 0,
  groupLastDeliveredId: async () => '1-0',
  pendingCount: async () => 0,
  indexedAt: async () => null,
  lifecycleStatus: async () => 'live',
  instanceUrl: async () => null,
};

const ctx = (http: typeof fetch): StepContext => ({
  clients: {},
  state: { itemKey: { network: 'blue_dot', domain: 'seeker', type: 'profile_1.0', id: 'itm 1' } },
  endpoints: { signalsApi: 'http://signals', searchApi: '', keycloak: '', postgresUrl: '', redisUrl: '', mailpit: '' },
  seeded: {},
  http,
  probe,
  auth: { aggregatorToken: async () => 'svc-tok', searchApiKey: 'k', actingOrgId: 'org_svc', participantToken: 't' },
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('changeLifecycle', () => {
  test('posts the action to the item\'s lifecycle sub-resource as the service caller', async () => {
    let url = '';
    let headers: Record<string, string> = {};
    let sent: unknown;
    const http = (async (u: string, init?: RequestInit) => {
      url = u;
      headers = init?.headers as Record<string, string>;
      sent = JSON.parse(String(init?.body));
      return json({ item_id: 'itm 1', lifecycle_status: 'paused' });
    }) as unknown as typeof fetch;

    await changeLifecycle({ to: 'paused' }).run(ctx(http));

    expect(url).toBe('http://signals/api/v1/items/itm%201/lifecycle');
    expect(headers.authorization).toBe('Bearer svc-tok');
    expect(headers['x-acting-org-id']).toBe('org_svc');
    // item_id is in the path now; the body names only the transition.
    expect(sent).toEqual({ action: 'pause' });
  });

  test('fails when the item did not land in the asked-for status', async () => {
    const http = (async () => json({ lifecycle_status: 'live' })) as unknown as typeof fetch;

    await expect(changeLifecycle({ to: 'paused' }).run(ctx(http))).rejects.toThrow(
      /asked for paused, the item is live/,
    );
  });
});
