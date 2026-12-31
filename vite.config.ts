import { defineConfig } from 'vite'
import { aiBridge } from './server/bridge.ts'

export default defineConfig({
  plugins: [aiBridge()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
})
