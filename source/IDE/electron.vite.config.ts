/**
 * electron-vite config. Three builds from one repo:
 *   main     -> out/main     (Electron main process: agent loop, MCP client, settings)
 *   preload  -> out/preload  (the contextBridge API the renderer talks to)
 *   renderer -> out/renderer (the React workbench)
 *
 * The folders follow plan §7: app/, agent/, mcp-servers/, installers/, settings/.
 */
import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    // Which build this is (dev | research | public), fixed into the main bundle;
    // settings/store.ts reads it to decide which vendor sign-ins the build offers.
    define: { __PALLAS_BUILD__: JSON.stringify(process.env.PALLAS_BUILD ?? 'dev') },
    build: {
      lib: { entry: resolve(__dirname, 'app/main/index.ts') },
      outDir: 'out/main',
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      lib: { entry: resolve(__dirname, 'app/preload/index.ts') },
      outDir: 'out/preload',
    },
  },
  renderer: {
    root: 'app/renderer',
    plugins: [react()],
    build: {
      outDir: 'out/renderer',
      rollupOptions: { input: resolve(__dirname, 'app/renderer/index.html') },
    },
  },
})
