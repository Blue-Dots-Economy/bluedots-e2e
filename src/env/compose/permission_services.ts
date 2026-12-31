import {
  AGGREGATOR_PORT,
  KEYCLOAK_REALM,
  OPA_PORT,
  SIGNALS_API_CLIENT_ID,
} from './stack_env.js';

/** The OPA release aggregator-dpg tests its policy on (its ci.yml). */
export const OPA_IMAGE =
  'openpolicyagent/opa:1.21.1@sha256:d3a9a6bd4fbcb0f4403294b0d0b239b07be163ac118a46df7d50045b52e52053';

const TOKEN_FILE = '/token/token';

/** Keeps a current signals-api service token in a file OPA reads on every request. */
const KEEP_TOKEN = [
  "const { renameSync, writeFileSync } = require('fs');",
  'const refresh = async () => {',
  `  const r = await fetch('http://keycloak:8080/realms/${KEYCLOAK_REALM}/protocol/openid-connect/token', {`,
  "    method: 'POST',",
  '    body: new URLSearchParams({',
  `      grant_type: 'client_credentials', client_id: '${SIGNALS_API_CLIENT_ID}', client_secret: process.env.CLIENT_SECRET,`,
  '    }),',
  '  });',
  "  if (!r.ok) throw new Error(r.status + ' ' + (await r.text()));",
  `  writeFileSync('${TOKEN_FILE}.new', (await r.json()).access_token);`,
  `  renameSync('${TOKEN_FILE}.new', '${TOKEN_FILE}');`,
  '};',
  'const loop = () => refresh().then(() => 60000, (e) => { console.error(String(e)); return 2000; })',
  '  .then((ms) => setTimeout(loop, ms));',
  'loop();',
].join('\n');

/**
 * The permission check: the real OPA, polling the bundle aggregator-dpg
 * serves (its access policy, role catalogue and org tree), as the sidecar in a
 * deployment does. Nothing here decides anything itself.
 *
 * One difference from a deployment, in how OPA signs in to fetch the bundle:
 * its own client-credentials login refuses a token address that is not https,
 * and this stack has no TLS. So a helper gets the same signals-api service
 * token and OPA sends it from a file. The route's own check of that token is
 * unchanged.
 *
 * It polls every second or two instead of every few minutes, so an
 * organisation a run creates is in the tree within seconds.
 */
export function renderPermissionServices(opts: { aggregatorImage: string }): string {
  return `
  opa-bundle-token:
    image: ${opts.aggregatorImage}
    restart: unless-stopped
    # The shared volume starts out owned by root.
    user: "0:0"
    entrypoint: ["node", "-e", ${JSON.stringify(KEEP_TOKEN)}]
    environment:
      CLIENT_SECRET: \${SIGNALS_API_SECRET}
    volumes:
      - opa-bundle-token:/token
    healthcheck:
      test: ["CMD", "node", "-e", "require('fs').accessSync('${TOKEN_FILE}')"]
      interval: 3s
      timeout: 3s
      retries: 20
    depends_on:
      keycloak:
        condition: service_healthy

  # Starts before aggregator-api, which it polls until the bundle is there.
  # Until then Signals refuses only forwarded calls, and seeding waits for it.
  opa:
    image: ${OPA_IMAGE}
    restart: unless-stopped
    command:
      - run
      - --server
      - --addr=0.0.0.0:${OPA_PORT}
      - --log-level=error
      - --disable-telemetry
      - --set=services.aggregator.url=http://aggregator-api:${AGGREGATOR_PORT}
      - --set=services.aggregator.credentials.bearer.token_path=${TOKEN_FILE}
      - --set=bundles.signals.service=aggregator
      - --set=bundles.signals.resource=/v1/opa/bundles/signals.tar.gz
      - --set=bundles.signals.polling.min_delay_seconds=1
      - --set=bundles.signals.polling.max_delay_seconds=2
    volumes:
      - opa-bundle-token:/token:ro
    depends_on:
      opa-bundle-token:
        condition: service_healthy
`;
}
