import type { AgentActionId, AgentActionSummary, AgentConnectionStatus, AgentProgressOpenRequest, AgentProgressOpenResult, AgentProgressSnapshot, AgentTaskRecord, ApplyGitIntegrationRequest, Capability, CapabilityDiscoveryResult, CapabilityPins, CatalogPluginV1, CommandInputValues, CommandInvocation, DocumentChecklistsResult, DocumentCreateInput, DocumentMoveInput, DocumentNode, DocumentRecord, DocumentSpace, DocumentSpaceChangeEvent, DocumentWriteInput, DocumentWriteResult, DotfilesManagerStatus, DotfilesOperation, DotfilesOperationResult, GitIntegrationPlan, GitIntegrationRequest, GitIntegrationResult, HandoffReceipt, InstalledNavigationPanel, InstalledPlugin, InstalledPluginWorkbench, IntegrationActionResult, IntegrationDiagnostic, LocalDocumentSpaceInput, LocalEnvironmentSnapshot, LocalPlugin, LocalSkillActivationSettings, ManagedPlugin, MarketplaceSource, MarketplaceSourcePreview, OwnerScope, OwnerScopeUiState, PaseoDispatchRequest, PaseoDispatchResult, PaseoStatus, PersonalGitSyncResolution, PersonalGitSyncStatus, PluginDocumentPreview, PluginInstallPlan, PluginUpdatePlanItem, PluginUpdateResult, ProjectCatalogSnapshot, ProjectChangeEvent, ProjectConfigInitializationResult, ProjectDescriptionApplication, ProjectDescriptionAudit, ProjectDescriptionChange, ProjectOverview, ProjectRecord, ProjectRunSummary, ProjectSkillsState, ProjectVisualInput, RecordHandoffReceiptRequest, ReleasePlan, ResolvedIntegrationContribution, RunCleanupOptions, RunCleanupResult, RunRecord, RunStreamEvent, RuntimeHealth, SettingsExportEnvelope, SettingsExportMode, SettingsImportPreview, SettingsImportStrategy, SettingsSnapshot, SetupProfileCommand, SetupProfileInventory, SetupProfileReview, SetupProfileSnapshot, SoftwareApplicationOpen, SoftwareCatalogSnapshot, SoftwareInstallationPlan, SoftwareInstallationRun, SoftwareInstallationRuns, SoftwareSourceInput, SoftwareSourcePreview, SoftwareSourceRefreshPolicy, SoftwareSourceSnapshot, TeamDeletionResult, TeamGitSyncStatus, UserConfigStatus, WorkbenchDiagnosticSnapshot, WorkbenchLocale, WorkItemProjectDeleteRequest, WorkItemProjectSnapshot, WorkItemProjectUpdateRequest, WorkSessionChange, WorkspaceCatalog, WorkspaceGroup, WorkspaceImportPreview, WorkspaceImportResult, WorkspaceManifest, WorkspaceRecord, WorkspaceUiState } from 'craft-hub'
import { emitIntegrationChange } from './integration-action-events'
import { withIntegrationMutation } from './integration-mutations'

export class ApiRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  })
  if (!response.ok) {
    // A proxy may return text or no body. Keep the HTTP status for write reconciliation.
    const body = await response.json().catch(() => undefined) as { error?: unknown } | undefined
    throw new ApiRequestError(typeof body?.error === 'string' ? body.error : `Request failed: ${response.status}`, response.status)
  }
  return response.json() as Promise<T>
}

function scopedPath(path: string, ownerScopeId: string): string {
  if (ownerScopeId === 'personal')
    return path
  const separator = path.includes('?') ? '&' : '?'
  return `${path}${separator}ownerScopeId=${encodeURIComponent(ownerScopeId)}`
}

async function capabilityDiscovery(projectId: string): Promise<CapabilityDiscoveryResult> {
  try {
    const result = await request<CapabilityDiscoveryResult | Capability[]>(`/api/projects/${projectId}/capability-discovery`)
    return Array.isArray(result) ? { capabilities: result, diagnostics: [] } : result
  }
  catch {
    return { capabilities: await request<Capability[]>(`/api/projects/${projectId}/capabilities`), diagnostics: [] }
  }
}

async function projectCatalog(): Promise<ProjectCatalogSnapshot> {
  const result = await request<ProjectCatalogSnapshot | ProjectRecord[]>('/api/projects')
  return Array.isArray(result) ? { projects: result, diagnostics: [] } : result
}

async function runtimeHealth(): Promise<RuntimeHealth | undefined> {
  const result = await request<unknown>('/api/health')
  if (!result || typeof result !== 'object')
    return undefined
  const health = result as Partial<RuntimeHealth>
  return health.status === 'ok' && typeof health.projectConfigSchemaRevision === 'string'
    ? {
        ...health,
        distribution: health.distribution
          && typeof health.distribution.id === 'string'
          && typeof health.distribution.name === 'string'
          ? health.distribution
          : { id: 'community', name: 'Craft Hub' },
      } as RuntimeHealth
    : undefined
}

