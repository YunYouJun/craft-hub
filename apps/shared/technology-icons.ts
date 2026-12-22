/** Tool IDs shared by the Web UI and native asset generator, mapped to full-color Iconify IDs. */
export const technologyIcons = {
  git: 'logos:git-icon',
  node: 'logos:nodejs-icon',
  npm: 'logos:npm-icon',
  pnpm: 'logos:pnpm',
  homebrew: 'logos:homebrew',
} as const satisfies Record<string, `logos:${string}`>
