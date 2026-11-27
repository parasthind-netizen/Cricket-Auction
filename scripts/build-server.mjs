// Bundles server entry points (and operational CLIs) into dist/server with esbuild.
// node_modules stay external; the generated Prisma client and shared code are bundled.
import { build } from 'esbuild';

await build({
  entryPoints: {
    main: 'src/server/main.ts',
    'worker-main': 'src/server/worker-main.ts',
    'create-admin': 'scripts/create-admin.ts',
    'seed-production': 'scripts/seed-production.ts',
    'worker-healthcheck': 'scripts/worker-healthcheck.ts',
  },
  outdir: 'dist/server',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  packages: 'external',
  sourcemap: true,
  legalComments: 'none',
  logLevel: 'info',
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
});
