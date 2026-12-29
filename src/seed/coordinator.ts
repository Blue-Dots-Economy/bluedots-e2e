import { randomUUID } from 'node:crypto';
import type { KeycloakAdmin } from '../env/keycloak_setup.js';
import { AGGREGATOR_DB, DID_HOST, SUNBIRD_URL } from '../env/compose/stack_env.js';
import { createServiceTokenSource } from './token.js';

const COORDINATOR = {
  username: 'journey-coordinator',
  email: 'journey-coordinator@bluedots.test',
  name: 'Journey Coordinator',
  slug: 'journey-coordinator',
};
const OWNER_EMAIL = 'journey-owner@bluedots.test';

/** The role the stub permission check grants profile onboarding, view and reveal to. */
export const COORDINATOR_ROLE = 'coordinator';

export type CoordinatorSeed = {
  /** The coordinator's own Signals org, which onboards the profiles it can verify. */
  signalsOrgId: string;
  /** A current coordinator token from the aggregator-portal client. */
  token: () => Promise<string>;
};

export type CoordinatorDeps = {
  exec: (service: string, command: readonly string[]) => Promise<string>;
  admin: KeycloakAdmin;
  http: typeof fetch;
  realm: string;
  domain: string;
  signals: { baseUrl: string; token: () => Promise<string>; actingOrgId: string };
  keycloak: { baseUrl: string; clientId: string; clientSecret: string };
};

/** The did:web DID Sunbird RC gives an organisation on this stack. */
export function organisationDid(orgId: string): string {
  return `did:web:${DID_HOST.replace(':', '%3A')}:${orgId}`;
}

/**
 * The SQL that creates a coordinator in an active aggregator organisation.
 *
 * @returns One row, `<organisation id>|<coordinator user id>`.
 */
export function coordinatorSql(domain: string): string {
  const literal = (v: string) => `'${v.replaceAll("'", "''")}'`;
  return `WITH oc AS (
  INSERT INTO contact (id, email, name)
  VALUES (contact_id_of(${literal(OWNER_EMAIL)}, NULL), ${literal(OWNER_EMAIL)}, 'Journey Owner')
  RETURNING id),
ou AS (
  INSERT INTO users (user_type, contact_id, status, profile, created_by, updated_by)
  SELECT 'admin', oc.id, NULL, NULL, 'journey', 'journey' FROM oc
  RETURNING id),
org AS (
  INSERT INTO organisations (slug, name, org_type, parent_id, org_owner, status)
  SELECT 'journey-org', 'Journey Organisation', 'aggregator',
         (SELECT id FROM organisations WHERE org_type = 'network_facilitator'), ou.id, 'active'
  FROM ou
  RETURNING id),
cc AS (
  INSERT INTO contact (id, email, name)
  VALUES (contact_id_of(${literal(COORDINATOR.email)}, NULL), ${literal(COORDINATOR.email)}, ${literal(COORDINATOR.name)})
  RETURNING id),
cu AS (
  INSERT INTO users (user_type, contact_id, org_id, status, signalstack_org_slug,
                     signalstack_org_name, serves, profile, created_by, updated_by)
  SELECT 'coordinator', cc.id, org.id, 'active', ${literal(COORDINATOR.slug)},
         ${literal(COORDINATOR.name)}, ARRAY[${literal(domain)}], '{}'::jsonb, 'journey', 'journey'
  FROM cc, org
  RETURNING id)
SELECT org.id || '|' || cu.id FROM org, cu;`;
}

const DID_GENERATE = [
  'const [url, body] = process.argv.slice(1);',
  "fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body })",
  '.then(async (r) => { const t = await r.text(); if (!r.ok) { console.error(r.status, t); process.exit(1); } })',
  '.catch((e) => { console.error(String(e)); process.exit(1); });',
].join('');

/**
 * Create the coordinator a verification journey acts as: an active organisation and
 * coordinator in aggregator-dpg, its own Signals org, its Keycloak login, and the
 * organisation's DID in Sunbird RC.
 *
 * @throws Error naming the step that failed.
 */
export async function seedCoordinator(deps: CoordinatorDeps): Promise<CoordinatorSeed> {
  const psql = (sql: string) =>
    deps.exec('postgres', [
      'psql', '-U', 'postgres', '-d', AGGREGATOR_DB, '-v', 'ON_ERROR_STOP=1', '-tAc', sql,
    ]);

  const row = (await psql(coordinatorSql(deps.domain))).trim();
  const [orgId, userId] = row.split('|');
  if (!orgId || !userId) {
    throw new Error(`SEED_FAILED: the coordinator insert returned ${JSON.stringify(row)}`);
  }

  const res = await deps.http(`${deps.signals.baseUrl}/api/v1/admin/aggregator/upsert`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${await deps.signals.token()}`,
      'x-acting-org-id': deps.signals.actingOrgId,
    },
    body: JSON.stringify({
      external_id: userId,
      name: COORDINATOR.name,
      slug: COORDINATOR.slug,
      domains: [deps.domain],
    }),
  });
  if (!res.ok) {
    throw new Error(`SEED_FAILED: Signals aggregator upsert ${res.status} ${await res.text()}`);
  }
  const { org_id: signalsOrgId } = (await res.json()) as { org_id?: string };
  if (!signalsOrgId) throw new Error('SEED_FAILED: the Signals aggregator upsert returned no org_id');
  await psql(`UPDATE users SET signalstack_org_id = '${signalsOrgId.replaceAll("'", "''")}' WHERE id = '${userId}'`);

  const keycloakId = await deps.admin.createUser(deps.realm, {
    username: COORDINATOR.username,
    email: COORDINATOR.email,
    firstName: 'Journey',
    lastName: 'Coordinator',
    attributes: {
      user_id: userId,
      decision_made: 'approved',
      aggregator_type: deps.domain,
      signalstack_org_id: signalsOrgId,
      roles: [COORDINATOR_ROLE],
    },
  });
  const password = randomUUID();
  await deps.admin.setPassword(deps.realm, keycloakId, password);

  const did = organisationDid(orgId);
  await deps.exec('aggregator-api', [
    'node', '-e', DID_GENERATE,
    `${SUNBIRD_URL}/did/generate`,
    JSON.stringify({
      content: [{ method: 'web', id: did, alsoKnownAs: [`bluedots-org:${orgId}`], services: [] }],
    }),
  ]);

  const { token } = createServiceTokenSource(
    {
      baseUrl: deps.keycloak.baseUrl,
      realm: deps.realm,
      clientId: deps.keycloak.clientId,
      clientSecret: deps.keycloak.clientSecret,
      user: { username: COORDINATOR.username, password },
    },
    deps.http,
  );
  await token();

  return { signalsOrgId, token };
}
