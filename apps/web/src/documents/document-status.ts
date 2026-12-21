import type { DocumentNode } from 'craft-hub'
import { resolveSpaceAssetUrl } from './tiptap-extensions'

/** Semantic tone mapped to shared Craft Hub status CSS tokens. */
export type DocumentStatusTone = 'planning' | 'active' | 'review' | 'resolved' | 'archived' | 'neutral'

const statusToneMap: Record<string, DocumentStatusTone> = {
  'draft': 'planning',
  'planning': 'planning',
  'todo': 'planning',
  'backlog': 'planning',
  'active': 'active',
  'in-progress': 'active',
  'doing': 'active',
  'wip': 'active',
  'review': 'review',
  'in-review': 'review',
  'blocked': 'review',
  'ready': 'resolved',
  'done': 'resolved',
  'published': 'resolved',
  'completed': 'resolved',
  'resolved': 'resolved',
  'archived': 'archived',
  'cancelled': 'archived',
  'closed': 'archived',
}

const zhStatusLabels: Record<string, string> = {
  'draft': '草稿',
  'planning': '规划中',
  'todo': '待办',
  'backlog': '储备',
  'active': '进行中',
  'in-progress': '进行中',
  'doing': '进行中',
  'wip': '进行中',
  'review': '评审中',
  'in-review': '评审中',
  'blocked': '已阻塞',
  'ready': '就绪',
  'done': '已完成',
  'published': '已发布',
  'completed': '已完成',
  'resolved': '已解决',
  'archived': '归档',
  'cancelled': '已取消',
  'closed': '已关闭',
}

const enStatusLabels: Record<string, string> = {
  'draft': 'Draft',
  'planning': 'Planning',
  'todo': 'To do',
  'backlog': 'Backlog',
  'active': 'Active',
  'in-progress': 'In progress',
  'doing': 'Doing',
  'wip': 'WIP',
  'review': 'In review',
  'in-review': 'In review',
  'blocked': 'Blocked',
  'ready': 'Ready',
  'done': 'Done',
  'published': 'Published',
  'completed': 'Completed',
  'resolved': 'Resolved',
  'archived': 'Archived',
  'cancelled': 'Cancelled',
  'closed': 'Closed',
}

/** Map a frontmatter status value to a shared semantic color tone. */
export function resolveDocumentStatusTone(status?: string): DocumentStatusTone {
  const key = status?.trim().toLowerCase()
  if (!key)
    return 'neutral'
  return statusToneMap[key] ?? 'neutral'
}

/** Format a document status into a localized display label, preserving custom values. */
export function formatDocumentStatusLabel(status: string, locale: string): string {
  const trimmed = status.trim()
  const key = trimmed.toLowerCase()
  if (locale === 'zh-CN')
    return zhStatusLabels[key] ?? trimmed
  return enStatusLabels[key] ?? trimmed
}

/** Resolve a node or card cover image path to a sandboxed asset URL. */
export function resolveNodeCoverUrl(
  spaceId: string,
  node: Pick<DocumentNode, 'path' | 'primaryDocumentPath' | 'cover'>,
): string {
  const cover = node.cover?.trim()
  if (!cover)
    return ''
  return resolveSpaceAssetUrl(spaceId, node.primaryDocumentPath ?? node.path, cover)
}
