import { resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'tsdown'

const repositoryDir = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')

/**
 * Packages that stay files beside the bundles: native addons, and jsonc-parser, whose UMD wrapper passes `require`
 * through a factory that bundlers cannot follow.
 */
export const sidecarExternals = ['node-pty', 'keytar', 'jsonc-parser']

/**
 * Bundle the native host's runtime sidecar and the runtime CLI into self-contained ESM files in `outDir`. The CLI sits
 * next to the sidecar because agent connections tell agents to run `cli.mjs` from the runtime's own directory.
 */
export async function bundleSidecar(outDir: string): Promise<void> {
  await build({
    config: false,
    cwd: repositoryDir,
    entry: {
      'sidecar': 'apps/runtime/src/sidecar.ts',
      'cli': 'packages/craft-hub/dist/cli.mjs',
      'repositories': 'apps/runtime/src/repositories-cli.ts',
      'node-network-bootstrap': 'apps/runtime/src/node-network-bootstrap.ts',
    },
    outDir,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    minify: true,
    // Bundled CommonJS dependencies still read __dirname, __filename and require.
    shims: true,
    dts: false,
    sourcemap: false,
    clean: true,
    logLevel: 'warn',
    deps: { alwaysBundle: [/./], neverBundle: sidecarExternals },
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [outDir] = process.argv.slice(2)
  if (!outDir)
    throw new Error('Usage: tsx apps/macos/scripts/bundle-sidecar.ts <out-dir>')
  await bundleSidecar(resolve(outDir))
}
