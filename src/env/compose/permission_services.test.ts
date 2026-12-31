import { describe, expect, test } from 'vitest';
import { renderPermissionServices } from './permission_services.js';

const yaml = renderPermissionServices({ aggregatorImage: 'aggregator:x' });

describe('renderPermissionServices', () => {
  test('runs the real OPA on the bundle aggregator-dpg serves', () => {
    expect(yaml).toMatch(/image: openpolicyagent\/opa:[\d.]+@sha256:/);
    expect(yaml).toContain('services.aggregator.url=http://aggregator-api:4000');
    expect(yaml).toContain('bundles.signals.resource=/v1/opa/bundles/signals.tar.gz');
  });

  test('takes the service secret from the environment, never the file', () => {
    expect(yaml).toContain('CLIENT_SECRET: ${SIGNALS_API_SECRET}');
  });
});
