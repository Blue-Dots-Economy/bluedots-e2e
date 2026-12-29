import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext, requireState } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';
import { journeyEmail } from '../../fixtures/email.js';
import { ADULT_AGE } from '../request_bodies.js';
import { buildItemState, mobileFor } from '../../fixtures/item_state.js';
import { privateFieldsOf } from '../../targets/target_schemas.js';

/**
 * Steps a coordinator takes for their aggregator org, through Signals' own
 * account and item routes.
 *
 * The token is the coordinator's, from the aggregator portal client, sent the
 * way aggregator-dpg forwards it: Signals takes the org from the token (no
 * `x-acting-org-id`), runs the call as aggregator-dpg's service account, and
 * asks the permission check whether the coordinator's roles hold the route's
 * capability. So these steps cover the forwarded path end to end, which the
 * service-caller steps do not.
 */
async function coordinatorHeaders(ctx: StepContext): Promise<Record<string, string>> {
  const auth = requireContext(ctx.auth, 'auth context');
  const coordinator = requireContext(auth.coordinator, 'a coordinator token, forwarded the way aggregator-dpg does');
  return { authorization: `Bearer ${await coordinator.token()}` };
}

/** A problem+json refusal, or the body the route answered with. */
type Problem = { code?: string; detail?: string };

const summarise = (status: number, body: Problem, raw: string) =>
  `${status} ${body.code ?? ''} ${body.detail ?? raw}`.trim();

async function readJson<T>(res: Response): Promise<{ body: T & Problem; raw: string }> {
  const raw = await res.text();
  let body = {} as T & Problem;
  try {
    body = JSON.parse(raw || '{}') as T & Problem;
  } catch {
    // Left empty: the raw text goes into the failure.
  }
  return { body, raw };
}

type HeldItem = { item_id: string; item_network: string; item_domain: string; lifecycle_status: string };
type AccountBody = { account_id?: string; created?: boolean; held_items?: HeldItem[] };

/**
 * The coordinator onboards a new person for their org: `POST /accounts`
 * finds or creates the account by contact (here it must create it), then
 * `POST /items` with that `account_id` creates the profile in the org's
 * custody. Two calls where `/admin/participant` made one, because an account
 * is now its own resource and a second org adds its own profile to it.
 */
export const onboardAsCoordinator = (spec: { as: string }) =>
  step({
    label: `A coordinator onboarded a ${spec.as.replace(/_/g, ' ')} for their organisation`,
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const target = requireContext(ctx.target, 'target');
      const seed = requireState(state, 'seed');
      const headers = { 'content-type': 'application/json', ...(await coordinatorHeaders(ctx)) };

      const phone = `+91${mobileFor(`${seed}-held-${spec.as}`)}`;
      const email = journeyEmail(`journey-held-${spec.as}`, seed);

      const accountRes = await ctx.http(`${ctx.endpoints.signalsApi}/api/v1/accounts`, {
        method: 'POST',
        headers,
        // No consents: versions are per network, and an account without them
        // is still created; the profile then stays draft until the person
        // accepts, which nothing below depends on.
        body: JSON.stringify({
          phone_number: phone,
          email,
          name: `Journey ${spec.as}`,
          age: ADULT_AGE,
          channel: 'bulk',
          network: target.network,
          domain: spec.as,
        }),
      });
      const account = await readJson<AccountBody>(accountRes);
      if (accountRes.status !== 201 || !account.body.account_id) {
        throw new Error(
          `STEP_FAILED: POST /accounts should create a new account (201), got ` +
            summarise(accountRes.status, account.body, account.raw),
        );
      }
      if (account.body.created !== true) {
        throw new Error('STEP_FAILED: POST /accounts answered 201 but says it found an existing account.');
      }
      if ((account.body.held_items ?? []).length > 0) {
        throw new Error(
          `STEP_FAILED: a new account already holds ${account.body.held_items!.length} profile(s) ` +
            `for this org; POST /accounts writes no profile.`,
        );
      }
      const accountId = account.body.account_id;

      const { itemType, itemSchema } = target.schemaFor(spec.as);
      const itemState = buildItemState(itemSchema as never, `${seed}-held-${spec.as}`);
      const itemRes = await ctx.http(`${ctx.endpoints.signalsApi}/api/v1/items`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          item_network: target.network,
          item_domain: spec.as,
          item_type: itemType,
          item_state: itemState,
          account_id: accountId,
          channel: 'bulk',
        }),
      });
      const item = await readJson<{ item_id?: string; created_by?: string }>(itemRes);
      if (itemRes.status !== 201 || !item.body.item_id) {
        throw new Error(
          `STEP_FAILED: POST /items for the account should create the profile (201), got ` +
            summarise(itemRes.status, item.body, item.raw),
        );
      }
      if (item.body.created_by !== accountId) {
        throw new Error(
          `STEP_FAILED: the profile is owned by ${item.body.created_by}, not the account ` +
            `${accountId} it was created for.`,
        );
      }

      state.held = {
        ...(state.held ?? {}),
        [spec.as]: { accountId, phone, email, item: { id: item.body.item_id, itemState } },
      };
    },
  });

