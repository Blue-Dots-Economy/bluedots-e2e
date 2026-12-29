import { randomUUID } from 'node:crypto';
import { step, type StepContext } from '../../journey/define_journey.js';
import { requireContext, requireState } from '../../journey/state.js';
import type { JourneyState } from '../../journey/state.js';
import { readVerificationScreen, type DetailState } from './verify_profile.js';

const TICKABLE: ReadonlySet<DetailState> = new Set(['not_checked', 'check_again']);

type Fields = Record<string, { state: DetailState; required: boolean }>;
type Lists = { verify: string[]; revoke: string[] };
type SaveResult = { status?: string; signed?: boolean; verified_fields?: string[] };

const sorted = (list: string[]) => [...list].sort((a, b) => a.localeCompare(b));

/**
 * POST one verify save as the coordinator.
 *
 * @returns The HTTP status and the response body as text.
 */
async function postSave(
  ctx: StepContext,
  save: { etag: string; idempotencyKey: string; body: string },
): Promise<{ status: number; text: string }> {
  const auth = requireContext(ctx.auth, 'authentication');
  const coordinatorToken = requireContext(auth.coordinator, 'a coordinator login').token;
  const key = requireState(ctx.state, 'itemKey');
  const res = await ctx.http(
    `${requireContext(ctx.endpoints.aggregatorApi, 'aggregator-api')}/v1/participants/${encodeURIComponent(key.id)}/verify`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await coordinatorToken()}`,
        'if-match': save.etag,
        'idempotency-key': save.idempotencyKey,
      },
      body: save.body,
    },
  );
  return { status: res.status, text: await res.text() };
}

/**
 * Send one coordinator save of ticks and removed ticks against the screen's ETag, and
 * check the response follows the golden rule: signed exactly when the profile ends Verified.
 *
 * @throws Error when the screen has no per-detail states or ETag, the save is refused, or
 *   the response's status, signing or verified details are not what the save implies.
 */
async function saveVerification(
  ctx: StepContext,
  pick: (fields: Fields) => Lists,
  expected: { status: 'pending' | 'verified' },
): Promise<Lists> {
  const state = ctx.state as JourneyState;
  const { screen, etag } = await readVerificationScreen(ctx);
  if (!screen.fields) {
    throw new Error('STEP_FAILED: the verification screen has no per-detail states to tick.');
  }
  if (!etag) {
    throw new Error('STEP_FAILED: the verification screen sent no ETag to save against.');
  }
  const lists = pick(screen.fields);
  if (lists.verify.length + lists.revoke.length === 0) {
    throw new Error('STEP_FAILED: the verification screen left nothing for this save to change.');
  }

  const save = { etag, idempotencyKey: randomUUID(), body: JSON.stringify(lists) };
  const { status, text } = await postSave(ctx, save);
  if (status !== 200) throw new Error(`STEP_FAILED: verify ${status} ${text}`);

  const result = JSON.parse(text) as SaveResult;
  const signed = expected.status === 'verified';
  if (result.status !== expected.status || result.signed !== signed) {
    throw new Error(
      `STEP_FAILED: the save should leave the profile ${expected.status} and ` +
        `${signed ? 'signed' : 'not signed'}, it answered status ${result.status}, signed ` +
        `${result.signed}.`,
    );
  }
  const before = Object.entries(screen.fields)
    .filter(([, f]) => f.state === 'verified')
    .map(([name]) => name);
  const want = sorted(
    [...new Set([...before, ...lists.verify])].filter((f) => !lists.revoke.includes(f)),
  );
  const got = sorted(result.verified_fields ?? []);
  if (got.join(',') !== want.join(',')) {
    throw new Error(
      `STEP_FAILED: after this save the verified details should be [${want.join(', ')}], ` +
        `the save answered [${got.join(', ')}].`,
    );
  }

  state.verificationFields = screen.required;
  state.optionalVerificationFields = screen.optional;
  state.lastSave = { ...save, response: text };
  return lists;
}

const firstWhere = (fields: Fields, test: (f: Fields[string]) => boolean) =>
  Object.entries(fields).find(([, f]) => test(f))?.[0];

/** The coordinator ticks one required detail and saves part-way. */
export const tickOneRequiredDetail = () =>
  step({
    label: 'The coordinator ticked one required detail and saved part-way',
    run: async (ctx: StepContext) => {
      await saveVerification(
        ctx,
        (fields) => {
          const first = firstWhere(fields, (f) => f.required && TICKABLE.has(f.state));
          return { verify: first ? [first] : [], revoke: [] };
        },
        { status: 'pending' },
      );
    },
  });

/** The coordinator ticks every filled detail not yet verified, which finishes the check. */
export const tickRemainingDetails = (spec: { because: string }) =>
  step({
    label: `The coordinator ticked the remaining details, ${spec.because}`,
    run: async (ctx: StepContext) => {
      await saveVerification(
        ctx,
        (fields) => ({
          verify: Object.entries(fields)
            .filter(([, f]) => TICKABLE.has(f.state))
            .map(([name]) => name),
          revoke: [],
        }),
        { status: 'verified' },
      );
    },
  });

/** The coordinator removes the tick from one verified detail, required or optional. */
export const removeTick = (spec: { required: boolean }) =>
  step({
    label: spec.required
      ? 'The coordinator removed the tick from a required detail'
      : 'The coordinator removed the tick from an optional detail',
    run: async (ctx: StepContext) => {
      const {
        revoke: [revoked],
      } = await saveVerification(
        ctx,
        (fields) => {
          const ticked = firstWhere(
            fields,
            (f) => f.required === spec.required && f.state === 'verified',
          );
          return { verify: [], revoke: ticked ? [ticked] : [] };
        },
        { status: spec.required ? 'pending' : 'verified' },
      );
      (ctx.state as JourneyState).revokedField = revoked;
    },
  });

/** In one save the coordinator ticks every detail left to check and removes a required tick. */
export const tickAllButRemoveOneRequired = () =>
  step({
    label: 'The coordinator ticked the details left to check and removed a required tick in one save',
    run: async (ctx: StepContext) => {
      const {
        revoke: [revoked],
      } = await saveVerification(
        ctx,
        (fields) => {
          const verify = Object.entries(fields)
            .filter(([, f]) => TICKABLE.has(f.state))
            .map(([name]) => name);
          const ticked = firstWhere(fields, (f) => f.required && f.state === 'verified');
          return verify.length >= 2 && ticked ? { verify, revoke: [ticked] } : { verify: [], revoke: [] };
        },
        { status: 'pending' },
      );
      (ctx.state as JourneyState).revokedField = revoked;
    },
  });

/**
 * The coordinator's last save is sent again with the same Idempotency-Key: the same body
 * gets the first response back, and the profile is unchanged; another body is refused.
 */
export const retryLastSave = () =>
  step({
    label: 'The coordinator retried the last save and it was not applied twice',
    run: async (ctx: StepContext) => {
      const last = requireState(ctx.state, 'lastSave');
      const { etag: before } = await readVerificationScreen(ctx);

      const replay = await postSave(ctx, last);
      if (replay.status !== 200 || replay.text !== last.response) {
        throw new Error(
          `STEP_FAILED: a retry with the same Idempotency-Key and body should return the ` +
            `first response, it answered ${replay.status} ${replay.text}.`,
        );
      }
      const { etag: after } = await readVerificationScreen(ctx);
      if (after !== before) {
        throw new Error('STEP_FAILED: the retried save changed the profile a second time.');
      }

      const other = await postSave(ctx, { ...last, body: JSON.stringify({ verify: [], revoke: [] }) });
      if (other.status !== 422) {
        throw new Error(
          `STEP_FAILED: the same Idempotency-Key with another body should be refused with ` +
            `422, it answered ${other.status} ${other.text}.`,
        );
      }
    },
  });

/** The coordinator opens the verification screen and leaves it open. */
export const openVerificationScreen = () =>
  step({
    label: 'The coordinator opened the verification screen',
    run: async (ctx: StepContext) => {
      const { etag } = await readVerificationScreen(ctx);
      if (!etag) throw new Error('STEP_FAILED: the verification screen sent no ETag.');
      (ctx.state as JourneyState).openScreenEtag = etag;
    },
  });

/** A save from the screen opened before the participant's edit is refused. */
export const saveOnStaleScreen = () =>
  step({
    label: 'The coordinator saved from the screen opened before the edit and was asked to reload',
    run: async (ctx: StepContext) => {
      const etag = requireState(ctx.state, 'openScreenEtag');
      const field = requireState(ctx.state, 'editedField');
      const { status, text } = await postSave(ctx, {
        etag,
        idempotencyKey: randomUUID(),
        body: JSON.stringify({ verify: [field], revoke: [] }),
      });
      if (status === 412) return;
      throw new Error(
        `STEP_FAILED: a save against a screen the participant has since changed should ` +
          `answer 412, it answered ${status} ${text}.`,
      );
    },
  });
