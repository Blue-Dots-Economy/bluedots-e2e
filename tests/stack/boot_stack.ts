import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ComposeProvider } from '../../src/env/compose/compose_provider.js';
import { assertBindSources } from '../../src/env/compose/overlay.js';
import { dockerRun } from '../../src/env/compose/docker_runner.js';
import {
  AGGREGATOR_PORTAL_CLIENT_ID,
  E2E_CLIENT_ID,
  E2E_CLIENT_SECRET,
  buildStackEnv,
} from '../../src/env/compose/stack_env.js';
import { aggregatorRoot, schemasRoot, signalsDpgRoot } from '../../src/config/paths.js';
import { resolveTarget } from '../../src/targets/target_discovery.js';
import {
  buildTargetSchemas,
  type NetworkConfig,
  type TargetSchemas,
} from '../../src/targets/target_schemas.js';
import {
  imageTagsFromEnv,
  localImagesFromEnv,
  releaseTagFromEnv,
  seedFromEnv,
  targetFromEnv,
} from '../../src/targets/from_env.js';
import { imageRef, resolveDigests, resolveTags } from '../../src/images/image_resolution.js';
import { BOOTED_SERVICES, SERVICES } from '../../src/services/registry.js';
import { dockerInspector } from '../../src/images/docker_inspector.js';
import { createKcadmAdmin } from '../../src/env/kcadm.js';
import { seedIdentities, type SeedResult } from '../../src/seed/identities.js';
import { grantSearchCallerKey } from '../../src/seed/search_api_key.js';
import { createServiceTokenSource, obtainUserToken } from '../../src/seed/token.js';
import { provisionServiceOrgAt } from '../../src/seed/service_org.js';
import { seedCoordinator } from '../../src/seed/coordinator.js';
import { createIngestProbe } from '../../src/awaiters/ingest_probe.js';
import { createMailProbe } from '../../src/awaiters/mail_probe.js';
import { createNotificationEvents } from '../../src/awaiters/notification_events.js';
import { createParticipantKeys } from '../../src/env/participant_keys.js';
import type { StepContext } from '../../src/journey/define_journey.js';
import type { EnvironmentContext } from '../../src/env/provider.js';

export type BootedStack = {
  provider: ComposeProvider;
  env: EnvironmentContext;
  seeded: SeedResult;
  probe: ReturnType<typeof createIngestProbe>;
  mail: ReturnType<typeof createMailProbe>;
  notificationEvents: ReturnType<typeof createNotificationEvents>;
  keys: ReturnType<typeof createParticipantKeys>;
  target: TargetSchemas;
  targetId: string;
  digests: Record<string, string>;
  seed: string;
  /** Distinguishes this stack's captured logs from another's. */
  name: string;
  /** The env the containers actually started with, for anything that has
   * to speak to them with the same credentials. */
  stackEnv: Record<string, string>;
  /** Everything a step needs except the per-journey state. */
  baseCtx: Omit<StepContext, 'state'>;
};

/**
 * Boot a stack and seed it, once, for whoever is asking.
 *
 * Both stack specs did this themselves in ~90 near-identical lines, and
 * they had already drifted: the negative control never got the HTTP
 * recorder, so its requests reached no report. A boot is also where the
 * subtle bugs live -- ephemeral ports, container names, realm preparation --
 * and those should be fixed and tested once rather than in whichever copy
 * someone remembers.
 *
 * The credentials come from buildStackEnv rather than being re-typed here:
 * they are the values the containers actually start with, so changing one
 * there cannot leave the seeding silently authenticating with the old one.
 */
