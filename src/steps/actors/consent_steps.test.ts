import { describe, expect, test } from 'vitest';
import { startAWardProfile, askToSignOffTheWardProfile, signOffWithTheCode, WARD_AGE } from './guardian_sign_off.js';
import { withdrawProfileConsent, giveProfileConsentAgain, expectProfileConsent } from './consent_records.js';
import { STALE_VERSION, staleCurrentVersion, sendAtCurrentVersion } from './consent_version.js';
import type { StepContext } from '../../journey/define_journey.js';
import type { MailMessage, MailProbe } from '../../awaiters/mail.js';
import type { IngestProbe } from '../../awaiters/ingest.js';
import { buildTargetSchemas } from '../../targets/target_schemas.js';
import { checkLabel } from '../../journey/guards.js';

const target = buildTargetSchemas({
  id: 'blue_dot',
  domains: [
    {
      id: 'seeker',
      item_schemas: {
        'profile_1.0': {
          required: ['name'],
          properties: { name: { type: 'string' }, age: { type: 'integer' } },
        },
      },
    },
  ],
});

type Sent = { url: string; method: string; headers: Record<string, string>; body: unknown };

/** An http stub answering by method + path, recording every request. */
function server(routes: Record<string, (body: unknown, headers: Record<string, string>) => Response>) {
  const sent: Sent[] = [];
  const http = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const raw = init?.body ? String(init.body) : '';
    const body: unknown = raw ? JSON.parse(raw) : undefined;
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const method = init?.method ?? 'GET';
    sent.push({ url, method, headers, body });
    const handler = routes[`${method} ${new URL(url).pathname}`];
    return handler ? handler(body, headers) : new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { http, sent };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const stale = (current: number) => json({ code: 'consent_version_stale', current_version: current }, 409);

const GUARDIAN = 'journey-self-seeker-abc123@example.test';
const SESSION = { cookie: 'sid=1', 'x-csrf-token': 't' };

const mailWith = (messages: MailMessage[]): MailProbe => ({
  list: async () => messages,
  get: async (id) => messages.find((m) => m.id === id) ?? null,
});

const codeMail = (code: string): MailMessage => ({
  id: 'm-code',
  to: [GUARDIAN],
  cc: [],
  subject: 'Your One-Time Password (OTP)',
  created: new Date().toISOString(),
  html: `<p>Use this OTP: <b>${code}</b></p>`,
  text: `Use this OTP: ${code}`,
  replyTo: [],
  from: 'no-reply@bluedots.test',
});

const probe = { dlqLength: async () => 0, lastStreamId: async () => '5-0' } as unknown as IngestProbe;

const ctx = (http: typeof fetch, state: Record<string, unknown>, extra: Partial<StepContext> = {}): StepContext => ({
  clients: {},
  state: Object.assign(state, { seed: state.seed ?? 'abc123' }),
  endpoints: {
    signalsApi: 'http://signals',
    searchApi: '',
    keycloak: 'http://kc',
    postgresUrl: '',
    redisUrl: '',
    mailpit: 'http://mail',
  },
  seeded: {},
  http,
  keys: { issueFor: async (userId) => `key-for-${userId}` },
  target,
  mail: mailWith([]),
  probe,
  ...extra,
});

/** A guardian who signed up and logged in, with a session already open. */
const guardian = (): Record<string, unknown> => ({
  signedUp: { email: GUARDIAN, domain: 'seeker', userId: 'usr_g' },
  sessions: { [GUARDIAN]: { userId: 'usr_g', headers: SESSION } },
});

const KEY = { network: 'blue_dot', domain: 'seeker', type: 'profile_1.0', id: 'itm_ward' };

/** A person with a live profile and a session already open. */
const owner = (): Record<string, unknown> => ({
  profiles: { seeker: { key: KEY, itemState: {}, email: 'seeker@example.test', userId: 'usr_s' } },
  sessions: { 'seeker@example.test': { userId: 'usr_s', headers: SESSION } },
});

describe('labels', () => {
  test('every consent step reads as prose', () => {
    for (const s of [
      startAWardProfile({ domain: 'seeker' }),
      askToSignOffTheWardProfile(),
      signOffWithTheCode(),
      withdrawProfileConsent({ as: 'seeker' }),
      giveProfileConsentAgain({ as: 'seeker' }),
      expectProfileConsent({ as: 'seeker', is: 'given' }),
    ]) {
      expect(checkLabel(s.label), s.label).toEqual({ ok: true });
    }
  });
});

describe('consent versions', () => {
  test('reads the current version only from a stale-version refusal', () => {
    expect(staleCurrentVersion({ status: 409, text: '{"code":"consent_version_stale","current_version":3}' })).toBe(3);
    expect(staleCurrentVersion({ status: 409, text: '{"code":"conflict","current_version":3}' })).toBeNull();
    expect(staleCurrentVersion({ status: 409, text: 'not json' })).toBeNull();
    expect(staleCurrentVersion({ status: 201, text: '{}' })).toBeNull();
  });

  test('sends at a stale version first, then at the one the refusal names', async () => {
    const versions: number[] = [];
    const sent = await sendAtCurrentVersion(async (v) => {
      versions.push(v);
      return v === 2 ? { status: 201, text: '{}' } : { status: 409, text: '{"code":"consent_version_stale","current_version":2}' };
    }, 'x');
    expect(versions).toEqual([STALE_VERSION, 2]);
    expect(sent).toEqual({ status: 201, text: '{}', version: 2 });
  });

  test('fails when a stale version is accepted', async () => {
    await expect(sendAtCurrentVersion(async () => ({ status: 201, text: '{}' }), 'giving consent')).rejects.toThrow(
      /giving consent at version 9999 should be refused as stale/,
    );
  });
});

describe('startAWardProfile', () => {
  test("creates a minor's profile as the guardian, with no consent, and keeps its key", async () => {
    const { http, sent } = server({
      'POST /api/v1/items': () => json({ item_id: 'itm_ward', item_type: 'profile_1.0', lifecycle_status: 'draft' }, 201),
    });
    const state = guardian();
    await startAWardProfile({ domain: 'seeker' }).run(ctx(http, state));

    const body = sent[0]!.body as Record<string, unknown> & { item_state: Record<string, unknown> };
    expect(sent[0]!.headers.cookie).toBe('sid=1');
    expect(body.subject_birth_year).toBe(new Date().getUTCFullYear() - WARD_AGE);
    expect(body.item_state.age).toBe(WARD_AGE);
    expect(body).not.toHaveProperty('consent');
    expect(state.itemKey).toEqual(KEY);
  });

  test('fails when the profile went live before the guardian signed it off', async () => {
    const { http } = server({
      'POST /api/v1/items': () => json({ item_id: 'itm_ward', lifecycle_status: 'live' }, 201),
    });
    await expect(startAWardProfile({ domain: 'seeker' }).run(ctx(http, guardian()))).rejects.toThrow(/must wait as a draft/);
  });

  test('fails on a refusal, naming the status', async () => {
    const { http } = server({ 'POST /api/v1/items': () => json({ code: 'consent_required' }, 422) });
    await expect(startAWardProfile({ domain: 'seeker' }).run(ctx(http, guardian()))).rejects.toThrow(/422/);
  });

  test('needs the guardian to have logged in', async () => {
    const { http } = server({});
    const state = { signedUp: { email: GUARDIAN, domain: 'seeker' } };
    await expect(startAWardProfile({ domain: 'seeker' }).run(ctx(http, state))).rejects.toThrow(/not logged in/);
  });
});

describe('askToSignOffTheWardProfile', () => {
  test('pins the stale-version refusal, then keeps the body the code was sent for', async () => {
    const { http, sent } = server({
      'POST /api/v1/guardian-sign-offs': (body) =>
        (body as { statements: { version: number }[] }).statements[0]!.version === 2
          ? json({ code: 'guardian_otp_required', sent_to: 'j***@example.test' }, 428)
          : stale(2),
    });
    const state = { ...guardian(), itemKey: KEY };
    await askToSignOffTheWardProfile().run(ctx(http, state));

    expect(sent).toHaveLength(2);
    expect(state).toHaveProperty('guardianSignOff', {
      item_id: 'itm_ward',
      network: 'blue_dot',
      statements: [{ category: 'profile_creation', version: 2 }],
    });
    expect(state).toHaveProperty('mailBaseline');
  });

  test('fails when the sign-off is taken without a code', async () => {
    const { http } = server({
      'POST /api/v1/guardian-sign-offs': (body) =>
        (body as { statements: { version: number }[] }).statements[0]!.version === 2 ? json({ records: [] }, 201) : stale(2),
    });
    await expect(askToSignOffTheWardProfile().run(ctx(http, { ...guardian(), itemKey: KEY }))).rejects.toThrow(
      /should ask for the guardian's code \(428\)/,
    );
  });

  test('fails when the 428 says no code was sent', async () => {
    const { http } = server({
      'POST /api/v1/guardian-sign-offs': (body) =>
        (body as { statements: { version: number }[] }).statements[0]!.version === 2
          ? json({ code: 'guardian_otp_required' }, 428)
          : stale(2),
    });
    await expect(askToSignOffTheWardProfile().run(ctx(http, { ...guardian(), itemKey: KEY }))).rejects.toThrow(
      /named no code sent/,
    );
  });
});

describe('signOffWithTheCode', () => {
  const asked = () => ({
    ...guardian(),
    mailBaseline: { ids: new Set<string>() },
    guardianSignOff: { item_id: 'itm_ward', network: 'blue_dot', statements: [{ category: 'profile_creation', version: 2 }] },
  });

  test('sends the same body again with the emailed code', async () => {
    const { http, sent } = server({
      'POST /api/v1/guardian-sign-offs': () =>
        json({ records: [{ category: 'profile_creation', decision: 'given', given_by: 'guardian' }] }, 201),
    });
    await signOffWithTheCode().run(ctx(http, asked(), { mail: mailWith([codeMail('482913')]) }));

    expect(sent[0]!.headers['x-guardian-otp']).toBe('482913');
    expect(sent[0]!.body).toEqual(asked().guardianSignOff);
  });

  test('fails when no guardian consent was recorded', async () => {
    const { http } = server({
      'POST /api/v1/guardian-sign-offs': () => json({ records: [{ category: 'platform_terms', decision: 'given' }] }, 201),
    });
    await expect(
      signOffWithTheCode().run(ctx(http, asked(), { mail: mailWith([codeMail('482913')]) })),
    ).rejects.toThrow(/no profile_creation consent given by the guardian/);
  });

  test('fails when the code is refused', async () => {
    const { http } = server({ 'POST /api/v1/guardian-sign-offs': () => json({ code: 'guardian_otp_invalid' }, 403) });
    await expect(
      signOffWithTheCode().run(ctx(http, asked(), { mail: mailWith([codeMail('482913')]) })),
    ).rejects.toThrow(/answered 403/);
  });
});

describe('withdrawProfileConsent', () => {
  test('withdraws as the owner, naming no version, after taking an ingest baseline', async () => {
    const { http, sent } = server({
      'POST /api/v1/consent-records': () => json({ decision: 'withdrawn', item_id: 'itm_ward' }, 201),
    });
    const state = owner();
    await withdrawProfileConsent({ as: 'seeker' }).run(ctx(http, state));

    expect(sent[0]!.body).toEqual({
      category: 'profile_creation',
      network: 'blue_dot',
      item_id: 'itm_ward',
      decision: 'withdrawn',
    });
    expect(state.baseline).toEqual({ lastStreamId: '5-0', dlqLength: 0 });
  });

  test('fails when something else was recorded', async () => {
    const { http } = server({ 'POST /api/v1/consent-records': () => json({ decision: 'given', item_id: 'itm_ward' }, 201) });
    await expect(withdrawProfileConsent({ as: 'seeker' }).run(ctx(http, owner()))).rejects.toThrow(/something else/);
  });

  test('fails on a refusal', async () => {
    const { http } = server({ 'POST /api/v1/consent-records': () => json({ code: 'consent_record_not_found' }, 404) });
    await expect(withdrawProfileConsent({ as: 'seeker' }).run(ctx(http, owner()))).rejects.toThrow(/404/);
  });

  test('needs the profile', async () => {
    const { http } = server({});
    await expect(withdrawProfileConsent({ as: 'provider' }).run(ctx(http, owner()))).rejects.toThrow(/needs a "provider" profile/);
  });
});

describe('giveProfileConsentAgain', () => {
  test('gives consent at the version the stale refusal names', async () => {
    const { http, sent } = server({
      'POST /api/v1/consent-records': (body) =>
        (body as { version: number }).version === 3 ? json({ decision: 'given' }, 201) : stale(3),
    });
    await giveProfileConsentAgain({ as: 'seeker' }).run(ctx(http, owner()));
    expect(sent.map((s) => (s.body as { version: number }).version)).toEqual([STALE_VERSION, 3]);
  });

  test('fails when the current version is refused too', async () => {
    const { http } = server({
      'POST /api/v1/consent-records': (body) =>
        (body as { version: number }).version === 3 ? json({ code: 'consent_prerequisite_missing' }, 422) : stale(3),
    });
    await expect(giveProfileConsentAgain({ as: 'seeker' }).run(ctx(http, owner()))).rejects.toThrow(/422/);
  });
});

describe('expectProfileConsent', () => {
  const row = (decision: string, isCurrent: boolean) => ({
    category: 'profile_creation',
    item_id: 'itm_ward',
    decision,
    is_current: isCurrent,
  });

  test('reads the latest profile_creation row for the profile', async () => {
    const { http, sent } = server({ 'GET /api/v1/consent-records': () => json({ data: [row('given', true)] }) });
    await expectProfileConsent({ as: 'seeker', is: 'given' }).run(ctx(http, owner()));
    const query = new URL(sent[0]!.url).searchParams;
    expect(Object.fromEntries(query)).toEqual({ item_id: 'itm_ward', category: 'profile_creation', latest: 'true' });
  });

  test('fails on the wrong decision', async () => {
    const { http } = server({ 'GET /api/v1/consent-records': () => json({ data: [row('given', true)] }) });
    await expect(expectProfileConsent({ as: 'seeker', is: 'withdrawn' }).run(ctx(http, owner()))).rejects.toThrow(
      /reads given, not withdrawn/,
    );
  });

  test('fails when a withdrawn row still reads as current', async () => {
    const { http } = server({ 'GET /api/v1/consent-records': () => json({ data: [row('withdrawn', true)] }) });
    await expect(expectProfileConsent({ as: 'seeker', is: 'withdrawn' }).run(ctx(http, owner()))).rejects.toThrow(
      /is_current=true/,
    );
  });

  test('fails when latest gives more or fewer than one row', async () => {
    const { http } = server({ 'GET /api/v1/consent-records': () => json({ data: [] }) });
    await expect(expectProfileConsent({ as: 'seeker', is: 'given' }).run(ctx(http, owner()))).rejects.toThrow(/gave 0/);
  });

  test('fails on a refusal', async () => {
    const { http } = server({ 'GET /api/v1/consent-records': () => json({}, 403) });
    await expect(expectProfileConsent({ as: 'seeker', is: 'given' }).run(ctx(http, owner()))).rejects.toThrow(/403/);
  });
});
