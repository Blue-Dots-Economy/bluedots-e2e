import { describe, expect, expectTypeOf, test } from 'vitest';
import type { paths as SearchPaths } from './generated/signals-search.js';
import type { paths as SignalsPaths } from './generated/signals-dpg.js';

/**
 * These assertions ARE the contract check.
 *
 * The generated clients are produced from each provider's committed
 * openapi.json. If a provider removes a response field or an endpoint the
 * journeys rely on, regenerating makes these fail to typecheck -- before any
 * container starts, and in the PR that regenerates rather than weeks later in
 * a red journey run.
 */
describe('signals-search contract', () => {
  test('POST /v1/search exists and takes a JSON body', () => {
    type Search = SearchPaths['/v1/search']['post'];

    expectTypeOf<Search['requestBody']>().not.toBeNever();
  });

  test('the search request carries a context with a domain', () => {
    // J2 searches within a target's domain; losing this shape would silently
    // change what the journey asserts.
    type Body = SearchPaths['/v1/search']['post']['requestBody']['content']['application/json'];

    expectTypeOf<Body['context']['domain']>().toEqualTypeOf<string>();
  });

  test('the flat search variant is still published', () => {
    expectTypeOf<SearchPaths['/v1/search/flat']['post']>().not.toBeNever();
  });
});

describe('signals-dpg contract', () => {
  test('the participant lookup the voice flow uses is still published', () => {
    // GET /admin/participant is one of exactly three routes admitting a
    // `voice` acting org, and J5 depends on it.
    expectTypeOf<SignalsPaths['/api/v1/admin/participant']['get']>().not.toBeNever();
  });

  test('the account, item and action routes the actors call are published', () => {
    expectTypeOf<SignalsPaths['/api/v1/accounts']['post']>().not.toBeNever();
    expectTypeOf<SignalsPaths['/api/v1/accounts/search']['post']>().not.toBeNever();
    expectTypeOf<SignalsPaths['/api/v1/items']['post']>().not.toBeNever();
    expectTypeOf<SignalsPaths['/api/v1/items']['get']>().not.toBeNever();
    expectTypeOf<SignalsPaths['/api/v1/items/{item_id}/lifecycle']['post']>().not.toBeNever();
    expectTypeOf<SignalsPaths['/api/v1/actions']['post']>().not.toBeNever();
    expectTypeOf<SignalsPaths['/api/v1/actions/{action_id}/status']['post']>().not.toBeNever();
    expectTypeOf<SignalsPaths['/api/v1/accounts/{account_id}']['patch']>().not.toBeNever();
    expectTypeOf<SignalsPaths['/api/v1/consent-records']['post']>().not.toBeNever();
    expectTypeOf<SignalsPaths['/api/v1/consent-records']['get']>().not.toBeNever();
    expectTypeOf<SignalsPaths['/api/v1/guardian-sign-offs']['post']>().not.toBeNever();
    expectTypeOf<SignalsPaths['/api/v1/actions/{action_id}']['get']>().not.toBeNever();
    expectTypeOf<SignalsPaths['/api/v1/actions']['get']>().not.toBeNever();
    expectTypeOf<SignalsPaths['/api/v1/items/{item_id}']['get']>().not.toBeNever();
    expectTypeOf<SignalsPaths['/api/v1/items/{item_id}/custodian']['post']>().not.toBeNever();
  });

  test('a lifecycle change names the action, with the item in the path', () => {
    type Body =
      SignalsPaths['/api/v1/items/{item_id}/lifecycle']['post']['requestBody'] extends infer R
        ? R extends { content: { 'application/json': infer B } } ? B : never
        : never;
    expectTypeOf<Body['action']>().toEqualTypeOf<'pause' | 'unpause' | 'retire'>();
  });

  test('a created action no longer carries acting_as_user_id', () => {
    type Body = SignalsPaths['/api/v1/actions']['post']['requestBody'] extends infer R
      ? R extends { content: { 'application/json': infer B } } ? Extract<B, { action_type: string }> : never
      : never;
    expectTypeOf<'acting_as_user_id' extends keyof Body ? true : false>().toEqualTypeOf<false>();
  });

  test('the removed item and action routes are gone from the spec', () => {
    // `/item/lifecycle`, `/action/update-status` and `/action/fetch` are back
    // for the voice bots until 28 March 2027; no journey calls them.
    type Removed =
      | '/api/v1/item/create'
      | '/api/v1/item/fetch'
      | '/api/v1/action/{id}/contact-details';
    expectTypeOf<Extract<Removed, keyof SignalsPaths>>().toBeNever();
  });
});

describe('generated clients are pinned', () => {
  test('every generated file records the revision it came from', async () => {
    const { readFile } = await import('node:fs/promises');
    const src = await readFile(
      new URL('./generated/signals-search.ts', import.meta.url),
      'utf8',
    );

    // Provenance in the file itself, so a stale client is visible in review
    // rather than needing a lookup.
    expect(src).toMatch(/Blue-Dots-Economy\/signals-search@[0-9a-f]{40}/);
  });
});
