import { describe, expect, test } from 'vitest';
import { registerAccount } from './register_account.js';
import { createProfileAsSelf } from './create_profile_as_self.js';
import { applyTo } from './apply_to.js';
import { respondToRequest } from './respond_to_request.js';
import type { StepContext } from '../../journey/define_journey.js';
import type { IngestProbe } from '../../awaiters/ingest.js';
import { buildTargetSchemas } from '../../targets/target_schemas.js';

const probe = (lifecycle: string | null = 'live'): IngestProbe => ({
  lastStreamId: async () => '1-0',
  dlqLength: async () => 0,
  groupLastDeliveredId: async () => '1-0',
  pendingCount: async () => 0,
  indexedAt: async () => null,
  lifecycleStatus: async () => lifecycle,
  instanceUrl: async () => 'http://signals:2742',
});

const target = buildTargetSchemas({
  id: 'blue_dot',
  domains: [
    {
      id: 'seeker',
      item_schemas: {
        'profile_1.0': { required: ['name'], properties: { name: { type: 'string' } } },
      },
    },
    {
      id: 'provider',
      item_schemas: {
        'job_posting_1.0': { required: ['role'], properties: { role: { type: 'string' } } },
      },
    },
  ],
});

/** The state object is used BY REFERENCE, so a test can assert what a step recorded. */
const ctx = (
  http: typeof fetch,
  state: Record<string, unknown> = {},
  lifecycle: string | null = 'live',
): StepContext => ({
  clients: {},
  state: Object.assign(state, { seed: state.seed ?? 'abc123' }),
  endpoints: { signalsApi: 'http://signals', searchApi: '', keycloak: '', postgresUrl: '', redisUrl: '', mailpit: '' },
  seeded: {},
  http,
  probe: probe(lifecycle),
  keys: { issueFor: async (userId) => `key-for-${userId}` },
  target,
  auth: { serviceToken: async () => 'agg-tok', searchApiKey: 'k', actingOrgId: 'org', participantToken: 't' },
});

