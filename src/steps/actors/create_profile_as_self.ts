import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext, requireState } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';
import { ADULT_AGE } from '../request_bodies.js';
import { buildItemState } from '../../fixtures/item_state.js';
import { captureBaseline } from '../../awaiters/ingest.js';
import { captureMailBaseline } from '../../awaiters/mail.js';
import { ownerHeaders } from './owner_session.js';

type CreateResponse = { item_id?: string; item_type?: string };

/**
 * The person creates their own profile, with their own credential.
 *
 * A different route through the system from createProfile, and the one most
 * participants actually take: their own browser session, no acting org, no
 * `account_id` -- the caller owns what they write. `POST /items` takes the
 * owner from the session alone, so this cannot accidentally become the
 * aggregator path.
 *
 * The consent block is the point. A domain gating go-live on
 * `consent_required` refuses the create without it, and WITH it
 * the create is itself the profile_creation acceptance -- the item promotes
 * straight to live rather than landing draft and waiting for a second call.
 */
export const createProfileAsSelf = (spec: { as: string }) =>
  step({
    label: `Created their own ${spec.as.replace(/_/g, ' ')} profile`,
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const target = requireContext(ctx.target, 'target');
      const probe = requireContext(ctx.probe, 'ingest probe');
      const account = requireState(state, 'accounts')[spec.as];
      if (!account) {
        throw new Error(
          `STEP_FAILED: no account registered for "${spec.as}", so there is nobody to ` +
            `create a profile as. registerAccount records one.`,
        );
      }

      // Logged in before the baselines: the login sends a code mail of its
      // own, which is not something this create caused.
      const owner = await ownerHeaders(ctx, account);

      state.baseline = await captureBaseline(probe);
      if (ctx.mail) {
        state.mailBaseline = await captureMailBaseline(ctx.mail);
      }

      const { itemType, itemSchema } = target.schemaFor(spec.as);
      const itemState = {
        ...buildItemState(itemSchema as never, requireState(state, 'seed')),
        ...('age' in ((itemSchema.properties ?? {}) as object) ? { age: ADULT_AGE } : {}),
      };
      state.itemState = itemState;

      const res = await ctx.http(`${ctx.endpoints.signalsApi}/api/v1/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...owner },
        body: JSON.stringify({
          item_network: target.network,
          item_domain: spec.as,
          item_type: itemType,
          item_state: itemState,
          // The version is resolved server-side from the network's consent
          // config and the ledger records THAT, never this number -- the
          // field is only here because the request schema requires one. So
          // a target bumping its profile_creation version cannot silently
          // put this journey out of date.
          consent: { category: 'profile_creation', version: 1 },
        }),
      });

      if (!res.ok) {
        throw new Error(`STEP_FAILED: self create ${res.status} ${await res.text()}`);
      }

      const created = (await res.json()) as CreateResponse;
      if (!created.item_id) {
        throw new Error('STEP_FAILED: the create returned no item_id.');
      }

      const key = {
        network: target.network,
        domain: spec.as,
        type: created.item_type ?? itemType,
        id: created.item_id,
      };

      // Asserted here rather than left to the search step. The create
      // answers 201 whether the item landed live or draft, and a draft is
      // invisible to search however well ingestion works -- so a consent
      // regression would surface three steps later as a missing search hit
      // and point at the wrong subsystem entirely.
      const status = await probe.lifecycleStatus(key);
      if (status !== 'live') {
        throw new Error(
          `STEP_FAILED: the self-created profile is ${status ?? 'missing'}, not live. ` +
            `A consenting create promotes straight to live, so either the consent was not ` +
            `recorded or the domain gates go-live on something else it did not satisfy.`,
        );
      }

      state.itemKey = key;
      state.profiles = {
        ...state.profiles,
        [spec.as]: { key, itemState, email: account.email, userId: account.userId },
      };
    },
  });
