import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/main.ts'],
  deps: {
    neverBundle: [
      'electron',
      'craft-hub',
      'keytar',
      'node-pty',
      '@openai/codex-sdk',
      '@craft-hub/craft-hub-plugin-codex',
      '@craft-hub/craft-hub-plugin-xiaomi-cloud',
      '@craft-hub/craft-hub-plugin-yunlefun-todo',
    ],
    alwaysBundle: ['@craft-hub/runtime', '@craft-hub/craft-hub-plugin-workstation'],
  },
  platform: 'node',
})
