import { describe, expect, test } from 'vitest';
import { ComposeProvider } from './compose_provider.js';
import { fileURLToPath } from 'node:url';
import { resolveTarget, type ResolvedTarget } from '../../targets/target_discovery.js';

const SCHEMAS = fileURLToPath(new URL('../../../tests/fixtures/schemas', import.meta.url));

const TARGET: ResolvedTarget = {
  id: 'purple_dot', dot: 'purple_dot', instance: null,
  networkConfigPath: '/schemas/purple_dot/network.json',
  consentPath: null, brandPath: null,
  servedDomains: 'purple_dot/seeker',
  networkId: 'purple_dot',
  cataloguePath: '/schemas/purple_dot/ns-catalogue.json',
};

/**
 * What `docker compose config --format json` renders for a stack whose
 * overlay is correct. The provider asserts against this before it boots,
 * so a fake that answered '' would fail the guard rather than the test.
 */
const RENDERED_CONFIG = JSON.stringify({
  services: {
    'signals-api': {
      environment: {
        KEYCLOAK_REALM: 'bluedots',
        SIGNALS_SEARCH_URL: 'http://signals-search-api:3100',
        SIGNALS_SEARCH_API_KEY: 'sk_x',
        NOTIFICATION_SERVICE_ENDPOINT: 'http://notification-service:4000',
        KEYCLOAK_API_CLIENT_SECRET: 'journey-signals-api-secret',
        FRONTEND_BASE_URL: 'http://localhost:3000',
        KEYCLOAK_SERVICE_CLIENT_IDS: 'aggregator-dpg',
        VERIFICATION_HASH_KEY: 'a2V5',
        VERIFICATION_DID_HOST: 'localhost:3332',
        VERIFICATION_DID_FETCH_BASE_URL: 'http://sunbird-identity:3332',
      },
    },
    'aggregator-api': {
      environment: {
        SIGNALSTACK_BASE_URL: 'http://signals-api:2742',
        CREDENTIAL_SERVICE: 'sunbird-rc',
        SUNBIRD_RC_URL: 'http://sunbird-identity:3332',
        SUNBIRD_RC_DID_HOST: 'localhost:3332',
      },
    },
  },
});

function fakeDocker(config: string = RENDERED_CONFIG) {
  const calls: string[][] = [];
  let port = 55000;
  const run = async (args: string[]) => {
    calls.push(args);
    if (args.includes('config')) return config;
    if (args.includes('port')) return `0.0.0.0:${++port}\n`;
    // to_regclass returns the relation name when it exists.
    if (args.includes('psql')) return 'relation\n';
    return '';
  };
  return { calls, run };
}

const STUB_ADMIN = async () => ({
  getClients: async () => [
    { id: 'u1', clientId: 'signals-ui', directAccessGrantsEnabled: true },
  ],
  updateClient: async () => {},
  createUser: async () => 'user-uuid',
  setPassword: async () => {},
  addRealmRole: async () => {},
});

const DEPS = (run: (a: string[]) => Promise<string>) => ({
  run,
  createAdmin: STUB_ADMIN,
  writeFile: async () => {},
  copyDir: async () => {},
  featureConfig: null,
  assertBindSources: async () => {},
  digests: { 'signals-dpg': 'sha256:a', 'signals-search': 'sha256:b' },
  baseFile: '/repo/Signals-DPG/local-setup/docker-compose.yml',
  runDir: '/run',
});

