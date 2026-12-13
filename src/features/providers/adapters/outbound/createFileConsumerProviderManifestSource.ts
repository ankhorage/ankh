import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { findWorkspaceRoots } from '../../../../workspace.js';
import type { ConsumerProviderManifestSource } from '../../application/ports/outbound/consumerProviderManifestSource.js';

/*** Create the filesystem adapter that reads the invoking consumer package manifest. */
export function createFileConsumerProviderManifestSource(): ConsumerProviderManifestSource {
  return {
    async readAsync(cwd) {
      const { currentPackageRoot } = await findWorkspaceRoots(cwd);
      if (currentPackageRoot === null) return null;
      const packageJsonPath = path.join(currentPackageRoot, 'package.json');
      let value: unknown;
      try {
        value = JSON.parse(await readFile(packageJsonPath, 'utf8')) as unknown;
      } catch (error) {
        throw new Error(`Could not read consumer package manifest at ${packageJsonPath}.`, {
          cause: error,
        });
      }
      if (!isRecord(value)) {
        throw new Error(`Consumer package manifest at ${packageJsonPath} must be a JSON object.`);
      }
      return value;
    },
    async readInstalledVersionAsync(cwd, packageName, range) {
      if (!isValidNpmPackageName(packageName)) {
        throw new Error(`Invalid provider package name: ${packageName}.`);
      }
      const { currentPackageRoot, workspaceRoot } = await findWorkspaceRoots(cwd);
      if (currentPackageRoot === null) return null;
      const lockfileRoot = workspaceRoot ?? currentPackageRoot;

      for (const root of new Set([currentPackageRoot, workspaceRoot])) {
        if (root === null) continue;
        const packageJsonPath = path.join(
          root,
          'node_modules',
          ...packageName.split('/'),
          'package.json',
        );
        try {
          const value = JSON.parse(await readFile(packageJsonPath, 'utf8')) as unknown;
          if (!isRecord(value) || value.name !== packageName || typeof value.version !== 'string') {
            throw new Error(`Installed provider metadata is invalid at ${packageJsonPath}.`);
          }
          if (!isSemanticDependencyRange(range) || !Bun.semver.satisfies(value.version, range)) {
            return null;
          }
          const lockfile = await readLockfileAsync(lockfileRoot);
          verifyLockfileDeclaration(lockfile, lockfileRoot, currentPackageRoot, packageName, range);
          verifyLockfilePackage(lockfile, packageName, value.version);
          return value.version;
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
          throw error;
        }
      }
      return null;
    },
  };
}

