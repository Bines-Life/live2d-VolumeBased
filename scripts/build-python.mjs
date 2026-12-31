import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'vite'

// Include only the runtime files. Never copy Core or personal VTube Studio settings.
const outDir = 'src/yumi_voice_stage/web'
await build({
  build: {
    outDir, emptyOutDir: true, copyPublicDir: false,
    license: { fileName: 'third-party.txt' },
  },
})
const model = 'models/yumi'
await mkdir(join(outDir, model, 'yumi.8192'), { recursive: true })
const files = [
  'yumi.moc3', 'yumi.model3.json', 'yumi.cdi3.json', 'yumi.physics3.json',
  'yumi.actions.json', 'yumi.8192/texture_00.png',
]
for (const name of ['faces.svg', 'yumi.svg', 'pcm-processor.js', ...files.map(file => join(model, file))]) {
  await copyFile(join('public', name), join(outDir, name))
}
await copyFile('node_modules/@fontsource-variable/manrope/LICENSE', join(outDir, 'manrope.txt'))
