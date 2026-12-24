import { describe, expect, test } from 'vitest';
import { ownerHeaders } from './owner_session.js';
import type { StepContext } from '../../journey/define_journey.js';
import type { MailMessage, MailProbe } from '../../awaiters/mail.js';

type Sent = { url: string; method: string; headers: Record<string, string>; body: string };

/** An http stub answering by path, recording every request. */
function server(routes: Record<string, (body: string) => Response>) {
  const sent: Sent[] = [];
  const http = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? String(init.body) : '';
    sent.push({
      url,
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body,
    });
    const handler = routes[new URL(url).pathname];
    return handler ? handler(body) : new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { http, sent };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const redirect = (location: string, cookie?: string) => {
  const h = new Headers({ location });
  if (cookie) h.append('set-cookie', cookie);
  return new Response(null, { status: 302, headers: h });
};

const form = (id: string, step: string) =>
  new Response(
    `<form id="${id}" action="http://localhost:8080/realms/bluedots/login-actions/authenticate?s=${step}">`,
    { status: 200, headers: { 'content-type': 'text/html' } },
  );

/** The browser login, ending in a `sid` cookie, plus the two reads after it. */
const loginRoutes = (me: string, session: Response = json({ authenticated: true, csrfToken: 'csrf-1' })) => ({
  '/api/v1/auth/session/login': () =>
    redirect('http://localhost:8080/realms/bluedots/protocol/openid-connect/auth?x=1'),
  '/realms/bluedots/protocol/openid-connect/auth': () => form('kc-otp-identifier-form', 'id'),
  '/realms/bluedots/login-actions/authenticate': (body: string) =>
    body.startsWith('otp=')
      ? redirect('http://localhost:2742/api/v1/auth/session/callback?code=c&state=s')
      : form('kc-email-otp-form', 'otp'),
  '/api/v1/auth/session/callback': () => redirect('http://localhost:5173/auth/callback', 'sid=s1'),
  '/api/v1/auth/session': () => session,
  '/api/v1/auth/me': () => json({ id: me }),
});

const codeMail = (to: string): MailMessage => ({
  id: 'otp-1',
  to: [to],
  cc: [],
  subject: 'OTP to verify access',
  created: '',
  from: 'no-reply@bluedots.local',
  replyTo: [],
  html: 'Your code is 123456',
  text: '',
});

/** Empty for the baseline, then the code arrives. */
const mailFor = (to: string): MailProbe => {
  let listed = 0;
  return { list: async () => (listed++ === 0 ? [] : [codeMail(to)]), get: async () => codeMail(to) };
};

const ctx = (http: typeof fetch, state: Record<string, unknown>, mail?: MailProbe): StepContext => ({
  clients: {},
  state,
  endpoints: {
    signalsApi: 'http://signals',
    searchApi: '',
    keycloak: 'http://kc',
    postgresUrl: '',
    redisUrl: '',
    mailpit: '',
  },
  seeded: {},
  http,
  mail,
});

describe('ownerHeaders', () => {
  test('logs the person in and sends their session cookie with its CSRF token', async () => {
    const { http, sent } = server(loginRoutes('usr_a'));
    const state: Record<string, unknown> = {};

    const headers = await ownerHeaders(ctx(http, state, mailFor('a@b.test')), {
      email: 'a@b.test',
      userId: 'usr_a',
    });

    expect(headers).toEqual({ cookie: 'sid=s1', 'x-csrf-token': 'csrf-1' });
    expect(sent.find((s) => s.method === 'POST' && s.body.startsWith('otp='))!.body).toBe('otp=123456');
  });

  test('logs in once per person per journey', async () => {
    const { http, sent } = server(loginRoutes('usr_a'));
    const state: Record<string, unknown> = {};
    const c = ctx(http, state, mailFor('a@b.test'));

    await ownerHeaders(c, { email: 'a@b.test' });
    const before = sent.length;
    await ownerHeaders(c, { email: 'a@b.test' });

    expect(sent.length).toBe(before);
  });

  test('fails when the login landed on another account than the one that owns the profile', async () => {
    // Otherwise the write that follows is a 404 on a record the session's
    // account does not own, which points at the route rather than the login.
    const { http } = server(loginRoutes('usr_other'));

    await expect(
      ownerHeaders(ctx(http, {}, mailFor('a@b.test')), { email: 'a@b.test', userId: 'usr_a' }),
    ).rejects.toThrow(/logged in as account usr_other, not usr_a/);
  });

  test('fails when the session gives no CSRF token, since every write needs one', async () => {
    const { http } = server(loginRoutes('usr_a', json({ authenticated: true })));

    await expect(
      ownerHeaders(ctx(http, {}, mailFor('a@b.test')), { email: 'a@b.test' }),
    ).rejects.toThrow(/without a CSRF token/);
  });

  test('needs a mail probe, because the code comes by email', async () => {
    const { http } = server({});

    await expect(ownerHeaders(ctx(http, {}), { email: 'a@b.test' })).rejects.toThrow(/mail probe/);
  });
});
