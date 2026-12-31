import { defineConfig } from '@playwright/test'

// Never probe or send local test traffic through a developer's HTTP proxy.
process.env.NO_PROXY = [process.env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(',')

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  timeout: 40000,
  use: {
    baseURL: 'http://127.0.0.1:4281',
    launchOptions: { args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--mute-audio'] },
  },
  webServer: {
    command: 'npm run preview -- --port 4281',
    url: 'http://127.0.0.1:4281',
  },
})
