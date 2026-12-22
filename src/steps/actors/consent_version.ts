/**
 * The consent routes take the document version the person was shown and
 * refuse any other with `409 consent_version_stale`, naming the current one
 * in `current_version`. The app answers that by showing the current text and
 * sending again; a journey does the same, so it never carries a version
 * number of its own that a target's consent config would put out of date.
 */

/** A version no target will ever be on, so the first send is always refused. */
export const STALE_VERSION = 9999;

export type Sent = { status: number; text: string };

/** The current version a `409 consent_version_stale` names, or null for any other answer. */
export function staleCurrentVersion(sent: Sent): number | null {
  if (sent.status !== 409) return null;
  try {
    const body = JSON.parse(sent.text) as { code?: string; current_version?: unknown };
    return body.code === 'consent_version_stale' && typeof body.current_version === 'number'
      ? body.current_version
      : null;
  } catch {
    return null;
  }
}

/**
 * Sends once at a version that cannot be current, asserts the refusal names
 * the current one, then sends at that version. Returns the second answer.
 */
export async function sendAtCurrentVersion(
  send: (version: number) => Promise<Sent>,
  what: string,
): Promise<Sent & { version: number }> {
  const first = await send(STALE_VERSION);
  const current = staleCurrentVersion(first);
  if (current === null) {
    throw new Error(
      `STEP_FAILED: ${what} at version ${STALE_VERSION} should be refused as stale (409 ` +
        `consent_version_stale with current_version), it answered ${first.status} ${first.text}`,
    );
  }
  return { ...(await send(current)), version: current };
}

/** One fetch, read as status and text, so a failure can quote the body. */
export async function readSent(res: Response): Promise<Sent> {
  return { status: res.status, text: await res.text() };
}
