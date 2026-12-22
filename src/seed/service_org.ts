import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { Query } from '../env/participant_keys.js';

/**
 * Provision a network_service org for a Keycloak service client, the way
 * Signals' `db:seed:services` does for the DPGs it knows: an org whose slug
 * is the client id, a service account with no contact, its keycloak
 * identity row and a `service` membership. `resolveServiceAccountForClient`
 * finds the account through exactly that slug and membership.
 *
 * The seed's list of services is fixed, and the harness is not on it, so the
 * harness writes the same rows itself. One statement, so a half-provisioned
 * org cannot be left behind; it runs against a freshly booted stack, and an
 * org already holding the slug is refused rather than adopted.
 */
export async function provisionServiceOrg(
  query: Query,
  slug: string,
): Promise<{ orgId: string; userId: string }> {
  const orgId = `org_${randomUUID()}`;
  const userId = randomUUID();
  const actor = `service:${slug}`;
  const res = await query<{ org_id: string }>(
    `WITH o AS (
       INSERT INTO organization (id, slug, name, type, created_at)
       VALUES ($1, $2, $3, 'network_service', now())
       RETURNING id
     ), u AS (
       INSERT INTO users (id, account_type, created_by, updated_by)
       VALUES ($4::uuid, 'service', $5, $5)
       RETURNING id
     ), i AS (
       INSERT INTO user_identities (provider, subject, user_id, created_by)
       SELECT 'keycloak', $4, u.id, $5 FROM u
     ), m AS (
       INSERT INTO member (id, organization_id, user_id, role, created_at)
       SELECT $6, o.id, u.id, 'service', now() FROM o, u
     )
     SELECT id AS org_id FROM o`,
    [orgId, slug, `${slug} (network service)`, userId, actor, `mem_${randomUUID()}`],
  );
  if (res.rows[0]?.org_id !== orgId) {
    throw new Error(`SEED_FAILED: the ${slug} service org was not written`);
  }
  return { orgId, userId };
}

/** `provisionServiceOrg` over its own short-lived connection. */
export async function provisionServiceOrgAt(
  postgresUrl: string,
  slug: string,
): Promise<{ orgId: string; userId: string }> {
  const pg = new Client({ connectionString: postgresUrl });
  await pg.connect();
  try {
    return await provisionServiceOrg(
      async (sql, params) => {
        const r = await pg.query(sql, params);
        return { rowCount: r.rowCount ?? 0, rows: r.rows };
      },
      slug,
    );
  } finally {
    await pg.end();
  }
}
