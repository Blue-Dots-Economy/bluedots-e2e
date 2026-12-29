import { describe, expect, test } from 'vitest';
import { journeyEmail } from './email.js';

const LONG_SEED = '202612-s1-rc1-blue-dot-ka-dhwd-51568751881-j30-with-a-long-tail';

describe('journeyEmail', () => {
  test('keeps a short seed as it is', () => {
    expect(journeyEmail('journey-seeker', 's1')).toBe('journey-seeker-s1@example.test');
  });

  test('hashes a seed that would push the local part past 64 characters', () => {
    const local = journeyEmail('journey-service_provider', LONG_SEED).split('@')[0]!;
    expect(local.length).toBeLessThanOrEqual(64);
    expect(local).toMatch(/^journey-service_provider-[0-9a-f]{16}$/);
  });

  test('gives different long seeds different addresses', () => {
    expect(journeyEmail('journey-seeker', `${LONG_SEED}-a`)).not.toBe(
      journeyEmail('journey-seeker', `${LONG_SEED}-b`),
    );
  });
});