/*** Read the Bun lockfile that must confirm the consumer's installed provider identity. */
async function readLockfileAsync(lockfileRoot: string): Promise<Record<string, unknown>> {
  const lockfilePath = path.join(lockfileRoot, 'bun.lock');
  let value: unknown;
  try {
    value = Bun.JSONC.parse(await readFile(lockfilePath, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read consumer Bun lockfile at ${lockfilePath}.`, { cause: error });
  }
  if (!isRecord(value))
    throw new Error(`Consumer Bun lockfile at ${lockfilePath} must be a JSON object.`);
  return value;
}

/*** Verify that the lockfile preserves the invoking consumer's declared dependency range. */
function verifyLockfileDeclaration(
  lockfile: Record<string, unknown>,
  lockfileRoot: string,
  consumerRoot: string,
  packageName: string,
  range: string,
): void {
  const workspaceKey = path.relative(lockfileRoot, consumerRoot).split(path.sep).join('/');
  const { workspaces } = lockfile;
  const workspace = isRecord(workspaces)
    ? Object.entries(workspaces).find(([name]) => name === workspaceKey)?.[1]
    : undefined;
  const declaredRange = isRecord(workspace) ? readDeclaredRange(workspace, packageName) : undefined;
  if (declaredRange !== range) {
    throw new Error(
      `Consumer Bun lockfile does not match the manifest declaration for ${packageName}. Run bun install --frozen-lockfile.`,
    );
  }
}

/*** Read one unambiguous declared dependency range from a Bun workspace lock entry. */
function readDeclaredRange(workspace: Record<string, unknown>, packageName: string): unknown {
  const ranges = [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ].flatMap((field) => {
    const dependencies = Object.entries(workspace).find(([name]) => name === field)?.[1];
    if (!isRecord(dependencies)) return [];
    const declaredDependency = Object.entries(dependencies).find(
      ([name]) => name === packageName,
    )?.[1];
    return declaredDependency === undefined ? [] : [declaredDependency];
  });
  const uniqueRanges = [...new Set(ranges)];
  if (uniqueRanges.length > 1) {
    throw new Error(`Consumer Bun lockfile declares conflicting ranges for ${packageName}.`);
  }
  return uniqueRanges[0];
}

/*** Verify that the lockfile's resolved package identity matches the installed provider version. */
function verifyLockfilePackage(
  lockfile: Record<string, unknown>,
  packageName: string,
  installedVersion: string,
): void {
  const { packages } = lockfile;
  const packageKey = getLockfilePackageKey(packageName);
  const lockEntry = isRecord(packages)
    ? Object.entries(packages).find(([name]) => name === packageKey)?.[1]
    : undefined;
  const [identifier] = isUnknownArray(lockEntry) ? lockEntry : [];
  if (
    identifier !== `${packageName}@${installedVersion}` &&
    !isLockfileWorkspacePackage(lockfile, identifier, packageName, installedVersion)
  ) {
    throw new Error(
      `Consumer Bun lockfile does not confirm installed ${packageName}@${installedVersion}. Run bun install --frozen-lockfile.`,
    );
  }
}

/*** Get the Bun lockfile package key for one concrete node_modules installation location. */
function getLockfilePackageKey(packageName: string): string {
  return packageName;
}

/*** Verify a workspace lock entry against its declared package identity and installed version. */
function isLockfileWorkspacePackage(
  lockfile: Record<string, unknown>,
  identifier: unknown,
  packageName: string,
  installedVersion: string,
): boolean {
  if (typeof identifier !== 'string' || !identifier.startsWith(`${packageName}@workspace:`)) {
    return false;
  }
  const workspacePath = identifier.slice(`${packageName}@workspace:`.length);
  const { workspaces } = lockfile;
  const workspace = isRecord(workspaces)
    ? Object.entries(workspaces).find(([name]) => name === workspacePath)?.[1]
    : undefined;
  return (
    isRecord(workspace) && workspace.name === packageName && workspace.version === installedVersion
  );
}

/*** Accept standard SemVer dependency ranges while rejecting tags, protocols, paths, and aliases. */
function isSemanticDependencyRange(range: string): boolean {
  return range.split('||').every((alternative) => {
    const normalized = alternative.trim().replace(/\s+-\s+/gu, ' ');
    if (normalized === '') return false;
    return normalized.split(/\s+/u).every((token) => isSemanticRangeToken(token));
  });
}

/*** Recognize one comparator or wildcard token within a standard SemVer dependency range. */
function isSemanticRangeToken(token: string): boolean {
  return /^(?:[~^]|<=|>=|<|>|=)?(?:v?(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*|[xX*]))?(?:\.(?:0|[1-9]\d*|[xX*]))?(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?|[xX*])$/u.test(
    token,
  );
}

/*** Validate package-name segments before using them in a filesystem path. */
function isValidNpmPackageName(packageName: string): boolean {
  const segments = packageName.split('/');
  if (segments.length !== 1 && segments.length !== 2) return false;
  return segments.every((segment, index) => {
    const candidate =
      index === 0 && segments.length === 2 && segment.startsWith('@') ? segment.slice(1) : segment;
    return /^[a-z0-9][a-z0-9._-]*$/u.test(candidate);
  });
}

/*** Narrow an unknown JSON value to a non-array object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/*** Narrow an unknown value to an array without widening its entries to any. */
function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}
