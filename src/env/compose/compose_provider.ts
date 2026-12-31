import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EnvironmentContext, EnvironmentProvider } from '../provider.js';
import type { ResolvedTarget } from '../../targets/target_discovery.js';
import {
  buildStackEnv,
  renderEnvFile,
  NOTIFICATION_KEY_ID,
  NOTIFICATION_SECRET,
  E2E_CLIENT_SECRET,
} from './stack_env.js';
import { renderOverlay } from './overlay.js';
import { assertCoversBaseServices } from './base_services.js';
import { assertContainerEnv } from './container_env.js';
import { composeArgs, projectName } from './compose_command.js';
import { buildEndpoints, parsePublishedPort, type DiscoveredPorts } from './ports.js';
import { assertSchemaReady } from '../schema_gate.js';
import { enableDirectGrant, type KeycloakAdmin } from '../keycloak_setup.js';
import { createKcadmAdmin } from '../kcadm.js';
import { prepareRealm } from '../realm_prepare.js';
import { addHarnessAccess } from '../realm_harness.js';
import type { FeatureConfig } from '../feature_config.js';


export type ComposeDeps = {
  run: (args: string[]) => Promise<string>;
  writeFile: (path: string, contents: string) => Promise<void>;
  /** Copies a directory tree; the target directory is staged with it. */
  copyDir: (from: string, to: string) => Promise<void>;
  /** The config.json staged beside network.json; null leaves verification off. */
  featureConfig: FeatureConfig | null;
  assertBindSources: (
    sources: readonly import('./overlay.js').BindSource[],
  ) => Promise<void>;
  digests: Record<string, string>;
  /** Locally built images replacing a service's registry digest. */
  localImages?: Record<string, string>;
  baseFile: string;
  runDir: string;
  /** Absolute path to the aggregator-dpg checkout (realm + themes source). */
  aggregatorRoot?: string;
  /** Reads the checked-in realm export; injected for testability. */
  readRealm?: (path: string) => Promise<string>;
  /** Reads the base compose, so its service list can be checked. */
  readBaseFile?: (path: string) => Promise<string>;
  /**
   * Distinguishes two stacks booted for the same target -- the negative
   * control's and the real one. Without it both land in one compose
   * project and fight over each other's containers and volumes.
   */
  projectSuffix?: string;
  /** Deliberate breakage for the negative controls. */
  searchOverrides?: Record<string, string>;
  /** 'tei' (default) or 'stub'; see renderOverlay. */
  embedder?: 'tei' | 'stub';
  /** Injected so the realm mutation is testable without a live Keycloak. */
  createAdmin?: (
    exec: (service: string, cmd: readonly string[]) => Promise<string>,
    creds: { username: string; password: string },
  ) => Promise<KeycloakAdmin>;
};

/** Container ports to discover, by compose service name. */
const PORTS: Record<keyof DiscoveredPorts, [service: string, port: number]> = {
  signalsApi: ['signals-api', 2742],
  searchApi: ['signals-search-api', 3100],
  keycloak: ['keycloak', 8080],
  postgres: ['postgres', 5432],
  redis: ['redis', 6379],
  mailpit: ['mailpit', 8025],
  aggregatorApi: ['aggregator-api', 4000],
};

/**
 * Owns phases 1-2 for a locally booted stack: generate config, bring the
 * stack up, discover where it landed, and tear it down.
 */
export class ComposeProvider implements EnvironmentProvider {
  private readonly project: string;
  private readonly envFile: string;
  private readonly overlayFile: string;

  constructor(
    private readonly target: ResolvedTarget,
    private readonly deps: ComposeDeps,
  ) {
    this.project = projectName(target, deps.projectSuffix);
    this.envFile = join(deps.runDir, '.env');
    this.overlayFile = join(deps.runDir, 'overlay.yml');
  }

  private args(command: readonly string[]): string[] {
    return composeArgs({
      project: this.project,
      baseFile: this.deps.baseFile,
      overlayFile: this.overlayFile,
      envFile: this.envFile,
      command,
    });
  }

