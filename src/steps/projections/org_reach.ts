import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext, requireState } from '../../journey/state.js';
import type { OrgLogin } from '../../seed/coordinator.js';
import { LOGIN_NAMES, orgLogin } from '../actors/org_login.js';

/**
 * What a login reaches, by the names the journey gave its profiles.
 *
 * `sees` must name at least one: a login that reaches nothing at all would
 * otherwise pass every "does not see" check.
 */
type Reach = { by: OrgLogin; sees: readonly [string, ...string[]]; notSees?: readonly string[] };

const PAGE = 100;

/** A profile this journey created, by the name it was given. */
export function profileNamed(ctx: StepContext, name: string) {
  const profile = requireState(ctx.state, 'profiles')[name];
  if (!profile) throw new Error(`STEP_FAILED: this journey created no "${name}".`);
  return profile;
}

const reachLabel = (spec: Reach, what: string) => {
  const names = (list: readonly string[]) => list.map((n) => `the ${n}`).join(' and ');
  const not = spec.notSees?.length ? ` and not ${names(spec.notSees)}` : '';
  return `${LOGIN_NAMES[spec.by]} sees ${what}${names(spec.sees)}${not}`;
};

type Answer = { status: number; raw: string; body: Record<string, unknown> };

async function read(ctx: StepContext, login: OrgLogin, url: string): Promise<Answer> {
  const res = await ctx.http(url, {
    headers: { authorization: `Bearer ${await orgLogin(ctx, login).token()}` },
  });
  const raw = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // Left empty: the raw text goes into the failure.
  }
  return { status: res.status, raw, body };
}

/** The refusal must be exactly this one: a 503 or a 403 would hide the record too, for another reason. */
function assertRefused(who: string, what: string, got: Answer, code: unknown, want: string): void {
  if (got.status === 404 && code === want) return;
  throw new Error(`STEP_FAILED: ${who} asking for ${what} should get 404 ${want}, got ${got.status} ${got.raw}`);
}

/** Exactly the seen ids, of all those named, are in the list. */
function assertListed(who: string, what: string, listed: readonly unknown[], sees: string[], notSees: string[]): void {
  const missing = sees.filter((id) => !listed.includes(id));
  const leaked = notSees.filter((id) => listed.includes(id));
  if (missing.length === 0 && leaked.length === 0) return;
  throw new Error(
    `STEP_FAILED: ${who}'s list of ${what} should hold [${sees.join(', ')}] and not ` +
      `[${notSees.join(', ')}]. Missing: [${missing.join(', ')}]. Wrongly listed: [${leaked.join(', ')}].`,
  );
}

const rows = (got: Answer) => (Array.isArray(got.body.data) ? (got.body.data as Record<string, unknown>[]) : []);

/**
 * Which profiles a login reaches in Signals, with its own token forwarded the
 * way aggregator-dpg forwards it: the list by id holds exactly the seen ones,
 * each seen one opens, and each other one answers 404 item_not_found.
 *
 * The harness forwards the token itself, and seeding wrote the owner's org_id
 * on the login, so this proves Signals' access rules, not the portal's screens.
 */
export const expectProfilesReached = (spec: Reach) =>
  step({
    label: reachLabel(spec, ''),
    run: async (ctx: StepContext) => {
      const who = LOGIN_NAMES[spec.by];
      const items = `${ctx.endpoints.signalsApi}/api/v1/items`;
      const idOf = (name: string) => profileNamed(ctx, name).key.id;
      const sees = spec.sees.map(idOf);
      const notSees = (spec.notSees ?? []).map(idOf);

      const list = await read(ctx, spec.by, `${items}?${new URLSearchParams({ item_id: [...sees, ...notSees].join(',') })}`);
      if (list.status !== 200) throw new Error(`STEP_FAILED: ${who} listing profiles got ${list.status} ${list.raw}`);
      assertListed(who, 'profiles', rows(list).map((r) => r.item_id), sees, notSees);

      for (const id of sees) {
        const got = await read(ctx, spec.by, `${items}/${encodeURIComponent(id)}`);
        if (got.status !== 200 || got.body.item_id !== id) {
          throw new Error(`STEP_FAILED: ${who} should open profile ${id}, got ${got.status} ${got.raw}`);
        }
      }
      for (const id of notSees) {
        const got = await read(ctx, spec.by, `${items}/${encodeURIComponent(id)}`);
        assertRefused(who, `profile ${id}`, got, got.body.code, 'item_not_found');
      }
    },
  });

