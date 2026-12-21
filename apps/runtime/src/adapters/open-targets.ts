import type { WorkbenchCustomEditor, WorkbenchToolOpenResult } from 'craft-hub'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, relative, sep } from 'node:path'
import process from 'node:process'
import { personalWorkbenchToolSchema } from 'craft-hub/personal-workbench'

/** Open a validated known application entry, falling back to its HTTPS website when local launch is unavailable. */
export async function openPersonalWorkbenchTool(
  value: unknown,
  openWebsite: (url: string) => Promise<void>,
  platform: string = process.platform,
  launch: (command: string, args: string[], options: SpawnOptions) => ChildProcess = spawn,
): Promise<WorkbenchToolOpenResult> {
  const tool = personalWorkbenchToolSchema.parse(value)
  if (!tool.launch) {
    await openWebsite(tool.url)
    return { destination: 'website', contextTransferred: false }
  }

  const application = tool.launch.application
  let fallbackReason: WorkbenchToolOpenResult['fallbackReason'] = 'unsupported-platform'
  if (platform === 'darwin') {
    const applicationName: Record<typeof application, string> = {
      raycast: 'Raycast',
      paseo: 'Paseo',
      orca: 'Orca',
      codex: 'Codex',
      antigravity: 'Antigravity',
      cursor: 'Cursor',
      vscode: 'Visual Studio Code',
      ghostty: 'Ghostty',
      t3code: 'T3 Code',
    }
    const args = ['-a', applicationName[application]]
    if (tool.launch.application === 'raycast' && tool.launch.commandUrl)
      args.push(tool.launch.commandUrl)
    try {
      await new Promise<void>((resolve, reject) => {
        const child = launch('/usr/bin/open', args, { shell: false, stdio: 'ignore' })
        child.once('error', reject)
        child.once('close', (code, signal) => {
          if (code === 0)
            resolve()
          else
            reject(new Error(`Application launcher failed: ${signal ?? code ?? 'unknown'}`))
        })
      })
      return { destination: 'application', application, contextTransferred: false }
    }
    catch {
      fallbackReason = 'application-unavailable'
    }
  }

  await openWebsite(tool.url)
  return { destination: 'website', application, contextTransferred: false, fallbackReason }
}

/** Check whether a resolved local target stays inside a resolved project root. */
export function projectContainsPath(projectRoot: string, target: string): boolean {
  const offset = relative(projectRoot, target)
  return offset === '' || (!isAbsolute(offset) && offset !== '..' && !offset.startsWith(`..${sep}`))
}

/** Order an editor launch so the project workspace opens before its target file. */
export function editorTargetPaths(target: string, projectRoot?: string): string[] {
  return projectRoot && projectRoot !== target ? [projectRoot, target] : [target]
}

/** Build the URL handled by Visual Studio Code for a local file or folder. */
export function vscodeUrl(path: string, line?: number): string {
  const normalized = path.replaceAll('\\', '/')
  const absolutePath = normalized.startsWith('/') ? normalized : `/${normalized}`
  const encodedPath = absolutePath.split('/').map(encodeURIComponent).join('/')
  const location = typeof line === 'number' && Number.isInteger(line) && line > 0 ? `:${line}` : ''
  return `vscode://file${encodedPath}${location}`
}

/** Validate an untrusted terminal URL before handing it to the operating system. */
export function externalHttpUrl(value: string): string {
  const url = new URL(value)
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error(`Unsupported external URL protocol: ${url.protocol}`)
  return url.href
}

/** Convert a Git HTTP, SSH, or SCP-style remote into a credential-free browser URL. */
export function gitRemoteHttpUrl(value: string): string {
  const remote = value.trim()
  const scp = remote.match(/^(?:[^@\s]+@)?([^/:\s]+):(.+)$/)
  if (scp && !remote.includes('://'))
    return repositoryUrl('https:', scp[1]!, scp[2]!)

  const url = new URL(remote)
  if (!['http:', 'https:', 'ssh:', 'git:'].includes(url.protocol))
    throw new Error(`Unsupported Git remote URL protocol: ${url.protocol}`)
  return repositoryUrl(url.protocol === 'http:' ? 'http:' : 'https:', url.hostname, url.pathname)
}

function repositoryUrl(protocol: 'http:' | 'https:', hostname: string, pathname: string): string {
  const repositoryPath = pathname.replace(/^\/+/, '').replace(/\.git\/?$/, '').replace(/\/+$/, '')
  if (!hostname || !repositoryPath)
    throw new Error('Git remote URL must include a host and repository path')
  return new URL(`/${repositoryPath}`, `${protocol}//${hostname}`).href.replace(/\/$/, '')
}

/** Build the best-effort Codex Desktop deep link used by compatible app versions. */
export function codexThreadUrl(threadId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(threadId))
    throw new Error('Invalid Codex thread id')
  return `codex://threads/${threadId}`
}

/** Resolve the Codex launcher, including the CLI bundled with the macOS app. */
export function codexCommand(
  platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): string {
  if (process.env.CODEX_CLI_PATH)
    return process.env.CODEX_CLI_PATH

  if (platform === 'darwin') {
    const candidates = [
      '/Applications/Codex.app/Contents/Resources/codex',
      '/Applications/ChatGPT.app/Contents/Resources/codex',
    ]
    const bundled = candidates.find(exists)
    if (bundled)
      return bundled
  }

  return platform === 'win32' ? 'codex.exe' : 'codex'
}