/**
 * The coordinator looks the person up by phone, as the QR and bulk flows do
 * before deciding whether to create: `POST /accounts/search` names the
 * account and the profiles their org holds for it -- and only ids and
 * status, never profile fields.
 */
export const expectFoundByPhone = (spec: { as: string }) =>
  step({
    label: `Looking the ${spec.as.replace(/_/g, ' ')} up by phone finds the account and the profile the organisation holds`,
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const target = requireContext(ctx.target, 'target');
      const held = requireState(state, 'held')[spec.as];
      if (!held?.item) {
        throw new Error(`STEP_FAILED: no "${spec.as}" was onboarded by a coordinator in this journey.`);
      }

      const res = await ctx.http(`${ctx.endpoints.signalsApi}/api/v1/accounts/search`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(await coordinatorHeaders(ctx)) },
        body: JSON.stringify({ phone_number: held.phone, network: target.network, domain: spec.as }),
      });
      const { body, raw } = await readJson<{
        data?: { account_id: string; held_items?: (HeldItem & Record<string, unknown>)[] }[];
      }>(res);
      if (res.status !== 200) {
        throw new Error(`STEP_FAILED: POST /accounts/search ${summarise(res.status, body, raw)}`);
      }
      const found = body.data ?? [];
      if (found.length !== 1 || found[0]!.account_id !== held.accountId) {
        throw new Error(
          `STEP_FAILED: the search should name account ${held.accountId} once, it answered ${raw}`,
        );
      }
      const items = found[0]!.held_items ?? [];
      if (!items.some((i) => i.item_id === held.item!.id)) {
        throw new Error(
          `STEP_FAILED: the search does not list profile ${held.item.id} the organisation holds: ${raw}`,
        );
      }
      const leaked = items.flatMap((i) => Object.keys(i)).filter((k) => k === 'item_state');
      if (leaked.length > 0) {
        throw new Error('STEP_FAILED: the search returned profile fields; it should return ids and status only.');
      }
    },
  });

/**
 * The coordinator reads the profile back by id with `reveal=private_state`:
 * the private fields they wrote come back in clear, since their org holds the
 * profile and their role carries `profiles.view_pii`. The same read without
 * `reveal` must mask them, or the reveal proves nothing.
 */
export const expectRevealedToCoordinator = (spec: { as: string }) =>
  step({
    label: `The coordinator reads the ${spec.as.replace(/_/g, ' ')}'s private fields only when they ask to reveal them`,
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const target = requireContext(ctx.target, 'target');
      const held = requireState(state, 'held')[spec.as];
      if (!held?.item) {
        throw new Error(`STEP_FAILED: no "${spec.as}" was onboarded by a coordinator in this journey.`);
      }
      const { itemSchema } = target.schemaFor(spec.as);
      const fields = privateFieldsOf(itemSchema).filter((f) => held.item!.itemState[f] !== undefined);
      if (fields.length === 0) {
        throw new Error(
          `STEP_FAILED: ${target.network}'s "${spec.as}" schema marks no field private that the ` +
            `profile carries, so a reveal cannot be told apart from a plain read.`,
        );
      }

      const read = async (reveal: boolean) => {
        const q = new URLSearchParams({ item_id: held.item!.id });
        if (reveal) q.set('reveal', 'private_state');
        const res = await ctx.http(`${ctx.endpoints.signalsApi}/api/v1/items?${q}`, {
          headers: await coordinatorHeaders(ctx),
        });
        const parsed = await readJson<{ data?: { item_id: string; item_state?: Record<string, unknown> }[] }>(res);
        if (res.status !== 200) {
          throw new Error(
            `STEP_FAILED: GET /items${reveal ? ' with reveal' : ''} ${summarise(res.status, parsed.body, parsed.raw)}`,
          );
        }
        const row = (parsed.body.data ?? []).find((d) => d.item_id === held.item!.id);
        if (!row) {
          throw new Error(
            `STEP_FAILED: GET /items does not return profile ${held.item!.id} to the organisation that holds it.`,
          );
        }
        return { state: row.item_state ?? {}, cacheControl: res.headers.get('cache-control') };
      };

      const plain = await read(false);
      for (const field of fields) {
        if (plain.state[field] === held.item.itemState[field]) {
          throw new Error(
            `STEP_FAILED: "${field}" is private, and a read without reveal returned it in clear.`,
          );
        }
      }

      const revealed = await read(true);
      for (const field of fields) {
        if (revealed.state[field] !== held.item.itemState[field]) {
          throw new Error(
            `STEP_FAILED: "${field}" reads ${JSON.stringify(revealed.state[field])} with reveal, not ` +
              `the value the coordinator wrote.`,
          );
        }
      }
      if (!/no-store/.test(revealed.cacheControl ?? '')) {
        throw new Error(
          `STEP_FAILED: a revealed read must not be cached; Cache-Control is ${revealed.cacheControl ?? 'absent'}.`,
        );
      }
    },
  });
