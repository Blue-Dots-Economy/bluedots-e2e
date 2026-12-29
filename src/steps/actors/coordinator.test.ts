import { describe, expect, test } from 'vitest';
import { expectFoundByPhone, expectRevealedToCoordinator, onboardAsCoordinator } from './coordinator.js';
import type { StepContext } from '../../journey/define_journey.js';
import { buildTargetSchemas } from '../../targets/target_schemas.js';

const target = buildTargetSchemas({
  id: 'blue_dot',
  domains: [
    {
      id: 'seeker',
      item_schemas: {
        'profile_1.0': {
          required: ['name', 'phone', 'role'],
          properties: {
            name: { type: 'string', private: true },
            phone: { type: 'string', private: true, pattern: '^[6-9][0-9]{9}$' },
            role: { type: 'string' },
          },
        },
      },
    },
  ],
});

type Sent = { url: string; method: string; headers: Record<string, string>; body: unknown };

/** Answers in order, recording every request. */
function server(...replies: Response[]) {
  const sent: Sent[] = [];
  const http = (async (url: string, init?: RequestInit) => {
    sent.push({
      url,
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return replies.shift() ?? new Response('{}', { status: 500 });
  }) as unknown as typeof fetch;
  return { http, sent };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const ctx = (http: typeof fetch, state: Record<string, unknown>): StepContext => ({
  clients: {},
  state,
  endpoints: { signalsApi: 'http://signals', searchApi: '', keycloak: '', postgresUrl: '', redisUrl: '', mailpit: '' },
  seeded: {},
  http,
  target,
  auth: {
    serviceToken: async () => 'svc',
    searchApiKey: 'k',
    actingOrgId: 'org_svc',
    participantToken: 't',
    coordinator: { token: async () => 'coord-tok', orgId: 'org_agg' },
  },
});

const ACCOUNT = '0190f0e0-0000-7000-8000-000000000001';

describe('onboardAsCoordinator', () => {
  test('creates the account, then the profile for it, with the coordinator\'s own token', async () => {
    const { http, sent } = server(
      json({ account_id: ACCOUNT, created: true, held_items: [] }, 201),
      json({ item_id: 'itm_1', created_by: ACCOUNT }, 201),
    );
    const state: Record<string, unknown> = { seed: 'abc' };

    await onboardAsCoordinator({ as: 'seeker' }).run(ctx(http, state));

    const [account, item] = sent;
    expect(account!.url).toBe('http://signals/api/v1/accounts');
    expect(item!.url).toBe('http://signals/api/v1/items');
    for (const s of sent) {
      expect(s.headers.authorization).toBe('Bearer coord-tok');
      // The org comes from the forwarded token; a header would be a second
      // claim the route has to reconcile.
      expect(s.headers).not.toHaveProperty('x-acting-org-id');
    }
    expect(account!.body).toMatchObject({ network: 'blue_dot', domain: 'seeker', channel: 'bulk' });
    expect((account!.body as { phone_number: string }).phone_number).toMatch(/^\+919\d{9}$/);
    expect(item!.body).toMatchObject({ account_id: ACCOUNT, item_domain: 'seeker', item_type: 'profile_1.0' });
    expect(state.held).toMatchObject({ seeker: { accountId: ACCOUNT, item: { id: 'itm_1' } } });
  });

  test('keeps the address within the 64-character local part on a CI-length seed', async () => {
    const { http, sent } = server(
      json({ account_id: ACCOUNT, created: true, held_items: [] }, 201),
      json({ item_id: 'itm_1', created_by: ACCOUNT }, 201),
    );

    await onboardAsCoordinator({ as: 'seeker' }).run(ctx(http, { seed: '202612-s1-rc1-blue-dot-ka-dhwd-52489588176-j22' }));

    expect((sent[0]!.body as { email: string }).email.split('@')[0]!.length).toBeLessThanOrEqual(64);
  });

  test('fails when the contact matched an existing account, since the journey needs a new one', async () => {
    const { http } = server(json({ account_id: ACCOUNT, created: false, held_items: [] }, 200));

    await expect(onboardAsCoordinator({ as: 'seeker' }).run(ctx(http, { seed: 'abc' }))).rejects.toThrow(
      /should create a new account \(201\), got 200/,
    );
  });

  test('reports the problem code when the permission check refuses the coordinator', async () => {
    const { http } = server(json({ status: 403, code: 'capability_not_held', detail: 'no' }, 403));

    await expect(onboardAsCoordinator({ as: 'seeker' }).run(ctx(http, { seed: 'abc' }))).rejects.toThrow(
      /403 capability_not_held/,
    );
  });

  test('fails when the profile is owned by someone other than the account', async () => {
    const { http } = server(
      json({ account_id: ACCOUNT, created: true, held_items: [] }, 201),
      json({ item_id: 'itm_1', created_by: 'someone-else' }, 201),
    );

    await expect(onboardAsCoordinator({ as: 'seeker' }).run(ctx(http, { seed: 'abc' }))).rejects.toThrow(
      /owned by someone-else/,
    );
  });
});

const onboarded = () => ({
  seed: 'abc',
  held: {
    seeker: {
      accountId: ACCOUNT,
      phone: '+919000000001',
      email: 'h@b.test',
      item: { id: 'itm_1', itemState: { name: 'Asha', phone: '9000000001', role: 'Fitter' } },
    },
  },
});

describe('expectFoundByPhone', () => {
  test('searches by phone and finds the account with the held profile', async () => {
    const { http, sent } = server(
      json({
        data: [{ account_id: ACCOUNT, held_items: [{ item_id: 'itm_1', lifecycle_status: 'draft' }] }],
      }),
    );

    await expectFoundByPhone({ as: 'seeker' }).run(ctx(http, onboarded()));

    expect(sent[0]!.url).toBe('http://signals/api/v1/accounts/search');
    expect(sent[0]!.method).toBe('POST');
    expect(sent[0]!.body).toEqual({ phone_number: '+919000000001', network: 'blue_dot', domain: 'seeker' });
  });

  test('fails when the profile the org holds is missing from the result', async () => {
    const { http } = server(json({ data: [{ account_id: ACCOUNT, held_items: [] }] }));

    await expect(expectFoundByPhone({ as: 'seeker' }).run(ctx(http, onboarded()))).rejects.toThrow(
      /does not list profile itm_1/,
    );
  });

  test('fails when the search returns profile fields', async () => {
    const { http } = server(
      json({ data: [{ account_id: ACCOUNT, held_items: [{ item_id: 'itm_1', item_state: { name: 'Asha' } }] }] }),
    );

    await expect(expectFoundByPhone({ as: 'seeker' }).run(ctx(http, onboarded()))).rejects.toThrow(
      /returned profile fields/,
    );
  });
});

describe('expectRevealedToCoordinator', () => {
  const masked = () =>
    json({ data: [{ item_id: 'itm_1', item_state: { name: 'A***', phone: '9***', role: 'Fitter' } }] });
  const clear = () =>
    json(
      { data: [{ item_id: 'itm_1', item_state: { name: 'Asha', phone: '9000000001', role: 'Fitter' } }] },
      200,
      { 'cache-control': 'private, no-store' },
    );

  test('reads by id, masked without reveal and in clear with it', async () => {
    const { http, sent } = server(masked(), clear());

    await expectRevealedToCoordinator({ as: 'seeker' }).run(ctx(http, onboarded()));

    expect(sent[0]!.url).toBe('http://signals/api/v1/items?item_id=itm_1');
    expect(sent[1]!.url).toBe('http://signals/api/v1/items?item_id=itm_1&reveal=private_state');
    expect(sent[1]!.headers.authorization).toBe('Bearer coord-tok');
  });

  test('fails when the plain read already shows a private field', async () => {
    const { http } = server(clear(), clear());

    await expect(expectRevealedToCoordinator({ as: 'seeker' }).run(ctx(http, onboarded()))).rejects.toThrow(
      /read without reveal returned it in clear/,
    );
  });

  test('fails when the reveal still masks a field', async () => {
    const { http } = server(
      json({ data: [{ item_id: 'itm_1', item_state: {} }] }),
      json({ data: [{ item_id: 'itm_1', item_state: { name: 'A***' } }] }, 200, { 'cache-control': 'no-store' }),
    );

    await expect(expectRevealedToCoordinator({ as: 'seeker' }).run(ctx(http, onboarded()))).rejects.toThrow(
      /"name" reads "A\*\*\*" with reveal/,
    );
  });

  test('fails when a revealed read may be cached', async () => {
    const { http } = server(
      masked(),
      json({ data: [{ item_id: 'itm_1', item_state: { name: 'Asha', phone: '9000000001' } }] }),
    );

    await expect(expectRevealedToCoordinator({ as: 'seeker' }).run(ctx(http, onboarded()))).rejects.toThrow(
      /must not be cached/,
    );
  });

  test('fails when the org cannot see the profile it holds', async () => {
    const { http } = server(json({ data: [] }));

    await expect(expectRevealedToCoordinator({ as: 'seeker' }).run(ctx(http, onboarded()))).rejects.toThrow(
      /does not return profile itm_1/,
    );
  });
});