export async function bootStack(
  opts: {
    /**
     * Distinguishes this stack from another for the same target -- the
     * negative control's from the real one. Names the compose project as
     * well as the run directory: a project directory is not a project.
     */
    name?: string;
    /** Deliberate misconfiguration, for a negative control. */
    searchOverrides?: Record<string, string>;
    /** Defaults to global fetch; a run passes its recorder. */
    http?: typeof fetch;
  } = {},
): Promise<BootedStack> {
  // From the environment, so a CI matrix job exercises the target it
  // claims rather than every job testing purple_dot.
  const chosen = targetFromEnv(process.env);
  const targetId = chosen.instance ? `${chosen.dot}/${chosen.instance}` : chosen.dot;
  const resolved = await resolveTarget(schemasRoot(), chosen.dot, chosen.instance);
  const target = buildTargetSchemas(
    JSON.parse(await readFile(resolved.networkConfigPath, 'utf8')) as NetworkConfig,
  );

  // Thread the release tag through, or a run triggered BY a release tag
  // would verify :develop and promote the RC on an unrelated build.
  const tags = resolveTags({
    branch: null,
    imagesFromTag: releaseTagFromEnv(process.env),
    perService: imageTagsFromEnv(process.env),
  });
  // All four are resolved, though only two boot: a run that says it
  // verified a release should name the digest of every service in it, and
  // resolving only inspects manifests -- it pulls nothing. Only the two
  // that boot are required, so a tag not cut fleet-wide does not stop a run
  // that never needed the other images.
  // A locally built image is not resolved against the registry; its entry
  // in the run's digests names it as local, so the report cannot read as a
  // verified release.
  const localImages = localImagesFromEnv(process.env);
  const digests = {
    ...(await resolveDigests(
      Object.fromEntries(
        SERVICES.filter((s) => !(s in localImages)).map((s) => [s, imageRef(s, 'api', tags[s])]),
      ),
      dockerInspector,
      { required: BOOTED_SERVICES.filter((s) => !(s in localImages)) },
    )),
    ...Object.fromEntries(Object.entries(localImages).map(([s, ref]) => [s, `local image ${ref}`])),
  };

  const provider = new ComposeProvider(resolved, {
    run: dockerRun,
    writeFile: async (p, c) => {
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, c);
    },
    readRealm: async (p) => readFile(p, 'utf8'),
    readBaseFile: async (p) => readFile(p, 'utf8'),
    assertBindSources,
    digests,
    localImages,
    baseFile: join(signalsDpgRoot(), 'local-setup', 'docker-compose.yml'),
    runDir: await mkdtemp(join(tmpdir(), `journey-${opts.name ? `${opts.name}-` : ''}`)),
    ...(opts.name ? { projectSuffix: opts.name } : {}),
    aggregatorRoot: aggregatorRoot(),
    // Real TEI by default -- a standard runner was shown to hold it, and
    // its vectors are the ones production computes. EMBEDDER=stub trades
    // that for a much smaller, faster boot.
    embedder: process.env.EMBEDDER === 'stub' ? 'stub' : 'tei',
    ...(opts.searchOverrides ? { searchOverrides: opts.searchOverrides } : {}),
  });

  // Everything from here on runs with containers already up: the schema
  // gate, port discovery, kcadm, the realm mutation, seeding and the token
  // grant. A throw in any of them left `stack` unassigned, so afterAll's
  // teardownStack(stack) optional-chained to nothing and ten containers AND
  // their volumes survived -- and the next run died in parseSeedOutput with
  // "apikey already existed", pointing nowhere near the original failure.
  // src/cli/main.ts already documents this hazard; the path CI takes was
  // the one without the guard.
  try {
    return await seedBootedStack(provider, resolved, target, targetId, digests, opts);
  } catch (err) {
    await provider.down().catch(() => {
      // The original failure is the one worth reporting. A teardown that
      // also fails must not replace it.
    });
    throw err;
  }
}

