import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'vite'

// Never copy the user's public/models or Cubism Core into a distribution.
const outDir = 'src/yumi_voice_stage/web'
await build({
  build: {
    outDir, emptyOutDir: true, copyPublicDir: false,
    license: { fileName: 'third-party.txt' },
  },
})
for (const name of ['faces.svg', 'yumi.svg', 'pcm-processor.js']) {
  await copyFile(join('public', name), join(outDir, name))
}
await copyFile('node_modules/@fontsource-variable/manrope/LICENSE', join(outDir, 'manrope.txt'))
