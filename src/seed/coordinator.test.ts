import { describe, expect, test } from 'vitest';
import { coordinatorSql, organisationDid } from './coordinator.js';

describe('organisationDid', () => {
  test('encodes the port the way Signals expects the issuer DID', () => {
    expect(organisationDid('org-1')).toBe('did:web:localhost%3A3332:org-1');
  });
});

describe('coordinatorSql', () => {
  test('creates an active coordinator under an aggregator organisation serving the domain', () => {
    const sql = coordinatorSql('seeker');
    expect(sql).toContain("'coordinator', cc.id, org.id, 'active'");
    expect(sql).toContain("ARRAY['seeker']");
    expect(sql).toContain("org_type = 'network_facilitator'");
  });
});
