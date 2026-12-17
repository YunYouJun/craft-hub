import type { DesktopCodexMode } from '../apps/runtime/src/build-info.ts'
import { execFile } from 'node:child_process'
import { access, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { prepareMacosKeytar } from './prepare-macos-keytar.ts'

const execFileAsync = promisify(execFile)
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Deploy a workspace package's production dependencies as a hoisted tree into `targetDirectory`. */
export async function deployWorkspacePackage(packageName: '@craft-hub/desktop' | '@craft-hub/runtime', targetDirectory: string): Promise<void> {
  const { stderr, stdout } = await execFileAsync('pnpm', [
    '--config.node-linker=hoisted',
    '--filter',
    packageName,
    '--prod',
    'deploy',
    targetDirectory,
  ], {
    cwd: repositoryRoot,
  })

  process.stdout.write(stdout)
  process.stderr.write(stderr)
}

/** Remove only known build inputs and duplicated resources from a deployed macOS runtime or desktop directory. */
export async function prepareRuntimePackage(runtimeDirectory: string, codexMode: DesktopCodexMode = 'bundled'): Promise<void> {
  const root = await realpath(runtimeDirectory)
  for (const entry of ['src', 'test', 'native', 'tsconfig.json', 'tsdown.config.ts', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'])
    await rm(join(root, entry), { recursive: true, force: true })
  await removeUnusedVirtualStore(root)

  // Packaged apps always supply apps/web/dist as the local server's staticDir.
  // The CLI distribution keeps its embedded Web UI; only this deployed copy is pruned.
  const runtimePackageDirectory = await deployedDependency(root, 'craft-hub')
  await rm(join(runtimePackageDirectory, 'web'), { recursive: true, force: true })

  const ptyDirectory = await deployedDependency(root, 'node-pty')
  const libDirectory = await stagedDirectory(root, join(ptyDirectory, 'lib'))
  const prebuildDirectory = await stagedDirectory(root, join(ptyDirectory, 'prebuilds'))
  // Installed apps load the shipped native prebuild; rebuilding inside read-only bundles is unsupported.
  for (const entry of ['src', 'deps', 'third_party', 'scripts', 'typings', 'binding.gyp'])
    await rm(join(ptyDirectory, entry), { recursive: true, force: true })
  for (const entry of await readdir(libDirectory)) {
    if (/\.test\.js(?:\.map)?$/.test(entry))
      await rm(join(libDirectory, entry), { force: true })
  }
  for (const entry of await readdir(prebuildDirectory)) {
    // Keep both Mac architectures because the same staging tree packages arm64 and x64.
    if (!entry.startsWith('darwin-'))
      await rm(join(prebuildDirectory, entry), { recursive: true, force: true })
  }
  if (codexMode === 'external')
    await removeBundledCodex(root)
}

/** Prune a copied application for its own target, leaving the shared staging tree reusable. */
export async function prepareRuntimeArchitecture(runtimeDirectory: string, architecture: 'arm64' | 'x64', codexMode: DesktopCodexMode = 'bundled'): Promise<void> {
  const root = await realpath(runtimeDirectory)
  const keytarDirectory = await deployedDependency(root, 'keytar')
  await prepareMacosKeytar(keytarDirectory, architecture, { stagingDirectory: root })
  const ptyDirectory = await deployedDependency(root, 'node-pty')
  const prebuildDirectory = await stagedDirectory(root, join(ptyDirectory, 'prebuilds'))
  const ptyTarget = join(prebuildDirectory, `darwin-${architecture}`)
  await Promise.all(['pty.node', 'spawn-helper'].map(file => access(join(ptyTarget, file))))
  if (codexMode === 'external') {
    for (const entry of await readdir(prebuildDirectory)) {
      if (entry !== `darwin-${architecture}`)
        await rm(join(prebuildDirectory, entry), { recursive: true, force: true })
    }
    return
  }

  const nativePackageName = `@openai/codex-darwin-${architecture}`
  let nativeDirectory: string
  try {
    nativeDirectory = await deployedDependency(root, nativePackageName, '@openai/codex')
  }
  catch (error) {
    throw new Error(`Bundled Codex for darwin-${architecture} is unavailable. Build on the matching architecture or choose CRAFT_HUB_DESKTOP_CODEX_MODE=external.`, { cause: error })
  }
  const vendorDirectory = await stagedDirectory(root, join(nativeDirectory, 'vendor'))
  const triple = architecture === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'
  const targetDirectory = join(vendorDirectory, triple)
  const currentExecutable = join(targetDirectory, 'bin/codex')
  try {
    await Promise.all([access(currentExecutable), access(join(targetDirectory, 'codex-package.json'))])
  }
  catch {
    // The pinned SDK also supports the older native package layout.
    await access(join(targetDirectory, 'codex/codex'))
  }

  // Validate every removable package before deleting anything, including deployment symlinks.
  const codexDirectory = await deployedDependency(root, '@openai/codex')
  const codexManifest = JSON.parse(await readFile(join(codexDirectory, 'package.json'), 'utf8')) as { optionalDependencies?: Record<string, string> }
  const removablePackages: string[] = []
  for (const name of Object.keys(codexManifest.optionalDependencies ?? {})) {
    if (name === nativePackageName || !/^@openai\/codex-(?:darwin|linux|win32)-(?:arm64|x64)$/.test(name))
      continue
    try {
      await access(join(root, 'node_modules', name))
    }
    catch {
      continue
    }
    await deployedDependency(root, name, '@openai/codex')
    removablePackages.push(name)
  }
  for (const name of removablePackages)
    await rm(join(root, 'node_modules', name), { recursive: true, force: true })
  for (const entry of await readdir(prebuildDirectory)) {
    if (entry !== `darwin-${architecture}`)
      await rm(join(prebuildDirectory, entry), { recursive: true, force: true })
  }
  for (const entry of await readdir(vendorDirectory)) {
    if (entry !== triple)
      await rm(join(vendorDirectory, entry), { recursive: true, force: true })
  }
}

/**
 * A hoisted pnpm 12 deploy writes the complete tree to node_modules and also leaves its virtual store beside it.
 * Nothing resolves into that store, so packaging it only duplicates every dependency, including native binaries.
 */
async function removeUnusedVirtualStore(root: string): Promise<void> {
  const modulesDirectory = join(root, 'node_modules')
  let layout: { nodeLinker?: string }
  try {
    layout = JSON.parse(await readFile(join(modulesDirectory, '.modules.yaml'), 'utf8')) as { nodeLinker?: string }
  }
  catch {
    // Without a readable layout record the store might be in use, so it stays.
    return
  }
  if (layout.nodeLinker !== 'hoisted')
    return
  const storePath = join(modulesDirectory, '.pnpm')
  try {
    await access(storePath)
  }
  catch {
    return
  }
  const store = await stagedDirectory(root, storePath)
  const links: string[] = []
  for (const entry of await readdir(modulesDirectory, { withFileTypes: true })) {
    if (entry.name === '.pnpm')
      continue
    const path = join(modulesDirectory, entry.name)
    if (entry.isSymbolicLink()) {
      links.push(path)
    }
    else if (entry.isDirectory()) {
      for (const nested of await readdir(path, { recursive: true, withFileTypes: true })) {
        if (nested.isSymbolicLink())
          links.push(join(nested.parentPath, nested.name))
      }
    }
  }
  for (const link of links) {
    let target: string
    try {
      target = await realpath(link)
    }
    catch {
      continue
    }
    if (target === store || target.startsWith(`${store}${sep}`))
      throw new Error(`Deployed dependency still resolves into the pnpm virtual store: ${link}`)
  }
  await rm(store, { recursive: true, force: true })
}

async function removeBundledCodex(root: string): Promise<void> {
  const codexDirectory = await deployedDependency(root, '@openai/codex')
  const metadata = JSON.parse(await readFile(join(codexDirectory, 'package.json'), 'utf8')) as { optionalDependencies?: Record<string, string> }
  const names = Object.keys(metadata.optionalDependencies ?? {}).filter(name => /^@openai\/codex-(?:darwin|linux|win32)-(?:arm64|x64)$/.test(name))
  let binDirectory: string | undefined
  try {
    await access(join(root, 'node_modules/.bin'))
    binDirectory = await stagedDirectory(root, join(root, 'node_modules/.bin'))
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  }
  for (const name of names) {
    try {
      await access(join(root, 'node_modules', name))
    }
    catch {
      continue
    }
    await deployedDependency(root, name, '@openai/codex')
  }
  for (const name of [...names, '@openai/codex'])
    await rm(join(root, 'node_modules', name), { recursive: true, force: true })
  if (binDirectory) {
    for (const name of ['codex', 'codex.cmd', 'codex.ps1'])
      await rm(join(binDirectory, name), { force: true })
  }
}

async function deployedDependency(root: string, name: string, expectedName = name): Promise<string> {
  const directory = await stagedDirectory(root, join(root, 'node_modules', name))
  const metadata = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')) as { name?: string }
  if (metadata.name !== expectedName)
    throw new Error(`Unexpected desktop dependency at ${directory}: ${metadata.name}`)
  return directory
}

async function stagedDirectory(root: string, path: string): Promise<string> {
  const directory = await realpath(path)
  const offset = relative(root, directory)
  if (offset === '..' || offset.startsWith(`..${sep}`) || isAbsolute(offset) || resolve(root, offset) !== directory)
    throw new Error(`Desktop dependency must stay inside the deployed directory: ${path}`)
  return directory
}
