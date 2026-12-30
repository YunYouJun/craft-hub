import type { PresentedIntegrationEntity } from './integration-presentation'
import type { IntegrationEntity, IntegrationEntityPage } from './integrations'
import { createHash } from 'node:crypto'
import { isActiveWorkItem, isPersonalWorkItem, workItemIdentityKey } from './work-items'

/** Navigation context for a reviewed native action; provider authorization remains authoritative. */
export interface WorkItemActionTarget {
  integrationId: string
  item: Pick<PresentedIntegrationEntity, 'key' | 'id' | 'title' | 'url' | 'active' | 'personal' | 'sourceRef' | 'metadata' | 'status' | 'statusLabel' | 'statusCategory' | 'statusUpdateAvailable'>
  readOnly: boolean
  accountKey?: string
  connectionCacheKey?: string
}

export interface WorkItemActionContext {
  integrationId: string
  connectionCacheKey?: string
}

/** Keep large descriptions out of overview snapshots; details are fetched when the user opens an item. */
export function workItemActionTarget(item: IntegrationEntity, page: IntegrationEntityPage, context: WorkItemActionContext): WorkItemActionTarget {
  const opaque = (value: string): string => createHash('sha256').update(value).digest('hex')
  return {
    integrationId: context.integrationId,
    item: {
      key: opaque(workItemIdentityKey(item)),
      id: item.id,
      title: item.title,
      ...(item.url ? { url: item.url } : {}),
      active: isActiveWorkItem(item),
      personal: isPersonalWorkItem(item, page.currentUser),
      ...(item.sourceRef ? { sourceRef: item.sourceRef } : {}),
      ...(item.metadata
        ? { metadata: Object.fromEntries(Object.entries(item.metadata).filter(([name, value]) =>
            (name === 'todoVersion' && Number.isSafeInteger(value))
            || (name === 'updatedAtLocal' && item.metadata?.personalCompletion === true && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(value))
            || (name === 'canDelete' && typeof value === 'boolean')
            || (name === 'membershipInstanceId' && typeof value === 'string')
            || ['workspaceId', 'containerId', 'projectId', 'listId', 'type', 'personalCompletion', 'sourceAppBundleId'].includes(name))) }
        : {}),
      ...(item.status !== undefined ? { status: item.status } : {}),
      ...(item.statusLabel !== undefined ? { statusLabel: item.statusLabel } : {}),
      ...(item.statusCategory !== undefined ? { statusCategory: item.statusCategory } : {}),
      ...(item.statusUpdateAvailable !== undefined ? { statusUpdateAvailable: item.statusUpdateAvailable } : {}),
    },
    readOnly: Boolean(page.cache),
    ...(page.currentUser ? { accountKey: opaque(page.currentUser.id) } : {}),
    ...(context.connectionCacheKey ? { connectionCacheKey: context.connectionCacheKey } : {}),
  }
}
