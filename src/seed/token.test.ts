import { describe, expect, test } from 'vitest';
import { createServiceTokenSource, obtainUserToken } from './token.js';

describe('obtainUserToken', () => {
  test('uses the password grant against the realm token endpoint', async () => {
    let seen: { url: string; body: string } | null = null;
    const fetcher = async (url: string, init: { body: string }) => {
      seen = { url, body: init.body };
      return { ok: true, status: 200, json: async () => ({ access_token: 'tok' }) };
    };

    await obtainUserToken(
      { baseUrl: 'http://localhost:55018', realm: 'bluedots', clientId: 'signals-ui' },
      { username: 'j2', password: 'pw' },
      fetcher as never,
    );

    expect(seen!.url).toContain('/realms/bluedots/protocol/openid-connect/token');
    expect(seen!.body).toContain('grant_type=password');
  });

  test('returns the access token', async () => {
    const fetcher = async () => ({
      ok: true, status: 200, json: async () => ({ access_token: 'tok-123' }),
    });

    const token = await obtainUserToken(
      { baseUrl: 'http://x', realm: 'bluedots', clientId: 'signals-ui' },
      { username: 'j2', password: 'pw' },
      fetcher as never,
    );

    expect(token).toBe('tok-123');
  });

  test('fails with the response body, since 401 here has several causes', async () => {
    // Could be direct grant still disabled, a wrong client secret, or a
    // missing realm role. The body distinguishes them; a bare status does not.
    const fetcher = async () => ({
      ok: false, status: 401, text: async () => 'invalid_client',
    });

    await expect(
      obtainUserToken(
        { baseUrl: 'http://x', realm: 'bluedots', clientId: 'signals-ui' },
        { username: 'j2', password: 'pw' },
        fetcher as never,
      ),
    ).rejects.toThrow(/invalid_client/);
  });
});

describe('createServiceTokenSource', () => {
  const REALM = { baseUrl: 'http://x', realm: 'bluedots', clientId: 'aggregator-dpg', clientSecret: 's3' };
  const grantOk = (tokens: string[], expiresIn = 300) => {
    const bodies: string[] = [];
    const fetcher = async (_url: string, init: { body: string }) => {
      bodies.push(init.body);
      return { ok: true, status: 200, json: async () => ({ access_token: tokens[bodies.length - 1], expires_in: expiresIn }) };
    };
    return { fetcher, bodies };
  };

  test('uses the client-credentials grant with the client secret', async () => {
    const { fetcher, bodies } = grantOk(['t1']);
    const source = createServiceTokenSource(REALM, fetcher as never);

    expect(await source.token()).toBe('t1');
    expect(bodies[0]).toContain('grant_type=client_credentials');
    expect(bodies[0]).toContain('client_id=aggregator-dpg');
    expect(bodies[0]).toContain('client_secret=s3');
  });

  test('signs a user in through the client with a password grant when given one', async () => {
    const { fetcher, bodies } = grantOk(['t1']);
    const source = createServiceTokenSource(
      { ...REALM, clientId: 'aggregator-portal', user: { username: 'coord', password: 'pw' } },
      fetcher as never,
    );

    expect(await source.token()).toBe('t1');
    const body = new URLSearchParams(bodies[0]);
    expect(body.get('grant_type')).toBe('password');
    expect(body.get('username')).toBe('coord');
    expect(body.get('password')).toBe('pw');
    expect(body.get('client_id')).toBe('aggregator-portal');
    expect(body.get('client_secret')).toBe('s3');
  });

  test('reuses a token until shortly before it expires, then fetches a new one', async () => {
    const { fetcher, bodies } = grantOk(['t1', 't2'], 300);
    let clock = 0;
    const source = createServiceTokenSource(REALM, fetcher as never, () => clock);

    expect(await source.token()).toBe('t1');
    clock = 260_000;
    expect(await source.token()).toBe('t1');
    clock = 271_000;
    expect(await source.token()).toBe('t2');
    expect(bodies).toHaveLength(2);
  });

  test('concurrent callers share one grant', async () => {
    const { fetcher, bodies } = grantOk(['t1']);
    const source = createServiceTokenSource(REALM, fetcher as never);

    const [a, b] = await Promise.all([source.token(), source.token()]);

    expect([a, b]).toEqual(['t1', 't1']);
    expect(bodies).toHaveLength(1);
  });

  test('fails with the response body and recovers on the next call', async () => {
    let calls = 0;
    const fetcher = async () => {
      calls += 1;
      return calls === 1
        ? { ok: false, status: 401, text: async () => 'unauthorized_client' }
        : { ok: true, status: 200, json: async () => ({ access_token: 't2', expires_in: 300 }) };
    };
    const source = createServiceTokenSource(REALM, fetcher as never);

    await expect(source.token()).rejects.toThrow(/aggregator-dpg token 401 unauthorized_client/);
    expect(await source.token()).toBe('t2');
  });
});
