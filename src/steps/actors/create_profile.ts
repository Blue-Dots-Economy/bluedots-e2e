import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext, requireState } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';
import { buildUpsertBody, extractItemKey, ADULT_AGE } from '../request_bodies.js';
import type { OrgLogin } from '../../seed/coordinator.js';
import { LOGIN_NAMES, orgLogin } from './org_login.js';
import { buildItemState } from '../../fixtures/item_state.js';
import { journeyEmail } from '../../fixtures/email.js';
import { captureBaseline } from '../../awaiters/ingest.js';
import { captureMailBaseline } from '../../awaiters/mail.js';

const slug = (name: string) => name.replaceAll(' ', '-');

function createLabel(spec: {
  as: string;
  withoutConsent?: boolean;
  asParticipantOf?: string;
  by?: OrgLogin;
  called?: string;
}): string {
  const domain = spec.as.replaceAll('_', ' ');
  if (spec.withoutConsent) return `Created a ${domain} profile without accepting consent`;
  if (spec.asParticipantOf) return `Added a ${domain} profile to the same participant`;
  if (spec.by) {
    return `${LOGIN_NAMES[spec.by]} onboarded a ${domain} profile${spec.called ? `, the ${spec.called}` : ''}`;
  }
  return `Created a ${domain} profile`;
}

/**
 * Create a profile that is actually searchable.
 *
 * Goes through the aggregator upsert rather than a self-signup: search only
 * returns `live` items, and a profile promotes past `draft` only with
 * consent and an owning aggregator org. The seeded org supplies the latter.
 *
 * The ingest baseline is captured HERE, before the write, so "the stream
 * advanced" and "the dead-letter stream is unchanged" have a reference
 * point that predates the event.
 */
export const createProfile = (spec: {
  as: string;
  /**
   * Omit consent. The domain's go_live_required decides what that means --
   * on a consent_required domain the item commits `draft`, with a 200.
   */
  withoutConsent?: boolean;
  /**
   * Reuse the address of a profile this journey already created, so the
   * upsert adds a profile to that participant instead of onboarding a new
   * one. The route calls this the insert_item path.
   */
  asParticipantOf?: string;
  /** Onboard as this coordinator, for their org, instead of the network service org. */
  by?: OrgLogin;
  /** Name it, for a journey with several profiles in one domain. Defaults to the domain. */
  called?: string;
}) =>
  step({
    // Named for the domain it acts as. blue_dot declares provider and
    // service_provider as well, and in a design where the label IS the
    // report line, printing "seeker" for a provider profile is wrong in
    // the business-facing report and in every recorder step key.
    //
    // Underscores become spaces: checkLabel rejects identifiers and
    // defineJourney runs the guards at definition time, so
    // "Created a service_provider profile" would throw at module load and
    // take the suite with it -- on the very domain this label was written
    // for.
    label: createLabel(spec),
    run: async (ctx: StepContext) => {
      const state = ctx.state as JourneyState;
      const auth = requireContext(ctx.auth, 'authentication');
      const target = requireContext(ctx.target, 'target');
      const probe = requireContext(ctx.probe, 'ingest probe');

      state.baseline = await captureBaseline(probe);

      // Taken before the write, like the ingest baseline and for the same
      // reason: seeding sends mail of its own, so only a message absent
      // from this set was caused by the step under test. Skipped where the
      // environment cannot read mail -- a journey that needs it is NOT
      // COVERED there.
      if (ctx.mail) {
        state.mailBaseline = await captureMailBaseline(ctx.mail);
      }

      // Resolved from the domain this step acts as, not from whatever
      // domain the spec pinned: the two diverging is how a provider
      // profile got built out of the seeker schema.
      const { itemType, itemSchema } = target.schemaFor(spec.as);
      const name = spec.called ?? spec.as;
      const seed = requireState(state, 'seed');

      const itemState = {
        ...buildItemState(itemSchema as never, spec.called ? `${seed}-${slug(name)}` : seed),
        // Keep the item's own age consistent with the one consent is
        // recorded against, and adult either way: the schema permits a
        // minimum of 1, and a minor stays draft under the guardian gate
        // regardless of consent.
        ...('age' in ((itemSchema.properties ?? {}) as object)
          ? { age: ADULT_AGE }
          : {}),
      };
      // Kept so the search step can isolate THIS item: filters target
      // item_state.<field>, never item_id.
      state.itemState = itemState;

      // Unique per RUN and per DOMAIN, and reproducible from the seed. The
      // upsert is keyed on the address, so a fixed one would update the
      // previous run's participant; a clock-derived one made JOURNEY_SEED
      // reproduce the fixture but not the participant. The domain is in it
      // because an action journey creates a seeker AND a provider, and one
      // address between them would make them the same person.
      const existing = spec.asParticipantOf
        ? requireState(state, 'profiles')[spec.asParticipantOf]
        : undefined;
      if (spec.asParticipantOf && !existing) {
        throw new Error(
          `STEP_FAILED: this step joins the "${spec.asParticipantOf}" participant, and ` +
            `this journey has not created one.`,
        );
      }
      const email = existing?.email ?? journeyEmail(`journey-${slug(name)}`, seed);

      const res = await ctx.http(`${ctx.endpoints.signalsApi}/api/v1/admin/participant`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(spec.by
            ? { authorization: `Bearer ${await orgLogin(ctx, spec.by).token()}` }
            : {
                authorization: `Bearer ${await auth.serviceToken()}`,
                'x-acting-org-id': auth.actingOrgId,
              }),
        },
        body: JSON.stringify(
          buildUpsertBody({
            network: target.network,
            domain: spec.as,
            itemType,
            // Generated from the target's own schema, so a second target
            // costs configuration rather than test code.
            itemState,
            name: `Journey ${spec.as}`,
            // Unique per RUN and reproducible from the seed. The upsert is
            // keyed on the address, so a fixed one would update the previous
            // run's participant; a clock-derived one made JOURNEY_SEED
            // reproduce the fixture but not the participant, which is most
            // of what a replay is for.
            email,
            ...(spec.withoutConsent ? { withoutConsent: true } : {}),
          }),
        ),
      });

      if (!res.ok) {
        throw new Error(`STEP_FAILED: upsert ${res.status} ${await res.text()}`);
      }
      // requireLive: false when consent was withheld on purpose -- the item
      // is SUPPOSED to be draft there, and extractItemKey's live check would
      // report that correct outcome as a failure.
      const created = (await res.json()) as Parameters<typeof extractItemKey>[0] & {
        user_id?: string;
      };
      const key = extractItemKey(created, { requireLive: !spec.withoutConsent });
      state.itemKey = key;
      // Kept by domain as well, so an action journey can name which of its
      // two profiles a later step means.
      // user_id as well as the address: steps that act AS this person
      // (accept, reveal) need the owner, and the email is who mail goes to.
      state.profiles = {
        ...state.profiles,
        [name]: { key, itemState, email, userId: created.user_id ?? '' },
      };
    },
  });