async function runCommand(projectId: string, capabilityId: string, inputs: CommandInputValues, onUpdate: (run: RunRecord) => void): Promise<RunRecord> {
  const response = await fetch(`/api/projects/${projectId}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ capabilityId, inputs }),
  })
  if (!response.ok) {
    const body = await response.json() as { error?: string }
    throw new Error(body.error ?? `Request failed: ${response.status}`)
  }
  if (!response.body)
    throw new Error('Command stream is unavailable')

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffered = ''
  let current: RunRecord | undefined

  while (true) {
    const { done, value = '' } = await reader.read()
    buffered += value
    const lines = buffered.split('\n')
    buffered = lines.pop() ?? ''
    if (done && buffered)
      lines.push(buffered)

    for (const line of lines) {
      if (!line)
        continue
      const event = JSON.parse(line) as RunStreamEvent
      if (event.type === 'start' || event.type === 'complete')
        current = event.run
      else if (current)
        current = { ...current, [event.stream]: current[event.stream] + event.chunk }
      if (current)
        onUpdate({ ...current })
    }
    if (done)
      break
  }

  if (!current)
    throw new Error('Command stream ended without a run record')
  return current
}

/** Confirmed writes invalidate cached reads unless the caller applies the returned entity itself (`broadcast: false`). */
async function invokeIntegrationAction<T extends IntegrationActionResult = IntegrationActionResult>(integrationId: string, actionId: string, input: Record<string, unknown> = {}, projectId?: string, confirmed = false, options: {
  broadcast?: boolean
  reviewedConnection?: string
  reviewedAction?: Pick<ResolvedIntegrationContribution['actions'][number], 'operation' | 'effect'>
} = {}): Promise<T> {
  const broadcast = confirmed && options.broadcast !== false
  if (broadcast)
    emitIntegrationChange({ integrationId, phase: 'start' })
  try {
    const invoke = (): Promise<T> => request<T>(projectId
      ? `/api/projects/${encodeURIComponent(projectId)}/integrations/${encodeURIComponent(integrationId)}/actions/${encodeURIComponent(actionId)}`
      : `/api/integrations/${encodeURIComponent(integrationId)}/actions/${encodeURIComponent(actionId)}`, {
      method: 'POST',
      body: JSON.stringify({
        input,
        confirmed,
        reviewedAction: options.reviewedAction,
        ...(options.reviewedConnection && { reviewedConnection: options.reviewedConnection, reviewedAction: { operation: 'connection.update', effect: 'local-write' } }),
      }),
    })
    return await (confirmed ? withIntegrationMutation(invoke) : invoke())
  }
  finally {
    if (broadcast)
      emitIntegrationChange({ integrationId, phase: 'settled' })
  }
}

export const api = {
  environmentSetup: () => request<import('craft-hub').EnvironmentSetupSnapshot>('/api/environment/setup'),
  environmentSources: () => request<import('craft-hub').EnvironmentSourceSnapshot>('/api/environment/sources'),
  connectEnvironmentSource: (input: import('craft-hub').EnvironmentSourceCommand) => withIntegrationMutation(() => request<import('craft-hub').EnvironmentSourceSnapshot>('/api/environment/sources', { method: 'POST', body: JSON.stringify(input) })),
  setupProfile: () => request<SetupProfileSnapshot>('/api/setup-profile'),
  setupProfileInventory: () => request<SetupProfileInventory>('/api/setup-profile', { method: 'POST', body: JSON.stringify({ operation: 'inventory' }) }),
  reviewSetupProfile: () => request<SetupProfileReview>('/api/setup-profile', { method: 'POST', body: JSON.stringify({ operation: 'review' }) }),
  saveSetupProfile: (input: Extract<SetupProfileCommand, { operation: 'save' | 'import' }>) => withIntegrationMutation(() => request<SetupProfileSnapshot>('/api/setup-profile', { method: 'POST', body: JSON.stringify(input) })),
  workAssistantStatus: () => request<{ available: boolean, provider?: string }>('/api/work-assistant'),
  parseCapture: (input: { text: string, localNow: string, timeZone: string, lists: Array<{ id: string, title: string }>, locale: 'en' | 'zh-CN' }) => request<import('craft-hub').CaptureDraft>('/api/work-assistant/capture', { method: 'POST', body: JSON.stringify(input) }),
  analyzeFocus: (input: { candidates: import('craft-hub').FocusCandidate[], localNow: string, locale: 'en' | 'zh-CN', coverage: string }) => request<import('craft-hub').FocusAnalysis>('/api/work-assistant/focus', { method: 'POST', body: JSON.stringify(input) }),
  workItemProjects: () => request<WorkItemProjectSnapshot>('/api/work-item-projects'),
  updateWorkItemProject: (input: WorkItemProjectUpdateRequest) => request<WorkItemProjectSnapshot>('/api/work-item-projects', { method: 'PATCH', body: JSON.stringify(input) }),
  removeWorkItemProject: (input: WorkItemProjectDeleteRequest) => request<WorkItemProjectSnapshot>('/api/work-item-projects', { method: 'DELETE', body: JSON.stringify(input) }),
  changeWorkSession: (input: WorkSessionChange) => request<{ ok: true }>('/api/agent-progress/links', { method: 'POST', body: JSON.stringify(input) }),
  agentProgress: () => request<AgentProgressSnapshot>('/api/agent-progress'),
  openAgentTarget: (input: AgentProgressOpenRequest) => request<AgentProgressOpenResult>('/api/agent-progress/open', { method: 'POST', body: JSON.stringify(input) }),
  recordHandoffReceipt: (input: RecordHandoffReceiptRequest) => request<HandoffReceipt>('/api/agent-progress/receipts', { method: 'POST', body: JSON.stringify(input) }),
  paseoStatus: () => request<PaseoStatus>('/api/paseo/status'),
  dispatchToPaseo: (input: PaseoDispatchRequest) => request<PaseoDispatchResult>('/api/paseo/dispatch', { method: 'POST', body: JSON.stringify(input) }),
  runtimeHealth,
  softwareCatalog: () => request<SoftwareCatalogSnapshot>('/api/software'),
  maintainedApplications: () => request<import('craft-hub').ApplicationMaintenanceSnapshot>('/api/application-maintenance'),
  applicationUninstallGuidance: (id: string) => request<import('craft-hub').ApplicationUninstallGuidance>(`/api/application-maintenance/${encodeURIComponent(id)}`),
  revealMaintainedApplication: (id: string, candidateId?: string) => request<{ version: 1, destination: 'finder' }>(`/api/application-maintenance/${encodeURIComponent(id)}/reveal`, { method: 'POST', body: JSON.stringify(candidateId ? { candidateId } : {}) }),
  softwareCatalogMetadata: () => request<SoftwareCatalogSnapshot>('/api/software?discovery=none'),
  softwareSources: () => request<SoftwareSourceSnapshot>('/api/software-sources'),
  previewSoftwareSource: (input: SoftwareSourceInput) => request<SoftwareSourcePreview>('/api/software-sources', { method: 'POST', body: JSON.stringify({ operation: 'preview', input }) }),
  applySoftwareSource: (previewId: string) => request<SoftwareSourceSnapshot>('/api/software-sources', { method: 'POST', body: JSON.stringify({ operation: 'apply', previewId }) }),
  refreshSoftwareSource: (id: string) => request<SoftwareSourceSnapshot>('/api/software-sources', { method: 'POST', body: JSON.stringify({ operation: 'refresh', id }) }),
  configureSoftwareSourceRefresh: (id: string, revision: string, refreshPolicy: SoftwareSourceRefreshPolicy) => request<SoftwareSourceSnapshot>('/api/software-sources', { method: 'POST', body: JSON.stringify({ operation: 'configure-refresh', id, revision, refreshPolicy }) }),
  removeSoftwareSource: (id: string, revision: string) => request<SoftwareSourceSnapshot>('/api/software-sources', { method: 'POST', body: JSON.stringify({ operation: 'remove', id, revision }) }),
  softwareInstallationPlan: (sourceId: string, softwareIds: string[]) => request<SoftwareInstallationPlan>(`/api/software/${encodeURIComponent(sourceId)}/plan`, { method: 'POST', body: JSON.stringify({ softwareIds }) }),
  installSoftware: (sourceId: string, planId: string, confirmed: true) => request<SoftwareInstallationRun>(`/api/software/${encodeURIComponent(sourceId)}/install`, { method: 'POST', body: JSON.stringify({ planId, confirmed }) }),
  softwareInstallationRuns: (sourceId: string) => request<SoftwareInstallationRuns>(`/api/software/${encodeURIComponent(sourceId)}/runs`),
  cancelSoftwareInstallation: (sourceId: string, runId: string) => request<SoftwareInstallationRun>(`/api/software/${encodeURIComponent(sourceId)}/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST', body: JSON.stringify({}) }),
  openSoftwareApplication: (sourceId: string, softwareId: string) => request<SoftwareApplicationOpen>(`/api/software/${encodeURIComponent(sourceId)}/open`, { method: 'POST', body: JSON.stringify({ softwareId }) }),
  localEnvironment: () => request<LocalEnvironmentSnapshot>('/api/environment'),
  ownerScopes: () => request<OwnerScope[]>('/api/owner-scopes'),
  ownerScopeState: () => request<OwnerScopeUiState>('/api/owner-scopes/state'),
  createTeam: (name: string, repositoryPath: string, directory?: string, icon?: string) => request<OwnerScope>('/api/owner-scopes', { method: 'POST', body: JSON.stringify({ name, repositoryPath, directory, icon }) }),
  renameTeam: (ownerScopeId: string, name: string) => request<OwnerScope>(`/api/owner-scopes/${encodeURIComponent(ownerScopeId)}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  updateTeamIcon: (ownerScopeId: string, icon: string | null) => request<OwnerScope>(`/api/owner-scopes/${encodeURIComponent(ownerScopeId)}/icon`, { method: 'PUT', body: JSON.stringify({ icon }) }),
  deleteTeam: (ownerScopeId: string, confirmationName: string) => request<TeamDeletionResult>(`/api/owner-scopes/${encodeURIComponent(ownerScopeId)}`, { method: 'DELETE', body: JSON.stringify({ confirmationName }) }),
  activateOwnerScope: (activeScopeId: string) => request<OwnerScopeUiState>('/api/owner-scopes/state', { method: 'PUT', body: JSON.stringify({ activeScopeId }) }),
  teamGitSyncStatus: (ownerScopeId: string) => request<TeamGitSyncStatus>(`/api/owner-scopes/${encodeURIComponent(ownerScopeId)}/git-sync`),
  configureTeamGit: (ownerScopeId: string, repositoryPath: string, directory?: string) => request<TeamGitSyncStatus>(`/api/owner-scopes/${encodeURIComponent(ownerScopeId)}/git-sync`, { method: 'PUT', body: JSON.stringify({ repositoryPath, directory }) }),
  synchronizeTeamGit: (ownerScopeId: string, resolution: PersonalGitSyncResolution = 'auto') => request<TeamGitSyncStatus>(`/api/owner-scopes/${encodeURIComponent(ownerScopeId)}/git-sync/synchronize`, { method: 'POST', body: JSON.stringify({ resolution }) }),
  projectOwnerScopes: () => request<Record<string, string[]>>('/api/projects/owner-scopes'),
  projects: projectCatalog,
  marketplaceCatalog: () => request<Array<CatalogPluginV1 & { sourceId: string, sourceName: string, sourceKind: MarketplaceSource['kind'] }>>('/api/marketplace/catalog'),
  marketplaceSources: () => request<MarketplaceSource[]>('/api/marketplace/sources'),
  previewMarketplaceSource: (input: { name?: string, catalogUrl: string, registry?: string }) => request<MarketplaceSourcePreview>('/api/marketplace/sources/preview', { method: 'POST', body: JSON.stringify(input) }),
  addMarketplaceSource: (input: { name: string, catalogUrl: string, registry?: string }) => request<MarketplaceSource>('/api/marketplace/sources', { method: 'POST', body: JSON.stringify(input) }),
  removeMarketplaceSource: (sourceId: string) => request<{ deleted: true }>(`/api/marketplace/sources/${encodeURIComponent(sourceId)}`, { method: 'DELETE' }),
  refreshMarketplaceSource: (sourceId: string) => request<MarketplaceSource>(`/api/marketplace/sources/${encodeURIComponent(sourceId)}/refresh`, { method: 'POST' }),
  installedPlugins: () => request<ManagedPlugin[]>('/api/plugins'),
  navigationPanels: (locale: WorkbenchLocale) => request<InstalledNavigationPanel[]>(`/api/navigation-panels?locale=${encodeURIComponent(locale)}`),
  pluginWorkbenches: (locale: WorkbenchLocale) => request<InstalledPluginWorkbench[]>(`/api/workbenches?locale=${encodeURIComponent(locale)}`),
  integrations: () => request<{ integrations: ResolvedIntegrationContribution[], diagnostics: IntegrationDiagnostic[] }>('/api/integrations'),
  diagnostics: () => request<WorkbenchDiagnosticSnapshot>('/api/diagnostics'),
  integrationViewFilters: (integrationId: string, options: { viewId: string, blockId: string, projectId?: string, accountKey?: string, filters?: { query: string, status: string, assignee: string } }) => request<{ filters: { query: string, status: string, assignee: string } | null }>(`/api/integrations/${encodeURIComponent(integrationId)}/view-filters`, { method: 'POST', body: JSON.stringify(options) }),
  invokeIntegrationAction,
  pluginDocument: (sourceId: string, packageName: string, version?: string, path?: string) => request<PluginDocumentPreview>(`/api/plugins/document?${new URLSearchParams({ sourceId, package: packageName, ...(version ? { version } : {}), ...(path ? { path } : {}) })}`),
  pluginDocumentAssetUrl: (sourceId: string, packageName: string, version: string, path: string) => `/api/plugins/document-asset?${new URLSearchParams({ sourceId, package: packageName, version, path })}`,
  pluginIconUrl: (sourceId: string, packageName: string, version: string) => `/api/plugins/icon?${new URLSearchParams({ sourceId, package: packageName, version })}`,
  linkLocalPlugin: (path: string) => request<LocalPlugin>('/api/plugins/local', { method: 'POST', body: JSON.stringify({ path }) }),
  refreshLocalPlugin: (packageName: string) => request<LocalPlugin>(`/api/plugins/local/${encodeURIComponent(packageName)}/refresh`, { method: 'POST' }),
  unlinkLocalPlugin: (packageName: string) => request<{ unlinked: true }>(`/api/plugins/local/${encodeURIComponent(packageName)}`, { method: 'DELETE' }),
  pluginUpdates: () => request<PluginUpdatePlanItem[]>('/api/plugins/updates'),
  updatePlugins: () => request<PluginUpdateResult>('/api/plugins/updates', { method: 'POST' }),
  previewPluginInstall: (sourceId: string, packageName: string, version?: string) => request<PluginInstallPlan>('/api/plugins/install/preview', { method: 'POST', body: JSON.stringify({ sourceId, package: packageName, version }) }),
  installPlugin: (sourceId: string, packageName: string, version?: string) => request<InstalledPlugin>('/api/plugins/install', { method: 'POST', body: JSON.stringify({ sourceId, package: packageName, version }) }),
  setPluginEnabled: (packageName: string, enabled: boolean) => request<ManagedPlugin>(`/api/plugins/${encodeURIComponent(packageName)}/enabled`, { method: 'PUT', body: JSON.stringify({ enabled }) }),
  rollbackPlugin: (packageName: string) => request<InstalledPlugin>(`/api/plugins/${encodeURIComponent(packageName)}/rollback`, { method: 'POST' }),
  removePlugin: (packageName: string, deleteData = false) => request<{ deleted: true }>(`/api/plugins/${encodeURIComponent(packageName)}`, { method: 'DELETE', body: JSON.stringify({ deleteData }) }),
  addProject: (path: string) => request<ProjectRecord>('/api/projects', { method: 'POST', body: JSON.stringify({ path }) }),
  updateProjectVisual: (projectId: string, visual: ProjectVisualInput) => request<ProjectRecord>(`/api/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify(visual) }),
  reorderProjects: (projectOrder: string[]) => request<ProjectRecord[]>('/api/projects/order', { method: 'PUT', body: JSON.stringify({ projectOrder }) }),
  unregisterProject: (projectId: string) => request<ProjectRecord>(`/api/projects/${projectId}`, { method: 'DELETE' }),
  workspaces: (ownerScopeId = 'personal') => request<WorkspaceRecord[]>(scopedPath('/api/workspaces', ownerScopeId)),
  workspaceGroups: (ownerScopeId = 'personal') => request<WorkspaceGroup[]>(scopedPath('/api/workspace-groups', ownerScopeId)),
  projectGroupAssignments: (ownerScopeId = 'personal') => request<Record<string, string>>(scopedPath('/api/workspace-groups/project-assignments', ownerScopeId)),
  personalGitSyncStatus: () => request<PersonalGitSyncStatus>('/api/personal-git-sync'),
  configurePersonalGitSync: (repositoryPath: string, directory: string) => request<PersonalGitSyncStatus>('/api/personal-git-sync', { method: 'PUT', body: JSON.stringify({ repositoryPath, directory }) }),
  synchronizePersonalGit: (resolution: PersonalGitSyncResolution = 'auto') => request<PersonalGitSyncStatus>('/api/personal-git-sync/synchronize', { method: 'POST', body: JSON.stringify({ resolution }) }),
  userConfigStatus: () => request<UserConfigStatus>('/api/user-config'),
  dotfilesManagerStatus: () => request<DotfilesManagerStatus>('/api/dotfiles-manager'),
  configureDotfilesManager: (repositoryPath: string) => request<DotfilesManagerStatus>('/api/dotfiles-manager', { method: 'PUT', body: JSON.stringify({ repositoryPath }) }),
  trustDotfilesManager: () => request<DotfilesManagerStatus>('/api/dotfiles-manager/trust', { method: 'POST' }),
  runDotfilesOperation: (operation: DotfilesOperation) => request<DotfilesOperationResult>(`/api/dotfiles-manager/operations/${operation}`, { method: 'POST' }),
  createWorkspaceGroup: (name: string, ownerScopeId = 'personal') => request<WorkspaceGroup>(scopedPath('/api/workspace-groups', ownerScopeId), { method: 'POST', body: JSON.stringify({ name }) }),
  renameWorkspaceGroup: (groupId: string, name: string, ownerScopeId = 'personal') => request<WorkspaceGroup>(scopedPath(`/api/workspace-groups/${groupId}`, ownerScopeId), { method: 'PUT', body: JSON.stringify({ name }) }),
  updateWorkspaceGroupAppearance: (groupId: string, icon: string | undefined, ownerScopeId = 'personal') => request<WorkspaceGroup>(scopedPath(`/api/workspace-groups/${groupId}`, ownerScopeId), { method: 'PATCH', body: JSON.stringify({ icon }) }),
  deleteWorkspaceGroup: (groupId: string, ownerScopeId = 'personal') => request<{ deleted: true }>(scopedPath(`/api/workspace-groups/${groupId}`, ownerScopeId), { method: 'DELETE' }),
  assignWorkspaceGroup: (workspaceId: string, groupId: string | undefined, ownerScopeId = 'personal') => request<WorkspaceRecord>(scopedPath(`/api/workspaces/${workspaceId}/group`, ownerScopeId), { method: 'PUT', body: JSON.stringify({ groupId }) }),
  assignProjectGroup: (projectId: string, groupId: string | undefined, ownerScopeId = 'personal') => request<Record<string, string>>(scopedPath(`/api/projects/${projectId}/group`, ownerScopeId), { method: 'PUT', body: JSON.stringify({ groupId }) }),
  previewVscodeWorkspaces: (sourceDirectory: string, groupName: string | undefined, ownerScopeId = 'personal') => request<WorkspaceImportPreview>(scopedPath('/api/workspaces/import/vscode/preview', ownerScopeId), {
    method: 'POST',
    body: JSON.stringify({ sourceDirectory, groupName }),
  }),
  importVscodeWorkspaces: (sourceDirectory: string, groupName: string | undefined, expectedRevision: string, ownerScopeId = 'personal') => request<WorkspaceImportResult>(scopedPath('/api/workspaces/import/vscode', ownerScopeId), {
    method: 'POST',
    body: JSON.stringify({ sourceDirectory, groupName, expectedRevision }),
  }),
  registerWorkspaceMember: (workspaceId: string, project: string, path: string | undefined, ownerScopeId = 'personal') => request<WorkspaceRecord>(scopedPath('/api/workspaces/register-member', ownerScopeId), {
    method: 'POST',
    body: JSON.stringify({ workspaceId, project, path }),
  }),
  workspaceState: (ownerScopeId = 'personal') => request<WorkspaceUiState>(scopedPath('/api/workspaces/state', ownerScopeId)),
  updateWorkspaceState: (state: WorkspaceUiState, ownerScopeId = 'personal') => request<WorkspaceUiState>(scopedPath('/api/workspaces/state', ownerScopeId), { method: 'PUT', body: JSON.stringify(state) }),
  createWorkspace: (name: string, ownerScopeId = 'personal') => request<WorkspaceRecord>(scopedPath('/api/workspaces', ownerScopeId), { method: 'POST', body: JSON.stringify({ name }) }),
  updateWorkspace: (manifest: WorkspaceManifest, revision: string, ownerScopeId = manifest.ownerScopeId ?? 'personal') => request<WorkspaceRecord>(scopedPath(`/api/workspaces/${manifest.id}`, ownerScopeId), {
    method: 'PUT',
    body: JSON.stringify({ manifest, revision }),
  }),
  deleteWorkspace: (id: string, revision: string, ownerScopeId = 'personal') => request<{ deleted: true }>(scopedPath(`/api/workspaces/${id}`, ownerScopeId), { method: 'DELETE', body: JSON.stringify({ revision }) }),
  reorderWorkspaces: (workspaceOrder: string[], ownerScopeId = 'personal') => request<WorkspaceCatalog>(scopedPath('/api/workspaces/order', ownerScopeId), { method: 'PUT', body: JSON.stringify({ workspaceOrder }) }),
  bindWorkspaceProject: (workspaceId: string, project: string, projectId: string, ownerScopeId = 'personal') => request<WorkspaceRecord>(scopedPath(`/api/workspaces/${workspaceId}/bindings`, ownerScopeId), {
    method: 'POST',
    body: JSON.stringify({ project, projectId }),
  }),
  addWorkspaceProject: (workspaceId: string, projectId: string, ownerScopeId = 'personal') => request<WorkspaceRecord>(scopedPath(`/api/workspaces/${workspaceId}/members`, ownerScopeId), {
    method: 'POST',
    body: JSON.stringify({ projectId }),
  }),
  removeWorkspaceProject: (workspaceId: string, projectIdOrKey: string, ownerScopeId = 'personal') => request<WorkspaceRecord>(scopedPath(`/api/workspaces/${workspaceId}/members/${encodeURIComponent(projectIdOrKey)}`, ownerScopeId), { method: 'DELETE' }),
  documentSpaces: () => request<DocumentSpace[]>('/api/document-spaces'),
  registerLocalDocumentSpace: (input: LocalDocumentSpaceInput) => request<DocumentSpace>('/api/document-spaces/local', { method: 'POST', body: JSON.stringify(input) }),
  unregisterLocalDocumentSpace: (spaceId: string) => request<{ deleted: true }>(`/api/document-spaces/local/${encodeURIComponent(spaceId)}`, { method: 'DELETE' }),
  documentSpaceNodes: (spaceId: string, parent = '') => request<DocumentNode[]>(`/api/document-spaces/${encodeURIComponent(spaceId)}/nodes${parent ? `?parent=${encodeURIComponent(parent)}` : ''}`),
  documentSpaceChecklists: (spaceId: string, folder = '') => request<DocumentChecklistsResult>(`/api/document-spaces/${encodeURIComponent(spaceId)}/checklists${folder ? `?folder=${encodeURIComponent(folder)}` : ''}`),
  readDocument: (spaceId: string, path: string) => request<DocumentRecord>(`/api/document-spaces/${encodeURIComponent(spaceId)}/document?path=${encodeURIComponent(path)}`),
  writeDocument: async (spaceId: string, input: DocumentWriteInput & { path: string }): Promise<DocumentWriteResult> => {
    const response = await fetch(`/api/document-spaces/${encodeURIComponent(spaceId)}/document`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
    const body = await response.json() as DocumentWriteResult & { error?: string }
    if (response.status === 409)
      return body
    if (!response.ok)
      throw new ApiRequestError(body.error ?? `Request failed: ${response.status}`, response.status)
    return body
  },
  createDocument: (spaceId: string, input: DocumentCreateInput) => request<DocumentRecord>(`/api/document-spaces/${encodeURIComponent(spaceId)}/documents`, { method: 'POST', body: JSON.stringify(input) }),
  moveDocument: (spaceId: string, input: DocumentMoveInput) => request<DocumentRecord>(`/api/document-spaces/${encodeURIComponent(spaceId)}/documents/move`, { method: 'POST', body: JSON.stringify(input) }),
  deleteDocument: (spaceId: string, path: string) => request<{ deleted: true }>(`/api/document-spaces/${encodeURIComponent(spaceId)}/document?path=${encodeURIComponent(path)}`, { method: 'DELETE' }),
  openDailyNote: (spaceId: string, date?: string) => request<DocumentRecord>(`/api/document-spaces/${encodeURIComponent(spaceId)}/daily`, { method: 'POST', body: JSON.stringify(date ? { date } : {}) }),
  documentAssetUrl: (spaceId: string, path: string) => `/api/document-spaces/${encodeURIComponent(spaceId)}/asset?path=${encodeURIComponent(path)}`,
  capabilities: (projectId: string) => request<Capability[]>(`/api/projects/${projectId}/capabilities`),
  capabilityDiscovery,
  projectSkills: (projectId: string) => request<ProjectSkillsState>(`/api/projects/${projectId}/skills`),
  updateProjectSkills: (projectId: string, settings: LocalSkillActivationSettings) => request<ProjectSkillsState>(`/api/projects/${projectId}/skills`, { method: 'PUT', body: JSON.stringify({ settings }) }),
  projectOverview: (projectId: string, packagePath: string, locale: WorkbenchLocale) => request<ProjectOverview>(`/api/projects/${projectId}/overview?package=${encodeURIComponent(packagePath)}&locale=${encodeURIComponent(locale)}`),
  projectSpace: (projectId: string, signal?: AbortSignal) => request<import('craft-hub').ProjectSpaceSnapshot>(`/api/projects/${encodeURIComponent(projectId)}/space`, { signal }),
  gitIntegrationPlan: (projectId: string, input: GitIntegrationRequest = {}) => request<GitIntegrationPlan>(`/api/projects/${projectId}/git-integration/plan`, {
    method: 'POST',
    body: JSON.stringify(input),
  }),
  applyGitIntegration: (projectId: string, input: ApplyGitIntegrationRequest) => request<GitIntegrationResult>(`/api/projects/${projectId}/git-integration/apply`, {
    method: 'POST',
    body: JSON.stringify(input),
  }),
  agentActions: (projectId: string, locale: WorkbenchLocale) => request<AgentActionSummary[]>(`/api/projects/${projectId}/agent-actions?locale=${encodeURIComponent(locale)}`),
  projectDescriptionAudit: (projectId: string, locale: WorkbenchLocale) => request<ProjectDescriptionAudit>(`/api/projects/${projectId}/agent-actions/improve-project-config/audit?locale=${encodeURIComponent(locale)}`),
  startAgentAction: (projectId: string, actionId: AgentActionId, locale: WorkbenchLocale) => request<AgentTaskRecord>(`/api/projects/${projectId}/agent-actions/${actionId}?locale=${encodeURIComponent(locale)}`, { method: 'POST' }),
  applyProjectDescriptionProposal: (projectId: string, taskId: string, changes: ProjectDescriptionChange[]) => request<ProjectDescriptionApplication>(`/api/projects/${projectId}/agent-actions/improve-project-config/apply`, {
    method: 'POST',
    body: JSON.stringify({ taskId, changes }),
  }),
  capabilityPins: (projectId: string) => request<CapabilityPins>(`/api/projects/${projectId}/pins`),
  updateCapabilityPins: (projectId: string, capabilityIds: string[]) => request<CapabilityPins>(`/api/projects/${projectId}/pins`, {
    method: 'PUT',
    body: JSON.stringify({ capabilityIds }),
  }),
  previewCommand: (projectId: string, capabilityId: string, inputs: CommandInputValues) => request<CommandInvocation>(`/api/projects/${projectId}/preview-command`, {
    method: 'POST',
    body: JSON.stringify({ capabilityId, inputs }),
  }),
  releasePlan: (projectId: string, capabilityId: string, inputs: CommandInputValues) => request<ReleasePlan>(`/api/projects/${projectId}/release-plan/${encodeURIComponent(capabilityId)}`, {
    method: 'POST',
    body: JSON.stringify({ inputs }),
  }),
  runSummaries: () => request<ProjectRunSummary[]>('/api/runs/summary'),
  runs: () => request<RunRecord[]>('/api/runs'),
  cleanupRuns: (options: RunCleanupOptions) => request<RunCleanupResult>('/api/runs/cleanup', { method: 'POST', body: JSON.stringify(options) }),
  pinRun: (runId: string, pinned: boolean) => request<RunRecord>(`/api/runs/${runId}/pin`, { method: 'PUT', body: JSON.stringify({ pinned }) }),
  agentConnection: () => request<AgentConnectionStatus>('/api/agent-connection'),
  updateAgentConnection: (input: { enabled: boolean, projectIds: string[], integrationRead: boolean }) => request<AgentConnectionStatus>('/api/agent-connection', { method: 'POST', body: JSON.stringify(input) }),
  agentTasks: () => request<AgentTaskRecord[]>('/api/agent-tasks'),
  startAgentTask: (input: { prompt: string, projectIds: string[], primaryProjectId: string, primaryProjectRelativePath?: string, capabilityId?: string, workspaceId?: string }) => request<AgentTaskRecord>('/api/agent-tasks', { method: 'POST', body: JSON.stringify(input) }),
  cancelAgentTask: (id: string) => request<AgentTaskRecord>(`/api/agent-tasks/${id}`, { method: 'DELETE' }),
  trust: (projectId: string) => request<ProjectRecord>(`/api/projects/${projectId}/trust`, { method: 'POST' }),
  revokeTrust: (projectId: string) => request<ProjectRecord>(`/api/projects/${projectId}/trust`, { method: 'DELETE' }),
  initializeProjectConfig: (projectId: string, mode: 'preview' | 'apply', expectedRevision?: string) => request<ProjectConfigInitializationResult>(`/api/projects/${projectId}/config/initialize`, {
    method: 'POST',
    body: JSON.stringify({ mode, expectedRevision }),
  }),
  run: runCommand,
  cancelRun: (runId: string) => request<RunRecord>(`/api/runs/${runId}`, { method: 'DELETE' }),
  resizeRun: (runId: string, columns: number, rows: number) => request<{ accepted: true }>(`/api/runs/${runId}/resize`, {
    method: 'POST',
    body: JSON.stringify({ columns, rows }),
  }),
  writeRun: (runId: string, data: string) => request<{ accepted: true }>(`/api/runs/${runId}/input`, {
    method: 'POST',
    body: JSON.stringify({ data }),
  }),
  settings: () => request<SettingsSnapshot>('/api/settings'),
  updateSettings: (settings: Record<string, unknown>, revision: string) => request<SettingsSnapshot>('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify({ revision, settings }),
  }),
  exportSettings: (mode: SettingsExportMode) => request<SettingsExportEnvelope>('/api/settings/export', {
    method: 'POST',
    body: JSON.stringify({ mode }),
  }),
  previewSettingsImport: (document: unknown, strategy: SettingsImportStrategy) => request<SettingsImportPreview>('/api/settings/import/preview', {
    method: 'POST',
    body: JSON.stringify({ document, strategy }),
  }),
  importSettings: (document: unknown, strategy: SettingsImportStrategy, revision: string) => request<SettingsSnapshot>('/api/settings/import', {
    method: 'POST',
    body: JSON.stringify({ document, strategy, revision }),
  }),
}

