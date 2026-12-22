import { technologyIcons } from '../../shared/technology-icons.ts'

/** UnoCSS uses the same classes for rendering and its build-time safelist. */
export const technologyIconClasses = Object.fromEntries(
  Object.entries(technologyIcons).map(([id, icon]) => [id, `i-${icon.replace(':', '-')}`]),
) as Record<keyof typeof technologyIcons, string>
