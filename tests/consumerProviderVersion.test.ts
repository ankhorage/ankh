import { describe, expect, test } from 'bun:test';

import { createNpmProviderReleaseSource } from '../src/features/providers/adapters/outbound/createNpmProviderReleaseSource.js';
import { resolveConsumerProviderEntryAsync } from '../src/features/providers/application/use-cases/resolveConsumerProviderEntryAsync.js';
import type { AnkhProviderCatalogEntry } from '../src/types/providers.js';
import { createCapabilities } from './capabilityFixture.js';

const latestEntry = {
  description: 'Fixture provider',
  metadata: {
    capabilities: createCapabilities(['fixture.sync']),
    category: 'fixture',
    provider: './dist/cli/index.js',
  },
  packageName: '@ankhorage/fixture',
  repositoryUrl: 'https://github.com/ankhorage/fixture',
  version: '2.0.0',
} as const satisfies AnkhProviderCatalogEntry;

describe('consumer provider version selection', () => {
  test('selects the exact consumer version instead of the catalog latest release', async () => {
    const resolved = await resolve({ dependencies: { '@ankhorage/fixture': '1.0.0' } });

    expect(resolved.version).toBe('1.0.0');
  });

  test('retains the catalog latest release when the consumer makes no provider selection', async () => {
    const resolved = await resolve({ dependencies: {} });

    expect(resolved).toEqual(latestEntry);
  });

  test.each(['^1.0.0', '~1.2.0', '>=1.0.0 <2.0.0'])(
    'resolves semantic dependency range %s to the installed exact release',
    async (range) => {
      const resolved = await resolve(
        { devDependencies: { '@ankhorage/fixture': range } },
        (version) => Promise.resolve({ ...latestEntry, version }),
        '1.2.3',
      );
      expect(resolved.version).toBe('1.2.3');
    },
  );

  test('fails closed when a caret range has no installed provider', async () => {
    await expectFailure(
      resolve({ devDependencies: { '@ankhorage/fixture': '^1.0.0' } }),
      'requires an installed compatible exact version',
    );
  });

  test('fails closed for a missing selected release', async () => {
    await expectFailure(
      resolve({ dependencies: { '@ankhorage/fixture': '1.0.0' } }, () =>
        Promise.reject(new Error('Published provider @ankhorage/fixture@1.0.0 does not exist.')),
      ),
      'does not exist',
    );
  });

  test.each(['latest', 'workspace:*', 'file:../fixture'])(
    'fails closed for invalid provider selection %s',
    async (version) => {
      await expectFailure(
        resolve({ dependencies: { '@ankhorage/fixture': version } }),
        'requires an installed compatible exact version',
      );
    },
  );

  test('fails closed for conflicting dependency declarations', async () => {
    await expectFailure(
      resolve({
        dependencies: { '@ankhorage/fixture': '1.0.0' },
        devDependencies: { '@ankhorage/fixture': '2.0.0' },
      }),
      'conflicting versions',
    );
  });

  test('validates exact published provider identity and metadata through npm', async () => {
    const source = createNpmProviderReleaseSource({
      fetchImpl: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              ankh: latestEntry.metadata,
              description: latestEntry.description,
              name: latestEntry.packageName,
              version: '1.0.0',
            }),
            { status: 200 },
          ),
        ),
    });

    const entry = await source.resolveAsync({ catalogEntry: latestEntry, version: '1.0.0' });
    expect(entry).toMatchObject({ packageName: latestEntry.packageName, version: '1.0.0' });
  });
});

/*** Resolve one fixture consumer manifest through an injected deterministic release source. */
function resolve(
  manifest: Record<string, unknown>,
  resolveRelease: (version: string) => Promise<AnkhProviderCatalogEntry> = (version) =>
    Promise.resolve({ ...latestEntry, version }),
  installedVersion: string | null = null,
): Promise<AnkhProviderCatalogEntry> {
  return resolveConsumerProviderEntryAsync({
    catalogEntry: latestEntry,
    consumerManifestSource: {
      readAsync: () => Promise.resolve(manifest),
      readInstalledVersionAsync: () => Promise.resolve(installedVersion),
    },
    cwd: '/consumer',
    providerReleaseSource: { resolveAsync: ({ version }) => resolveRelease(version) },
  });
}

/*** Assert that an asynchronous provider resolution rejects with the expected message. */
async function expectFailure(result: Promise<unknown>, message: string): Promise<void> {
  await result.then(
    () => {
      throw new Error('Expected provider resolution to fail.');
    },
    (error: unknown) => {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(message);
    },
  );
}
