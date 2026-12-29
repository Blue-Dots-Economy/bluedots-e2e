import { describe, expect, test } from 'vitest';
import type { StepContext } from '../journey/define_journey.js';
import type { IngestProbe } from '../awaiters/ingest.js';
import { verifyProfile } from './actors/verify_profile.js';
import { editVerifiedField } from './actors/edit_verified_field.js';
import { createProfile } from './actors/create_profile.js';
import { expectVerificationStatus } from './projections/verification_status.js';
import {
  expectFoundWhenOnlyVerified,
  expectMissingWhenOnlyVerified,
} from './projections/verified_search.js';
import { buildTargetSchemas } from '../targets/target_schemas.js';

const KEY = { network: 'blue_dot', domain: 'seeker', type: 'profile_1.0', id: 'itm_1' };
const ITEM_STATE = { name: 'journey-name-s1', phone: '+919000000000', headline: 'journey-headline-s1' };

const probe: IngestProbe = {
  lastStreamId: async () => '1-0',
  dlqLength: async () => 0,
  groupLastDeliveredId: async () => '1-0',
  pendingCount: async () => 0,
  indexedAt: async () => null,
  lifecycleStatus: async () => 'live',
  instanceUrl: async () => 'http://signals:2742',
};

type Call = { url: string; init?: RequestInit };
const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...headers } });

function ctx(respond: (call: Call) => Response, state: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const http = (async (url: string, init?: RequestInit) => {
    const call = { url: String(url), init };
    calls.push(call);
    return respond(call);
  }) as unknown as typeof fetch;
  const context: StepContext = {
    clients: {},
    state: {
      seed: 's1',
      itemKey: KEY,
      itemState: ITEM_STATE,
      profiles: { seeker: { key: KEY, itemState: ITEM_STATE, email: 'p@example.test', userId: 'usr_1' } },
      sessions: { 'p@example.test': { userId: 'usr_1', headers: { cookie: 's=1', 'x-csrf-token': 'csrf' } } },
      ...state,
    },
    endpoints: {
      signalsApi: 'http://signals',
      searchApi: 'http://search',
      keycloak: '',
      postgresUrl: '',
      redisUrl: '',
      mailpit: '',
      aggregatorApi: 'http://agg',
    },
    seeded: {},
    http,
    probe,
    keys: { issueFor: async () => 'sk_participant' },
    target: buildTargetSchemas({
      id: 'blue_dot',
      domains: [
        {
          id: 'seeker',
          item_schemas: { 'profile_1.0': { required: ['name'], properties: { name: { type: 'string' } } } },
        },
      ],
    }),
    auth: {
      serviceToken: async () => 'svc-tok',
      searchApiKey: 'k',
      actingOrgId: 'org_network',
      participantToken: 't',
      coordinator: { token: async () => 'coord-tok', orgId: 'org_coord' },
    },
  };
  return { context, calls };
}

const screen = (status: 'pending' | 'verified', missing: string[] = []) => ({
  status,
  required: ['name', 'phone'],
  optional: [],
  missing_required: missing,
  review_version: 'v1',
});

describe('verifyProfile', () => {
  test('sends the screen ETag as If-Match with the coordinator token', async () => {
    const { context, calls } = ctx(({ url }) =>
      url.endsWith('/verification')
        ? json(screen('pending'), { etag: '"v1"' })
        : json({ status: 'verified', verified_at: '2026-12-24T00:00:00Z' }),
    );

    await verifyProfile().run(context);

    const verify = calls.find((c) => c.url === 'http://agg/v1/participants/itm_1/verify');
    const headers = verify?.init?.headers as Record<string, string>;
    expect(headers['if-match']).toBe('"v1"');
    expect(headers.authorization).toBe('Bearer coord-tok');
    expect(context.state.verificationFields).toEqual(['name', 'phone']);
  });

  test('sends review_version in the body when the screen has no ETag', async () => {
    const { context, calls } = ctx(({ url }) =>
      url.endsWith('/verification')
        ? json(screen('pending'))
        : json({ status: 'verified', verified_at: '2026-12-24T00:00:00Z' }),
    );

    await verifyProfile().run(context);

    const verify = calls.find((c) => c.url.endsWith('/verify'));
    expect((verify?.init?.headers as Record<string, string>)['if-match']).toBeUndefined();
    expect(JSON.parse(String(verify?.init?.body))).toEqual({ review_version: 'v1' });
  });

  test('stops before verifying when required fields are missing', async () => {
    const { context, calls } = ctx(() => json(screen('pending', ['phone']), { etag: '"v1"' }));

    await expect(verifyProfile().run(context)).rejects.toThrow(/missing required verification fields phone/);
    expect(calls.some((c) => c.url.endsWith('/verify'))).toBe(false);
  });
});

