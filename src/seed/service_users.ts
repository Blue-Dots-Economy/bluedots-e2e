export type SeededService = {
  orgId: string;
  userId: string;
  memberId: string;
  /** Absent for a service the seed gives no key, e.g. aggregator-dpg, which signs in with Keycloak. */
  apiKey?: string;
};

/** What the seed prints for a service it deliberately gives no apikey. */
const NO_KEY = '(none)';

/**
 * Parse `apps/api/scripts/seed_service_users.ts` output.
 *
 * Reading stdout keeps the harness on the real provisioning path rather than
 * inserting an apikey row itself, which would duplicate the stored hash scheme.
 *
 *   raya-voice-bot:
 *     org_id:    org_...
 *     user_id:   usr_...
 *     member_id: mbr_...
 *     apikey:    sk_signals_...     (or "(none)" for a service with no key)
 */
export function parseSeedOutput(stdout: string): Record<string, SeededService> {
  const out: Record<string, SeededService> = {};

  for (const block of stdout.split(/\n(?=\S+:\s*$)/m)) {
    const slug = block.match(/^(\S+):\s*$/m)?.[1];
    if (!slug) continue;

    const field = (name: string) =>
      block.match(new RegExp(`^\\s*${name}:\\s*(.+)$`, 'm'))?.[1]?.trim();

    const orgId = field('org_id');
    const userId = field('user_id');
    const memberId = field('member_id');
    const apiKey = field('apikey');
    if (!orgId || !userId || !memberId || !apiKey) continue;

    if (apiKey === NO_KEY) {
      out[slug] = { orgId, userId, memberId };
      continue;
    }
    if (!apiKey.startsWith('sk_')) {
      // "(existing — capture from first-run logs…)": the row was already
      // there, so the raw key is unrecoverable. Every call with it would 401
      // with nothing pointing at the cause, so stop here instead.
      throw new Error(
        `SEED_FAILED: ${slug} apikey already existed, so no raw key was printed ` +
          `(${apiKey}). The stack must start from a clean volume.`,
      );
    }

    out[slug] = { orgId, userId, memberId, apiKey };
  }

  if (Object.keys(out).length === 0) {
    throw new Error(`SEED_FAILED: no service users in seed output:\n${stdout}`);
  }
  return out;
}
