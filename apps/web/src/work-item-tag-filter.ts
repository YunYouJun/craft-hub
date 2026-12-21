import type { IntegrationEntity } from 'craft-hub'
import type { ComputedRef, Ref } from 'vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from './i18n'

/** Keep source and overview tag selection local to their respective account views. */
export function useWorkItemTagFilter(items: () => IntegrationEntity[]): {
  tagSelection: Ref<string>
  tagOptions: ComputedRef<{ value: string, label: string }[]>
  matchesTag: (item: IntegrationEntity) => boolean
} {
  const { locale } = useI18n()
  const tagSelection = ref('all')
  const tagOptions = computed(() => {
    const tags = new Set(items().flatMap(item => item.tags ?? []))
    return [
      { value: 'all', label: locale.value === 'zh-CN' ? '全部标签' : 'All tags' },
      ...[...tags].sort().map(name => ({ value: `tag:${name}`, label: `#${name}` })),
    ]
  })
  watch(tagOptions, (options) => {
    if (!options.some(option => option.value === tagSelection.value))
      tagSelection.value = 'all'
  })
  const matchesTag = (item: IntegrationEntity): boolean => tagSelection.value === 'all' || item.tags?.includes(tagSelection.value.slice(4)) === true
  return { tagSelection, tagOptions, matchesTag }
}