describe('expectVerificationStatus', () => {
  test('fails when an edit leaves the profile verified', async () => {
    const { context } = ctx(() => json(screen('verified')));

    await expect(
      expectVerificationStatus({ is: 'pending', because: 'a verified field changed' }).run(context),
    ).rejects.toThrow(/expected itm_1 to read as pending .* it reads as verified/);
  });
});

describe('editVerifiedField', () => {
  test('stops when its own profile read carries no ETag', async () => {
    const { context, calls } = ctx(() => json({}), { verificationFields: ['name', 'phone'] });

    await expect(editVerifiedField({ as: 'seeker' }).run(context)).rejects.toThrow(/ETag null/);
    expect(calls.some((c) => c.init?.method === 'PATCH')).toBe(false);
  });

  test('changes a required verification field as the participant', async () => {
    const { context, calls } = ctx(() => json({}, { etag: '"v3"' }), {
      verificationFields: ['name', 'phone'],
    });

    await editVerifiedField({ as: 'seeker' }).run(context);

    const [read, patch] = calls;
    expect(read?.url).toBe('http://signals/api/v1/items/itm_1');
    expect(patch?.url).toBe('http://signals/api/v1/items/itm_1');
    expect(patch?.init?.method).toBe('PATCH');
    expect(patch?.init?.headers).toEqual({
      'content-type': 'application/merge-patch+json',
      'if-match': '"v3"',
      cookie: 's=1',
      'x-csrf-token': 'csrf',
    });
    expect(JSON.parse(String(patch?.init?.body))).toEqual({ item_state: { name: 'journey-name-s1-edited' } });
    expect((context.state.itemState as Record<string, unknown>).name).toBe('journey-name-s1-edited');
  });
});

describe('createProfile by the coordinator', () => {
  test('onboards with the coordinator token forwarded, as aggregator-dpg does', async () => {
    const { context, calls } = ctx(() =>
      json({
        items: [
          { item_network: 'blue_dot', item_domain: 'seeker', item_type: 'profile_1.0', item_id: 'itm_2', lifecycle_status: 'live' },
        ],
      }),
    );

    await createProfile({ as: 'seeker', byCoordinator: true }).run(context);

    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer coord-tok');
    expect(headers['x-acting-org-id']).toBeUndefined();
  });
});

function searchCtx(returns: { plain: boolean; verifiedOnly: boolean }) {
  return ctx(({ init }) => {
    const body = JSON.parse(String(init?.body)) as {
      message: { intent: { filters: unknown[]; verified?: boolean } };
    };
    const { filters, verified } = body.message.intent;
    const visible = filters.length === 0 || (verified ? returns.verifiedOnly : returns.plain);
    const items = visible ? [{ item_id: 'itm_1', item_state: { headline: 'journey-headline-s1' } }] : [];
    return json({ message: { items, meta: { total: items.length } } });
  });
}

describe('searching for verified profiles only', () => {
  test('sends verified: true and passes when the profile is returned', async () => {
    const { context, calls } = searchCtx({ plain: true, verifiedOnly: true });

    await expectFoundWhenOnlyVerified().run(context);

    expect(calls.some((c) => String(c.init?.body).includes('"verified":true'))).toBe(true);
  });

  test('fails when search ignores the filter after the edit', async () => {
    const { context } = searchCtx({ plain: true, verifiedOnly: true });

    await expect(
      expectMissingWhenOnlyVerified({ because: 'a verified field changed' }).run(context),
    ).rejects.toThrow(/still returns itm_1/);
  });

  test('passes only when the unfiltered query still returns the profile', async () => {
    const { context } = searchCtx({ plain: true, verifiedOnly: false });

    await expect(
      expectMissingWhenOnlyVerified({ because: 'a verified field changed' }).run(context),
    ).resolves.toBeUndefined();
  });

  test('fails when a verified profile is left out', async () => {
    const { context } = searchCtx({ plain: true, verifiedOnly: false });

    await expect(expectFoundWhenOnlyVerified().run(context)).rejects.toThrow(/left it out/);
  });
});
