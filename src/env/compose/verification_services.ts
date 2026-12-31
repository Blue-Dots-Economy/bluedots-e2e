import type { ResolvedTarget } from '../../targets/target_discovery.js';
import {
  AGGREGATOR_CLIENT_ID,
  AGGREGATOR_DB,
  AGGREGATOR_PORT,
  DID_HOST,
  IDENTITY_DB,
  KEYCLOAK_ISSUER,
  OPA_URL,
  SUNBIRD_URL,
} from './stack_env.js';

export const SUNBIRD_IMAGE = 'ghcr.io/sunbird-rc/sunbird-rc-identity-service:v2.1.0.1';
const VAULT_IMAGE = 'hashicorp/vault:1.13.3';
const PSQL_IMAGE = 'postgres:17-bookworm';
const NETWORKS_PORT = 8765;
const KEYCLOAK_PORT = new URL(KEYCLOAK_ISSUER).port;

const STATIC_SERVER = [
  "const h=require('http'),f=require('fs'),p=require('path');",
  'h.createServer((q,r)=>{',
  "const n=p.join('/networks',p.normalize(decodeURIComponent(q.url.split('?')[0])));",
  'f.readFile(n,(e,b)=>{if(e){r.writeHead(404);r.end();return}',
  "r.writeHead(200,{'content-type':'application/json'});r.end(b)})",
  `}).listen(${NETWORKS_PORT})`,
].join('');

const KEYCLOAK_FORWARDER = [
  "const n=require('net');",
  "n.createServer(c=>{const s=n.connect(8080,'keycloak');c.pipe(s).pipe(c);",
  "c.on('error',()=>s.destroy());s.on('error',()=>c.destroy())})",
  `.listen(${KEYCLOAK_PORT},'127.0.0.1')`,
].join('');

const CREATE_DATABASES = [AGGREGATOR_DB, IDENTITY_DB]
  .map(
    (db) =>
      `(psql -h postgres -U postgres -d postgresdb -tAc "select 1 from pg_database where datname='${db}'" | grep -q 1 || ` +
      `psql -h postgres -U postgres -d postgresdb -c "create database ${db}")`,
  )
  .join(' && ');

const nodeHealth = (port: number, path: string) =>
  JSON.stringify([
    'CMD',
    'node',
    '-e',
    `fetch('http://127.0.0.1:${port}${path}').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))`,
  ]);

/**
 * The services profile verification needs beyond the Signals base: aggregator-api,
 * Sunbird RC identity with its Vault, the databases each migrates, and the two helpers.
 */
