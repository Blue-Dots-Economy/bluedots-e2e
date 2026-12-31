import { checkCapabilitySlug, checkLabel, type Capability } from './guards.js';
import type { Endpoints } from '../env/compose/ports.js';

/** What a step is handed. State is the only thing that carries between steps. */
export type StepContext = {
  clients: Record<string, unknown>;
  /**
   * Every HTTP call a step makes goes through this, never global fetch.
   * A run wires the recorder in here so the report can show the request and
   * the response behind a failure; it is required rather than optional so a
   * new step cannot quietly opt out of being recorded.
   */
  http: typeof fetch;
  endpoints: Endpoints;
  seeded: Record<string, unknown>;
  state: Record<string, unknown>;
  /**
   * The (dot, instance) this run is testing, resolving its own schemas per
   * domain. A resolver rather than one domain's schema: a step declares
   * which domain it acts as, and the fixture has to come from that domain
   * -- otherwise anything but the hardcoded one sends the wrong fields.
   */
  target?: import('../targets/target_schemas.js').TargetSchemas;
  /** Present only where the environment offers redis + postgres. */
  probe?: import('../awaiters/ingest.js').IngestProbe;
  /**
   * Reads the stack's Mailpit, where notification-service delivers. Present
   * only where the environment offers the mail capability -- a journey
   * asserting a delivered email reports NOT COVERED elsewhere rather than
   * asserting something weaker.
   */
  mail?: import('../awaiters/mail.js').MailProbe;
  /**
   * Reads the event types notification-service recorded. Present where the
   * harness can reach that service's own database (a compose stack).
   */
  notificationEvents?: import('../awaiters/notification_events.js').NotificationEvents;
  /**
   * Mints a credential that authenticates AS a participant. Present only
   * where the environment offers postgres -- a journey where a person acts
   * for themselves on the consent, guardian or support routes cannot be
   * faked with a service credential, so it reports NOT COVERED elsewhere.
   * The owner routes (`/items`, `/actions`) take a browser session instead.
   */
  keys?: import('../env/participant_keys.js').ParticipantKeys;
  auth?: {
    /**
     * A current client-credentials token for the harness's own service
     * client (`E2E_CLIENT_ID`). Ask per request: tokens expire during a run.
     */
    serviceToken: () => Promise<string>;
    /**
     * A coordinator of an aggregator org, signed in to the aggregator
     * portal client. Sent to Signals as aggregator-dpg forwards it: the org
     * comes from the token, and the coordinator's roles from the permission
     * check. Present only where the stack forwards tokens.
     */
    coordinator?: { token: () => Promise<string>; orgId: string };
    /**
     * Every login of the seeded organisations, the coordinator above among
     * them: a second coordinator and the owner of the same organisation, and
     * the coordinator and owner of an organisation under it.
     */
    orgLogins?: import('../seed/coordinator.js').OrgLogins;
    /** A seeded service key; signals-search accepts only `x-api-key`. */
    searchApiKey: string;
    /** The harness's own network_service org, sent as `x-acting-org-id`. */
    actingOrgId: string;
    participantToken: string;
  };
};

export type Step = {
  label: string;
  run: (ctx: StepContext) => Promise<void>;
  /** True only for `custom`, so review and the report can see raw logic. */
  isCustom: boolean;
};

/**
 * A named step. The label declared here IS the line the report prints --
 * nothing is translated at render time, which is what keeps the
 * business-facing report from drifting from what the tests assert.
 */
export function step(spec: {
  label: string;
  run: (ctx: StepContext) => Promise<void>;
}): Step {
  return { ...spec, isCustom: false };
}

/**
 * The escape hatch for a scenario that needs genuine logic.
 *
 * Named and labelled on purpose: dropping to raw code stays visible in the
 * diff and in the report, rather than hidden inside an ordinary step body.
 */
export function custom(spec: {
  label: string;
  run: (ctx: StepContext) => Promise<void>;
}): Step {
  return { ...spec, isCustom: true };
}

export type Journey = {
  id: string;
  title: string;
  capability: Capability;
  /** `(dot, instance)` ids, e.g. `purple_dot` or `blue_dot/ka-dhwd`. */
  targets: string[];
  steps: Step[];
};

/**
 * A scenario is a list of named steps, not a program.
 *
 * The guards run at definition time so a bad label fails in review rather
 * than surfacing months later in an unreadable report.
 */
export function defineJourney(spec: Journey): Journey {
  const title = checkLabel(spec.title);
  if (!title.ok) throw new Error(`${spec.id} title: ${title.reason}`);

  const capability = checkCapabilitySlug(spec.capability);
  if (!capability.ok) throw new Error(`${spec.id} capability: ${capability.reason}`);

  if (spec.targets.length === 0) {
    // A journey with no targets is collected, reported as present, and runs
    // nowhere -- indistinguishable from coverage.
    throw new Error(`${spec.id} declares no target to run against.`);
  }

  for (const s of spec.steps) {
    const label = checkLabel(s.label);
    if (!label.ok) throw new Error(`${spec.id} step: ${label.reason}`);
  }

  return spec;
}

export type StepOutcome = { label: string; ok: boolean; durationMs: number; error?: string };

export type JourneyResult = {
  ok: boolean;
  failedStep?: string;
  trace: StepOutcome[];
  state: Record<string, unknown>;
};

/**
 * Run a journey's steps in order, stopping at the first failure.
 *
 * Continuing past a failure would produce a trace where the interesting line
 * is buried among cascading errors from steps whose preconditions never held.
 */
export async function runJourney(
  journey: Journey,
  ctx: StepContext,
  hooks: { onStep?: (label: string) => void } = {},
): Promise<JourneyResult> {
  const trace: StepOutcome[] = [];

  for (const s of journey.steps) {
    // Before the step runs: requests it makes belong to it, not to the
    // step that happened to run before.
    hooks.onStep?.(s.label);
    const started = Date.now();
    try {
      await s.run(ctx);
      trace.push({ label: s.label, ok: true, durationMs: Date.now() - started });
    } catch (err: unknown) {
      trace.push({
        label: s.label,
        ok: false,
        durationMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      });
      return { ok: false, failedStep: s.label, trace, state: ctx.state };
    }
  }

  return { ok: true, trace, state: ctx.state };
}
