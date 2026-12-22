// Types for the plain-JS stub. The implementation is deliberately .js so the
// container runs the same file the tests import; this only describes it.
import type { Server } from 'node:http';

export const ROLES: Record<string, string[]>;
export function decide(input: unknown): { allow: boolean; reasons: string[]; mode: 'enforce' };
export function createServer(http: typeof import('node:http')): Server;
