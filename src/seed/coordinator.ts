import { randomUUID } from 'node:crypto';
import type { KeycloakAdmin } from '../env/keycloak_setup.js';
import { AGGREGATOR_DB, DID_HOST, OPA_URL, SUNBIRD_URL } from '../env/compose/stack_env.js';
import { createServiceTokenSource } from './token.js';

/**
 * The logins a journey can act as. Two organisations, one under the other, so
 * a journey can tell "same organisation" from "above" and "below" it.
 */
export type OrgLogin =
  | 'coordinator'
  | 'second_coordinator'
  | 'owner'
  /** The owner's login again, working as that person's own coordinator account. */
  | 'owner_as_coordinator'
  | 'child_coordinator'
  | 'child_owner';

/** Built-in roles of aggregator-dpg's catalogue, which its bundle gives the permission check. */
export const COORDINATOR_ROLE = 'coordinator';
export const OWNER_ROLE = 'org_admin';

type Person = { username: string; email: string; name: string };
type Organisation = {
  slug: string;
  name: string;
  owner: Person & { login: OrgLogin; asCoordinator?: OrgLogin };
  coordinators: readonly (Person & { login: OrgLogin })[];
};

const person = (username: string, name: string): Person => ({
  username,
  name,
  email: `${username}@bluedots.test`,
});

const PARENT: Organisation = {
  slug: 'journey-org',
  name: 'Journey Organisation',
  owner: { login: 'owner', asCoordinator: 'owner_as_coordinator', ...person('journey-owner', 'Journey Owner') },
  coordinators: [
    { login: 'coordinator', ...person('journey-coordinator', 'Journey Coordinator') },
    { login: 'second_coordinator', ...person('journey-second-coordinator', 'Journey Second Coordinator') },
  ],
};

const CHILD: Organisation = {
  slug: 'journey-child-org',
  name: 'Journey Child Organisation',
  owner: { login: 'child_owner', ...person('journey-child-owner', 'Journey Child Owner') },
  coordinators: [
    { login: 'child_coordinator', ...person('journey-child-coordinator', 'Journey Child Coordinator') },
  ],
};

export type OrgLoginAccess = {
  /** A current token for this login from the aggregator-portal client. */
  token: () => Promise<string>;
  /** aggregator-dpg's `organisations.id`, which Signals stores on the profile. */
  orgId: string;
  /** aggregator-dpg's `users.id`; absent for an owner, whose token names no coordinator. */
  coordinatorId?: string;
  /** The token does not say it is for `coordinatorId`, so each call must name it. */
  namesAccount?: true;
};

export type OrgLogins = Record<OrgLogin, OrgLoginAccess>;

export type OrganisationDeps = {
  exec: (service: string, command: readonly string[]) => Promise<string>;
  admin: KeycloakAdmin;
  http: typeof fetch;
  realm: string;
  domain: string;
  keycloak: { baseUrl: string; clientId: string; clientSecret: string };
};

/** The did:web DID Sunbird RC gives an organisation on this stack. */
export function organisationDid(orgId: string): string {
  return `did:web:${DID_HOST.replace(':', '%3A')}:${orgId}`;
}

const literal = (v: string) => `'${v.replaceAll("'", "''")}'`;

/**
 * The SQL that creates an active aggregator organisation and its owner.
 *
 * @param parentId - The organisation above it; the network's own when null.
 * @returns SQL answering one row, the organisation id.
 */
export function organisationSql(org: Pick<Organisation, 'slug' | 'name' | 'owner'>, parentId: string | null): string {
  const { email, name } = org.owner;
  return `WITH oc AS (
  INSERT INTO contact (id, email, name)
  VALUES (contact_id_of(${literal(email)}, NULL), ${literal(email)}, ${literal(name)})
  RETURNING id),
ou AS (
  INSERT INTO users (user_type, contact_id, status, profile, created_by, updated_by)
  SELECT 'admin', oc.id, NULL, NULL, 'journey', 'journey' FROM oc
  RETURNING id)
INSERT INTO organisations (slug, name, org_type, parent_id, org_owner, status)
SELECT ${literal(org.slug)}, ${literal(org.name)}, 'aggregator',
       ${parentId ? `${literal(parentId)}::uuid` : "(SELECT id FROM organisations WHERE org_type = 'network_facilitator')"},
       ou.id, 'active'
FROM ou
RETURNING id;`;
}

