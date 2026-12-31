import { describe, expect, test } from 'vitest';
import type { StepContext } from '../../journey/define_journey.js';
import type { OrgLogins } from '../../seed/coordinator.js';
import { moveProfile } from '../actors/move_profile.js';
import {
  expectAccountRefused,
  expectConnectionsReached,
  expectProfilesReached,
  expectVerificationReached,
} from './org_reach.js';

type Reply = { status?: number; body: unknown };

const profile = (id: string) => ({
  key: { network: 'blue_dot', domain: 'seeker', type: 'profile_1.0', id },
  itemState: {},
  email: `${id}@bluedots.test`,
  userId: `usr_${id}`,
});

/** Answers by path and query; anything not listed is an unexpected call. */
function ctx(replies: Record<string, Reply>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const login = (name: string, coordinatorId?: string) => ({ token: async () => `${name}-tok`, orgId: 'org-1', coordinatorId });
  const context = {
    clients: {},
    state: {
      seed: 's1',
      profiles: { mine: profile('itm_1'), theirs: profile('itm_2') },
      connections: { mine: 'act_1', theirs: 'act_2' },
    },
    endpoints: { signalsApi: 'http://signals', aggregatorApi: 'http://agg' },
    seeded: {},
    http: (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const reply = replies[decodeURIComponent(url.replace(/^http:\/\/\w+/, ''))];
      if (!reply) throw new Error(`unexpected call ${url}`);
      return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
    }) as unknown as typeof fetch,
    auth: {
      serviceToken: async () => 'svc-tok',
      orgLogins: {
        coordinator: login('coordinator', 'crd-1'),
        second_coordinator: login('second', 'crd-2'),
        owner: login('owner'),
        owner_as_coordinator: { ...login('owner', 'crd-own'), namesAccount: true },
        child_coordinator: login('child', 'crd-3'),
        child_owner: login('child-owner'),
      } satisfies OrgLogins,
    },
  } as unknown as StepContext;
  return { context, calls };
}

const notFound = (code: string): Reply => ({ status: 404, body: { code } });
const spec = { by: 'coordinator', sees: ['mine'], notSees: ['theirs'] } as const;

describe('expectProfilesReached', () => {
  const good: Record<string, Reply> = {
    '/api/v1/items?item_id=itm_1,itm_2': { body: { data: [{ item_id: 'itm_1' }] } },
    '/api/v1/items/itm_1': { body: { item_id: 'itm_1' } },
    '/api/v1/items/itm_2': notFound('item_not_found'),
  };

  test("passes on exactly the seen profiles, read with the login's own token", async () => {
    const { context, calls } = ctx(good);

    await expectProfilesReached(spec).run(context);

    expect(calls).toHaveLength(3);
    expect((calls[0]!.init?.headers as Record<string, string>).authorization).toBe('Bearer coordinator-tok');
  });

  test.each<[string, Record<string, Reply>, RegExp]>([
    ['an empty list', { '/api/v1/items?item_id=itm_1,itm_2': { body: { data: [] } } }, /Missing: \[itm_1\]/],
    [
      'a colleague listed',
      { '/api/v1/items?item_id=itm_1,itm_2': { body: { data: [{ item_id: 'itm_1' }, { item_id: 'itm_2' }] } } },
      /Wrongly listed: \[itm_2\]/,
    ],
    ['a colleague opened', { '/api/v1/items/itm_2': { body: { item_id: 'itm_2' } } }, /404 item_not_found, got 200/],
    [
      'a refusal for another reason',
      { '/api/v1/items/itm_2': { status: 503, body: { code: 'permissions_unavailable' } } },
      /404 item_not_found, got 503/,
    ],
  ])('fails on %s', async (_what, change, message) => {
    const { context } = ctx({ ...good, ...change });

    await expect(expectProfilesReached(spec).run(context)).rejects.toThrow(message);
  });
});

