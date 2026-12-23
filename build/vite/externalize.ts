import { builtinModules } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface PackageJson {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../package.json'), 'utf8')) as PackageJson;

/**
 * Every runtime dependency (including peer and optional) must stay external:
 * it is shipped in node_modules and required at runtime, not bundled.
 */
export function runtimeDepsOf(manifest: PackageJson): string[] {
  return [
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
  ];
}
const builtins = new Set<string>(builtinModules);
const isNodeBuiltin = (id: string): boolean => id.startsWith('node:') || builtins.has(id);

/**
 * Builds the externalize predicate for a list of runtime dependency names.
 * Node builtins, electron (including its subpaths), and every listed
 * dependency (including subpath imports such as `better-sqlite3/lib/foo`) are
 * kept external so they are required at runtime instead of bundled.
 */
export function createIsExternal(deps: readonly string[]): (id: string) => boolean {
  return (id) => {
    if (id === 'electron' || id.startsWith('electron/')) return true;
    if (isNodeBuiltin(id)) return true;
    return deps.some((dep) => id === dep || id.startsWith(`${dep}/`));
  };
}

/**
 * Replaces electron-vite's externalizeDepsPlugin for the main bundle, using
 * this package's runtime dependencies. Native modules like better-sqlite3 must
 * never be bundled.
 */
export const isExternal = createIsExternal(runtimeDepsOf(pkg));

/** All that a sandboxed preload can require (Electron 45.8.2, docs/tutorial/sandbox.md, "Preload scripts"). */
const SANDBOX_MODULES = new Set(['electron', 'electron/common', 'electron/renderer']);

/**
 * The externalize predicate of the preload bundle: everything a sandboxed
 * preload cannot require is bundled. Node builtins cannot be bundled either, so
 * importing one fails the build here instead of the preload when a window loads.
 */
export function isPreloadExternal(id: string, importer = 'The preload'): boolean {
  if (isNodeBuiltin(id)) throw new Error(`${importer} imports ${id}, which a sandboxed preload cannot load`);
  return SANDBOX_MODULES.has(id);
}