/**
 * The same for the connections those profiles asked for, and their events.
 * A connection carries no owner of its own, so its reach must follow the
 * profile: also asked for by profile, which answers 404 item_not_found.
 */
export const expectConnectionsReached = (spec: Reach) =>
  step({
    label: reachLabel(spec, 'the connections of '),
    run: async (ctx: StepContext) => {
      const who = LOGIN_NAMES[spec.by];
      const actions = `${ctx.endpoints.signalsApi}/api/v1/actions`;
      const connections = requireState(ctx.state, 'connections');
      const idOf = (name: string) => {
        const id = connections[name];
        if (!id) throw new Error(`STEP_FAILED: the "${name}" asked for no connection in this journey.`);
        return id;
      };
      const sees = spec.sees.map(idOf);
      const notSees = (spec.notSees ?? []).map(idOf);

      const list = await read(ctx, spec.by, `${actions}?${new URLSearchParams({ limit: String(PAGE) })}`);
      if (list.status !== 200) throw new Error(`STEP_FAILED: ${who} listing connections got ${list.status} ${list.raw}`);
      if (list.body.next_cursor) {
        throw new Error(`STEP_FAILED: ${who} has more than ${PAGE} connections, so an absence cannot be shown.`);
      }
      assertListed(who, 'connections', rows(list).map((r) => r.action_id), sees, notSees);

      for (const id of sees) {
        const got = await read(ctx, spec.by, `${actions}/${encodeURIComponent(id)}?include=events`);
        const events = got.body.events;
        if (got.status !== 200 || got.body.action_id !== id || !Array.isArray(events) || events.length === 0) {
          throw new Error(`STEP_FAILED: ${who} should open connection ${id} with its events, got ${got.status} ${got.raw}`);
        }
      }
      for (const name of spec.notSees ?? []) {
        const byId = await read(ctx, spec.by, `${actions}/${encodeURIComponent(idOf(name))}?include=events`);
        assertRefused(who, `connection ${idOf(name)}`, byId, byId.body.code, 'action_not_found');
        const { id } = profileNamed(ctx, name).key;
        const byProfile = await read(ctx, spec.by, `${actions}?${new URLSearchParams({ item_id: id })}`);
        assertRefused(who, `the connections of profile ${id}`, byProfile, byProfile.body.code, 'item_not_found');
      }
    },
  });

/**
 * The same through aggregator-api, which calls Signals as a service and names
 * the coordinator in a header instead of forwarding the token. The
 * verification screen of a colleague's profile is 404 there too.
 */
export const expectVerificationReached = (spec: Reach) =>
  step({
    label: reachLabel(spec, 'the verification screen of '),
    run: async (ctx: StepContext) => {
      const who = LOGIN_NAMES[spec.by];
      const api = requireContext(ctx.endpoints.aggregatorApi, 'aggregator-api');
      const screen = async (name: string) => {
        const { id } = profileNamed(ctx, name).key;
        return { id, got: await read(ctx, spec.by, `${api}/v1/participants/${encodeURIComponent(id)}/verification`) };
      };
      for (const name of spec.sees) {
        const { id, got } = await screen(name);
        if (got.status !== 200 || got.body.item_id !== id) {
          throw new Error(`STEP_FAILED: ${who} should open the verification screen of ${id}, got ${got.status} ${got.raw}`);
        }
      }
      for (const name of spec.notSees ?? []) {
        const { id, got } = await screen(name);
        const error = got.body.error as { code?: string } | undefined;
        assertRefused(who, `the verification screen of ${id}`, got, error?.code, 'NOT_FOUND');
      }
    },
  });
