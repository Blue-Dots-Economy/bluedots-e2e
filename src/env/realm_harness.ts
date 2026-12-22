import { E2E_CLIENT_ID } from './compose/stack_env.js';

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

  return { realm, mutations };
}
