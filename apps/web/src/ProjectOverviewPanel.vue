<script setup lang="ts">
import type { Capability, CommandCapability, CommandCategory, CommandPackage, CommandPackageLink } from 'craft-hub'
import { DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { computed, onBeforeUnmount, ref } from 'vue'
import { Button as UiButton } from './components/ui/button'
import { LoadingState } from './components/ui/loading'
import { Icon } from './icons'
import { useI18n } from './i18n'
import MarkdownPreview from './MarkdownPreview.vue'
import { compareOverviewPackages } from './package-overview'
import ProjectSpacePanel from './ProjectSpacePanel.vue'
import { useWorkbenchStore } from './store'

const store = useWorkbenchStore()
const { t } = useI18n()
const rootPackage = computed(() => store.commandPackages.find(commandPackage => commandPackage.root))
const activePackage = computed(() => store.selectedPackagePath ? store.selectedPackage : rootPackage.value)
const isPackageOverview = computed(() => Boolean(store.selectedPackagePath))
const overviewTitle = computed(() => isPackageOverview.value
  ? activePackage.value?.name ?? activePackage.value?.relativePath ?? ''
  : store.selectedProject?.name ?? '')
const overviewDescription = computed(() => activePackage.value?.description ?? t(isPackageOverview.value ? 'packageDescriptionMissing' : 'projectDescriptionMissing'))
const readme = computed(() => store.projectOverview?.readme)
const readmeDrawerOpen = ref(false)
const packageLinkError = ref('')
const trustNotice = ref('')
let trustNoticeTimer: ReturnType<typeof setTimeout> | undefined
const toolGroups = computed(() => (activePackage.value?.toolGroups ?? []).map(group => ({
  ...group,
  commands: activePackage.value ? packageCommands(activePackage.value).filter(command => command.toolGroupId === group.id) : [],
  links: (activePackage.value?.links ?? []).filter(link => link.toolGroupId === group.id),
})).filter(group => group.commands.length || group.links.length))
const ungroupedLinks = computed(() => (activePackage.value?.links ?? []).filter(link => !link.toolGroupId))

const packages = computed(() => store.commandPackages
  .filter(commandPackage => !commandPackage.root && !commandPackage.hidden)
  .sort(compareOverviewPackages))
const recentPackages = computed(() => store.recentPackagePaths
  .map(path => packages.value.find(commandPackage => commandPackage.relativePath === path))
  .filter((commandPackage): commandPackage is CommandPackage => Boolean(commandPackage)))

function packageCommands(commandPackage: CommandPackage): CommandCapability[] {
  return store.capabilities.filter((capability): capability is CommandCapability => capability.kind === 'command'
    && (capability.package?.relativePath ?? '.') === commandPackage.relativePath)
}

function configuredAction(selector: string, commandPackage: CommandPackage): Capability | undefined {
  const candidates = store.capabilities.filter(capability => capability.kind === 'skill'
    || (capability.package?.relativePath ?? '.') === commandPackage.relativePath)
  const exact = candidates.find(capability => capability.id === selector)
  if (exact)
    return exact
  const matches = candidates.filter(capability => capability.name === selector || `${capability.source}:${capability.name}` === selector)
  return matches.length === 1 ? matches[0] : undefined
}

function actions(commandPackage: CommandPackage, limit = 4): Capability[] {
  const commands = packageCommands(commandPackage).filter(command => !command.toolGroupId)
  if (commandPackage.quickActions?.length) {
    const configured = commandPackage.quickActions
      .map(selector => configuredAction(selector, commandPackage))
      .filter((capability): capability is Capability => capability !== undefined)
      .filter(capability => capability.kind !== 'command' || !capability.toolGroupId)
    if (configured.length)
      return configured.slice(0, limit)
  }
  const categories: CommandCategory[] = ['develop', 'build', 'test', 'quality']
  return categories.map(category => commands.find(command => command.category === category)).filter((command): command is CommandCapability => Boolean(command)).slice(0, limit)
}

function packageCommandCount(commandPackage: CommandPackage): number {
  return packageCommands(commandPackage).length
}

function openPackage(commandPackage: CommandPackage): void {
  void store.selectPackage(commandPackage.relativePath)
}

function openAction(commandPackage: CommandPackage, capability: Capability): void {
  const packagePath = commandPackage.root ? '' : commandPackage.relativePath
  if (isPackageOverview.value)
    store.openPackageCapability(capability.id, packagePath)
  else
    store.selectCapability(capability.id, packagePath)
}

async function openPackageLink(link: CommandPackageLink): Promise<void> {
  packageLinkError.value = ''
  try {
    if (window.craftHubDesktop?.openExternalUrl)
      await window.craftHubDesktop.openExternalUrl(link.url)
    else
      window.open(link.url, '_blank', 'noopener,noreferrer')
  }
  catch (caught) {
    packageLinkError.value = t('openFailed', { message: caught instanceof Error ? caught.message : String(caught) })
  }
}

async function revokeProjectTrust(): Promise<void> {
  const project = store.selectedProject
  if (!project || project.trust !== 'trusted' || !await store.revokeProjectTrustById(project.id))
    return
  trustNotice.value = t('projectTrustRevoked')
  if (trustNoticeTimer)
    clearTimeout(trustNoticeTimer)
  trustNoticeTimer = setTimeout(() => trustNotice.value = '', 2400)
}

onBeforeUnmount(() => {
  if (trustNoticeTimer)
    clearTimeout(trustNoticeTimer)
})

</script>

<template>
  <section class="project-overview-panel" data-testid="project-overview-panel">
    <LoadingState v-if="store.projectOverviewLoading" class="overview-state" :label="t('loadingProjectOverview')" variant="section" />
    <div v-else-if="store.projectOverviewError" class="overview-state error-message" role="alert">{{ store.projectOverviewError }}</div>
    <template v-else-if="activePackage && store.selectedProject">
      <header class="overview-heading">
        <UiButton v-if="isPackageOverview" class="overview-back" size="compact" variant="ghost" @click="store.clearPackageSelection">
          <Icon name="arrowRight" /> {{ t('backToProjectOverview') }}
        </UiButton>
        <div class="overview-title-row">
          <span class="overview-icon"><Icon :name="isPackageOverview ? 'package' : 'folderOpen'" /></span>
          <div>
            <h2>{{ overviewTitle }}</h2>
            <p v-if="isPackageOverview">{{ activePackage.relativePath }}</p>
          </div>
        </div>
        <p class="overview-description">{{ overviewDescription }}</p>
        <section class="overview-section readme-section readme-section-top">
          <button v-if="readme?.status === 'found' && readme.content && readme.path" class="readme-launcher" type="button" data-testid="open-readme-drawer" @click="readmeDrawerOpen = true">
            <span class="readme-launcher-icon"><Icon name="docs" /></span>
            <span class="readme-launcher-copy">
              <strong>README</strong>
              <small>{{ readme.path }}</small>
            </span>
            <span class="readme-launcher-action">{{ t('openReadme') }} <Icon name="arrowRight" /></span>
          </button>
          <div v-else class="readme-empty">
            <Icon name="docs" />
            <span>{{ readme?.status === 'too-large' ? t('readmeTooLarge') : readme?.status === 'invalid' || readme?.status === 'unreadable' ? readme.message : t('readmeMissing') }}</span>
          </div>
        </section>
      </header>

      <ProjectSpacePanel v-if="!isPackageOverview" :key="store.selectedProject.id" />

      <section v-for="group in toolGroups" :key="group.id" class="overview-section overview-actions overview-tool-group" :data-testid="`package-tool-group-${group.id}`">
        <div class="overview-tool-heading">
          <h3><Icon name="terminal" /> {{ group.title }}</h3>
          <p v-if="group.description">{{ group.description }}</p>
        </div>
        <div>
          <UiButton v-for="capability in group.commands" :key="capability.id" @click="openAction(activePackage, capability)">
            <Icon name="terminal" /> {{ capability.name }}
          </UiButton>
          <UiButton v-for="link in group.links" :key="link.id" :title="link.description" :data-testid="`package-link-${link.id}`" @click="openPackageLink(link)">
            <Icon name="web" /> {{ link.title }}
          </UiButton>
        </div>
        <p>{{ t('toolCommandsReviewHint') }}</p>
        <p v-if="packageLinkError" class="error-message" role="alert">{{ packageLinkError }}</p>
      </section>

      <section v-if="actions(activePackage).length || ungroupedLinks.length" class="overview-section overview-actions overview-common-actions">
        <h3>{{ t('commonActions') }}</h3>
        <div class="overview-action-grid">
          <UiButton v-for="capability in actions(activePackage)" :key="capability.id" class="overview-action-card" :data-testid="`quick-action-${capability.id}`" @click="openAction(activePackage, capability)">
            <span class="overview-action-icon"><Icon :name="capability.kind === 'command' ? 'terminal' : 'skill'" /></span>
            <span class="overview-action-copy">
              <strong>{{ capability.name }}</strong>
              <small v-if="capability.description">{{ capability.description }}</small>
            </span>
            <Icon class="overview-action-arrow" name="arrowRight" />
          </UiButton>
          <UiButton v-for="link in ungroupedLinks" :key="link.id" :title="link.description" :data-testid="`package-link-${link.id}`" @click="openPackageLink(link)">
            <Icon name="web" /> {{ link.title }}
          </UiButton>
        </div>
        <p>{{ t('commonActionsReviewHint') }}</p>
        <p v-if="packageLinkError" class="error-message" role="alert">{{ packageLinkError }}</p>
      </section>

      <section v-if="!isPackageOverview && packages.length" class="overview-section">
        <div v-if="recentPackages.length" class="recent-packages" :aria-label="t('recentPackages')">
          <h3>{{ t('recentPackages') }}</h3>
          <div>
            <button v-for="commandPackage in recentPackages" :key="commandPackage.relativePath" type="button" @click="openPackage(commandPackage)">
              <Icon name="package" />
              <span><strong>{{ commandPackage.name ?? commandPackage.relativePath }}</strong><small>{{ commandPackage.relativePath }}</small></span>
              <Icon name="arrowRight" />
            </button>
          </div>
        </div>
        <div class="overview-section-heading">
          <h3>{{ t('projectPackages') }}</h3>
          <span>{{ t('packageCount', { count: String(packages.length) }) }}</span>
        </div>
        <div class="package-card-grid">
          <article v-for="commandPackage in packages" :key="commandPackage.relativePath" class="package-card" :class="{ featured: commandPackage.featured }">
            <button class="package-card-main" type="button" @click="openPackage(commandPackage)">
              <span class="package-card-icon"><Icon name="package" /></span>
              <span class="package-card-copy">
                <strong>{{ commandPackage.name ?? commandPackage.relativePath }}</strong>
                <small>{{ commandPackage.relativePath }}</small>
                <span>{{ commandPackage.description ?? t('packageDescriptionMissing') }}</span>
              </span>
              <Icon name="arrowRight" />
            </button>
            <footer>
              <span>{{ t('packageCommandCount', { count: String(packageCommandCount(commandPackage)) }) }}</span>
              <div v-if="actions(commandPackage, 2).length">
                <button v-for="capability in actions(commandPackage, 2)" :key="capability.id" type="button" @click="openAction(commandPackage, capability)">
                  <Icon :name="capability.kind === 'command' ? 'terminal' : 'skill'" /> {{ capability.name }}
                </button>
              </div>
            </footer>
          </article>
        </div>
      </section>

      <section v-if="!isPackageOverview" class="overview-section project-trust-settings" data-testid="project-trust-settings">
        <h3><Icon name="security" /> {{ t('trustAndExecution') }}</h3>
        <div class="project-trust-settings-card">
          <span class="project-trust-settings-icon" :class="store.selectedProject.trust"><Icon :name="store.selectedProject.trust" /></span>
          <span class="project-trust-settings-copy">
            <strong>{{ t(store.selectedProject.trust === 'trusted' ? 'trusted' : 'untrusted') }}</strong>
            <small>{{ store.selectedProject.trust === 'trusted' ? t('trustedProjectDescription') : t('untrustedProjectDescription') }}</small>
            <code>{{ store.selectedProject.path }}</code>
          </span>
          <UiButton v-if="store.selectedProject.trust === 'trusted'" data-testid="revoke-project-trust" variant="danger-secondary" :disabled="store.busy" @click="revokeProjectTrust">
            {{ t('revokeProjectTrust') }}
          </UiButton>
        </div>
        <p v-if="trustNotice" class="success-message" role="status">{{ trustNotice }}</p>
        <p v-if="store.error" class="error-message" role="alert">{{ store.error }}</p>
      </section>

    </template>
    <ProjectSpacePanel v-if="!isPackageOverview && store.selectedProject && !store.projectOverviewLoading && (store.projectOverviewError || !activePackage)" :key="store.selectedProject.id" />
  </section>

  <DialogRoot v-model:open="readmeDrawerOpen">
    <DialogPortal>
      <DialogOverlay class="package-drawer-overlay" />
      <DialogContent class="package-drawer-content readme-drawer-content" data-testid="readme-drawer">
        <header class="readme-drawer-heading">
          <span class="readme-launcher-icon"><Icon name="docs" /></span>
          <div>
            <DialogTitle>README</DialogTitle>
            <DialogDescription>{{ readme?.path }}</DialogDescription>
          </div>
        </header>
        <DialogClose as-child>
          <UiButton class="package-drawer-close" size="icon" variant="ghost" :aria-label="t('close')" :title="t('close')">
            <Icon name="close" />
          </UiButton>
        </DialogClose>
        <div class="readme-drawer-body">
          <MarkdownPreview v-if="readme?.status === 'found' && readme.content && readme.path && store.selectedProject" :content="readme.content" :project-id="store.selectedProject.id" :readme-path="readme.path" />
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