/**
 * The SQL that creates an active coordinator in an organisation.
 *
 * @returns SQL answering one row, the coordinator's user id.
 */
export function coordinatorSql(who: Person, orgId: string, domain: string): string {
  return `WITH cc AS (
  INSERT INTO contact (id, email, name)
  VALUES (contact_id_of(${literal(who.email)}, NULL), ${literal(who.email)}, ${literal(who.name)})
  RETURNING id)
INSERT INTO users (user_type, contact_id, org_id, status, signalstack_org_slug,
                   signalstack_org_name, serves, profile, created_by, updated_by)
SELECT 'coordinator', cc.id, ${literal(orgId)}::uuid, 'active', ${literal(who.username)},
       ${literal(who.name)}, ARRAY[${literal(domain)}], '{}'::jsonb, 'journey', 'journey'
FROM cc
RETURNING id;`;
}

/**
 * The SQL that creates an organisation owner's own coordinator account, as
 * aggregator-dpg's "Add myself to my team" does: a second users row on the
 * owner's contact, carrying the organisation's name.
 *
 * @returns SQL answering one row, the account's user id.
 */
export function ownAccountSql(org: Pick<Organisation, 'slug'>, orgId: string, domain: string): string {
  return `INSERT INTO users (user_type, contact_id, org_id, status, signalstack_org_slug,
                   signalstack_org_name, serves, profile, created_by, updated_by)
SELECT 'coordinator', owner.contact_id, org.id, 'active', ${literal(`${org.slug}-owner`)},
       org.name, ARRAY[${literal(domain)}], '{}'::jsonb, owner.id::text, owner.id::text
FROM organisations org JOIN users owner ON owner.id = org.org_owner
WHERE org.id = ${literal(orgId)}::uuid
RETURNING id;`;
}

/** The SQL that links both accounts of the account's person to one Keycloak login. */
export function sharedLoginSql(accountId: string, subject: string): string {
  return `INSERT INTO user_identities (user_id, user_type, provider, subject)
SELECT u.id, u.user_type, 'keycloak', ${literal(subject)}
FROM users u JOIN users account ON account.contact_id = u.contact_id
WHERE account.id = ${literal(accountId)}::uuid;`;
}

const DID_GENERATE = [
  'const [url, body] = process.argv.slice(1);',
  "fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body })",
  '.then(async (r) => { const t = await r.text(); if (!r.ok) { console.error(r.status, t); process.exit(1); } })',
  '.catch((e) => { console.error(String(e)); process.exit(1); });',
].join('');

/** Polls the permission check's org tree until it lists every id, or fails after 60 seconds. */
const WAIT_FOR_ORG_TREE = [
  'const [url, ...ids] = process.argv.slice(1);',
  'const until = Date.now() + 60000;',
  "let last = 'no answer';",
  '(async () => {',
  '  while (Date.now() < until) {',
  '    try {',
  '      const tree = (await (await fetch(url)).json()).result ?? {};',
  '      const missing = ids.filter((id) => !tree[id]);',
  '      if (missing.length === 0) return;',
  "      last = 'missing ' + missing.join(', ');",
  '    } catch (e) { last = String(e); }',
  '    await new Promise((r) => setTimeout(r, 500));',
  '  }',
  "  console.error('org tree not loaded: ' + last);",
  '  process.exit(1);',
  '})();',
].join('\n');