describe('an owner working as their own coordinator account', () => {
  const replies: Record<string, Reply> = {
    '/api/v1/items?item_id=itm_1': { body: { data: [{ item_id: 'itm_1' }] } },
    '/api/v1/items/itm_1': { body: { item_id: 'itm_1' } },
  };
  const named = (call: { init?: RequestInit }) =>
    (call.init?.headers as Record<string, string>)['x-acting-coordinator-id'];

  test('names the account on every call, and the owner names none', async () => {
    const { context, calls } = ctx(replies);

    await expectProfilesReached({ by: 'owner_as_coordinator', sees: ['mine'] }).run(context);
    await expectProfilesReached({ by: 'owner', sees: ['mine'] }).run(context);

    expect(calls.map(named)).toEqual(['crd-own', 'crd-own', undefined, undefined]);
  });

  const refused: Reply = { status: 403, body: { code: 'ACTING_COORDINATOR_NOT_GRANTED' } };
  const refusal = expectAccountRefused({ by: 'owner', naming: 'coordinator', profile: 'mine' });

  test("wants a 403 on the list and the read when a colleague's account is named", async () => {
    const { context, calls } = ctx({ '/api/v1/items?item_id=itm_1': refused, '/api/v1/items/itm_1': refused });

    await refusal.run(context);

    expect(calls.map(named)).toEqual(['crd-1', 'crd-1']);
  });

  test('fails when either still answers', async () => {
    await expect(refusal.run(ctx({ ...replies, '/api/v1/items/itm_1': refused }).context)).rejects.toThrow(/got 200/);
    await expect(
      refusal.run(ctx({ ...replies, '/api/v1/items?item_id=itm_1': refused }).context),
    ).rejects.toThrow(/403 ACTING_COORDINATOR_NOT_GRANTED, got 200/);
  });
});

describe('expectConnectionsReached', () => {
  const good: Record<string, Reply> = {
    '/api/v1/actions?limit=100': { body: { data: [{ action_id: 'act_1' }], next_cursor: null } },
    '/api/v1/actions/act_1?include=events': { body: { action_id: 'act_1', events: [{}] } },
    '/api/v1/actions/act_2?include=events': notFound('action_not_found'),
    '/api/v1/actions?item_id=itm_2': notFound('item_not_found'),
  };

  test('passes on exactly the seen connections', async () => {
    const { context, calls } = ctx(good);

    await expectConnectionsReached(spec).run(context);

    expect(calls).toHaveLength(4);
  });

  test.each<[string, Record<string, Reply>, RegExp]>([
    ['a second page', { '/api/v1/actions?limit=100': { body: { data: [], next_cursor: 'c' } } }, /more than 100/],
    ['no events', { '/api/v1/actions/act_1?include=events': { body: { action_id: 'act_1', events: [] } } }, /with its events/],
    ['a list by a profile not held', { '/api/v1/actions?item_id=itm_2': { body: { data: [] } } }, /404 item_not_found, got 200/],
  ])('fails on %s', async (_what, change, message) => {
    const { context } = ctx({ ...good, ...change });

    await expect(expectConnectionsReached(spec).run(context)).rejects.toThrow(message);
  });
});

describe('expectVerificationReached', () => {
  test("wants aggregator-api's own refusal", async () => {
    const replies: Record<string, Reply> = {
      '/v1/participants/itm_1/verification': { body: { item_id: 'itm_1' } },
      '/v1/participants/itm_2/verification': { status: 404, body: { error: { code: 'NOT_FOUND' } } },
    };

    await expectVerificationReached(spec).run(ctx(replies).context);
    replies['/v1/participants/itm_2/verification'] = { status: 403, body: { error: { code: 'FORBIDDEN' } } };
    await expect(expectVerificationReached(spec).run(ctx(replies).context)).rejects.toThrow(/got 403/);
  });
});

describe('moveProfile', () => {
  const path = '/api/v1/items/itm_1/custodian';
  const moved = { item_id: 'itm_1', from_org_id: 'org-1', to_org_id: 'org-1', changed: true };

  test('names the new coordinator, as a service acting for the organisation', async () => {
    const { context, calls } = ctx({ [path]: { body: moved } });

    await moveProfile({ profile: 'mine', to: 'second_coordinator' }).run(context);

    expect(calls[0]!.init?.headers).toMatchObject({ authorization: 'Bearer svc-tok', 'x-acting-org-id': 'org-1' });
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ org_id: 'org-1', coordinator_id: 'crd-2' });
  });

  test.each([{ changed: false }, { from_org_id: 'org-old' }])('fails when nothing moved: %o', async (change) => {
    const { context } = ctx({ [path]: { body: { ...moved, ...change } } });

    await expect(moveProfile({ profile: 'mine', to: 'second_coordinator' }).run(context)).rejects.toThrow(/STEP_FAILED/);
  });
});
