import type { ResolvedTarget } from '../../targets/target_discovery.js';
import { SEARCH_CALLER_API_KEY } from '../../seed/search_api_key.js';

/**
 * Fixed, non-secret values. The stack is booted fresh per run and is not
 * reachable outside the compose network, so these are deliberately constant:
 * a run must be reproducible, and rotating them would only make failures
 * harder to compare.
 */
const TEST_SECRETS = {
  POSTGRES_PASSWORD: 'journey-postgres-pw',
  REDIS_PASSWORD: 'journey-redis-pw',
  AUTH_SECRET: 'journey-auth-secret',
  // Base64-encoded 32 bytes, as SIGNALS_PII_KEY requires.
  SIGNALS_PII_KEY: Buffer.alloc(32, 7).toString('base64'),
  INSTANCE_SHARED_SECRET: 'journey-instance-shared-secret-32ch',
  KC_BOOTSTRAP_ADMIN_USERNAME: 'admin',
  KC_BOOTSTRAP_ADMIN_PASSWORD: 'admin',
  VERIFICATION_HASH_KEY: Buffer.alloc(32, 9).toString('base64'),
  VAULT_DEV_ROOT_TOKEN: 'journey-vault-root-token',
  APPROVAL_TOKEN_SECRET: 'journey-approval-token-secret-32-chars',
  // notification-service hashes recipients with it in delivery records.
  NS_RECIPIENT_HASH_KEY: 'journey-recipient-hash-key-32-characters',
} as const;

/**
 * Deadline-shaping. These exist so the stack cannot hide a broken ingest
 * spine behind a background repair, and so failures surface inside a run
 * rather than after it.
 */
const TIMING = {
  // The reconciliation sweep indexes any items row missing from item_search
  // straight from Postgres (default every 60s). Left on, a journey passes
  // whether or not the event ever crossed the stream. Pushed far past any
  // journey deadline so only the stream can satisfy an assertion.
  SWEEP_INTERVAL_MS: '3600000',
  // result_cache caches empty results too (default 45s), which would turn a
  // polling search awaiter into a 45s flake.
  CACHE_TTL_SECONDS: '0',
  // XAUTOCLAIM redelivery is gated on this (default 60s), putting DLQ
  // escalation four minutes out and beyond any sane deadline.
  PEL_MIN_IDLE_MS: '5000',
} as const;

/**
 * The issuer signals-api validates, and therefore the one keycloak must
 * mint. Exported so the overlay pins KC_HOSTNAME to the same value: the
 * published host port is ephemeral, and the two drifting apart 401s every
 * token at first use.
 */
export const KEYCLOAK_ISSUER = 'http://localhost:8080';

/**
 * aggregator-dpg's Keycloak client and its fixed test secret. The harness
 * does not call Signals with it: Signals pairs it with forwarded coordinator
 * tokens, and narrows it to QR registration once that is switched on.
 */
export const AGGREGATOR_CLIENT_ID = 'aggregator-dpg';
export const AGGREGATOR_CLIENT_SECRET = 'journey-signalstack-secret';

/**
 * The harness's own service client, and its fixed test secret. Every
 * service call a journey makes (the `/admin/participant` upsert, lifecycle
 * changes) goes through it, acting for the harness's own network_service
 * org, so no step borrows another DPG's identity. Added to the realm by
 * `addHarnessAccess`; its org is provisioned by `provisionServiceOrg`.
 */
export const E2E_CLIENT_ID = 'bluedots-e2e';
export const E2E_CLIENT_SECRET = 'journey-e2e-service-secret';

/**
 * The aggregator portal's user client: a coordinator logs in through it, and
 * aggregator-dpg forwards that coordinator's token to Signals. Its secret is
 * the AGGREGATOR_PORTAL_SECRET render-realm.sh writes into the realm.
 */
export const AGGREGATOR_PORTAL_CLIENT_ID = 'aggregator-portal';

/** Signals' own Keycloak client; OPA fetches the permission bundle as it. */
export const SIGNALS_API_CLIENT_ID = 'signals-api';
export const OPA_PORT = 8181;
export const OPA_URL = `http://opa:${OPA_PORT}`;

/**
 * The one HMAC key in notification-service's internal-secrets.json.
 *
 * NS refuses to boot without INTERNAL_SECRETS_JSON, so the file is still
 * generated. Nothing in the stack signs with it: signals-api authenticates
 * with its Keycloak client's bearer token. A fixed test value like the rest.
 */
export const NOTIFICATION_KEY_ID = 'signals-dpg';
export const NOTIFICATION_SECRET = 'journey-notification-secret';

/**
 * The origins signals-dpg puts in its redirects. Fixed by the base compose
 * (API_DOMAIN plus API_PORT, and the UI the API's CORS list names), and
 * published on no host port here: a step that follows those redirects, as
 * the browser login does, rewrites them to the ports it discovered.
 */
export const PUBLIC_UI_URL = 'http://localhost:5173';
export const PUBLIC_API_URL = 'http://localhost:2742';

/** The host every organisation's did:web DID names; Sunbird RC serves it as WEB_DID_BASE_URL. */
export const DID_HOST = 'localhost:3332';
export const SUNBIRD_URL = 'http://sunbird-identity:3332';
export const AGGREGATOR_PORT = 4000;
/** The databases aggregator-api and Sunbird RC each migrate on their own. */
export const AGGREGATOR_DB = 'aggregator';
export const IDENTITY_DB = 'identity';

/** The realm every service in the stack shares. */
export const KEYCLOAK_REALM = 'bluedots';
/** Internal to the compose network; nothing publishes it. */
export const NOTIFICATION_PORT = 3001;

