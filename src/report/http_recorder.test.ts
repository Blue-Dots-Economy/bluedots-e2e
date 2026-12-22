import { describe, expect, test } from 'vitest';
import { createRecorder } from './http_recorder.js';

describe('createRecorder', () => {
  test('records method, url, status and duration', async () => {
    const rec = createRecorder(async () => new Response('{"ok":true}', { status: 200 }));

    await rec.fetch('http://x/v1/search', { method: 'POST' });

    expect(rec.entries[0]).toMatchObject({
      method: 'POST',
      url: 'http://x/v1/search',
      status: 200,
    });
    expect(rec.entries[0]!.durationMs).toBeGreaterThanOrEqual(0);
  });

  test('records the request and response bodies, which a failure needs', async () => {
    const rec = createRecorder(async () => new Response('{"error":"nope"}', { status: 400 }));

    await rec.fetch('http://x/y', { method: 'POST', body: '{"a":1}' });

    expect(rec.entries[0]!.requestBody).toBe('{"a":1}');
    expect(rec.entries[0]!.responseBody).toContain('nope');
  });

  test('returns a usable response, since the caller still reads it', async () => {
    // Consuming the body to record it would leave the caller with a used
    // stream and a confusing "body already read" error.
    const rec = createRecorder(async () => new Response('{"v":1}', { status: 200 }));

    const res = await rec.fetch('http://x/y');

    expect(await res.json()).toEqual({ v: 1 });
  });

  test('redacts credentials, which otherwise land in a public artifact', async () => {
    const rec = createRecorder(async () => new Response('{}', { status: 200 }));

    await rec.fetch('http://x/y', {
      headers: { 'x-api-key': 'sk_signals_secret', authorization: 'Bearer eyJhb.c.d' },
    });

    const recorded = JSON.stringify(rec.entries[0]!.requestHeaders);
    expect(recorded).not.toContain('sk_signals_secret');
    expect(recorded).not.toContain('eyJhb');
    expect(recorded).toContain('REDACTED');
  });

  test('redacts the guardian code the sign-off sends as X-Guardian-OTP', async () => {
    const rec = createRecorder((async () => new Response('ok')) as unknown as typeof fetch);

    await rec.fetch('http://api/api/v1/guardian-sign-offs', {
      method: 'POST',
      headers: { 'x-guardian-otp': '482913' },
    });

    expect(JSON.stringify(rec.entries[0]!.requestHeaders)).not.toContain('482913');
  });

  test('redacts one-time codes in bodies and urls, which the login posts', async () => {
    // The browser login posts the emailed code as a form field, and the
    // callback carries the authorisation code in its query.
    const rec = createRecorder((async () => new Response('ok')) as unknown as typeof fetch);

    await rec.fetch('http://kc/auth?session_code=s&execution=e', {
      method: 'POST',
      body: 'otp=482913',
    });
    await rec.fetch('http://api/cb?code=abc.def&state=s1', {});
    await rec.fetch('http://api/verify', {
      method: 'POST',
      body: JSON.stringify({ network: 'blue_dot', otp: '482913', password: 'pw' }),
    });

    const all = JSON.stringify(rec.entries);
    expect(all).not.toContain('482913');
    expect(all).not.toContain('abc.def');
    expect(all).not.toContain('"pw"');
    expect(rec.entries[0]!.requestBody).toBe('otp=REDACTED');
    expect(rec.entries[0]!.url).toContain('session_code=s');
    expect(rec.entries[1]!.url).toBe('http://api/cb?code=REDACTED&state=s1');
  });

  test('redacts a guardian code, which the guardian verify posts as guardian_otp', async () => {
    const rec = createRecorder((async () => new Response('ok')) as unknown as typeof fetch);

    await rec.fetch('http://api/guardian/verify', {
      method: 'POST',
      body: JSON.stringify({ guardian_otp: '482913', ward: 'w1' }),
    });
    await rec.fetch('http://api/guardian/verify?guardian_otp=551234', {});

    const all = JSON.stringify(rec.entries);
    expect(all).not.toContain('482913');
    expect(all).not.toContain('551234');
    expect(rec.entries[0]!.requestBody).toBe('{"guardian_otp":"REDACTED","ward":"w1"}');
  });

  test('redacts a code sent as a JSON number, not only as a string', async () => {
    // A 6-digit code is as easily posted as 482913 as "482913".
    const rec = createRecorder((async () => new Response('ok')) as unknown as typeof fetch);

    await rec.fetch('http://api/verify', {
      method: 'POST',
      body: '{"otp": 482913, "code":-7.5e2, "password":123,"guardian_otp":99, "keep": 42}',
    });

    const body = rec.entries[0]!.requestBody!;
    expect(body).not.toMatch(/482913|7\.5e2|123|99/);
    expect(body).toBe(
      '{"otp": "REDACTED", "code":"REDACTED", "password":"REDACTED","guardian_otp":"REDACTED", "keep": 42}',
    );
    expect(JSON.parse(body)).toBeTruthy();
  });

  test('attributes each call to the step that made it', async () => {
    const rec = createRecorder(async () => new Response('{}', { status: 200 }));

    rec.startStep('Created a seeker profile');
    await rec.fetch('http://x/a');
    rec.startStep('Found the profile in search');
    await rec.fetch('http://x/b');

    expect(rec.entries.map((e) => e.step)).toEqual([
      'Created a seeker profile',
      'Found the profile in search',
    ]);
  });

  test('records a network error as an entry rather than losing it', async () => {
    // A connection refused is exactly what a reader needs to see, and it
    // has no status to hang off.
    const rec = createRecorder(async () => {
      throw new Error('connect ECONNREFUSED');
    });

    await expect(rec.fetch('http://x/y')).rejects.toThrow();
    expect(rec.entries[0]!.error).toContain('ECONNREFUSED');
  });

  test('truncates a large body rather than embedding it whole', async () => {
    const rec = createRecorder(async () => new Response('x'.repeat(50_000), { status: 200 }));

    await rec.fetch('http://x/y');

    expect(rec.entries[0]!.responseBody!.length).toBeLessThan(10_000);
    expect(rec.entries[0]!.responseBody).toMatch(/truncated/);
  });
});

test('accepts a URL object, so it is a drop-in for fetch', async () => {
  const recorder = createRecorder(async () => new Response('{}', { status: 200 }));

  await recorder.fetch(new URL('http://signals/api/v1/admin/participant'));

  expect(recorder.entries[0]?.url).toBe('http://signals/api/v1/admin/participant');
});
