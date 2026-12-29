import { step, type StepContext } from '../../journey/define_journey.js';
import { requireState } from '../../journey/state.js';
import { probeSearch, survivingField } from './search_results.js';

async function filteredBothWays(ctx: StepContext) {
  const written = requireState(ctx.state, 'itemState');
  const field = await survivingField(ctx, written);
  const { search, key, where } = await probeSearch(ctx);
  const filter = { field, value: written[field] };
  const plain = await search(filter);
  const verifiedOnly = await search(filter, { verified: true });
  return {
    key,
    where,
    field,
    inPlain: plain.items.some((i) => i.item_id === key.id),
    inVerifiedOnly: verifiedOnly.items.some((i) => i.item_id === key.id),
  };
}

/** Assert search with `verified: true` returns this profile. */
export const expectFoundWhenOnlyVerified = () =>
  step({
    label: 'Found the profile when searching for verified profiles only',
    run: async (ctx: StepContext) => {
      const { key, where, field, inVerifiedOnly } = await filteredBothWays(ctx);
      if (inVerifiedOnly) return;
      throw new Error(
        `STEP_FAILED: ${key.id} is in ${where} and matches item_state.${field}, but search ` +
          `with verified: true left it out, though the profile was verified.`,
      );
    },
  });

/**
 * Assert search with `verified: true` leaves this profile out, while the same query
 * without the filter still returns it, so the filter is what removed it.
 */
export const expectMissingWhenOnlyVerified = (opts: { because: string }) =>
  step({
    label: `Could not find the profile when searching for verified profiles only, ${opts.because}`,
    run: async (ctx: StepContext) => {
      const { key, where, field, inPlain, inVerifiedOnly } = await filteredBothWays(ctx);
      if (!inPlain) {
        throw new Error(
          `STEP_FAILED: ${key.id} is not returned by item_state.${field} even without the ` +
            `verified filter, so its absence says nothing about the filter.`,
        );
      }
      if (!inVerifiedOnly) return;
      throw new Error(
        `STEP_FAILED: search with verified: true still returns ${key.id} in ${where}, ` +
          `${opts.because}. Either the profile is still marked verified or search ignores ` +
          `the filter.`,
      );
    },
  });