export function buildStackEnv(target: ResolvedTarget): Record<string, string> {
  return {
    ...TEST_SECRETS,
    ...TIMING,

    INSTANCE_NAME: `journey-${target.dot}${target.instance ? `-${target.instance}` : ''}`,
    INSTANCE_ENV: 'development',

    // Derived from the resolved config, never hand-written: signals-dpg 4xxs
    // a create for an unserved domain, and an instance can declare domains
    // the dot-level config does not.
    SERVED_DOMAINS: target.servedDomains,

    // AUTH_PROVIDER defaults to 'betterauth', which keeps every Keycloak path
    // dormant and the KEYCLOAK_* values inert.
    AUTH_PROVIDER: 'keycloak',
    // Defaults to 'gated', which answers SELF_SIGNUP_DISABLED and makes the
    // self-service path untestable. An instance that serves the public runs
    // it allowed, so that is what the suite verifies; a journey for the
    // gated refusal would need its own stack, like the negative control.
    SELF_SIGNUP_MODE: 'allowed',
    // iss derives from the PUBLIC url; the internal one is the compose
    // service name. Collapsing them fails every token.
    KEYCLOAK_BASE_URL: KEYCLOAK_ISSUER,
    KEYCLOAK_INTERNAL_BASE_URL: 'http://keycloak:8080',
    KEYCLOAK_REALM,
    KEYCLOAK_UI_CLIENT_ID: 'signals-ui',
    PUBLIC_BASE_URL: PUBLIC_UI_URL,

    // aggregator-dpg's render-realm.sh substitutes 19 placeholders and fails
    // hard on five of them. The realm is booted fresh per run and is not
    // reachable outside the compose network, so these are fixed test values.
    AGGREGATOR_API_SECRET: 'journey-aggregator-api-secret',
    AGGREGATOR_PORTAL_SECRET: 'journey-aggregator-portal-secret',
    AGGREGATOR_BFF_SECRET: 'journey-aggregator-bff-secret',
    CAMPAIGN_MANAGER_SECRET: 'journey-campaign-manager-secret',
    // Rendered into the aggregator-dpg client. render-realm.sh needs it set.
    SIGNALSTACK_CLIENT_SECRET: AGGREGATOR_CLIENT_SECRET,
    // Clients Signals accepts client-credentials tokens from. Each must match
    // an organization.slug: db:seed:services creates aggregator-dpg's, and the
    // harness provisions its own. Unlisted, a client's token is read as a
    // human's and refused.
    KEYCLOAK_SERVICE_CLIENT_IDS: `${AGGREGATOR_CLIENT_ID},${E2E_CLIENT_ID}`,
    // A coordinator's portal token, forwarded by aggregator-dpg, runs as
    // aggregator-dpg's service account for the coordinator's org.
    KEYCLOAK_FORWARDED_CLIENTS: `${AGGREGATOR_PORTAL_CLIENT_ID}:${AGGREGATOR_CLIENT_ID}`,
    // Who may hand a profile to another coordinator. In a deployment only
    // aggregator-dpg; here the harness makes that call as itself.
    CUSTODIAN_MOVE_CLIENT_IDS: `${AGGREGATOR_CLIENT_ID},${E2E_CLIENT_ID}`,
    VOICE_DPG_SIGNALS_SECRET: 'journey-voice-dpg-secret',
    // Rendered into the signals-api client AND read by signals-api itself as
    // KEYCLOAK_API_CLIENT_SECRET. They must be the same value or the service
    // gets 401 invalid_client, which reads like a broken realm rather than
    // two settings drifting apart.
    SIGNALS_API_SECRET: 'journey-signals-api-secret',
    KEYCLOAK_API_CLIENT_SECRET: 'journey-signals-api-secret',

    // Without these the API logs "signals-search is not configured" at
    // level 40 and the discover BFF falls back to a native query, so a
    // browse-feed journey passes without ever crossing into signals-search.
    SIGNALS_SEARCH_URL: 'http://signals-search-api:3100',
    SIGNALS_SEARCH_API_KEY: SEARCH_CALLER_API_KEY,

    // getNotificationClient() needs the endpoint and KEYCLOAK_API_CLIENT_SECRET
    // (above), and resolveNotifierConfig() also needs a URL source. Each
    // returns null WITHOUT LOGGING when anything is missing, so the whole
    // pipeline disables itself in silence. The sender identity is
    // notification-service's own config, set in the overlay.
    NOTIFICATION_SERVICE_ENDPOINT: `http://notification-service:${NOTIFICATION_PORT}`,
    FRONTEND_BASE_URL: PUBLIC_UI_URL,
    // Where a support request goes. signals-dpg sends to the first address
    // and copies the rest plus SUPPORT_CC_EMAIL, so two addresses here make
    // that split observable. Without SUPPORT_EMAIL the route answers 503.
    SUPPORT_EMAIL: 'support@bluedots.test,ops@bluedots.test',
    SUPPORT_CC_EMAIL: 'cc@bluedots.test',

    // signals-search: one image for api and worker, sharing signals-dpg's
    // database. EMBEDDING_DIM must equal item_search.embedding's vector(1024)
    // or the worker refuses to start.
    EMBEDDING_DIM: '1024',
    EMBEDDING_MODEL: 'BAAI/bge-m3',
    RERANK_DEFAULT: 'false',
    // item_search's DDL belongs to signals-dpg and is applied by the
    // bootstrap one-shot. envBool accepts only true|false|1|0.
    RUN_MIGRATIONS: 'false',

    VERIFICATION_DID_HOST: DID_HOST,
    VERIFICATION_DID_FETCH_BASE_URL: SUNBIRD_URL,
  };
}

export function renderEnvFile(env: Record<string, string>): string {
  return (
    Object.entries(env)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n'
  );
}
