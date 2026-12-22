import { describe, expect, test } from 'vitest';
import {
  expectContactDetailsHidden,
  expectContactDetailsRevealed,
} from './contact_details.js';
import type { StepContext } from '../../journey/define_journey.js';
import { buildTargetSchemas } from '../../targets/target_schemas.js';

const target = buildTargetSchemas({
  id: 'blue_dot',
  domains: [
    {
      id: 'provider',
      item_schemas: {
        'job_posting_1.0': {
          required: ['role'],
          properties: {
            role: { type: 'string' },
            hiringManagerPhoneNumber: { type: 'string', private: true },
          },
        },
      },
    },
  ],
});

const state = () => ({
  seed: 'abc123',
  actionId: 'act_1',
  // Sessions the journey already holds, so the projection reads without a login.
  sessions: {
    's@b.test': { userId: 'usr_s', headers: { cookie: 'sid=s' } },
    'p@b.test': { userId: 'usr_p', headers: { cookie: 'sid=p' } },
  },
  profiles: {
    seeker: {
      key: { network: 'blue_dot', domain: 'seeker', type: 'profile_1.0', id: 'itm_s' },
      itemState: {},
      email: 's@b.test',
      userId: 'usr_s',
    },
    provider: {
      key: { network: 'blue_dot', domain: 'provider', type: 'job_posting_1.0', id: 'itm_p' },
      itemState: { role: 'Fitter', hiringManagerPhoneNumber: '9000012345' },
      email: 'p@b.test',
      userId: 'usr_p',
    },
  },
});

const ctx = (http: typeof fetch): StepContext => ({
  clients: {},
  state: state(),
  endpoints: { signalsApi: 'http://signals', searchApi: '', keycloak: '', postgresUrl: '', redisUrl: '', mailpit: '' },
  seeded: {},
  http,
  keys: { issueFor: async (userId) => `key-for-${userId}` },
  target,
  auth: { aggregatorToken: async () => 'agg-tok', searchApiKey: 'k', actingOrgId: 'org', participantToken: 't' },
});

const reply = (body: unknown, status = 200) =>
  (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;

describe('the read', () => {
  test('asks the action route for the contact, in the viewer\'s own session', async () => {
    let url = '';
    let headers: Record<string, string> = {};
    const http = (async (u: string, init?: RequestInit) => {
      url = u;
      headers = init?.headers as Record<string, string>;
      return new Response(JSON.stringify({ code: 'contact_not_revealable' }), { status: 403 });
    }) as unknown as typeof fetch;

    await expectContactDetailsHidden({ as: 'seeker' }).run(ctx(http));

    expect(url).toBe('http://signals/api/v1/actions/act_1?reveal=contact');
    expect(headers.cookie).toBe('sid=s');
  });
});

describe('expectContactDetailsRevealed', () => {
  test('passes when the private field carries the value the counterparty stored', async () => {
    await expectContactDetailsRevealed({ as: 'seeker', of: 'provider' }).run(
      ctx(
        reply({
          action_status: 'accepted',
          contact: {
            revealed: true,
            item: { item_state: { role: 'Fitter', hiringManagerPhoneNumber: '9000012345' } },
          },
        }),
      ),
    );
  });

  test('fails on a masked value even though the route says it revealed', async () => {
    // The regression this exists for: authorisation still works, the
    // decrypt does not, and `revealed: true` would pass a flag-only check
    // while the person sees "9***".
    await expect(
      expectContactDetailsRevealed({ as: 'seeker', of: 'provider' }).run(
        ctx(
          reply({
            action_status: 'accepted',
            contact: { revealed: true, item: { item_state: { hiringManagerPhoneNumber: '9***' } } },
          }),
        ),
      ),
    ).rejects.toThrow(/never decrypted/);
  });

  test('names which party blocked the reveal', async () => {
    await expect(
      expectContactDetailsRevealed({ as: 'seeker', of: 'provider' }).run(
        ctx(
          reply({
            action_status: 'accepted',
            contact: { revealed: false, reveal_blocked_reason: 'other', item: {} },
          }),
        ),
      ),
    ).rejects.toThrow(/reason: other/);
  });
});

describe('expectContactDetailsHidden', () => {
  test('passes on the 403 the gate answers', async () => {
    await expectContactDetailsHidden({ as: 'seeker' }).run(
      ctx(reply({ code: 'contact_not_revealable', error: 'CONTACT_NOT_REVEALABLE' }, 403)),
    );
  });

  test('fails on a 403 for another reason, which is not the reveal gate', async () => {
    // A refused credential is also a 403; counting it as "hidden" would pass
    // the privacy check without the gate ever being asked.
    await expect(
      expectContactDetailsHidden({ as: 'seeker' }).run(
        ctx(reply({ code: 'csrf_failed', error: 'CSRF_FAILED' }, 403)),
      ),
    ).rejects.toThrow(/expected 403 contact_not_revealable/);
  });

  test('calls a reveal on a pending request a disclosure', async () => {
    await expect(
      expectContactDetailsHidden({ as: 'seeker' }).run(
        ctx(reply({ action_status: 'created', contact: { revealed: true, item: {} } })),
      ),
    ).rejects.toThrow(/disclosure/);
  });

  test('fails on a 500, rather than counting any non-200 as hidden', async () => {
    // "Not revealed" must mean the gate refused, not that the route fell
    // over -- otherwise an outage reads as a passing privacy assertion.
    await expect(
      expectContactDetailsHidden({ as: 'seeker' }).run(ctx(reply({ error: 'BOOM' }, 500))),
    ).rejects.toThrow(/expected 403/);
  });
});
