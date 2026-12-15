/**
 * Log a person in the way a browser does: signals-dpg's BFF login, Keycloak's
 * OTP forms, the emailed code, and back to the BFF callback.
 *
 * There is no shorter path that means the same thing. The bearer path refuses
 * a human token outright, and a participant api key skips the one thing a
 * first login does that nothing else does: signals-dpg creates its local user
 * mirror there, and sends the welcome mail from it.
 *
 * Both servers answer with their PUBLIC origins (Keycloak's pinned hostname,
 * the API's configured base URL), which are fixed ports nothing publishes in
 * a harness stack. Every URL is therefore rewritten to the ephemeral port the
 * harness discovered before it is requested.
 */

export type LoginForm = { id: string; action: string };

const decodeEntities = (s: string) =>
  s.replaceAll('&amp;', '&').replace(/&#x2F;/gi, '/').replaceAll('&#47;', '/').replaceAll('&quot;', '"');

/** The first form on a Keycloak page: its id says which step this is. */
export function parseLoginForm(html: string): LoginForm | null {
  const tag = /<form\b[^>]*>/i.exec(html)?.[0];
  if (!tag) return null;
  const id = /\bid="([^"]*)"/i.exec(tag)?.[1] ?? '';
  const action = /\baction="([^"]*)"/i.exec(tag)?.[1];
  if (!action) return null;
  return { id, action: decodeEntities(action) };
}

/** Replace a public origin with the reachable one, matching whole origins only. */
export function rewriteOrigin(url: string, map: Record<string, string>): string {
  for (const [from, to] of Object.entries(map)) {
    if (url === from || url.startsWith(`${from}/`) || url.startsWith(`${from}?`)) {
      return to + url.slice(from.length);
    }
  }
  return url;
}

/**
 * Cookies by name only. Both servers are on localhost, where a browser
 * would also share cookies across ports, and their names do not collide.
 */
export class CookieJar {
  private readonly cookies = new Map<string, string>();

