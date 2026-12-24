import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, decide } from './stub_permissions.js';

describe('decide', () => {
  test('allows a capability one of the roles holds', () => {
    expect(decide({ roles: ['coordinator'], capability: 'profiles.view_pii' })).toEqual({
      allow: true,
      reasons: [],
      mode: 'enforce',
    });
  });

  test('refuses a capability no role holds, so a refusal stays observable', () => {
    expect(decide({ roles: ['coordinator'], capability: 'profiles.move' })).toEqual({
      allow: false,
      reasons: ['not_held'],
      mode: 'enforce',
    });
    expect(decide({ roles: ['unknown'], capability: 'profiles.view' }).allow).toBe(false);
    expect(decide({}).allow).toBe(false);
  });
});

describe('createServer', () => {
  let server: http.Server;
  let base: string;

  beforeAll(async () => {
    server = createServer(http);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  test('answers the decision path in the shape Signals parses', async () => {
    const res = await fetch(`${base}/v1/data/signals/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: { roles: ['coordinator'], capability: 'profiles.onboard' } }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: { allow: true, reasons: [], mode: 'enforce' } });
  });

  test('is not found anywhere else, so a wrong OPA path fails loudly', async () => {
    const res = await fetch(`${base}/v1/data/rbac/decision`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(404);
  });
});
