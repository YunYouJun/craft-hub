import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/index.ts', 'src/worker.ts', 'src/sidecar.ts', 'src/node-network-bootstrap.ts'],
  platform: 'node',
  dts: true,
  deps: {
    neverBundle: ['craft-hub', 'keytar', 'node-pty', 'jsonc-parser', 'cross-spawn', '@openai/codex-sdk'],
    alwaysBundle: ['@craft-hub/craft-hub-plugin-workstation'],
  },
})