  async up(): Promise<EnvironmentContext> {
    // Before anything else, including the env: no catalogue means NS seeds
    // nothing and every notification journey fails far from the cause. A
    // deploy of this target would stop at fetch-configs for the same reason.
    const cataloguePath = this.target.cataloguePath;
    if (!cataloguePath) {
      throw new Error(
        `TARGET_UNUSABLE: ${this.target.id} has no ns-catalogue.json of its own. ` +
          `notification-service seeds its templates and policies from it, and an ` +
          `instance never falls back to its dot's catalogue.`,
      );
    }

    const env = buildStackEnv(this.target);

    // Mount the real file rather than writing a copy: the container then
    // runs exactly the module the tests import, so the two cannot drift.
    // Mounted only when the stub embedder is chosen.
    const stubDir = fileURLToPath(new URL('../../fixtures', import.meta.url));

    // Fail before boot: Docker turns a missing bind source into an empty
    // directory, which surfaces as EISDIR inside a container much later --
    // or worse, silently. The themes mount is `!override`, so an empty
    // directory there REPLACES aggregator-dpg's themes with nothing and
    // signals-ui's `login_theme: signals` fails at login, nowhere near the
    // cause.
    //
    // Every source the overlay mounts, not just the network config: the
    // other five were unchecked because the checker could only describe
    // files, and four of them are directories.
    await this.deps.assertBindSources([
      this.target.networkConfigPath,
      ...(this.deps.aggregatorRoot
        ? ([
            {
              path: join(this.deps.aggregatorRoot, 'infra', 'keycloak', 'render-realm.sh'),
              kind: 'file',
            },
            {
              path: join(this.deps.aggregatorRoot, 'infra', 'keycloak', 'realms'),
              kind: 'directory',
            },
            {
              path: join(this.deps.aggregatorRoot, 'infra', 'keycloak', 'providers'),
              kind: 'directory',
            },
            {
              path: join(this.deps.aggregatorRoot, 'infra', 'keycloak', 'themes'),
              kind: 'directory',
            },
          ] as const)
        : []),
      ...(this.deps.embedder === 'stub' ? [{ path: stubDir, kind: 'directory' } as const] : []),
      // A single file, mounted where NS_SEED_FILE points. Mounted as a
      // directory instead, NS would fail to read its seed file minutes in.
      { path: cataloguePath, kind: 'file' },
    ]);

    // And fail before boot on a service the base compose has grown that
    // the overlay does not neutralise. Left alone it keeps its fixed
    // container_name, which is global to the docker daemon -- caught
    // otherwise as a collision minutes in, or not at all until a second
    // run silently reuses the first one's container.
    if (this.deps.readBaseFile) {
      assertCoversBaseServices(await this.deps.readBaseFile(this.deps.baseFile));
    }

    // The checked-in export is prepared before import: aggregator-dpg's
    // currently carries a 343-char client description that exceeds
    // Keycloak's column and fails the whole import. Anything changed is
    // reported rather than absorbed.
    const realmMutations: string[] = [];
    let realmDir: string | undefined;
    if (this.deps.aggregatorRoot && this.deps.readRealm) {
      const raw = await this.deps.readRealm(
        join(this.deps.aggregatorRoot, 'infra', 'keycloak', 'realms', 'realm.json'),
      );
      const prepared = prepareRealm(JSON.parse(raw) as Record<string, unknown>);
      realmMutations.push(...prepared.mutations);
      const harness = addHarnessAccess(prepared.realm, { e2eClientSecret: E2E_CLIENT_SECRET });
      realmMutations.push(...harness.mutations);
      realmDir = join(this.deps.runDir, 'realms');
      await this.deps.writeFile(
        join(realmDir, 'realm.json'),
        JSON.stringify(harness.realm, null, 2),
      );
    }

    // notification-service refuses to boot without its internal-secrets
    // file. signals-dpg sends with a Keycloak bearer token, so the one key
    // in it is never used to sign anything.
    const notificationSecretsDir = join(this.deps.runDir, 'notification');
    await this.deps.writeFile(
      join(notificationSecretsDir, 'internal-secrets.json'),
      JSON.stringify({ [NOTIFICATION_KEY_ID]: { secret: NOTIFICATION_SECRET } }, null, 2),
    );

    const networksDir = join(this.deps.runDir, 'networks');
    await this.deps.copyDir(dirname(this.target.networkConfigPath), networksDir);
    if (this.deps.featureConfig) {
      await this.deps.writeFile(
        join(networksDir, 'config.json'),
        JSON.stringify(this.deps.featureConfig, null, 2),
      );
    }

    await this.deps.writeFile(this.envFile, renderEnvFile(env));
    await this.deps.writeFile(
      this.overlayFile,
      renderOverlay({
        target: this.target,
        digests: this.deps.digests,
        ...(this.deps.localImages ? { localImages: this.deps.localImages } : {}),
        timing: env,
        networksDir,
        aggregatorRoot: this.deps.aggregatorRoot,
        realmDir,
        searchOverrides: this.deps.searchOverrides,
        embedder: this.deps.embedder,
        stubDir,
        notificationSecretsDir,
      }),
    );

    // The overlay's OTHER failure mode, and the one that survives a green
    // run: a variable that reaches compose-file interpolation but not the
    // container. `config` renders the merged view of base + overlay + env
    // file without starting anything, so this costs a second and fails
    // before the boot rather than inside a journey three minutes later.
    assertContainerEnv(await this.deps.run(this.args(['config', '--format', 'json'])));

    await this.deps.run(this.args(['up', '-d', '--wait']));

    // Phase 2's second gate. `--wait` only proves the bootstrap container
    // exited 0; this proves it created what the journeys read. Addressed
    // through compose rather than the container_name, which is global to the
    // daemon and would hit the developer's own stack.
    await assertSchemaReady(async (relation) => {
      const out = await this.exec('postgres', [
        'psql', '-U', 'postgres', '-d', 'postgresdb',
        '-tAc', `select to_regclass('public.${relation}')`,
      ]);
      return out.trim().length > 0;
    });

    const discovered = {} as DiscoveredPorts;
    for (const [key, [service, port]] of Object.entries(PORTS)) {
      const out = await this.deps.run(this.args(['port', service, String(port)]));
      discovered[key as keyof DiscoveredPorts] = parsePublishedPort(out);
    }

    const endpoints = buildEndpoints(discovered, {
      postgresUser: 'postgres',
      postgresPassword: env.POSTGRES_PASSWORD!,
      postgresDb: 'postgresdb',
      redisPassword: env.REDIS_PASSWORD!,
    });

    // Direct grant is disabled on every client the harness could use, so a
    // user token is unobtainable without turning it on. This mutates the
    // imported realm; the design owns that rather than claiming the realm is
    // untouched, and records whether anything actually changed.
    const makeAdmin = this.deps.createAdmin ?? createKcadmAdmin;
    const admin = await makeAdmin((service, cmd) => this.exec(service, cmd), {
      username: env.KC_BOOTSTRAP_ADMIN_USERNAME!,
      password: env.KC_BOOTSTRAP_ADMIN_PASSWORD!,
    });
    if (await enableDirectGrant(admin, env.KEYCLOAK_REALM!, 'signals-ui')) {
      realmMutations.push('enabled directAccessGrants on signals-ui');
    }

    return {
      target: this.target,
      endpoints,
      realmMutations,
      // A compose stack exposes the ingest stream and the read model, which
      // is what lets a journey prove an event crossed the spine, and the
      // mailpit notification-service delivers to.
      capabilities: ['http', 'redis', 'postgres', 'mail'],
      digests: this.deps.digests,
      disposable: true,
    };
  }

