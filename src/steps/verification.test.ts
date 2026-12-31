import { describe, expect, test } from 'vitest';
import type { StepContext } from '../journey/define_journey.js';
import type { OrgLogins } from '../seed/coordinator.js';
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
import {
  openVerificationScreen,
  removeTick,
  retryLastSave,
  saveOnStaleScreen,
  tickAllButRemoveOneRequired,
  tickOneRequiredDetail,
  tickRemainingDetails,
} from './actors/save_verification.js';
import {
  expectDetailState,
  expectOwnerSeesRecheck,
  expectPublicTicks,
  expectRequiredVerifiedCount,
} from './projections/verification_details.js';
import { expectNeedsReview } from './projections/needs_review.js';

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
      orgLogins: {
        coordinator: { token: async () => 'coord-tok', orgId: 'org_coord' },
      } as unknown as OrgLogins,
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

  test('changes an optional verification field when asked to', async () => {
    const { context, calls } = ctx(() => json({}, { etag: '"v3"' }), {
      verificationFields: ['name', 'phone'],
      optionalVerificationFields: ['headline'],
    });

    await editVerifiedField({ as: 'seeker', optional: true }).run(context);

    const patch = calls.find((c) => c.init?.method === 'PATCH');
    expect(JSON.parse(String(patch?.init?.body))).toEqual({ item_state: { headline: 'journey-headline-s1-edited' } });
    expect(context.state.editedField).toBe('headline');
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

    await createProfile({ as: 'seeker', by: 'coordinator' }).run(context);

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

type Fields = Record<string, { state: string; required: boolean }>;

const v2Screen = (fields: Fields, extra: Record<string, unknown> = {}) => ({
  status: 'pending',
  required: ['name', 'phone'],
  optional: ['email'],
  missing_required: [],
  review_version: null,
  fields,
  ...extra,
});

type Answer = { status: number; body: unknown };

function saveCtx(fields: Fields, answer: Answer | ((call: Call) => Answer), state = {}) {
  return ctx((call) => {
    if (call.url.endsWith('/verification')) return json(v2Screen(fields), { etag: '"e1"' });
    const a = typeof answer === 'function' ? answer(call) : answer;
    return new Response(JSON.stringify(a.body), { status: a.status });
  }, state);
}

const ok = (status: string, signed: boolean, verified: string[]): Answer => ({
  status: 200,
  body: { status, signed, verified_fields: verified },
});

const sent = (calls: Call[]) => {
  const verify = calls.filter((c) => c.url.endsWith('/verify'));
  const last = verify[verify.length - 1];
  return {
    body: JSON.parse(String(last?.init?.body)) as { verify: string[]; revoke: string[] },
    headers: last?.init?.headers as Record<string, string>,
  };
};

const NEW = {
  name: { state: 'not_checked', required: true },
  phone: { state: 'not_checked', required: true },
};

describe('verifying detail by detail', () => {
  test('ticks one required detail with If-Match and an Idempotency-Key', async () => {
    const { context, calls } = saveCtx(NEW, ok('pending', false, ['name']));

    await tickOneRequiredDetail().run(context);

    const { body, headers } = sent(calls);
    expect(body).toEqual({ verify: ['name'], revoke: [] });
    expect(headers['if-match']).toBe('"e1"');
    expect(headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('fails when a part-way save signs', async () => {
    const { context } = saveCtx(NEW, ok('pending', true, ['name']));

    await expect(tickOneRequiredDetail().run(context)).rejects.toThrow(
      /pending and not signed, it answered status pending, signed true/,
    );
  });

  test('ticks every detail left to check, never a verified or empty one, and expects a signature', async () => {
    const { context, calls } = saveCtx(
      {
        name: { state: 'verified', required: true },
        phone: { state: 'check_again', required: true },
        email: { state: 'not_checked', required: false },
        city: { state: 'not_added', required: false },
      },
      ok('verified', true, ['email', 'name', 'phone']),
    );

    await tickRemainingDetails({ because: 'to finish' }).run(context);

    expect(sent(calls).body).toEqual({ verify: ['phone', 'email'], revoke: [] });
  });

  test('fails when finishing the check does not sign', async () => {
    const { context } = saveCtx(
      { name: { state: 'verified', required: true }, phone: { state: 'not_checked', required: true } },
      ok('verified', false, ['name', 'phone']),
    );

    await expect(tickRemainingDetails({ because: 'x' }).run(context)).rejects.toThrow(/signed false/);
  });

  test('fails when the save reports the wrong verified details', async () => {
    const { context } = saveCtx(NEW, ok('pending', false, ['phone']));

    await expect(tickOneRequiredDetail().run(context)).rejects.toThrow(
      /should be \[name\], the save answered \[phone\]/,
    );
  });

  test('removing an optional tick keeps the profile verified and signed again', async () => {
    const { context, calls } = saveCtx(
      {
        name: { state: 'verified', required: true },
        email: { state: 'verified', required: false },
      },
      ok('verified', true, ['name']),
    );

    await removeTick({ required: false }).run(context);

    expect(sent(calls).body).toEqual({ verify: [], revoke: ['email'] });
    expect(context.state.revokedField).toBe('email');
  });

  test('removing a required tick leaves it pending and unsigned', async () => {
    const { context, calls } = saveCtx(
      {
        name: { state: 'verified', required: true },
        email: { state: 'verified', required: false },
      },
      ok('pending', false, ['email']),
    );

    await removeTick({ required: true }).run(context);

    expect(sent(calls).body).toEqual({ verify: [], revoke: ['name'] });
  });

  test('ticks two and removes a required one in a single save', async () => {
    const { context, calls } = saveCtx(
      {
        name: { state: 'not_checked', required: true },
        phone: { state: 'verified', required: true },
        email: { state: 'not_checked', required: false },
      },
      ok('pending', false, ['email', 'name']),
    );

    await tickAllButRemoveOneRequired().run(context);

    expect(sent(calls).body).toEqual({ verify: ['name', 'email'], revoke: ['phone'] });
  });

  test('fails against a screen with no per-detail states', async () => {
    const { context, calls } = ctx(() => json(screen('pending'), { etag: '"e1"' }));

    await expect(tickOneRequiredDetail().run(context)).rejects.toThrow(/no per-detail states/);
    expect(calls.some((c) => c.url.endsWith('/verify'))).toBe(false);
  });

  test('fails when nothing is left to tick', async () => {
    const { context } = saveCtx({ name: { state: 'verified', required: true } }, ok('verified', true, []));

    await expect(tickOneRequiredDetail().run(context)).rejects.toThrow(/nothing for this save/);
  });
});

describe('retrying and stale saves', () => {
  const LAST = {
    etag: '"e0"',
    idempotencyKey: 'key-1',
    body: '{"verify":["phone"],"revoke":[]}',
    response: '{"status":"verified","signed":true,"verified_fields":["name","phone"]}',
  };

  test('replays with the same key and body, then is refused with another body', async () => {
    const { context, calls } = saveCtx(
      {},
      ({ init }) =>
        String(init?.body) === LAST.body
          ? { status: 200, body: JSON.parse(LAST.response) }
          : { status: 422, body: { code: 'idempotency_key_reused' } },
      { lastSave: LAST },
    );

    await retryLastSave().run(context);

    const saves = calls.filter((c) => c.url.endsWith('/verify'));
    expect(saves.map((c) => (c.init?.headers as Record<string, string>)['idempotency-key'])).toEqual([
      'key-1',
      'key-1',
    ]);
  });

  test('fails when the retry is applied again', async () => {
    const { context } = saveCtx(
      {},
      { status: 200, body: { status: 'verified', signed: true, verified_fields: ['phone'] } },
      { lastSave: LAST },
    );

    await expect(retryLastSave().run(context)).rejects.toThrow(/should return the first response/);
  });

  test('fails when another body under the same key is accepted', async () => {
    const { context } = saveCtx({}, { status: 200, body: JSON.parse(LAST.response) }, { lastSave: LAST });

    await expect(retryLastSave().run(context)).rejects.toThrow(/refused with 422/);
  });

  test('saves with the ETag of the screen opened before the edit and expects 412', async () => {
    const { context, calls } = saveCtx({}, { status: 412, body: { code: 'precondition_failed' } }, {
      editedField: 'name',
    });

    await openVerificationScreen().run(context);
    await saveOnStaleScreen().run(context);

    expect(sent(calls).headers['if-match']).toBe('"e1"');
    expect(sent(calls).body).toEqual({ verify: ['name'], revoke: [] });
  });

  test('fails when a stale save is accepted', async () => {
    const { context } = saveCtx({}, ok('pending', false, []), {
      editedField: 'name',
      openScreenEtag: '"e0"',
    });

    await expect(saveOnStaleScreen().run(context)).rejects.toThrow(/should answer 412, it answered 200/);
  });
});

describe('what the coordinator sees per detail', () => {
  const screenCtx = (fields: Fields, extra: Record<string, unknown>, state = {}) =>
    ctx(() => json(v2Screen(fields, extra), { etag: '"e1"' }), state);

  test('fails when the count is not part-way', async () => {
    const { context } = screenCtx({}, { required_verified: 2, required_total: 2 });

    await expect(expectRequiredVerifiedCount({ verified: 1 }).run(context)).rejects.toThrow(
      /"1 of 2 verified", the screen says "2 of 2"/,
    );
  });

  test('passes on the part-way count', async () => {
    const { context } = screenCtx({}, { required_verified: 1, required_total: 2 });

    await expect(expectRequiredVerifiedCount({ verified: 1 }).run(context)).resolves.toBeUndefined();
  });

  test('fails when a changed detail is not in Needs Review', async () => {
    const { context } = screenCtx(
      { name: { state: 'check_again', required: true } },
      { needs_review: false },
      { editedField: 'name' },
    );

    await expect(
      expectDetailState({ detail: 'editedField', is: 'check_again', because: 'it changed' }).run(
        context,
      ),
    ).rejects.toThrow(/not marked as needing review/);
  });

  test('fails when a removed tick still shows Verified', async () => {
    const { context } = screenCtx(
      { name: { state: 'verified', required: true } },
      {},
      { revokedField: 'name' },
    );

    await expect(
      expectDetailState({ detail: 'revokedField', is: 'not_checked', because: 'removed' }).run(
        context,
      ),
    ).rejects.toThrow(/shows verified/);
  });
});

describe('what the participant sees', () => {
  const ownerCtx = (verification: Record<string, unknown>) =>
    ctx(() => json({ item_id: 'itm_1', verification }), { editedField: 'name' });

  test('reads its own profile with the verification block', async () => {
    const { context, calls } = ownerCtx({ status: 'pending', pending_recheck: ['name'] });

    await expectOwnerSeesRecheck({ as: 'seeker', is: 'pending' }).run(context);

    expect(calls[0]?.url).toBe('http://signals/api/v1/items/itm_1?include=verification&reveal=private_state');
    expect((calls[0]?.init?.headers as Record<string, string>).cookie).toBe('s=1');
  });

  test('fails when the changed detail is not waiting for a check', async () => {
    const { context } = ownerCtx({ status: 'pending', pending_recheck: [] });

    await expect(expectOwnerSeesRecheck({ as: 'seeker', is: 'pending' }).run(context)).rejects.toThrow(
      /lists \[\] as waiting/,
    );
  });

  test('fails when the profile still reads as verified', async () => {
    const { context } = ownerCtx({ status: 'verified', pending_recheck: ['name'] });

    await expect(expectOwnerSeesRecheck({ as: 'seeker', is: 'pending' }).run(context)).rejects.toThrow(
      /reads as verified/,
    );
  });

  test('accepts a verified profile when only an optional detail changed', async () => {
    const { context } = ownerCtx({ status: 'verified', pending_recheck: ['name'] });

    await expectOwnerSeesRecheck({ as: 'seeker', is: 'verified' }).run(context);
  });
});

describe('the Needs Review tab', () => {
  const page = (ids: string[], nextCursor: string | null = null) =>
    json({ by_domain: { seeker: { items: ids.map((id) => ({ profile_item_id: id })), next_cursor: nextCursor } } });

  test('asks the dashboard for the needs-review tab as the coordinator, fresh', async () => {
    const { context, calls } = ctx(() => page(['itm_1']));

    await expectNeedsReview({ listed: true, because: 'x' }).run(context);

    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe('http://agg/v1/dashboard');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ domain: 'seeker', verification: 'needs_review', refresh: 'true' });
    expect((calls[0]?.init?.headers as Record<string, string>).authorization).toBe('Bearer coord-tok');
  });

  test('fails when the profile is listed but should not be', async () => {
    const { context } = ctx(() => page(['itm_1']));

    await expect(expectNeedsReview({ listed: false, because: 'x' }).run(context)).rejects.toThrow(/should not be/);
  });

  test('fails when the profile is missing but should be listed', async () => {
    const { context } = ctx(() => page(['itm_2']));

    await expect(expectNeedsReview({ listed: true, because: 'x' }).run(context)).rejects.toThrow(/it is not/);
  });

  test('refuses to call a profile absent when the tab has more pages', async () => {
    const { context } = ctx(() => page(['itm_2'], '2'));

    await expect(expectNeedsReview({ listed: false, because: 'x' }).run(context)).rejects.toThrow(/cannot be shown/);
  });
});

describe('ticks on the public card', () => {
  const cardCtx = (verifiedFields: string[]) =>
    ctx(
      ({ url }) =>
        url.endsWith('/verification')
          ? json({ ...v2Screen({}), optional: ['headline'] }, { etag: '"e1"' })
          : json({
              message: {
                items: [
                  {
                    item_id: 'itm_1',
                    item_state: { headline: 'journey-headline-s1' },
                    verified_fields: verifiedFields,
                  },
                ],
              },
            }),
      { editedField: 'name' },
    );

  test('passes when every verification detail is ticked, contact and public', async () => {
    const { context } = cardCtx(['phone', 'headline', 'name']);

    await expect(expectPublicTicks({}).run(context)).resolves.toBeUndefined();
  });

  test('fails when the public optional detail has no tick', async () => {
    const { context } = cardCtx(['name', 'phone']);

    await expect(expectPublicTicks({}).run(context)).rejects.toThrow(
      /tick \[headline, name, phone\], search returned \[name, phone\]/,
    );
  });

  test('fails when the changed detail is still ticked', async () => {
    const { context } = cardCtx(['headline', 'name', 'phone']);

    await expect(expectPublicTicks({ without: 'editedField' }).run(context)).rejects.toThrow(
      /tick \[headline, phone\], search returned \[headline, name, phone\]/,
    );
  });

  test('fails when search sends no ticks', async () => {
    const { context } = cardCtx([]);

    await expect(expectPublicTicks({}).run(context)).rejects.toThrow(/returned \[\]/);
  });
});
