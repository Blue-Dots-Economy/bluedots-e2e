import { describe, expect, test } from 'vitest';
import { renderVerificationServices } from './verification_services.js';

const yaml = renderVerificationServices({
  target: {
    id: 'blue_dot/ka-dhwd', dot: 'blue_dot', instance: 'ka-dhwd',
    networkConfigPath: '/schemas/blue_dot/ka-dhwd/network.json',
    consentPath: null, brandPath: null,
    servedDomains: 'blue_dot/seeker', networkId: 'blue_dot',
    cataloguePath: '/schemas/blue_dot/ka-dhwd/ns-catalogue.json',
  },
  aggregatorImage: 'ghcr.io/blue-dots-economy/aggregator-dpg/api@sha256:c',
  networksDir: '/run/networks',
});

describe('renderVerificationServices', () => {
  test('creates each database in its own group, so one failure cannot be skipped', () => {
    expect(yaml).toContain('(psql -h postgres');
    expect(yaml).toMatch(/create database aggregator\\\"\) && \(psql/);
  });

  test('gives aggregator-api the signer and the Signals it attaches to', () => {
    expect(yaml).toContain('CREDENTIAL_SERVICE: sunbird-rc');
    expect(yaml).toContain('SUNBIRD_RC_DID_HOST: localhost:3332');
    expect(yaml).toContain('SIGNALSTACK_BASE_URL: http://signals-api:2742');
    expect(yaml).toContain('AGGREGATOR_NETWORK: blue_dot');
  });

  test('serves aggregator-api the same staged network directory Signals reads', () => {
    expect(yaml).toContain('/run/networks:/networks:ro');
    expect(yaml).toContain('AGGREGATOR_NETWORK_SOURCE: http://aggregator-networks:8765/network.json');
  });

  test('runs the Keycloak forwarder inside aggregator-api network', () => {
    expect(yaml).toContain('network_mode: "service:aggregator-api"');
    expect(yaml).toContain('KEYCLOAK_URL: http://localhost:8080');
  });
});
