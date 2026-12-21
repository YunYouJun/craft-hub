import type { Router, RouterHistory } from 'vue-router'
import { createRouter, createWebHistory } from 'vue-router'
import App from './App.vue'
import { integrationMutationPending } from './integration-mutations'

export function createWorkbenchRouter(history: RouterHistory = createWebHistory()): Router {
  const router = createRouter({
    history,
    routes: [
      { path: '/', name: 'workbench', component: App },
      { path: '/overview', name: 'overview', component: App },
      { path: '/activity', name: 'activity', component: App },
      { path: '/subscriptions', name: 'subscriptions', component: App },
      { path: '/subscriptions/discover', name: 'subscriptions-discover', component: App },
      { path: '/subscriptions/new', name: 'subscriptions-new', component: App },
      { path: '/subscriptions/preview', name: 'subscriptions-preview', component: App },
      { path: '/subscriptions/:subscriptionId', name: 'subscriptions-detail', component: App },
      { path: '/navigation', name: 'navigation', component: App },
      { path: '/diagnostics', name: 'diagnostics', component: App },
      { path: '/tools', name: 'tools', component: App },
      { path: '/software', name: 'software', component: App },
      { path: '/workbenches', name: 'workbenches', component: App },
      { path: '/environment', name: 'environment', component: App },
      { path: '/environment/setup', name: 'setup-profile', component: App },
      { path: '/environment/sources', name: 'environment-sources', component: App },
      { path: '/workbenches/:pluginId/:workbenchId', name: 'plugin-workbench', component: App },
      { path: '/spaces', name: 'spaces', component: App },
      { path: '/spaces/:spaceId/:docPath(.*)*', name: 'space-document', component: App },
      { path: '/integrations/:integrationId/:viewId', name: 'integration', component: App },
      { path: '/marketplace', name: 'marketplace', component: App },
      { path: '/marketplace/plugins/:sourceId/:packageName', name: 'plugin-detail', component: App },
      { path: '/:pathMatch(.*)*', redirect: '/' },
    ],
  })
  router.beforeEach(() => !integrationMutationPending())
  return router
}
