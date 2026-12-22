// Plain JavaScript on purpose, like stub_embedder.js: this file IS what runs
// in the container, and the tests import this same file.
//
// Stands in for the OPA sidecar Signals asks whether a forwarded
// coordinator's roles hold a route's capability
// (`POST /v1/data/signals/decision`, input `{ roles, capability }`). The real
// policy and role catalogue are aggregator-dpg's, served to OPA as a bundle
// by a running aggregator-dpg; this stack boots neither, and the policy is
// tested in that repo. What a journey here covers is Signals' side: that a
// forwarded token is admitted, checked, and scoped to its org.
//
// The roles mirror aggregator-dpg's test catalogue
// (policy/signals/test_roles.json). A role not listed holds nothing, so a
// refusal is still observable.

export const ROLES = {
  coordinator: [
    'campaigns.run',
    'profiles.export',
    'profiles.onboard',
    'profiles.verify',
    'profiles.view',
    'profiles.view_pii',
  ],
};

/** The decision OPA's `signals.decision` rule returns for this input. */
export function decide(input) {
  const roles = Array.isArray(input && input.roles) ? input.roles : [];
  const capability = typeof (input && input.capability) === 'string' ? input.capability : '';
  const held = roles.some((r) => (ROLES[r] || []).includes(capability));
  return { allow: held, reasons: held ? [] : ['not_held'], mode: 'enforce' };
}

export function createServer(http) {
  return http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200).end('{}');
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/data/signals/decision') {
      res.writeHead(404).end('{"error":"not found"}');
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let input;
      try {
        input = JSON.parse(body || '{}').input;
      } catch {
        res.writeHead(400).end('{"error":"bad json"}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ result: decide(input) }));
    });
  });
}

// Entry point when run directly in the container.
if (process.argv[1] && process.argv[1].endsWith('stub_permissions.js')) {
  const http = await import('node:http');
  createServer(http.default).listen(8181, () => console.log('stub permissions on :8181'));
}
