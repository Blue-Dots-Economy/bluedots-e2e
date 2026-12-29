import { createHash } from 'node:crypto';

const MAX_LOCAL_PART = 64;

/**
 * A test address unique to this run, with a local part Keycloak accepts.
 *
 * @returns `<prefix>-<seed>@example.test`, or the seed replaced by a short hash of it
 *   when that local part would pass 64 characters.
 */
export function journeyEmail(prefix: string, seed: string): string {
  const full = `${prefix}-${seed}`;
  const local =
    full.length <= MAX_LOCAL_PART
      ? full
      : `${prefix}-${createHash('sha256').update(seed).digest('hex').slice(0, 16)}`;
  return `${local}@example.test`;
}
