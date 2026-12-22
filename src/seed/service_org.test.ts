import { describe, expect, test } from 'vitest';
import { provisionServiceOrg } from './service_org.js';
import type { Query } from '../env/participant_keys.js';

describe('provisionServiceOrg', () => {
  test('writes the org, account, identity and membership in one statement', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const query: Query = async <R>(sql: string, params: unknown[]) => {
      calls.push({ sql, params });
      return { rowCount: 1, rows: [{ org_id: params[0] }] as R[] };
    };

    const out = await provisionServiceOrg(query, 'bluedots-e2e');

    expect(calls).toHaveLength(1);
    const { sql, params } = calls[0]!;
    for (const table of ['organization', 'users', 'user_identities', 'member']) {
      expect(sql).toContain(`INSERT INTO ${table}`);
    }
    // The slug is what Signals resolves the client id against, and the org
    // type is what lets the harness act network-wide, as today's callers do.
    expect(params[1]).toBe('bluedots-e2e');
    expect(sql).toContain("'network_service'");
    expect(sql).toContain("'service'");
    expect(out.orgId).toBe(params[0]);
    expect(out.orgId).toMatch(/^org_/);
    expect(out.userId).toBe(params[3]);
  });

  test('fails the boot when the org did not land', async () => {
    const query: Query = async <R>() => ({ rowCount: 0, rows: [] as R[] });

    await expect(provisionServiceOrg(query, 'bluedots-e2e')).rejects.toThrow(
      /SEED_FAILED: the bluedots-e2e service org was not written/,
    );
  });
});
