import { describe, expect, test } from 'vitest';
import { seedIdentities } from './identities.js';

const SEED_OUTPUT = `
aggregator-dpg:
  org_id:    org_1
  user_id:   usr_1
  member_id: mbr_1
  apikey:    (none)

raya-voice-bot:
  org_id:    org_2
  user_id:   usr_2
  member_id: mbr_2
  apikey:    sk_signals_abc

seed complete.
`;

const DEPS = (over: Partial<Parameters<typeof seedIdentities>[1]> = {}) => ({
  runTool: async () => SEED_OUTPUT,
  admin: {
    getClients: async () => [],
    updateClient: async () => {},
    createUser: async () => 'participant-uuid',
    setPassword: async () => {},
    addRealmRole: async () => {},
  },
  obtainToken: async () => 'tok-123',
  ...over,
});

describe('seedIdentities', () => {
  test('captures the raya-voice-bot key to search with', async () => {
    const out = await seedIdentities({ realm: 'bluedots' }, DEPS());

    expect(out.searchApiKey).toBe('sk_signals_abc');
  });

  test('fails when the search caller got no key', async () => {
    const noSearchKey = SEED_OUTPUT.replace('sk_signals_abc', '(none)');

    await expect(
      seedIdentities({ realm: 'bluedots' }, DEPS({ runTool: async () => noSearchKey })),
    ).rejects.toThrow(/SEED_FAILED: no raya-voice-bot apikey/);
  });

  test('returns the aggregator org a profile needs an owner from', async () => {
    // Without an owning aggregator org, a self-created profile is classified
    // unowned and lands in draft -- and search only returns live items.
    const out = await seedIdentities({ realm: 'bluedots' }, DEPS());

    expect(out.aggregatorOrgId).toBe('org_1');
  });

  test('returns a usable participant token', async () => {
    const out = await seedIdentities({ realm: 'bluedots' }, DEPS());

    expect(out.participant.token).toBe('tok-123');
    expect(out.participant.userId).toBe('participant-uuid');
  });

  test('runs the product seed script rather than inserting rows itself', async () => {
    let cmd: readonly string[] = [];
    await seedIdentities(
      { realm: 'bluedots' },
      DEPS({
        runTool: async (c) => {
          cmd = c;
          return SEED_OUTPUT;
        },
      }),
    );

    // Inserting an apikey row directly would mean duplicating the stored
    // hash scheme here, and drifting from it silently.
    expect(cmd.join(' ')).toContain('db:seed:services');
  });
});