  /**
   * Run a command inside one of this project's services.
   *
   * Addressed by compose service name, never by container_name: those are
   * global to the docker daemon and would reach a stale run or the
   * developer's own stack.
   */
  async exec(service: string, command: readonly string[]): Promise<string> {
    return this.deps.run(this.args(['exec', '-T', service, ...command]));
  }

  /**
   * Run a one-off command in the tools image.
   *
   * The published api image is pruned to prod-only dependencies and has
   * neither tsx nor drizzle-kit, so the seed and migration scripts can only
   * run in the bootstrap image. `run --rm` gives a fresh container that does
   * not linger to collide with the next run.
   */
  async runTool(command: readonly string[]): Promise<string> {
    return this.deps.run(
      this.args(['run', '--rm', '--no-deps', 'signals-bootstrap', ...command]),
    );
  }

  /**
   * Every service's log, while the containers still exist.
   *
   * The workflow's triage step runs after the suite process has ended, and
   * the suite tears its stack down in afterAll -- so by the time that step
   * ran, `docker compose ls` was empty and the bundle captured a header row
   * and nothing else. A failure whose cause is in a service log was
   * therefore undiagnosable from the artifact, which is the one thing the
   * bundle exists for.
   *
   * The tail covers over half an hour of aggregator-api, the busiest one: it
   * logs about 110 lines a minute only for OPA fetching its bundle, which at
   * a few hundred lines would push a failure out within minutes.
   */
  async logs(tail = 4000): Promise<string> {
    return this.deps.run(this.args(['logs', '--no-color', '--timestamps', '--tail', String(tail)]));
  }

  async down(): Promise<void> {
    // -v removes volumes. A surviving volume carries the previous run's realm
    // and database, which is how a hermetic suite quietly stops being one.
    await this.deps.run(this.args(['down', '-v', '--remove-orphans']));
  }
}
