import type { AgentProgressSnapshot } from 'craft-hub'
import type { ShallowRef } from 'vue'
import { createSharedComposable, useEventListener, useIntervalFn } from '@vueuse/core'
import { shallowRef } from 'vue'
import { api } from './api'

/** Share one refresh loop across visible task rows and the handoff dialog. */
function workSessions(): { snapshot: ShallowRef<AgentProgressSnapshot | undefined>, refresh: () => Promise<void> } {
  const snapshot = shallowRef<AgentProgressSnapshot>()
  let generation = 0
  async function refresh(): Promise<void> {
    const request = ++generation
    try {
      const result = await api.agentProgress()
      if (request === generation)
        snapshot.value = result
    }
    catch {
      if (request === generation && snapshot.value)
        snapshot.value = { ...snapshot.value, sessions: [] }
    }
  }
  useIntervalFn(() => {
    if (!document.hidden)
      void refresh()
  }, 15_000)
  useEventListener(window, 'focus', refresh)
  void refresh()
  return { snapshot, refresh }
}

export const useWorkSessions = createSharedComposable(workSessions)