/**
 * Create the organisations journeys act for: a parent with an owner and two
 * coordinators, and a child under it with an owner and one coordinator. The
 * parent's owner also has their own coordinator account on the same login. Each
 * is a row in aggregator-dpg's own database and a Keycloak login. Signals
 * needs no copy: the ids it stores are these. Returns once the permission
 * check has loaded an org tree that lists both, since until then it can answer
 * nothing about them.
 *
 * The parent also gets its DID in Sunbird RC, which verification signs with.
 *
 * @throws Error naming the step that failed.
 */
export async function seedOrganisations(deps: OrganisationDeps): Promise<OrgLogins> {
  const psql = (sql: string) =>
    deps.exec('postgres', [
      'psql', '-U', 'postgres', '-d', AGGREGATOR_DB, '-v', 'ON_ERROR_STOP=1', '-qtAc', sql,
    ]);
  const insertedId = async (what: string, sql: string): Promise<string> => {
    const id = (await psql(sql)).trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      throw new Error(`SEED_FAILED: the ${what} insert returned ${JSON.stringify(id)}`);
    }
    return id;
  };

  const logIn = async (who: Person, attributes: Record<string, string | string[]>) => {
    const keycloakId = await deps.admin.createUser(deps.realm, {
      username: who.username,
      email: who.email,
      firstName: 'Journey',
      lastName: who.name.replace(/^Journey /, ''),
      attributes,
    });
    const password = randomUUID();
    await deps.admin.setPassword(deps.realm, keycloakId, password);
    const { token } = createServiceTokenSource(
      {
        baseUrl: deps.keycloak.baseUrl,
        realm: deps.realm,
        clientId: deps.keycloak.clientId,
        clientSecret: deps.keycloak.clientSecret,
        user: { username: who.username, password },
      },
      deps.http,
    );
    // One grant now, so a login problem fails the boot rather than a journey.
    await token();
    return { token, keycloakId };
  };

  const logins: Partial<OrgLogins> = {};
  const create = async (org: Organisation, parentId: string | null): Promise<string> => {
    const orgId = await insertedId(org.slug, organisationSql(org, parentId));
    // No user_id: Signals limits a token that names a coordinator to that
    // coordinator, and gives the whole organisation only to one that names
    // none and carries an owner role.
    const { asCoordinator } = org.owner;
    const accountId = asCoordinator
      ? await insertedId(`${org.slug} owner's account`, ownAccountSql(org, orgId, deps.domain))
      : undefined;
    // The roles of the owner's own account go beside the owner's, tagged with
    // the account, as aggregator-dpg writes them on a login with both.
    const { token, keycloakId } = await logIn(org.owner, {
      org_id: orgId,
      roles: [OWNER_ROLE, ...(accountId ? [`acting:${accountId}:${COORDINATOR_ROLE}`] : [])],
    });
    logins[org.owner.login] = { orgId, token };
    if (asCoordinator && accountId) {
      await psql(sharedLoginSql(accountId, keycloakId));
      logins[asCoordinator] = { orgId, token, coordinatorId: accountId, namesAccount: true };
    }
    for (const who of org.coordinators) {
      const coordinatorId = await insertedId(who.username, coordinatorSql(who, orgId, deps.domain));
      logins[who.login] = {
        orgId,
        coordinatorId,
        token: (
          await logIn(who, {
            user_id: coordinatorId,
            org_id: orgId,
            decision_made: 'approved',
            aggregator_type: deps.domain,
            roles: [COORDINATOR_ROLE],
          })
        ).token,
      };
    }
    return orgId;
  };

  const parentId = await create(PARENT, null);
  const childId = await create(CHILD, parentId);

  await deps.exec('aggregator-api', [
    'node', '-e', DID_GENERATE,
    `${SUNBIRD_URL}/did/generate`,
    JSON.stringify({
      content: [
        { method: 'web', id: organisationDid(parentId), alsoKnownAs: [`bluedots-org:${parentId}`], services: [] },
      ],
    }),
  ]);
  await deps.exec('aggregator-api', [
    'node', '-e', WAIT_FOR_ORG_TREE, `${OPA_URL}/v1/data/org_tree`, parentId, childId,
  ]);

  return logins as OrgLogins;
}