  absorb(res: Response): void {
    for (const raw of res.headers.getSetCookie()) {
      const [pair = '', ...attrs] = raw.split(';');
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attrs.some((a) => /^\s*max-age\s*=\s*0\s*$/i.test(a));
      if (expired || value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  get(name: string): string | undefined {
    return this.cookies.get(name);
  }

  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

export type LoginDeps = {
  http: typeof fetch;
  /** Reachable origins. */
  signalsApi: string;
  keycloak: string;
  /** The origins the servers put in their redirects and form actions. */
  publicSignalsApi: string;
  publicKeycloak: string;
  publicUi: string;
  /** The emailed code. Called once, when the code form is showing; never logged. */
  readCode: () => Promise<string>;
  /** Per-request deadline. Defaults to LOGIN_REQUEST_TIMEOUT_MS; tests shorten it. */
  requestTimeoutMs?: number;
};

/**
 * How long one login request may take. A server that accepts the connection
 * and never answers would otherwise hold the journey until the whole stack
 * test times out, and that failure would name no request at all.
 */
export const LOGIN_REQUEST_TIMEOUT_MS = 30_000;

const SESSION_COOKIE = 'sid';
const MAX_HOPS = 25;

const fail = (why: string) => new Error(`LOGIN_FAILED: ${why}`);

const duration = (ms: number) => (ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`);

const titleOf = (html: string) =>
  /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() || 'untitled page';

type Hop = { url: string; method: 'GET' | 'POST'; body?: string };

/** One request of the login, with its deadline; a timeout names the path that hung. */
async function send(deps: LoginDeps, target: string, hop: Hop, cookie: string, timeoutMs: number): Promise<Response> {
  try {
    return await deps.http(target, {
      method: hop.method,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(hop.body === undefined ? {} : { 'content-type': 'application/x-www-form-urlencoded' }),
      },
      ...(hop.body === undefined ? {} : { body: hop.body }),
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw fail(`${new URL(target).pathname} did not answer within ${duration(timeoutMs)}`);
    }
    throw err;
  }
}

/**
 * Follow a redirect: the next hop, or the session once the BFF callback has
 * answered. Where the callback lands (the UI, or the API's own origin when no
 * UI origin was given) is a page this harness has no use for.
 */
function followRedirect(
  res: Response,
  target: string,
  jar: CookieJar,
  publicUi: string,
): Hop | { sessionCookie: string } {
  const location = res.headers.get('location');
  if (!location) throw fail(`${res.status} from ${new URL(target).pathname} with no location`);
  const next = new URL(location, target).toString();

  const fromCallback = new URL(target).pathname === '/api/v1/auth/session/callback';
  if (!fromCallback && !next.startsWith(publicUi)) return { url: next, method: 'GET' };

  if (next.includes('auth_error')) {
    throw fail(`the callback sent the browser to ${new URL(next).pathname}?auth_error`);
  }
  const sid = jar.get(SESSION_COOKIE);
  if (!sid) throw fail('the callback set no session cookie');
  return { sessionCookie: `${SESSION_COOKIE}=${sid}` };
}

export async function logInWithEmailOtp(
  email: string,
  deps: LoginDeps,
): Promise<{ sessionCookie: string }> {
  const jar = new CookieJar();
  const origins = {
    [deps.publicKeycloak]: deps.keycloak,
    [deps.publicSignalsApi]: deps.signalsApi,
  };
  const timeoutMs = deps.requestTimeoutMs ?? LOGIN_REQUEST_TIMEOUT_MS;
  let codeSubmitted = false;
  let hop: Hop = { url: `${deps.signalsApi}/api/v1/auth/session/login`, method: 'GET' };

  // Each request depends on the previous answer, so the hops are sequential.
  for (let n = 0; n < MAX_HOPS; n++) {
    const target = rewriteOrigin(hop.url, origins);
    const res = await send(deps, target, hop, jar.header(), timeoutMs);
    jar.absorb(res);

    if (res.status >= 300 && res.status < 400) {
      const next = followRedirect(res, target, jar, deps.publicUi);
      if ('sessionCookie' in next) return next;
      hop = next;
      continue;
    }
    if (!res.ok) throw fail(`${res.status} from ${new URL(target).pathname}`);

    const html = await res.text();
    ({ hop, codeSubmitted } = await answerPage(html, email, deps.readCode, codeSubmitted));
  }

  throw fail(`no session after ${MAX_HOPS} requests`);
}

/**
 * The next hop for a Keycloak page: its form, answered. The emailed code is
 * submitted once; a second code form means Keycloak refused it.
 */
async function answerPage(
  html: string,
  email: string,
  readCode: () => Promise<string>,
  codeSubmitted: boolean,
): Promise<{ hop: Hop; codeSubmitted: boolean }> {
  const form = parseLoginForm(html);
  if (!form) throw fail(`Keycloak answered "${titleOf(html)}", which has no form to continue`);
  const isCodeForm = form.id === 'kc-email-otp-form';
  if (isCodeForm && codeSubmitted) throw fail('the emailed code was refused');
  const body = await formBody(form.id, email, readCode, html);
  return { hop: { url: form.action, method: 'POST', body }, codeSubmitted: codeSubmitted || isCodeForm };
}

/** The answer to one Keycloak OTP form. */
async function formBody(formId: string, email: string, readCode: () => Promise<string>, html: string): Promise<string> {
  switch (formId) {
    case 'kc-otp-identifier-form':
      return new URLSearchParams({ identifier: email }).toString();
    case 'kc-otp-channel-select-form':
      return new URLSearchParams({ channel: 'email' }).toString();
    case 'kc-email-otp-form':
      return new URLSearchParams({ otp: await readCode() }).toString();
    default:
      throw fail(`unexpected form "${formId}" on "${titleOf(html)}"`);
  }
}