export interface ProjectChangeSubscription {
  onChange: (event: ProjectChangeEvent) => void
  onProjectCatalogChange?: () => void
  onIntegrationChange?: (integrationId: string) => void
  onRunChange?: (summary: ProjectRunSummary) => void
  onSettingsChange?: (snapshot: SettingsSnapshot) => void
  onUserConfigChange?: (status: UserConfigStatus) => void
  onAgentTaskChange?: (task: AgentTaskRecord) => void
  onConfigurationSync?: () => void
  onPluginChange?: () => void
  onSoftwareSourcesChange?: () => void
  onDocumentSpaceChange?: (event: DocumentSpaceChangeEvent) => void
  onError?: () => void
  onOpen?: () => void
}

export function subscribeToProjectChanges(subscription: ProjectChangeSubscription): () => void {
  const events = new EventSource('/api/events')
  events.addEventListener('project-catalog-change', () => subscription.onProjectCatalogChange?.())
  events.addEventListener('integration-change', (event) => {
    try {
      const value = JSON.parse((event as MessageEvent<string>).data) as { integrationId?: unknown }
      if (typeof value.integrationId === 'string')
        subscription.onIntegrationChange?.(value.integrationId)
    }
    catch { /* Ignore malformed events until a valid invalidation arrives. */ }
  })
  events.addEventListener('configuration-sync', () => subscription.onConfigurationSync?.())
  events.addEventListener('open', () => subscription.onOpen?.())
  events.addEventListener('error', () => subscription.onError?.())
  events.addEventListener('project-change', (event) => {
    try {
      subscription.onChange(JSON.parse((event as MessageEvent<string>).data) as ProjectChangeEvent)
    }
    catch {
      // Ignore malformed local events and wait for the next valid update.
    }
  })
  events.addEventListener('run-change', (event) => {
    try {
      subscription.onRunChange?.(JSON.parse((event as MessageEvent<string>).data) as ProjectRunSummary)
    }
    catch {
      // Ignore malformed local events and wait for the next valid update.
    }
  })
  events.addEventListener('settings-change', (event) => {
    try {
      subscription.onSettingsChange?.(JSON.parse((event as MessageEvent<string>).data) as SettingsSnapshot)
    }
    catch {
      // Ignore malformed local events and wait for the next valid update.
    }
  })
  events.addEventListener('user-config-change', (event) => {
    try {
      const status = JSON.parse((event as MessageEvent<string>).data) as UserConfigStatus & { error?: string }
      if (!status.error)
        subscription.onUserConfigChange?.(status)
    }
    catch {
      // Ignore malformed local events and wait for the next valid update.
    }
  })
  events.addEventListener('agent-task-change', (event) => {
    try {
      subscription.onAgentTaskChange?.(JSON.parse((event as MessageEvent<string>).data) as AgentTaskRecord)
    }
    catch {
      // Ignore malformed local events and wait for the next valid update.
    }
  })
  events.addEventListener('plugin-change', () => subscription.onPluginChange?.())
  events.addEventListener('software-source-change', () => subscription.onSoftwareSourcesChange?.())
  events.addEventListener('document-space-change', (event) => {
    try {
      subscription.onDocumentSpaceChange?.(JSON.parse((event as MessageEvent<string>).data) as DocumentSpaceChangeEvent)
    }
    catch {
      // Ignore malformed local events and wait for the next valid update.
    }
  })
  return () => events.close()
}
