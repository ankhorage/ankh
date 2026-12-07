import { createKnipConfig } from '@ankhorage/devtools/knip';

export default createKnipConfig({
  entry: [
    'src/index.ts',
    'src/cli/index.ts',
    'src/bin.ts',
    'examples/*/index.ts',
    'paradox.config.json',
    'tests/fixtures/canonicalDoctorProvider.ts',
  ],
});
