import type { StepContext } from '../../journey/define_journey.js';
import { requireContext } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';
import {
  awaitEmailDelivered,
  captureMailBaseline,
  type MailBaseline,
  type MailProbe,
} from '../../awaiters/mail.js';
import { logInWithEmailOtp, type LoginDeps } from '../../auth/browser_login.js';
import { KEYCLOAK_ISSUER, PUBLIC_API_URL, PUBLIC_UI_URL } from '../../env/compose/stack_env.js';

const CODE = /\b\d{6}\b/;

/**
 * Everything the browser login needs for one person, reading their code
 * from Mailpit once it lands after `baseline`. The code is used once and
 * never logged or stored.
 */
export function emailCodeLogin(
  ctx: StepContext,
  mail: MailProbe,
  email: string,
  baseline: MailBaseline,
): LoginDeps {
  return {
    http: ctx.http,
    signalsApi: ctx.endpoints.signalsApi,
    keycloak: ctx.endpoints.keycloak,
    publicSignalsApi: PUBLIC_API_URL,
    publicKeycloak: KEYCLOAK_ISSUER,
    publicUi: PUBLIC_UI_URL,
    readCode: async () => {
      const message = await awaitEmailDelivered(
        mail,
        { to: email, bodyMatches: CODE },
        { baseline, deadlineMs: 30_000 },
      );
      const code = CODE.exec(message.text)?.[0] ?? CODE.exec(message.html)?.[0];
      if (!code) throw new Error('LOGIN_FAILED: the code mail carried no code');
      return code;
    },
  };
}

/**
 * Headers that make a request as the person themselves: their Signals
 * browser session and its CSRF token.
 *
 * The owner routes (`/items`, `/actions`) take the owner from a cookie
 * session only. An `x-api-key` is a service credential there and needs an
 * acting org, so a participant's own key no longer stands in for them. The
 * person logs in the way a browser does, with a code sent to their email,
 * once per journey; later steps reuse the session.
 *
 * `userId`, when known, is checked against the session, so a login that
 * landed on a different account fails here rather than as a confusing 404
 * on the record that account does not own.
 */
export async function ownerHeaders(
  ctx: StepContext,
  who: { email: string; userId?: string },
): Promise<Record<string, string>> {
  const state = ctx.state as JourneyState;
  const cached = state.sessions?.[who.email];
  if (cached) return cached.headers;

  const mail = requireContext(ctx.mail, 'a mail probe, to read the login code');
  const baseline = await captureMailBaseline(mail);
  const { sessionCookie } = await logInWithEmailOtp(
    who.email,
    emailCodeLogin(ctx, mail, who.email, baseline),
  );

  const session = await ctx.http(`${ctx.endpoints.signalsApi}/api/v1/auth/session`, {
    headers: { cookie: sessionCookie },
  });
  const body = (await session.json().catch(() => ({}))) as {
    authenticated?: boolean;
    csrfToken?: string;
  };
  if (!session.ok || !body.authenticated || !body.csrfToken) {
    throw new Error(
      `STEP_FAILED: ${who.email} logged in, but the session answered ${session.status} ` +
        `without a CSRF token, so no write can be made as them.`,
    );
  }

  const me = await ctx.http(`${ctx.endpoints.signalsApi}/api/v1/auth/me`, {
    headers: { cookie: sessionCookie },
  });
  const meBody = (await me.json().catch(() => ({}))) as { id?: string };
  if (!me.ok || !meBody.id) {
    throw new Error(`STEP_FAILED: the first request after ${who.email}'s login answered ${me.status}`);
  }
  if (who.userId !== undefined && meBody.id !== who.userId) {
    throw new Error(
      `STEP_FAILED: ${who.email} logged in as account ${meBody.id}, not ${who.userId}, ` +
        `the account that owns their profile.`,
    );
  }

  const headers = { cookie: sessionCookie, 'x-csrf-token': body.csrfToken };
  state.sessions = { ...state.sessions, [who.email]: { userId: meBody.id, headers } };
  return headers;
}