async function seedBootedStack(
  provider: ComposeProvider,
  resolved: Awaited<ReturnType<typeof resolveTarget>>,
  target: TargetSchemas,
  targetId: string,
  digests: Record<string, string>,
  opts: { http?: typeof fetch; name?: string },
): Promise<BootedStack> {
  const env = await provider.up();
  const stackEnv = buildStackEnv(resolved);

  const admin = await createKcadmAdmin((svc, cmd) => provider.exec(svc, cmd), {
    username: stackEnv.KC_BOOTSTRAP_ADMIN_USERNAME!,
    password: stackEnv.KC_BOOTSTRAP_ADMIN_PASSWORD!,
  });
  const seeded = await seedIdentities(
    { realm: stackEnv.KEYCLOAK_REALM! },
    {
      runTool: (cmd) => provider.runTool(cmd),
      admin,
      obtainToken: (user) =>
        obtainUserToken(
          {
            baseUrl: env.endpoints.keycloak,
            realm: stackEnv.KEYCLOAK_REALM!,
            clientId: stackEnv.KEYCLOAK_UI_CLIENT_ID!,
          },
          user,
        ),
    },
  );

  // The harness calls Signals as its own service client, acting for its own
  // network_service org -- not as aggregator-dpg, whose client Signals
  // narrows to QR registration once that is switched on. The org is
  // provisioned here because db:seed:services knows only the product's DPGs.
  const serviceOrg = await provisionServiceOrgAt(env.endpoints.postgresUrl, E2E_CLIENT_ID);
  // One grant now, so a realm or secret problem fails the boot here rather
  // than inside the first journey.
  const serviceTokens = createServiceTokenSource({
    baseUrl: env.endpoints.keycloak,
    realm: stackEnv.KEYCLOAK_REALM!,
    clientId: E2E_CLIENT_ID,
    clientSecret: E2E_CLIENT_SECRET,
  });
  await serviceTokens.token();

  const seed = seedFromEnv(process.env);
  // A coordinator of an aggregator org, signed in to the portal client as a
  // browser login would leave them. Their token goes to Signals the way
  // aggregator-dpg forwards it.
  const coordinator = await seedCoordinator(
    {
      http: fetch,
      signalsApi: env.endpoints.signalsApi,
      serviceToken: serviceTokens.token,
      serviceOrgId: serviceOrg.orgId,
      admin,
      realm: stackEnv.KEYCLOAK_REALM!,
    },
    {
      // From the run's seed, so the org is named after the run. Every run
      // boots its own stack, so the coordinator's realm user is always new.
      slug: `journey-agg-${seed.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`,
      domains: target.domains,
    },
  );
  const coordinatorTokens = createServiceTokenSource({
    baseUrl: env.endpoints.keycloak,
    realm: stackEnv.KEYCLOAK_REALM!,
    clientId: AGGREGATOR_PORTAL_CLIENT_ID,
    clientSecret: stackEnv.AGGREGATOR_PORTAL_SECRET!,
    user: { username: coordinator.username, password: coordinator.password },
  });
  await coordinatorTokens.token();

  // signals-api's own key for calling signals-search. Its value is fixed
  // at boot in stack_env; the row can only exist now, and nothing uses it
  // until the first discover request.
  await grantSearchCallerKey({ exec: (svc, cmd) => provider.exec(svc, cmd) });

  const probe = createIngestProbe({
    redisUrl: env.endpoints.redisUrl,
    postgresUrl: env.endpoints.postgresUrl,
  });
  // Delivered mail, read over Mailpit's API: notification-service sends
  // real SMTP to the stack's mailpit. Nothing here reads its Redis.
  const mail = createMailProbe({ baseUrl: env.endpoints.mailpit });
  // The event types it recorded, from its own database through compose.
  const notificationEvents = createNotificationEvents({
    exec: (svc, cmd) => provider.exec(svc, cmd),
  });
  // Lets a step act AS a participant rather than as the service caller, on
  // the routes that act only for the person `request.user.id` names (consent,
  // guardian, support). The owner routes take a browser session instead.
  const keys = createParticipantKeys({ postgresUrl: env.endpoints.postgresUrl });

  return {
    provider,
    env,
    seeded,
    probe,
    mail,
    notificationEvents,
    keys,
    target,
    targetId,
    digests,
    seed,
    name: opts.name ?? 'journeys',
    stackEnv,
    baseCtx: {
      clients: {},
      http: opts.http ?? fetch,
      endpoints: env.endpoints,
      seeded: seeded as unknown as Record<string, unknown>,
      target,
      probe,
      mail,
      notificationEvents,
      keys,
      auth: {
        serviceToken: serviceTokens.token,
        searchApiKey: seeded.searchApiKey,
        actingOrgId: serviceOrg.orgId,
        coordinator: { token: coordinatorTokens.token, orgId: coordinator.orgId },
        participantToken: seeded.participant.token,
      },
    },
  };
}

/**
 * Capture the logs, then close the probes, then take the stack down.
 *
 * The order is the point. The workflow's triage step runs after this
 * process has exited, so anything it wants from a container is already
 * gone -- the bundle from a failing run held a docker-ps header row and
 * nothing else. A service log is where "did signals-dpg even call
 * /notify" is answered, so it is captured here, while the containers
 * still exist.
 */
export async function teardownStack(stack: BootedStack | undefined): Promise<void> {
  if (stack?.provider) {
    try {
      await mkdir('reports', { recursive: true });
      await writeFile(`reports/compose-logs-${stack.name}.txt`, await stack.provider.logs());
    } catch (err) {
      // Never let capturing evidence be the reason a run fails.
      console.warn('could not capture compose logs:', err);
    }
  }
  await stack?.probe?.close();
  await stack?.keys?.close();
  await stack?.provider?.down();
}
