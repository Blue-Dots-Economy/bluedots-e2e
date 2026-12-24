/**
 * Obtain a user token by password grant.
 *
 * Unlike the admin calls, this can go over plain HTTP from the host: the
 * bluedots realm sets `sslRequired: none`, where the master realm defaults to
 * `external` and rejects non-local HTTP with `403 HTTPS required`.
 */
export async function obtainUserToken(
  realm: { baseUrl: string; realm: string; clientId: string; clientSecret?: string },
  user: { username: string; password: string },
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const body = new URLSearchParams({
    grant_type: 'password',
    client_id: realm.clientId,
    username: user.username,
    password: user.password,
    ...(realm.clientSecret ? { client_secret: realm.clientSecret } : {}),
  });

  const res = await fetcher(
    `${realm.baseUrl}/realms/${realm.realm}/protocol/openid-connect/token`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    },
  );

  if (!res.ok) {
    // A 401 here has several causes -- direct grant still disabled, a wrong
    // client secret, a missing realm role -- and only the body distinguishes
    // them.
    throw new Error(`SEED_FAILED: token ${res.status} ${await res.text()}`);
  }
  const json = (await res.json()) as { access_token: string };
  return json.access_token;
}

/** Refresh this long before Keycloak's `expires_in`, so a token never lapses mid-request. */
const REFRESH_MARGIN_MS = 30_000;

export type ServiceTokenSource = { token: () => Promise<string> };

/**
 * Client-credentials tokens for an integrating DPG's Keycloak client, cached
 * until shortly before they expire. With `user`, a password grant for that
 * user through the client instead -- a coordinator signing in to the portal
 * client -- cached the same way.
 *
 * A run outlives one token (the realm issues 5-minute tokens), so callers ask
 * for a token per request instead of holding one. Concurrent callers share a
 * single in-flight grant.
 */
export function createServiceTokenSource(
  realm: {
    baseUrl: string;
    realm: string;
    clientId: string;
    clientSecret: string;
    user?: { username: string; password: string };
  },
  fetcher: typeof fetch = fetch,
  now: () => number = Date.now,
): ServiceTokenSource {
  let cached: { token: string; refreshAt: number } | null = null;
  let inFlight: Promise<string> | null = null;

  const grant = async (): Promise<string> => {
    const res = await fetcher(
      `${realm.baseUrl}/realms/${realm.realm}/protocol/openid-connect/token`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: realm.clientId,
          client_secret: realm.clientSecret,
          ...(realm.user
            ? {
                grant_type: 'password',
                username: realm.user.username,
                password: realm.user.password,
                scope: 'openid',
              }
            : { grant_type: 'client_credentials' }),
        }).toString(),
      },
    );
    if (!res.ok) {
      // unauthorized_client means service accounts are off for the client;
      // invalid_client means the secret does not match the rendered realm.
      throw new Error(`SEED_FAILED: ${realm.clientId} token ${res.status} ${await res.text()}`);
    }
    const json = (await res.json()) as { access_token: string; expires_in?: number };
    const lifetimeMs = (json.expires_in ?? 60) * 1000;
    cached = { token: json.access_token, refreshAt: now() + Math.max(0, lifetimeMs - REFRESH_MARGIN_MS) };
    return json.access_token;
  };

  return {
    token: async () => {
      if (cached && now() < cached.refreshAt) return cached.token;
      inFlight ??= grant().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
}