describe('ComposeProvider', () => {
  test('reports the capabilities a compose stack actually offers', async () => {
    const { run } = fakeDocker();
    const ctx = await new ComposeProvider(TARGET, DEPS(run)).up();

    // Direct Redis and Postgres access is what lets a journey prove an event
    // crossed the stream rather than that the data arrived somehow.
    // Mailpit is in the stack and its API is published, so delivered mail
    // can be read.
    expect(ctx.capabilities).toEqual(['http', 'redis', 'postgres', 'mail']);
  });

  test('discovers mailpit from its published API port', async () => {
    const { calls, run } = fakeDocker();
    const ctx = await new ComposeProvider(TARGET, DEPS(run)).up();

    const i = calls.findIndex((c) => c.includes('port') && c.includes('mailpit'));
    expect(i).toBeGreaterThan(-1);
    expect(calls[i]!.slice(-3)).toEqual(['port', 'mailpit', '8025']);
    expect(ctx.endpoints.mailpit).toMatch(/^http:\/\/localhost:55\d\d\d$/);
  });

  test('checks the catalogue exists before boot', async () => {
    // Docker would otherwise create it as an empty directory, and NS would
    // fail to read a seed file that is a directory, minutes in.
    const { run } = fakeDocker();
    const seen: unknown[] = [];
    await new ComposeProvider(TARGET, {
      ...DEPS(run),
      assertBindSources: async (sources) => {
        seen.push(...sources);
      },
    }).up();

    expect(seen).toContainEqual({ path: '/schemas/purple_dot/ns-catalogue.json', kind: 'file' });
  });

  test.each([
    ['stub', true],
    ['tei', false],
  ] as const)('with the %s embedder, checks the stub folder: %s', async (embedder, checked) => {
    const { run } = fakeDocker();
    const seen: unknown[] = [];
    await new ComposeProvider(TARGET, {
      ...DEPS(run),
      embedder,
      assertBindSources: async (sources) => {
        seen.push(...sources);
      },
    }).up();

    const stub = expect.objectContaining({ path: expect.stringMatching(/src\/fixtures\/?$/), kind: 'directory' });
    if (checked) expect(seen).toContainEqual(stub);
    else expect(seen).not.toContainEqual(stub);
  });

  test('keeps enough log that OPA fetching its bundle cannot push a failure out', async () => {
    const { calls, run } = fakeDocker();
    await new ComposeProvider(TARGET, DEPS(run)).logs();

    // About 110 lines a minute, for at least half an hour.
    const logs = calls.find((c) => c.includes('logs'))!;
    expect(Number(logs[logs.indexOf('--tail') + 1])).toBeGreaterThanOrEqual(110 * 30);
  });

  test('refuses to boot a target with no catalogue of its own', async () => {
    // blue_dot/up-gzb has none, though its dot does. A deploy would fail at
    // fetch-configs; a stack that booted anyway would seed nothing, and every
    // notification journey would fail far from the cause.
    const resolved = await resolveTarget(SCHEMAS, 'blue_dot', 'up-gzb');
    const { calls, run } = fakeDocker();

    await expect(new ComposeProvider(resolved, DEPS(run)).up()).rejects.toThrow(
      /^TARGET_UNUSABLE: blue_dot\/up-gzb has no ns-catalogue\.json/,
    );
    expect(calls).toEqual([]);
  });

  test('discovers every endpoint from the ephemeral ports', async () => {
    const { run } = fakeDocker();
    const ctx = await new ComposeProvider(TARGET, DEPS(run)).up();

    expect(ctx.endpoints.signalsApi).toMatch(/^http:\/\/localhost:55\d\d\d$/);
    expect(ctx.endpoints.redisUrl).toMatch(/^redis:\/\/:.+@localhost:55\d\d\d$/);
  });

  test('records the digests the run booted, so a report can name them', async () => {
    const { run } = fakeDocker();
    const ctx = await new ComposeProvider(TARGET, DEPS(run)).up();

    expect(ctx.digests['signals-dpg']).toBe('sha256:a');
  });

  test('brings the stack up with both opt-in profiles', async () => {
    const { calls, run } = fakeDocker();
    await new ComposeProvider(TARGET, DEPS(run)).up();

    const up = calls.find((c) => c.includes('up'))!;
    expect(up).toContain('keycloak');
    expect(up).toContain('search');
    expect(up).toContain('-d');
  });

  test('removes volumes on teardown so the next run starts clean', async () => {
    const { calls, run } = fakeDocker();
    const p = new ComposeProvider(TARGET, DEPS(run));
    await p.up();
    await p.down();

    const down = calls.find((c) => c.includes('down'))!;
    // A surviving volume carries the previous run's realm and database, which
    // is how a hermetic suite quietly stops being hermetic.
    expect(down).toContain('-v');
  });

  test('uses a project name unique to the target', async () => {
    const { calls, run } = fakeDocker();
    await new ComposeProvider(TARGET, DEPS(run)).up();

    const i = calls[0]!.indexOf('-p');
    expect(calls[0]![i + 1]).toBe('journey-purple-dot');
  });
});

