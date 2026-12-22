import { AGGREGATOR_PORTAL_CLIENT_ID, E2E_CLIENT_ID } from './compose/stack_env.js';

type Realm = Record<string, unknown>;
type Client = { clientId?: string; [k: string]: unknown };

/**
 * Add what the harness itself needs to an imported realm, reporting each
 * change. Separate from `prepareRealm`, which only makes aggregator-dpg's
 * export importable: these are additions the product's realm does not
 * carry, and each one is listed in the run's realm mutations.
 *
 * - the harness's own service client (`E2E_CLIENT_ID`), so no journey
 *   calls Signals as aggregator-dpg.
 * - on the aggregator portal client, the two mappers a forwarded coordinator
 *   token needs: a `signals-api` audience and `signals_acting_orgs` from the
 *   user's `signalstack_org_id` (the token-forwarding design, step A1). The
 *   deployed realm gets them from bluedots-automation; aggregator-dpg's
 *   local export does not carry them yet.
 * - the direct access grant on that client, so a journey can sign a
 *   coordinator in without a browser. The token it gets carries the same
 *   claims a browser login would.
 *
 * An addition the realm already has is left as it is and not reported, so
 * the harness keeps working once the product's realm carries it too.
 */
export function addHarnessAccess(
  input: Realm,
  opts: { e2eClientSecret: string },
): { realm: Realm; mutations: string[] } {
  const realm = structuredClone(input);
  const mutations: string[] = [];
  const clients = (Array.isArray(realm.clients) ? realm.clients : []) as Client[];
  realm.clients = clients;

  if (!clients.some((c) => c.clientId === E2E_CLIENT_ID)) {
    clients.push({
      clientId: E2E_CLIENT_ID,
      name: `${E2E_CLIENT_ID} (journey service caller)`,
      enabled: true,
      publicClient: false,
      clientAuthenticatorType: 'client-secret',
      secret: opts.e2eClientSecret,
      directAccessGrantsEnabled: false,
      standardFlowEnabled: false,
      implicitFlowEnabled: false,
      serviceAccountsEnabled: true,
      attributes: { 'use.refresh.tokens': 'false' },
    });
    mutations.push(`added the ${E2E_CLIENT_ID} service client (the harness's own service caller)`);
  }

  const portal = clients.find((c) => c.clientId === AGGREGATOR_PORTAL_CLIENT_ID);
  if (!portal) {
    throw new Error(`REALM_UNUSABLE: no ${AGGREGATOR_PORTAL_CLIENT_ID} client to forward a coordinator token from`);
  }
  const mappers = (Array.isArray(portal.protocolMappers) ? portal.protocolMappers : []) as {
    name?: string;
    config?: Record<string, string>;
  }[];
  portal.protocolMappers = mappers;
  const hasClaim = (claim: string) => mappers.some((m) => m.config?.['claim.name'] === claim);
  const hasAudience = (aud: string) =>
    mappers.some((m) => m.config?.['included.client.audience'] === aud);

  if (!hasAudience(SIGNALS_API_AUDIENCE)) {
    mappers.push({
      name: 'signals-api-audience',
      protocol: 'openid-connect',
      protocolMapper: 'oidc-audience-mapper',
      config: {
        'included.client.audience': SIGNALS_API_AUDIENCE,
        'id.token.claim': 'false',
        'access.token.claim': 'true',
      },
    } as never);
    mutations.push(`added the ${SIGNALS_API_AUDIENCE} audience to ${AGGREGATOR_PORTAL_CLIENT_ID}`);
  }
  if (!hasClaim(ACTING_ORGS_CLAIM)) {
    mappers.push({
      name: ACTING_ORGS_CLAIM,
      protocol: 'openid-connect',
      protocolMapper: 'oidc-usermodel-attribute-mapper',
      config: {
        'user.attribute': 'signalstack_org_id',
        'claim.name': ACTING_ORGS_CLAIM,
        'jsonType.label': 'String',
        'id.token.claim': 'false',
        'access.token.claim': 'true',
        'userinfo.token.claim': 'false',
        multivalued: 'false',
        'aggregate.attrs': 'false',
      },
    } as never);
    mutations.push(`added the ${ACTING_ORGS_CLAIM} claim to ${AGGREGATOR_PORTAL_CLIENT_ID}`);
  }
  if (portal.directAccessGrantsEnabled !== true) {
    portal.directAccessGrantsEnabled = true;
    mutations.push(`enabled directAccessGrants on ${AGGREGATOR_PORTAL_CLIENT_ID}`);
  }

  return { realm, mutations };
}

/** The audience Signals requires on a forwarded token (KEYCLOAK_API_CLIENT_ID). */
const SIGNALS_API_AUDIENCE = 'signals-api';
/** The claim Signals reads a forwarded coordinator's org from. */
const ACTING_ORGS_CLAIM = 'signals_acting_orgs';
