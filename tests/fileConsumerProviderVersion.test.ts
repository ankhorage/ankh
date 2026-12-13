import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { expect, test } from 'bun:test';

import { createFileConsumerProviderManifestSource } from '../src/features/providers/adapters/outbound/createFileConsumerProviderManifestSource.js';

test('resolves a caret from lockfile-confirmed installed consumer bytes, not catalog latest', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ankh-provider-caret-'));
  const source = createFileConsumerProviderManifestSource();
  try {
    await writeFile(path.join(root, 'package.json'), '{"name":"consumer"}\n');
    await writeFile(
      path.join(root, 'bun.lock'),
      '{"workspaces":{"":{"dependencies":{"@ankhorage/devtools":"^2.4.2"}}},"packages":{"@ankhorage/devtools":["@ankhorage/devtools@2.4.3"]}}\n',
    );
    const installed = path.join(root, 'node_modules', '@ankhorage', 'devtools');
    await mkdir(installed, { recursive: true });
    await writeFile(
      path.join(installed, 'package.json'),
      '{"name":"@ankhorage/devtools","version":"2.4.3"}\n',
    );
    expect(await source.readInstalledVersionAsync(root, '@ankhorage/devtools', '^2.4.2')).toBe(
      '2.4.3',
    );
    expect(await source.readInstalledVersionAsync(root, '@ankhorage/missing', '^2.4.2')).toBeNull();
    await expectFailure(
      source.readInstalledVersionAsync(root, '../escape', '^2.4.2'),
      'Invalid provider package name',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects an installed provider when its lockfile conflicts with the consumer manifest', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ankh-provider-lock-mismatch-'));
  try {
    await writeFile(path.join(root, 'package.json'), '{"name":"consumer"}\n');
    await writeFile(
      path.join(root, 'bun.lock'),
      '{"workspaces":{"":{"dependencies":{"@ankhorage/devtools":"^3.0.0"}}},"packages":{"@ankhorage/devtools":["@ankhorage/devtools@2.4.3"]}}\n',
    );
    const installed = path.join(root, 'node_modules', '@ankhorage', 'devtools');
    await mkdir(installed, { recursive: true });
    await writeFile(
      path.join(installed, 'package.json'),
      '{"name":"@ankhorage/devtools","version":"2.4.3"}\n',
    );
    const source = createFileConsumerProviderManifestSource();
    await expectFailure(
      source.readInstalledVersionAsync(root, '@ankhorage/devtools', '^2.4.2'),
      'does not match the manifest declaration',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('resolves a workspace-local provider from its package identity, not its consumer directory', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ankh-provider-local-lock-mismatch-'));
  const consumer = path.join(root, 'apps', 'consumer');
  try {
    await mkdir(consumer, { recursive: true });
    await writeFile(path.join(root, 'package.json'), '{"workspaces":["apps/*"]}\n');
    await writeFile(path.join(consumer, 'package.json'), '{"name":"consumer"}\n');
    await writeFile(
      path.join(root, 'bun.lock'),
      '{"workspaces":{"apps/consumer":{"dependencies":{"@ankhorage/devtools":"^2.4.2"}},"providers/devtools":{"name":"@ankhorage/devtools","version":"2.4.3"}},"packages":{"@ankhorage/devtools":["@ankhorage/devtools@workspace:providers/devtools"]}}\n',
    );
    const installed = path.join(consumer, 'node_modules', '@ankhorage', 'devtools');
    await mkdir(installed, { recursive: true });
    await writeFile(
      path.join(installed, 'package.json'),
      '{"name":"@ankhorage/devtools","version":"2.4.3"}\n',
    );
    const source = createFileConsumerProviderManifestSource();
    expect(await source.readInstalledVersionAsync(consumer, '@ankhorage/devtools', '^2.4.2')).toBe(
      '2.4.3',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects a workspace-local provider when its lockfile package identity conflicts', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ankh-provider-workspace-lock-mismatch-'));
  const consumer = path.join(root, 'apps', 'consumer');
  try {
    await mkdir(consumer, { recursive: true });
    await writeFile(path.join(root, 'package.json'), '{"workspaces":["apps/*"]}\n');
    await writeFile(path.join(consumer, 'package.json'), '{"name":"consumer"}\n');
    await writeFile(
      path.join(root, 'bun.lock'),
      '{"workspaces":{"apps/consumer":{"dependencies":{"@ankhorage/devtools":"^2.4.2"}},"providers/devtools":{"name":"@ankhorage/devtools","version":"2.4.4"}},"packages":{"@ankhorage/devtools":["@ankhorage/devtools@workspace:providers/devtools"]}}\n',
    );
    const installed = path.join(consumer, 'node_modules', '@ankhorage', 'devtools');
    await mkdir(installed, { recursive: true });
    await writeFile(
      path.join(installed, 'package.json'),
      '{"name":"@ankhorage/devtools","version":"2.4.3"}\n',
    );
    const source = createFileConsumerProviderManifestSource();
    await expectFailure(
      source.readInstalledVersionAsync(consumer, '@ankhorage/devtools', '^2.4.2'),
      'does not confirm installed @ankhorage/devtools@2.4.3',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects conflicting provider declarations across lockfile dependency fields', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ankh-provider-conflicting-lock-declarations-'));
  try {
    await writeFile(path.join(root, 'package.json'), '{"name":"consumer"}\n');
    await writeFile(
      path.join(root, 'bun.lock'),
      '{"workspaces":{"":{"dependencies":{"@ankhorage/devtools":"^2.4.2"},"devDependencies":{"@ankhorage/devtools":"^3.0.0"}}},"packages":{"@ankhorage/devtools":["@ankhorage/devtools@2.4.3"]}}\n',
    );
    const installed = path.join(root, 'node_modules', '@ankhorage', 'devtools');
    await mkdir(installed, { recursive: true });
    await writeFile(
      path.join(installed, 'package.json'),
      '{"name":"@ankhorage/devtools","version":"2.4.3"}\n',
    );
    const source = createFileConsumerProviderManifestSource();
    await expectFailure(
      source.readInstalledVersionAsync(root, '@ankhorage/devtools', '^2.4.2'),
      'declares conflicting ranges',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects installed files with a mismatched provider identity', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ankh-provider-identity-'));
  try {
    await writeFile(path.join(root, 'package.json'), '{"name":"consumer"}\n');
    const installed = path.join(root, 'node_modules', '@ankhorage', 'devtools');
    await mkdir(installed, { recursive: true });
    await writeFile(path.join(installed, 'package.json'), '{"name":"fake","version":"2.4.2"}\n');
    const source = createFileConsumerProviderManifestSource();
    await expectFailure(
      source.readInstalledVersionAsync(root, '@ankhorage/devtools', '^2.4.2'),
      'Installed provider metadata is invalid',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/*** Assert one provider read rejects with an expected diagnostic. */
async function expectFailure(result: Promise<unknown>, fragment: string): Promise<void> {
  await result.then(
    () => {
      throw new Error('Expected provider version read to fail.');
    },
    (error: unknown) => {
      expect(error).toBeInstanceOf(Error);
      if (error instanceof Error) expect(error.message).toContain(fragment);
    },
  );
}