describe('ComposeProvider.exec', () => {
  test('runs a command in a service through compose, not by container name', async () => {
    const { calls, run } = fakeDocker();
    const p = new ComposeProvider(TARGET, DEPS(run));

    await p.exec('postgres', ['psql', '-c', 'select 1']);

    const call = calls.find((c) => c.includes('select 1'))!;
    expect(call).toContain('exec');
    expect(call).toContain('postgres');
    // Fixed container names are global to the daemon; the project scopes it.
    expect(call).not.toContain('signals-postgres');
  });
});

describe('ComposeProvider realm mutation', () => {
  test('enables direct grant and records that it did', async () => {
    const { run } = fakeDocker();
    const ctx = await new ComposeProvider(TARGET, {
      ...DEPS(run),
      createAdmin: async () => ({
        ...(await STUB_ADMIN()),
        getClients: async () => [
          { id: 'u1', clientId: 'signals-ui', directAccessGrantsEnabled: false },
        ],
      }),
    }).up();

    // A mutated realm is not quite the realm the services deploy against, so
    // the run has to be able to say what it changed.
    expect(ctx.realmMutations).toContain('enabled directAccessGrants on signals-ui');
  });

  test('records nothing when the realm already allowed direct grant', async () => {
    const { run } = fakeDocker();
    const ctx = await new ComposeProvider(TARGET, {
      ...DEPS(run),
      createAdmin: STUB_ADMIN,
    }).up();

    expect(ctx.realmMutations).toEqual([]);
  });
});

describe('ComposeProvider container env gate', () => {
  test('refuses to boot a stack whose service will not receive what it reads', async () => {
    // The failure this catches does not stop a boot: the service starts,
    // answers health checks, and degrades in one level-40 log line. So the
    // guard has to run BEFORE up, or the run goes green having proved less
    // than it claimed.
    const broken = JSON.parse(RENDERED_CONFIG);
    delete broken.services['signals-api'].environment.SIGNALS_SEARCH_URL;
    const { calls, run } = fakeDocker(JSON.stringify(broken));

    await expect(new ComposeProvider(TARGET, DEPS(run)).up()).rejects.toThrow(
      /CONTAINER_ENV_MISSING[\s\S]*SIGNALS_SEARCH_URL/,
    );
    expect(calls.some((c) => c.includes('up'))).toBe(false);
  });
});

describe('ComposeProvider schema gate', () => {
  test('refuses a stack whose schema never got created', async () => {
    // The bootstrap exiting 0 is only a proxy. If the relations are absent,
    // every later failure would look like an application bug instead of a
    // migration that did not run.
    const run = async (args: string[]) => {
      if (args.includes('config')) return RENDERED_CONFIG;
      if (args.includes('port')) return '0.0.0.0:55001\n';
      if (args.includes('psql')) return '\n'; // to_regclass -> null
      return '';
    };

    await expect(new ComposeProvider(TARGET, DEPS(run)).up()).rejects.toThrow(
      /MIGRATIONS_INCOMPLETE/,
    );
  });

  test('queries postgres through compose, not a fixed container name', async () => {
    // container_name is global to the docker daemon, so addressing
    // signals-postgres directly would collide with the developer's own stack.
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      if (args.includes('config')) return RENDERED_CONFIG;
      if (args.includes('port')) return '0.0.0.0:55001\n';
      if (args.includes('psql')) return 'items\n';
      return '';
    };

    await new ComposeProvider(TARGET, DEPS(run)).up();

    const psql = calls.find((c) => c.includes('psql'))!;
    expect(psql).toContain('exec');
    expect(psql).toContain('postgres');
    expect(psql).not.toContain('signals-postgres');
  });
});

describe('ComposeProvider.runTool', () => {
  test('runs a one-off container from the bootstrap service', async () => {
    // seed_service_users.ts is TypeScript and needs tsx, which the published
    // api image is pruned of. Only the tools image can run it.
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      if (args.includes('port')) return '0.0.0.0:55001\n';
      if (args.includes('psql')) return 'relation\n';
      return '';
    };
    const p = new ComposeProvider(TARGET, DEPS(run));

    await p.runTool(['pnpm', '--filter', 'api', 'db:seed:services']);

    const call = calls.find((c) => c.includes('db:seed:services'))!;
    expect(call).toContain('run');
    // --rm so a one-off does not linger and collide with the next run.
    expect(call).toContain('--rm');
    expect(call).toContain('signals-bootstrap');
  });
});
