import { describe, expect, test } from 'vitest';
import {
  imageTagsFromEnv,
  localImagesFromEnv,
  releaseTagFromEnv,
  seedForJourney,
  seedFromEnv,
  targetFromEnv,
} from './from_env.js';

describe('targetFromEnv', () => {
  test('reads a dot-only target', () => {
    expect(targetFromEnv({ JOURNEY_TARGET: 'purple_dot' })).toEqual({
      dot: 'purple_dot', instance: null,
    });
  });

  test('reads a dot/instance target', () => {
    expect(targetFromEnv({ JOURNEY_TARGET: 'blue_dot/ka-dhwd' })).toEqual({
      dot: 'blue_dot', instance: 'ka-dhwd',
    });
  });

  test('defaults to purple_dot when unset, for a bare local run', () => {
    expect(targetFromEnv({})).toEqual({ dot: 'purple_dot', instance: null });
  });

  test('refuses a malformed value rather than testing something else', () => {
    // Silently falling back would run purple and report the value asked
    // for, which is a green for a target that was never exercised.
    expect(() => targetFromEnv({ JOURNEY_TARGET: 'a/b/c' })).toThrow(/JOURNEY_TARGET/);
  });
});

describe('releaseTagFromEnv', () => {
  test('reads the release tag CI is verifying', () => {
    expect(releaseTagFromEnv({ JOURNEY_RELEASE_TAG: '202609-s1-rc1' })).toBe('202609-s1-rc1');
  });

  test('is null when unset, so a local run uses the default tags', () => {
    expect(releaseTagFromEnv({})).toBeNull();
  });

  test('refuses a value that is not a release tag', () => {
    // A branch name here would boot that branch's images while the report
    // says a release was verified.
    expect(() => releaseTagFromEnv({ JOURNEY_RELEASE_TAG: 'develop' })).toThrow(
      /JOURNEY_RELEASE_TAG/,
    );
  });

  test('accepts the fleet-wide release tag shape', () => {
    expect(releaseTagFromEnv({ JOURNEY_RELEASE_TAG: '202608-s2-rc11' })).toBe('202608-s2-rc11');
  });
});

describe('seedFromEnv', () => {
  test('uses an explicit seed when given', () => {
    expect(seedFromEnv({ JOURNEY_SEED: 'abc123' })).toBe('abc123');
  });

  test('derives a stable seed from the run when not given', () => {
    // Stable WITHIN a run so every journey in it shares fixtures, and
    // printed so a failure can be reproduced exactly.
    const env = { JOURNEY_RELEASE_TAG: '202609-s1-rc1', JOURNEY_TARGET: 'purple_dot' };

    expect(seedFromEnv(env)).toBe(seedFromEnv(env));
  });

  test('differs between targets, so two targets do not collide', () => {
    const a = seedFromEnv({ JOURNEY_RELEASE_TAG: 't', JOURNEY_TARGET: 'purple_dot' });
    const b = seedFromEnv({ JOURNEY_RELEASE_TAG: 't', JOURNEY_TARGET: 'blue_dot/ka-dhwd' });

    expect(a).not.toBe(b);
  });

  test('is never empty, since an empty seed silently disables determinism', () => {
    expect(seedFromEnv({}).length).toBeGreaterThan(0);
  });
});

describe('imageTagsFromEnv', () => {
  test('reads per-service tags', () => {
    const tags = imageTagsFromEnv({
      JOURNEY_IMAGE_TAGS: 'signals-dpg=202609-s1-rc2,signals-search=202609-s1-rc1',
    });

    expect(tags).toEqual({
      'signals-dpg': '202609-s1-rc2',
      'signals-search': '202609-s1-rc1',
    });
  });

  test('is empty when unset', () => {
    expect(imageTagsFromEnv({})).toEqual({});
  });

  test('rejects an unknown service rather than ignoring it', () => {
    // A typo'd service name would otherwise be silently dropped and that
    // service would quietly run on its default tag.
    expect(() => imageTagsFromEnv({ JOURNEY_IMAGE_TAGS: 'signals-dgp=x' })).toThrow(
      /signals-dgp/,
    );
  });

  test('ignores empty entries, which a dispatch form produces', () => {
    expect(imageTagsFromEnv({ JOURNEY_IMAGE_TAGS: 'signals-dpg=,,signals-search=x' }))
      .toEqual({ 'signals-search': 'x' });
  });
});

describe('seedFromEnv run distinctness', () => {
  test('differs between two runs of the same tag and target', () => {
    // The seed now derives the participant address, and the upsert is keyed
    // on it. Without a per-run component, re-verifying the same tag would
    // update the previous run's participant rather than create one.
    const base = { JOURNEY_RELEASE_TAG: '202609-s1-rc1', JOURNEY_TARGET: 'purple_dot' };

    expect(seedFromEnv({ ...base, GITHUB_RUN_ID: '1' })).not.toBe(
      seedFromEnv({ ...base, GITHUB_RUN_ID: '2' }),
    );
  });

  test('an explicit seed still reproduces exactly, which is the point of it', () => {
    expect(seedFromEnv({ JOURNEY_SEED: 'abc', GITHUB_RUN_ID: '1' })).toBe(
      seedFromEnv({ JOURNEY_SEED: 'abc', GITHUB_RUN_ID: '2' }),
    );
  });
});

describe('seedForJourney', () => {
  test('gives two journeys in one run different fixtures', () => {
    // Every journey took the run's seed, so two that both create a seeker
    // profile minted the SAME participant address -- the upsert is keyed on
    // it, so the second updated the first's participant -- and identical
    // item_state, leaving the search assertion ambiguous about which
    // journey's item it matched. signals-dpg's own e2e suite hit this as
    // every parallel worker minting one phone number (signals-dpg#663).
    expect(seedForJourney('run-1', 'J2')).not.toBe(seedForJourney('run-1', 'J3'));
  });

  test('is reproducible, so a replay still replays', () => {
    expect(seedForJourney('run-1', 'J2')).toBe(seedForJourney('run-1', 'J2'));
  });

  test('carries the run seed, so a failure names something findable', () => {
    expect(seedForJourney('run-1', 'J2')).toContain('run-1');
  });
});

describe('localImagesFromEnv', () => {
  test('maps a booted service to a locally built image', () => {
    expect(localImagesFromEnv({ JOURNEY_LOCAL_IMAGES: 'signals-dpg=e2e-signals-api:dev' })).toEqual({
      'signals-dpg': 'e2e-signals-api:dev',
    });
  });

  test('is empty when unset, so every image comes from the registry', () => {
    expect(localImagesFromEnv({})).toEqual({});
  });

  test('refuses a service the stack does not boot, and an entry with no image', () => {
    expect(() => localImagesFromEnv({ JOURNEY_LOCAL_IMAGES: 'aggregator-dpg=x:1' })).toThrow(/does not boot/);
    expect(() => localImagesFromEnv({ JOURNEY_LOCAL_IMAGES: 'signals-dpg=' })).toThrow(/no image/);
  });
});