/** List installed macOS terminal applications in automatic-selection order. */
export function macTerminalApplications(
  preferred = process.env.CRAFT_HUB_TERMINAL_APP,
  exists: (path: string) => boolean = existsSync,
): string[] {
  const candidates = [
    { name: 'iTerm', paths: ['/Applications/iTerm.app', '/Applications/iTerm2.app', `${homedir()}/Applications/iTerm.app`, `${homedir()}/Applications/iTerm2.app`] },
    { name: 'Ghostty', paths: ['/Applications/Ghostty.app', `${homedir()}/Applications/Ghostty.app`] },
    { name: 'Warp', paths: ['/Applications/Warp.app', `${homedir()}/Applications/Warp.app`] },
    { name: 'Terminal', paths: ['/System/Applications/Utilities/Terminal.app', '/Applications/Utilities/Terminal.app'] },
  ]
  const installed = candidates.filter(candidate => candidate.paths.some(exists)).map(candidate => candidate.name)
  return preferred ? [preferred, ...installed.filter(application => application !== preferred)] : installed
}

/** List detected applications only; an unavailable preference never becomes a native selectable destination. */
export function installedMacTerminalApplications(
  preferred = process.env.CRAFT_HUB_TERMINAL_APP,
  exists: (path: string) => boolean = existsSync,
): string[] {
  const installed = macTerminalApplications('', exists)
  return preferred && installed.includes(preferred) ? [preferred, ...installed.filter(application => application !== preferred)] : installed
}

/** Resolve the preferred installed macOS terminal application. */
export function macTerminalApplication(
  preferred = process.env.CRAFT_HUB_TERMINAL_APP,
  exists: (path: string) => boolean = existsSync,
): string {
  return macTerminalApplications(preferred, exists)[0] ?? 'Terminal'
}

/** Open one local project in Codex Desktop without routing its path through a shell. */
export function openCodexProject(
  path: string,
  launch: (command: string, args: string[], options: SpawnOptions) => ChildProcess = spawn,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = launch(codexCommand(), ['app', path], {
      detached: true,
      shell: false,
      stdio: 'ignore',
    })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

/** Ask macOS Launch Services to activate the installed Codex application. */
export function focusCodexApplication(
  platform = process.platform,
  launch: (command: string, args: string[], options: SpawnOptions) => ChildProcess = spawn,
): Promise<void> {
  if (platform !== 'darwin')
    return Promise.reject(new Error('Activating Codex is currently supported on macOS only'))

  return openMacApplication(['-b', 'com.openai.codex'], launch)
}

function openMacApplication(
  args: string[],
  launch: (command: string, args: string[], options: SpawnOptions) => ChildProcess,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = launch('/usr/bin/open', args, { shell: false, stdio: 'ignore', timeout: 10_000 })
    child.once('error', reject)
    child.once('close', (code, signal) => {
      if (code === 0)
        resolve()
      else
        reject(new Error(`Application launcher failed: ${signal ?? code ?? 'unknown'}`))
    })
  })
}

/** Open a path in Cursor without invoking a shell. */
export function openCursorEditor(
  path: string,
  platform = process.platform,
  launch: (command: string, args: string[], options: SpawnOptions) => ChildProcess = spawn,
): Promise<void> {
  if (platform === 'darwin')
    return openMacApplication(['-a', 'Cursor', '--', path], launch)

  return new Promise((resolve, reject) => {
    const child = launch('cursor', [path], {
      detached: true,
      shell: false,
      stdio: 'ignore',
    })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

/** Open a path with a configured editor without interpolating through a shell. */
export function openCustomEditor(
  path: string,
  editor: WorkbenchCustomEditor,
  locationOrLaunch: { line?: number, column?: number } | ((command: string, args: string[], options: SpawnOptions) => ChildProcess) = {},
  fallbackLaunch: (command: string, args: string[], options: SpawnOptions) => ChildProcess = spawn,
): Promise<void> {
  if (!editor.args.some(argument => argument.includes('{path}')))
    return Promise.reject(new Error('Custom editor arguments must include {path}'))

  const location = typeof locationOrLaunch === 'function' ? {} : locationOrLaunch
  const launch = typeof locationOrLaunch === 'function' ? locationOrLaunch : fallbackLaunch

  return new Promise((resolve, reject) => {
    const replacements = { path, line: String(location.line ?? 1), column: String(location.column ?? 1) }
    const args = editor.args.map(argument => Object.entries(replacements)
      .reduce((value, [key, replacement]) => value.replaceAll(`{${key}}`, replacement), argument))
    const child = launch(editor.command, args, {
      detached: true,
      shell: false,
      stdio: 'ignore',
    })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

/** Open a project directory in a macOS terminal without invoking a shell. */
export function openMacTerminalProject(
  path: string,
  application = macTerminalApplication(),
  platform = process.platform,
  launch: (command: string, args: string[], options: SpawnOptions) => ChildProcess = spawn,
): Promise<void> {
  if (platform !== 'darwin')
    return Promise.reject(new Error('Opening a project terminal is currently supported on macOS only'))

  return openMacApplication(['-a', application, '--', path], launch)
}

/** OS delivery for targets already resolved by the project launch service; never accepts a raw renderer path. */
export function openSystemTarget(target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/open', ['--', target], { shell: false, stdio: 'ignore', timeout: 10_000 })
    child.once('error', () => reject(new Error('The requested application is unavailable')))
    child.once('close', code => code === 0 ? resolve() : reject(new Error('The requested application did not open the target')))
  })
}
