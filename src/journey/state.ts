import type { Baseline, ItemKey } from '../awaiters/ingest.js';

/**
 * What steps hand each other.
 *
 * Typed rather than a bag of unknowns: steps compose freely, so a scenario
 * can legitimately be written in an order where a precondition is missing,
 * and that has to fail with a sentence rather than "cannot read property of
 * undefined" three frames inside an awaiter.
 */
export type JourneyState = {
  itemKey?: ItemKey;
  itemState?: Record<string, unknown>;
  /**
   * Every profile this journey created, by the domain it was created as, or
   * by the name a journey with several in one domain gave it.
   *
   * An action needs two: blue_dot's `apply` runs seeker -> provider, so a
   * scenario creates both and each step has to be able to name which one it
   * means. itemKey stays the most recent, so every single-profile journey
   * is unaffected.
   */
  profiles?: Record<
    string,
    { key: ItemKey; itemState: Record<string, unknown>; email: string; userId: string }
  >;
  /**
   * Accounts created WITHOUT a profile, by the domain they were registered
   * for. The self-service create needs a person who exists and owns nothing
   * yet; `profiles` is for people who already have one.
   */
  accounts?: Record<string, { userId: string; email: string }>;
  /**
   * People a coordinator onboarded for their aggregator org, by domain: the
   * account `/accounts` found or created, the contact it was found by, and
   * the profile the org then holds. Kept apart from `profiles`, which are
   * created through the service upsert.
   */
  held?: Record<
    string,
    {
      accountId: string;
      phone: string;
      email: string;
      item?: { id: string; itemState: Record<string, unknown> };
    }
  >;
  /** The action a step performed, for the step that resolves it. */
  actionId?: string;
  /** Every action performed, by the profile that asked. */
  connections?: Record<string, string>;
  /** Who signed themselves up, for the step that checks they are known. */
  signedUp?: {
    email: string;
    domain: string;
    /** Known once they have logged in: the local user row exists only from then. */
    userId?: string;
  };
  /**
   * The guardian sign-off body that was answered with a code. The code is
   * bound to the body, so the sign-off sends exactly this again.
   */
  guardianSignOff?: { item_id: string; network: string; statements: { category: string; version: number }[] };
  /** The reference a support submission was answered with. */
  supportReference?: string;
  verificationFields?: string[];
  optionalVerificationFields?: string[];
  /** The required detail whose tick the coordinator removed. */
  revokedField?: string;
  /** The verified detail the participant changed. */
  editedField?: string;
  /** The coordinator's last verify save, as sent and as answered. */
  lastSave?: { etag: string; idempotencyKey: string; body: string; response: string };
  /** The ETag of a verification screen the coordinator left open. */
  openScreenEtag?: string;
  /**
   * Mailpit as it stood before the triggering step.
   *
   * Seeding and earlier steps send mail of their own, so "a message
   * arrived" proves nothing -- only one absent from this baseline was
   * caused by the step.
   */
  mailBaseline?: import('../awaiters/mail.js').MailBaseline;
  /**
   * Browser sessions of people who acted as themselves, by email, so a
   * person logs in once per journey however many steps act as them.
   */
  sessions?: Record<string, { userId: string; headers: Record<string, string> }>;
  baseline?: Baseline;
  seed?: string;
};

/** Which step records each key, so a failure can name the one that is missing. */
const PROVIDED_BY: Record<keyof JourneyState, string> = {
  itemKey: 'createProfile',
  itemState: 'createProfile',
  baseline: 'createProfile',
  profiles: 'createProfile',
  accounts: 'registerAccount',
  actionId: 'applyTo',
  connections: 'applyTo',
  signedUp: 'signUp',
  guardianSignOff: 'askToSignOffTheWardProfile',
  supportReference: 'submitSupportRequest',
  verificationFields: 'verifyProfile',
  optionalVerificationFields: 'a verify save',
  revokedField: 'removeTick',
  editedField: 'editVerifiedField',
  lastSave: 'a verify save',
  openScreenEtag: 'openVerificationScreen',
  mailBaseline: 'the step that triggers the email',
  sessions: 'the first step that acts as that person',
  held: 'onboardAsCoordinator',
  seed: 'the run',
};

export function requireState<K extends keyof JourneyState>(
  state: JourneyState,
  key: K,
): NonNullable<JourneyState[K]> {
  const value = state[key];
  if (value === undefined) {
    throw new Error(
      `STEP_FAILED: this step needs "${key}", which ${PROVIDED_BY[key]} records. ` +
        `Check the step order in the scenario.`,
    );
  }
  return value as NonNullable<JourneyState[K]>;
}

/**
 * Read something the ENVIRONMENT provides, as opposed to a previous step.
 *
 * A missing probe means the environment lacks the redis/postgres
 * capabilities, not that the scenario is mis-ordered, so it gets its own
 * message.
 */
export function requireContext<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new Error(
      `STEP_FAILED: this step needs ${what}, which this environment does not provide.`,
    );
  }
  return value;
}
