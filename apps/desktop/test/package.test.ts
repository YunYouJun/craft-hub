import { readdir, readFile, stat } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

describe('desktop package scripts', () => {
  it('uses TypeScript syntax supported by the Electron entry loader', async () => {
    const { stripTypeScriptTypes } = process.getBuiltinModule('node:module')
    const sourceDirectory = new URL('../src/', import.meta.url)
    const sourceFiles = (await readdir(sourceDirectory)).filter(file => file.endsWith('.ts'))

    for (const sourceFile of sourceFiles) {
      const source = await readFile(new URL(sourceFile, sourceDirectory), 'utf8')
      expect(() => stripTypeScriptTypes(source, { mode: 'strip' }), sourceFile).not.toThrow()
    }
  })

  it('passes the tsx loader value as part of the Electron option', async () => {
    const packageJsonUrl = new URL('../package.json', import.meta.url)
    const packageJson = JSON.parse(await readFile(packageJsonUrl, 'utf8')) as {
      scripts: Record<string, string>
    }

    expect(packageJson.scripts.dev).toBe('electron --import=tsx src/main.ts')
  })

  it('ships application icons for the Electron window and macOS package', async () => {
    const iconPngUrl = new URL('../../macos/Assets/icon.png', import.meta.url)
    const iconIcnsUrl = new URL('../../macos/Assets/icon.icns', import.meta.url)
    const mainUrl = new URL('../src/desktop-main.ts', import.meta.url)
    const packageMacUrl = new URL('../../../scripts/package-macos.ts', import.meta.url)
    const [iconPng, iconIcns, mainSource, packageMacSource] = await Promise.all([
      stat(iconPngUrl),
      stat(iconIcnsUrl),
      readFile(mainUrl, 'utf8'),
      readFile(packageMacUrl, 'utf8'),
    ])

    expect(iconPng.size).toBeGreaterThan(0)
    expect(iconIcns.size).toBeGreaterThan(0)
    // @electron/packager compiles the sibling Icon Composer bundle into Assets.car.
    const iconComposerUrl = new URL('../../macos/Assets/icon.icon/', import.meta.url)
    const iconComposer = JSON.parse(await readFile(new URL('icon.json', iconComposerUrl), 'utf8')) as {
      'groups': Array<{ layers: Array<{ 'image-name': string }> }>
      'supported-platforms': { squares: string[] }
    }
    expect(iconComposer['supported-platforms'].squares).toContain('macOS')
    for (const layer of iconComposer.groups.flatMap(group => group.layers))
      expect((await stat(new URL(`Assets/${layer['image-name']}`, iconComposerUrl))).size).toBeGreaterThan(0)
    expect(mainSource).toContain('icon: applicationIcon')
    expect(mainSource).toContain('app.dock?.setIcon(applicationIcon)')
    expect(mainSource).toContain('desktopDistribution.desktop.icons.application')
    expect(mainSource).toContain('resolveDesktopDistributionAsset')
    expect(packageMacSource).toContain('desktopDistribution.desktop.icons.macos')
    expect(packageMacSource).toContain('icon: macosApplicationIcon')
    expect(packageMacSource).toContain('copyDistributionAsset')
    expect(packageMacSource).toContain('protocols: [{ name: `')
    expect(packageMacSource).toContain('schemes: [desktopProtocol]')
    expect(packageMacSource).toContain('CRAFT_HUB_DESKTOP_DISTRIBUTION_CONFIG')
    expect(packageMacSource).toContain('CRAFT_HUB_DESKTOP_OUTPUT_DIR')
    expect(packageMacSource).toContain('identity: signingIdentity ?? \'-\'')
    expect(packageMacSource).toContain('identityValidation: false')
    expect(packageMacSource).toContain('identity: signingIdentity')
    expect(packageMacSource).toContain('continueOnError: false')
    expect(packageMacSource).toContain('await resolveSigningIdentity()')
    expect(packageMacSource).toContain('\'--strict\',')
    expect(packageMacSource).toContain('hardenedRuntime: false')
    expect(packageMacSource).toContain('timestamp: \'none\'')
  })

  it('unpacks native packages and the prebuilt environment backend from the Electron asar archive', async () => {
    const packageMacSource = await readFile(new URL('../../../scripts/package-macos.ts', import.meta.url), 'utf8')
    const nodePtyPatch = await readFile(new URL('../../../patches/node-pty@1.1.0.patch', import.meta.url), 'utf8')

    expect(packageMacSource).toContain('asar: { unpack: \'**/{node-pty,keytar,@openai/codex*,workstation-runtime,identity-launcher}/**\' }')
    expect(packageMacSource).toContain('options.codexMode ?? process.env.CRAFT_HUB_DESKTOP_CODEX_MODE ?? \'external\'')
    expect(nodePtyPatch).toContain('fs.chmodSync(spawnHelper, 0o755)')
  })

  it('creates architecture-specific DMG installers and ZIP update artifacts', async () => {
    const packageMacSource = await readFile(new URL('../../../scripts/package-macos.ts', import.meta.url), 'utf8')
    const releaseWorkflow = await readFile(new URL('../../../.github/workflows/release.yml', import.meta.url), 'utf8')

    expect(packageMacSource).toContain('await symlink(\'/Applications\'')
    expect(packageMacSource).toContain('await execFileAsync(\'hdiutil\'')
    expect(packageMacSource).toContain('await execFileAsync(\'ditto\', [appPath, volumeAppPath])')
    expect(packageMacSource.indexOf('await execFileAsync(\'ditto\', [appPath, volumeAppPath])')).toBeLessThan(packageMacSource.indexOf('await execFileAsync(\'hdiutil\''))
    expect(packageMacSource).toContain('\'notarytool\',')
    expect(packageMacSource).toContain('await notarizeArtifact(dmgPath)')
    expect(packageMacSource).toContain('result.status === \'Accepted\'')
    expect(packageMacSource).toContain('\'log\',')
    expect(packageMacSource).toContain('await signDiskImage(dmgPath, signingIdentity!)')
    expect(packageMacSource).toContain('"Developer ID Application:')
    expect(packageMacSource.indexOf('await signDiskImage(dmgPath, signingIdentity!)')).toBeLessThan(packageMacSource.indexOf('await notarizeArtifact(dmgPath)'))
    expect(packageMacSource).toContain('await stapleNotarizedArtifact(dmgPath)')
    expect(packageMacSource).toContain('output.includes(\'Record not found\')')
    expect(packageMacSource).toContain('attempt === staplerMaxAttempts')
    expect(packageMacSource).toContain('await execFileAsync(\'ditto\'')
    expect(releaseWorkflow).toContain('Run mounted DMG startup smoke test')
    expect(releaseWorkflow).toContain('codesign --verify --verbose=2 "$dmg_path"')
    expect(releaseWorkflow).toContain('needs: [validate, package-macos]')
    expect(releaseWorkflow).toMatch(/publish-npm:[\s\S]*?needs: validate/)
    expect(releaseWorkflow.indexOf('Upload verified macOS artifacts')).toBeGreaterThan(releaseWorkflow.indexOf('Run mounted DMG startup smoke test'))
  })

  it('can rebuild and transactionally reinstall the app for the current Mac', async () => {
    const workspacePackage = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8')) as {
      scripts: Record<string, string>
    }
    const reinstallSource = await readFile(new URL('../../../scripts/reinstall-macos.ts', import.meta.url), 'utf8')

    const packageMacSource = await readFile(new URL('../../../scripts/package-macos.ts', import.meta.url), 'utf8')

    expect(workspacePackage.scripts['package:mac']).toBe('tsx scripts/run-package-macos.ts')
    expect(workspacePackage.scripts['reinstall:electron:mac']).toBe('tsx scripts/reinstall-macos.ts')
    expect(reinstallSource).toContain('await run(\'pnpm\', [\'build\'])')
    expect(reinstallSource).toContain('createArtifacts: false')
    expect(reinstallSource).toContain('architectures: [architecture]')
    expect(packageMacSource).toContain('export async function packageMacos')
    expect(packageMacSource).toContain('if (options.createArtifacts !== false)')
    expect(reinstallSource).toContain('process.env.CRAFT_HUB_DESKTOP_INSTALL_DIR ?? \'/Applications\'')
    expect(reinstallSource).toContain('await rename(target, previousApplication)')
    expect(reinstallSource).toContain('await rename(previousApplication, target)')
    expect(reinstallSource).toContain('preserveTransaction = true')
    expect(reinstallSource).toContain('await execFileAsync(\'open\', [installedApplication])')
  })

  it('keeps the alpha updater behind a narrow desktop IPC boundary', async () => {
    const updater = await readFile(new URL('../src/updater.ts', import.meta.url), 'utf8')
    const main = await readFile(new URL('../src/desktop-main.ts', import.meta.url), 'utf8')
    const preload = await readFile(new URL('../preload.cjs', import.meta.url), 'utf8')

    expect(updater).toContain('from \'update-electron-app\'')
    expect(updater).toContain('UpdateSourceType.StaticStorage')
    expect(updater).toContain('desktop-update.json')
    expect(main).toContain('ipcMain.handle(\'craft-hub:check-for-updates\'')
    expect(main).toContain('installUpdateAfterShutdown')
    expect(preload).toContain('ipcRenderer.invoke(\'craft-hub:check-for-updates\')')
    expect(preload).toContain('ipcRenderer.on(\'craft-hub:update-status-changed\'')
  })

  it('brands the desktop shell and integrates the toolbar with the macOS title bar', async () => {
    const desktopMainUrl = new URL('../src/desktop-main.ts', import.meta.url)
    const webIndexUrl = new URL('../../web/index.html', import.meta.url)
    const webMainUrl = new URL('../../web/src/main.ts', import.meta.url)
    const desktopStylesUrl = new URL('../../web/src/desktop.css', import.meta.url)
    const webStylesUrl = new URL('../../web/src/styles.css', import.meta.url)
    const toolbarUrl = new URL('../../web/src/WorkbenchToolbar.vue', import.meta.url)
    const paletteStylesUrl = new URL('../../web/src/styles/command-palette.css', import.meta.url)
    const [desktopMain, webIndex, webMain, desktopStyles, webStyles, paletteStyles, toolbar] = await Promise.all([
      readFile(desktopMainUrl, 'utf8'),
      readFile(webIndexUrl, 'utf8'),
      readFile(webMainUrl, 'utf8'),
      readFile(desktopStylesUrl, 'utf8'),
      readFile(webStylesUrl, 'utf8'),
      readFile(paletteStylesUrl, 'utf8'),
      readFile(toolbarUrl, 'utf8'),
    ])

    expect(desktopMain).toContain('app.setName(productName)')
    expect(desktopMain).toContain('app.setAboutPanelOptions(aboutPanelOptions(app.getVersion(), applicationIcon, productName, aboutBranding))')
    expect(desktopMain).toContain('installApplicationMenu()')
    expect(desktopMain).toContain('aboutDocument(app.getVersion(), iconDataUrl, productName, aboutBranding)')
    expect(desktopMain).toContain('const windowTitle = developmentUrl ?')
    expect(desktopMain).toContain(': productName')
    expect(desktopMain).toContain('title: windowTitle')
    expect(desktopMain).toContain('titleBarOverlay: true')
    expect(desktopMain).toContain('titleBarStyle: process.platform === \'darwin\' ? \'hidden\' : \'default\'')
    expect(desktopMain).toContain('trafficLightPosition: { x: 16, y: 17 }')
    expect(desktopMain).toContain('mainWindow.on(\'page-title-updated\', event => event.preventDefault())')
    expect(webIndex).toContain('<title>Craft Hub</title>')
    expect(webMain).toContain('import \'./desktop.css\'')
    expect(webMain).toContain('document.documentElement.dataset.desktopPlatform')
    expect(desktopStyles).toContain('--workbench-toolbar-height: 48px')
    expect(desktopStyles).toContain(':root[data-desktop-platform=\'darwin\'] .workbench-titlebar')
    expect(toolbar).toContain('padding-left: 86px')
    expect(desktopStyles).not.toContain('body::before')
    expect(toolbar).toContain('-webkit-app-region: drag')
    expect(toolbar).toContain('-webkit-app-region: no-drag')
    expect(desktopStyles).toContain('--desktop-titlebar-height: 0px')
    expect(webStyles).toMatch(/\.package-drawer-content \{[^}]*top: var\(--desktop-titlebar-height\)/)
    expect(webStyles).toMatch(/\.dialog-overlay \{[^}]*top: var\(--desktop-titlebar-height\)/)
    expect(webStyles).toContain('@import \'./styles/command-palette.css\'')
    expect(paletteStyles).toMatch(/\.palette-overlay \{[^}]*inset: var\(--desktop-titlebar-height\) 0 0/)
    expect(desktopMain).toContain('nativeTheme.themeSource = theme')
    expect(desktopMain).toContain('settings[\'workbench.theme\']')
    expect(desktopMain).toContain('nativeTheme.shouldUseDarkColors')
    expect(desktopMain).toContain('mainWindow?.webContents.send(\'craft-hub:replay-onboarding\')')
    expect(desktopMain).toContain('createApplicationMenu(')
    const preload = await readFile(new URL('../preload.cjs', import.meta.url), 'utf8')
    expect(preload).toContain('ipcRenderer.on(\'craft-hub:replay-onboarding\'')
    expect(preload).toContain('ipcRenderer.on(\'craft-hub:menu-action\'')
  })

  it('runs one desktop instance and separates development from packaged ports', async () => {
    const desktopMain = (await readFile(new URL('../src/desktop-main.ts', import.meta.url), 'utf8')).replaceAll('\r\n', '\n')

    expect(desktopMain).toContain('app.requestSingleInstanceLock()')
    expect(desktopMain).toContain('Dev is already running; activated the existing window instead.')
    expect(desktopMain).toContain('if (!hasSingleInstanceLock) {')
    expect(desktopMain).toContain('process.exit(0)')
    expect(desktopMain).toContain('resolveDesktopDataDirectories({')
    expect(desktopMain).toContain('app.setPath(\'userData\', desktopDataDirectories.developmentUserDataDir)')
    expect(desktopMain).toContain('dataDir: desktopDataDirectories.runtimeDataDir')
    expect(desktopMain).toContain('distribution: runtimeDistribution')
    expect(desktopMain).toContain('app.on(\'second-instance\', (_event, argv) => {')
    expect(desktopMain).toContain('findDesktopLinkArgument(argv, [desktopProtocol])')
    expect(desktopMain).toContain('if (process.platform !== \'darwin\' && !process.env.CRAFT_HUB_PERFORMANCE_TRACE)\n  app.setAsDefaultProtocolClient(desktopProtocol)')
    expect(desktopMain).toContain('mainWindow.restore()')
    expect(desktopMain).toContain('mainWindow.focus()')
    expect(desktopMain).toContain('port: developmentUrl ? 4318 : 0')
  })

  it('closes the local server before quitting and exits when the development window closes', async () => {
    const desktopMain = await readFile(new URL('../src/desktop-main.ts', import.meta.url), 'utf8')

    expect(desktopMain).toContain('app.on(\'before-quit\'')
    expect(desktopMain).toContain('window.destroy()')
    expect(desktopMain).toContain('await craftHubServer?.close({ processExiting: !installUpdateAfterShutdown })')
    expect(desktopMain).toContain('const exitCode = typeof process.exitCode === \'number\' ? process.exitCode : 0')
    expect(desktopMain).toContain('immediateProcess.reallyExit(exitCode)')
    expect(desktopMain).toContain('process.platform !== \'darwin\' || developmentUrl')
  })

  it('persists desktop lifecycle failures to a discoverable application log', async () => {
    const desktopMain = await readFile(new URL('../src/desktop-main.ts', import.meta.url), 'utf8')

    expect(desktopMain).toContain('app.setAppLogsPath()')
    expect(desktopMain).toContain('craft-hub.log')
    expect(desktopMain).toContain('Local server started at')
    expect(desktopMain).toContain('render-process-gone')
    expect(desktopMain).toContain('unresponsive')
  })

  it('exposes a sandboxed folder picker through Electron IPC', async () => {
    const desktopMainUrl = new URL('../src/desktop-main.ts', import.meta.url)
    const preloadUrl = new URL('../preload.cjs', import.meta.url)
    const tsconfigUrl = new URL('../../../tsconfig.json', import.meta.url)
    const [desktopMain, preload, tsconfig] = await Promise.all([
      readFile(desktopMainUrl, 'utf8'),
      readFile(preloadUrl, 'utf8'),
      readFile(tsconfigUrl, 'utf8'),
    ])

    expect(desktopMain).toContain('ipcMain.handle(\'craft-hub:select-project-directory\'')
    expect(desktopMain).toContain('from \'./folder-picker.ts\'')
    expect(desktopMain).toContain('properties: [\'openDirectory\', \'createDirectory\']')
    expect(desktopMain).toContain('properties: [\'openDirectory\', \'multiSelections\', \'createDirectory\']')
    expect(desktopMain).toContain('defaultPath: directoryDialogDefaultPath(defaultPath)')
    expect(preload).toContain('ipcRenderer.invoke(\'craft-hub:select-project-directory\', defaultPath)')
    expect(preload).toContain('ipcRenderer.invoke(\'craft-hub:select-project-directories\', defaultPath)')
    expect(JSON.parse(tsconfig).compilerOptions.allowImportingTsExtensions).toBe(true)
  })

  it('connects editor and Codex IPC to the shared host launch service', async () => {
    const desktopMainUrl = new URL('../src/desktop-main.ts', import.meta.url)
    const hostRuntimeUrl = new URL('../../runtime/src/host-runtime.ts', import.meta.url)
    const preloadUrl = new URL('../preload.cjs', import.meta.url)
    const [desktopMain, hostRuntime, preload] = await Promise.all([
      readFile(desktopMainUrl, 'utf8'),
      readFile(hostRuntimeUrl, 'utf8'),
      readFile(preloadUrl, 'utf8'),
    ])

    expect(desktopMain).toContain('craft-hub:open-capability-source-in-editor')
    expect(desktopMain).toContain('craft-hub:open-capability-working-directory')
    expect(desktopMain).toContain('craft-hub:open-project-directory')
    expect(desktopMain).toContain('craft-hub:open-project-in-vscode')
    expect(desktopMain).toContain('craft-hub:open-project-git-remote')
    expect(desktopMain).toContain('craft-hub:open-project-in-codex')
    expect(desktopMain).toContain('craft-hub:open-workspace-in-codex')
    expect(desktopMain).toContain('craft-hub:open-workspace-in-editor')
    expect(desktopMain).not.toContain('ipcMain.handle(\'craft-hub:open-workspace\',')
    expect(desktopMain).toContain('createProjectLaunchService')
    expect(desktopMain).toContain('projectLaunch.openWorkspaceInCodex(workspaceId)')
    expect(desktopMain).toContain('craft-hub:start-workspace-in-codex')
    expect(desktopMain).toContain('projectLaunch.startWorkspaceInCodex(workspaceId, projectIds, primaryProjectId, prompt)')
    // Codex agent tasks read the saved Codex setting in the runtime composition shared with the native host.
    expect(hostRuntime).toContain('settings[\'workbench.codex\']')
    const workspaceTaskHandler = desktopMain.slice(
      desktopMain.indexOf('ipcMain.handle(\'craft-hub:start-workspace-in-codex\''),
      desktopMain.indexOf('ipcMain.handle(\'craft-hub:open-codex-thread\''),
    )
    expect(workspaceTaskHandler).not.toContain('shell.openExternal')
    expect(desktopMain).toContain('craft-hub:start-project-in-codex')
    expect(desktopMain).toContain('clipboard.writeText(prepared.prompt)')
    expect(desktopMain).toContain('craft-hub:open-project-in-terminal')
    expect(desktopMain).toContain('craft-hub:open-dotfiles-in-terminal')
    expect(desktopMain).toContain('projectLaunch.openDotfilesInTerminal()')
    expect(desktopMain).toContain('craft-hub:list-terminal-applications')
    expect(desktopMain).toContain('projectLaunch.openProjectDirectory(projectId)')
    expect(preload).toContain('openCapabilitySourceInEditor')
    expect(preload).toContain('openCapabilityWorkingDirectory')
    expect(preload).toContain('openProjectDirectory')
    expect(preload).toContain('openProjectInVSCode')
    expect(preload).toContain('openProjectGitRemote')
    expect(preload).toContain('openProjectInCodex')
    expect(preload).toContain('openWorkspaceInCodex')
    expect(preload).toContain('openWorkspaceInEditor')
    expect(preload).not.toContain('openWorkspace: (workspaceId, launcher)')
    expect(preload).toContain('startWorkspaceInCodex')
    expect(preload).toContain('startProjectInCodex')
    expect(preload).toContain('openProjectInTerminal')
    expect(preload).toContain('openDotfilesInTerminal')
    expect(preload).toContain('listTerminalApplications')
  })
})