export function renderVerificationServices(opts: {
  target: ResolvedTarget;
  aggregatorImage: string;
  networksDir: string;
}): string {
  const { aggregatorImage } = opts;
  return `
  journey-db-init:
    image: ${PSQL_IMAGE}
    restart: "no"
    depends_on:
      postgres:
        condition: service_healthy
    environment:
      PGPASSWORD: \${POSTGRES_PASSWORD}
    entrypoint: ["sh", "-c"]
    command: [${JSON.stringify(CREATE_DATABASES)}]

  vault:
    image: ${VAULT_IMAGE}
    restart: unless-stopped
    command: ["server", "-dev", "-dev-listen-address=0.0.0.0:8200"]
    cap_add: ["IPC_LOCK"]
    environment:
      VAULT_DEV_ROOT_TOKEN_ID: \${VAULT_DEV_ROOT_TOKEN}
    healthcheck:
      test: ["CMD", "sh", "-c", "VAULT_ADDR=http://127.0.0.1:8200 vault status"]
      interval: 3s
      timeout: 3s
      retries: 30

  vault-init:
    image: ${VAULT_IMAGE}
    restart: "no"
    environment:
      VAULT_ADDR: http://vault:8200
      VAULT_TOKEN: \${VAULT_DEV_ROOT_TOKEN}
    entrypoint: ["sh", "-c"]
    command: ["vault secrets list | grep -q '^kv/' || vault secrets enable -path=kv kv-v2"]
    depends_on:
      vault:
        condition: service_healthy

  sunbird-identity:
    image: ${SUNBIRD_IMAGE}
    platform: linux/amd64
    restart: unless-stopped
    environment:
      DATABASE_URL: postgres://postgres:\${POSTGRES_PASSWORD}@postgres:5432/${IDENTITY_DB}
      VAULT_ADDR: http://vault:8200
      VAULT_BASE_URL: http://vault:8200/v1
      VAULT_ROOT_PATH: http://vault:8200/v1/kv
      VAULT_TOKEN: \${VAULT_DEV_ROOT_TOKEN}
      VAULT_TIMEOUT: "5000"
      VAULT_PROXY: "false"
      ENABLE_AUTH: "false"
      SIGNING_ALGORITHM: Ed25519Signature2020
      WEB_DID_BASE_URL: https://${DID_HOST}
    healthcheck:
      test: ["CMD-SHELL", "curl -fs http://127.0.0.1:3332/health >/dev/null || exit 1"]
      interval: 3s
      timeout: 3s
      start_period: 60s
      retries: 40
    depends_on:
      journey-db-init:
        condition: service_completed_successfully
      vault-init:
        condition: service_completed_successfully

  aggregator-networks:
    image: ${aggregatorImage}
    restart: unless-stopped
    entrypoint: ["node", "-e", ${JSON.stringify(STATIC_SERVER)}]
    volumes:
      - ${opts.networksDir}:/networks:ro
    healthcheck:
      test: ${nodeHealth(NETWORKS_PORT, '/network.json')}
      interval: 3s
      timeout: 3s
      retries: 20

  aggregator-api:
    image: ${aggregatorImage}
    restart: unless-stopped
    ports:
      - "0:${AGGREGATOR_PORT}"
    environment:
      NODE_ENV: production
      PORT: "${AGGREGATOR_PORT}"
      HOST: 0.0.0.0
      DATABASE_URL: postgres://postgres:\${POSTGRES_PASSWORD}@postgres:5432/${AGGREGATOR_DB}
      RUN_MIGRATIONS_ON_BOOT: "true"
      REDIS_URL: redis://:\${REDIS_PASSWORD}@redis:6379/1
      KEYCLOAK_URL: ${KEYCLOAK_ISSUER}
      KEYCLOAK_REALM: \${KEYCLOAK_REALM}
      KEYCLOAK_ADMIN_CLIENT_ID: aggregator-api
      KEYCLOAK_ADMIN_CLIENT_SECRET: \${AGGREGATOR_API_SECRET}
      KEYCLOAK_ALLOWED_AZP: aggregator-portal
      # No journey reads an email aggregator-dpg sends, and it refuses to boot
      # unless it is given notification-service or told to run without email.
      EMAIL_DISABLED: "true"
      APPROVAL_TOKEN_SECRET: \${APPROVAL_TOKEN_SECRET}
      AGGREGATOR_NETWORK: ${opts.target.dot}
      AGGREGATOR_NETWORK_SOURCE: http://aggregator-networks:${NETWORKS_PORT}/network.json
      SIGNALSTACK_BASE_URL: http://signals-api:2742
      # Checked at boot, used only by network admin campaigns, which no journey runs.
      SIGNALSTACK_ACTING_ORG_ID: journey-unused
      SIGNALSTACK_AUTH_MODE: bearer
      SIGNALSTACK_CLIENT_ID: ${AGGREGATOR_CLIENT_ID}
      SIGNALSTACK_CLIENT_SECRET: \${SIGNALSTACK_CLIENT_SECRET}
      CREDENTIAL_SERVICE: sunbird-rc
      SUNBIRD_RC_URL: ${SUNBIRD_URL}
      SUNBIRD_RC_DID_HOST: ${DID_HOST}
      # On, because the permission bundle carries this role catalogue. The api
      # asks the same OPA for its own decisions.
      RBAC_MODE: enforce
      OPA_URL: ${OPA_URL}
      # Build the bundle on every poll, so a new organisation is in the next one.
      SIGNALS_BUNDLE_CACHE_MS: "0"
    healthcheck:
      test: ${nodeHealth(AGGREGATOR_PORT, '/health/ready')}
      interval: 3s
      timeout: 3s
      start_period: 120s
      retries: 40
    depends_on:
      journey-db-init:
        condition: service_completed_successfully
      redis:
        condition: service_healthy
      keycloak-init:
        condition: service_completed_successfully
      sunbird-identity:
        condition: service_healthy
      aggregator-networks:
        condition: service_healthy

  # Shares aggregator-api's network so the pinned issuer host reaches Keycloak from inside it.
  aggregator-keycloak-forward:
    image: ${aggregatorImage}
    restart: unless-stopped
    network_mode: "service:aggregator-api"
    entrypoint: ["node", "-e", ${JSON.stringify(KEYCLOAK_FORWARDER)}]
`;
}
