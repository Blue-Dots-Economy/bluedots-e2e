import { SERVICES, SERVICE_REGISTRY, type Service } from '../services/registry.js';

/**
 * Where each service's committed OpenAPI spec lives.
 *
 * The specs are fetched at the ref a run resolved, never vendored into this
 * repository. Vendoring lets them drift silently, which is the same argument
 * the design makes against baking network schemas.
 */
export const SPEC_SOURCES = Object.fromEntries(
  SERVICES.filter((s) => SERVICE_REGISTRY[s].openapi !== null).map((s) => [
    s,
    { repo: SERVICE_REGISTRY[s].repo, path: SERVICE_REGISTRY[s].openapi as string },
  ]),
) as Record<Service, { repo: string; path: string }>;

export type SpecService = Service;

/**
 * notification-service publishes no openapi.json. Recorded here rather than
 * merely omitted, so nobody "fixes" the gap by vendoring a hand-written spec
 * that would then drift from the service with nothing to catch it.
 */
export const specsWithoutOpenapi = SERVICES.filter(
  (s) => SERVICE_REGISTRY[s].openapi === null,
);

export type SpecFetcher = {
  /** Resolve a branch or tag to the commit sha it currently points at. */
  resolveSha: (repo: string, ref: string) => Promise<string>;
  /** Read a file at a pinned sha, or null when it does not exist. */
  readFile: (repo: string, path: string, sha: string) => Promise<string | null>;
};

export type FetchedSpec = { sha: string; body: string };

/**
 * Fetch each spec at a pinned commit.
 *
 * A branch ref moves, so generating from `develop` twice could yield
 * different clients with no record of why. Resolving to a sha first makes the
 * generated client attributable to an exact revision.
 */
export async function fetchSpecs(
  refs: Partial<Record<SpecService, string>>,
  fetcher: SpecFetcher,
): Promise<Partial<Record<SpecService, FetchedSpec>>> {
  const out: Partial<Record<SpecService, FetchedSpec>> = {};
  const missing: string[] = [];

  for (const [service, ref] of Object.entries(refs) as [SpecService, string][]) {
    const source = SPEC_SOURCES[service];
    const sha = await fetcher.resolveSha(source.repo, ref);
    const body = await fetcher.readFile(source.repo, source.path, sha);
    if (body === null) {
      missing.push(`${service} (${source.repo}@${sha}:${source.path})`);
      continue;
    }
    out[service] = { sha, body };
  }

  if (missing.length > 0) {
    throw new Error(`SPEC_NOT_FOUND: ${missing.join(', ')}`);
  }
  return out;
}

/** The env var that points a service's client at a local spec file. */
export const specFileVar = (service: SpecService): string =>
  `SPEC_FILE_${service.toUpperCase().replace(/-/g, '_')}`;

/**
 * Local spec files to generate from instead of GitHub, keyed by service.
 *
 * For a provider change that is not pushed yet: `SPEC_FILE_SIGNALS_DPG=
 * ../signals-dpg/openapi.json pnpm clients:generate` regenerates that one
 * client and leaves the others as committed. A client generated this way is
 * marked as local in its header and in PROVENANCE.txt, and must be
 * regenerated from the merged provider before the change merges here.
 */
export function localSpecFiles(
  env: Record<string, string | undefined>,
): Partial<Record<SpecService, string>> {
  const out: Partial<Record<SpecService, string>> = {};
  for (const service of Object.keys(SPEC_SOURCES) as SpecService[]) {
    const file = env[specFileVar(service)];
    if (file !== undefined && file.trim() !== '') out[service] = file.trim();
  }
  return out;
}
