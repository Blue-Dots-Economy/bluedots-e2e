import type { TargetSchemas } from '../targets/target_schemas.js';
import { buildItemState } from '../fixtures/item_state.js';

export const VERIFIED_DOMAIN = 'seeker';

export type FeatureConfig = {
  domains: Record<
    string,
    { verification: { enabled: true; fields: { required: string[]; optional: string[] } } }
  >;
};

/**
 * The `config.json` Signals reads beside network.json: verification on for the seeker
 * domain, with that schema's required fields as required details and any public field
 * the journey fixture adds as an optional one.
 *
 * @returns null when the target serves no seeker domain.
 * @throws Error when the seeker schema declares no required field.
 */
export function buildFeatureConfig(target: TargetSchemas): FeatureConfig | null {
  if (!target.domains.includes(VERIFIED_DOMAIN)) return null;
  const { itemSchema } = target.schemaFor(VERIFIED_DOMAIN);
  const required = (itemSchema as { required?: string[] }).required ?? [];
  if (required.length === 0) {
    throw new Error(
      `TARGET_UNUSABLE: the ${target.network} ${VERIFIED_DOMAIN} schema has no required ` +
        `field to verify.`,
    );
  }
  const optional = Object.keys(buildItemState(itemSchema as never)).filter((f) => !required.includes(f));
  return {
    domains: {
      [VERIFIED_DOMAIN]: { verification: { enabled: true, fields: { required, optional } } },
    },
  };
}