/** Sessions the journey already holds, so a step reuses them instead of logging in. */
const signedIn = (...emails: string[]) => ({
  sessions: Object.fromEntries(
    emails.map((e) => [e, { userId: `usr_${e[0]}`, headers: { cookie: `sid=${e}`, 'x-csrf-token': `csrf-${e}` } }]),
  ),
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('registerAccount', () => {
  test('omits item_state, which is what puts the route in account-only mode', async () => {
    let sent: Record<string, unknown> = {};
    const http = (async (_url: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return json({ user_id: 'usr_1', items: [] });
    }) as unknown as typeof fetch;

    const state: Record<string, unknown> = {};
    await registerAccount({ as: 'seeker' }).run(ctx(http, state));

    expect(sent).not.toHaveProperty('item_state');
    expect((state as { accounts: Record<string, unknown> }).accounts.seeker).toEqual({
      userId: 'usr_1',
      email: 'journey-account-seeker-abc123@example.test',
    });
  });

  test('fails when an item came back, because then this is not the account-only path', async () => {
    // Silent regression shape: the route writes a profile, the self-create
    // that follows makes a SECOND one, and the journey still passes while
    // asserting nothing about self-service.
    const http = (async () => json({ user_id: 'usr_1', items: [{ item_id: 'i' }] })) as unknown as typeof fetch;

    await expect(registerAccount({ as: 'seeker' }).run(ctx(http, {}))).rejects.toThrow(
      /account-only path/,
    );
  });

  test('keeps the address within the 64-character local part on a CI-length seed', async () => {
    const http = (async () => json({ user_id: 'usr_1', items: [] })) as unknown as typeof fetch;
    const state: Record<string, unknown> = { seed: '202612-s1-rc1-blue-dot-ka-dhwd-52489588176-j22' };

    await registerAccount({ as: 'seeker' }).run(ctx(http, state));

    const { email } = (state as { accounts: Record<string, { email: string }> }).accounts.seeker!;
    expect(email.split('@')[0]!.length).toBeLessThanOrEqual(64);
  });
});

describe('createProfileAsSelf', () => {
  const accounts = () => ({
    accounts: { seeker: { userId: 'usr_a', email: 'a@b.test' } },
    ...signedIn('a@b.test'),
  });

  test('posts to /items in the person\'s own session, with no account_id', async () => {
    let url = '';
    let headers: Record<string, string> = {};
    let sent: Record<string, unknown> = {};
    const http = (async (u: string, init?: RequestInit) => {
      url = u;
      headers = init?.headers as Record<string, string>;
      sent = JSON.parse(String(init?.body));
      return json({ item_id: 'itm_1', item_type: 'profile_1.0' }, 201);
    }) as unknown as typeof fetch;

    await createProfileAsSelf({ as: 'seeker' }).run(ctx(http, accounts()));

    expect(url).toBe('http://signals/api/v1/items');
    expect(headers.cookie).toBe('sid=a@b.test');
    expect(headers['x-csrf-token']).toBe('csrf-a@b.test');
    // A service credential or an acting org would make this the org path.
    expect(headers).not.toHaveProperty('x-api-key');
    expect(headers).not.toHaveProperty('x-acting-org-id');
    // account_id is how an org names the owner; the owner path takes it
    // from the session, and sending it would test a different branch.
    expect(sent).not.toHaveProperty('account_id');
    expect(sent).not.toHaveProperty('created_by');
    expect(sent.consent).toEqual({ category: 'profile_creation', version: 1 });
  });

  test('fails when the profile landed draft, not three steps later at the search', async () => {
    const http = (async () => json({ item_id: 'itm_1' }, 201)) as unknown as typeof fetch;

    await expect(
      createProfileAsSelf({ as: 'seeker' }).run(ctx(http, accounts(), 'draft')),
    ).rejects.toThrow(/is draft, not live/);
  });
});

const twoProfiles = {
  ...signedIn('s@b.test', 'p@b.test'),
  profiles: {
    seeker: {
      key: { network: 'blue_dot', domain: 'seeker', type: 'profile_1.0', id: 'itm_s' },
      itemState: {},
      email: 's@b.test',
      userId: 'usr_s',
    },
    provider: {
      key: { network: 'blue_dot', domain: 'provider', type: 'job_posting_1.0', id: 'itm_p' },
      itemState: {},
      email: 'p@b.test',
      userId: 'usr_p',
    },
  },
};

describe('applyTo', () => {
  test('names the instance the target actually lives on, rather than guessing one', async () => {
    // A guess does not fail here: it fails at the reveal, with
    // CROSS_INSTANCE_REVEAL_NOT_SUPPORTED, two steps and one subsystem away.
    // Read from the write model, because GET /items shows an owner only
    // their own items and answers "absent" for a counterparty's.
    let url = '';
    let headers: Record<string, string> = {};
    let sent: Record<string, unknown> & { target_item?: { item_instance_url?: string } } = {};
    const http = (async (u: string, init?: RequestInit) => {
      url = u;
      headers = init?.headers as Record<string, string>;
      sent = JSON.parse(String(init?.body));
      return json({ action_id: 'act_1', action_status: 'pending' }, 201);
    }) as unknown as typeof fetch;

    const state: Record<string, unknown> = { ...twoProfiles };
    await applyTo({ action: 'apply', from: 'seeker', to: 'provider' }).run(ctx(http, state));

    expect(url).toBe('http://signals/api/v1/actions');
    expect(headers.cookie).toBe('sid=s@b.test');
    // One object, not a batch: the single form is the one that answers 201.
    expect(Array.isArray(sent)).toBe(false);
    // The owner comes from the source item; there is no on-behalf field.
    expect(sent).not.toHaveProperty('acting_as_user_id');
    expect(sent.target_item?.item_instance_url).toBe('http://signals:2742');
    expect((state as { actionId?: string }).actionId).toBe('act_1');
  });

  test('reports the problem code, not just the status', async () => {
    const http = (async () =>
      json(
        { status: 422, code: 'consent_required', error: 'CONSENT_REQUIRED', detail: 'no consent' },
        422,
      )) as unknown as typeof fetch;

    await expect(
      applyTo({ action: 'apply', from: 'seeker', to: 'provider' }).run(ctx(http, { ...twoProfiles })),
    ).rejects.toThrow(/consent_required/);
  });

  test('fails on a 200 batch answer, which means the body was sent as a batch', async () => {
    const http = (async () =>
      json(
        { summary: { total: 1, succeeded: 1, failed: 0 }, results: [{ action_id: 'act_1' }] },
        200,
      )) as unknown as typeof fetch;

    await expect(
      applyTo({ action: 'apply', from: 'seeker', to: 'provider' }).run(ctx(http, { ...twoProfiles })),
    ).rejects.toThrow(/create action 200/);
  });
});

describe('respondToRequest', () => {
  test('posts the new status to the action in the responder\'s own session', async () => {
    let url = '';
    let headers: Record<string, string> = {};
    let sent: unknown;
    const http = (async (u: string, init?: RequestInit) => {
      url = u;
      headers = init?.headers as Record<string, string>;
      sent = JSON.parse(String(init?.body));
      return json({ action_id: 'act_1', action_type: 'apply', action_status: 'accepted', update_count: 1 });
    }) as unknown as typeof fetch;

    await respondToRequest({ as: 'provider', status: 'accepted' }).run(
      ctx(http, { ...twoProfiles, actionId: 'act_1' }),
    );

    expect(url).toBe('http://signals/api/v1/actions/act_1/status');
    expect(headers.cookie).toBe('sid=p@b.test');
    expect(sent).toMatchObject({ action_status: 'accepted' });
  });

  test('fails when the action did not reach the status asked for', async () => {
    const http = (async () =>
      json({ action_id: 'act_1', action_status: 'pending', update_count: 0 })) as unknown as typeof fetch;

    await expect(
      respondToRequest({ as: 'provider', status: 'accepted' }).run(
        ctx(http, { ...twoProfiles, actionId: 'act_1' }),
      ),
    ).rejects.toThrow(/is pending, not accepted/);
  });

  test('reports the problem code on a refusal', async () => {
    const http = (async () =>
      json({ status: 404, code: 'action_not_found', error: 'ACTION_NOT_FOUND' }, 404)) as unknown as typeof fetch;

    await expect(
      respondToRequest({ as: 'provider', status: 'accepted' }).run(
        ctx(http, { ...twoProfiles, actionId: 'act_1' }),
      ),
    ).rejects.toThrow(/action_not_found/);
  });
});
