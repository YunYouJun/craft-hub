import type { InjectionKey } from 'vue'
import type { CaptureSeed } from './native-host'

export type { CaptureSeed }
export { captureDueInstant, localDateTime, parseQuickCapture } from 'craft-hub/quick-capture'

/** Host-provided bridge for opening Quick Capture with optional prefilled Cloud To-Do context. */
export const quickCaptureBridgeKey: InjectionKey<(seed?: CaptureSeed) => void> = Symbol('quick-capture-bridge')
