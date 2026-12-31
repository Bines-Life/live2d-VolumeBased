import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, statSync, copyFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'

// Only copy the model's runtime dependencies. VTube Studio settings stay private.
const texture = 'yumi.8192/texture_00.png'
const required = ['yumi.model3.json', 'yumi.moc3', 'yumi.physics3.json', 'yumi.cdi3.json', texture]
const output = 'public/models/yumi'
const core = 'public/live2dcubismcore.min.js'
const coreUrl = 'https://cubism.live2d.com/sdk-web/core/05/live2dcubismcore.min.js'
const expectedHash = '25ae938cb4fe282ce189b357bcc97e603d1e1f7ec78bf04150d401c23cdc792f'

function extractModel() {
  const existing = existsSync('yumi')
  if (!existsSync('yumi.rar')) {
    if (existing) return
    throw new Error('请将 yumi.rar 或解压出的 yumi 目录放到项目根目录。')
  }
  if (existing) {
    const files = readdirSync('yumi')
    if (required.every(name => existsSync(join('yumi', name))) &&
        files.some(f => f.endsWith('.motion3.json')) && files.some(f => f.endsWith('.exp3.json'))) return
  }
  const programs = ['7z', '7zz', join(process.env.ProgramFiles ?? '', '7-Zip', '7z.exe')]
  for (const program of programs) {
    const files = [...required, '*.exp3.json', '*.motion3.json']
    const result = spawnSync(program, ['x', 'yumi.rar', '-aos', ...files.map(name => join('yumi', name))],
      { stdio: 'inherit' })
    if (result.status === 0) return
    if (!result.error) break
  }
  if (!existing) throw new Error('自动解压失败。请用 7-Zip 将 yumi.rar 解压至项目根目录的 yumi 文件夹。')
}

// The original model3 does not list the supplied expressions and motions.
function prepareActions() {
  const expressions = []
  const motions = []
  for (const name of readdirSync('yumi').sort()) {
    const action = /^(.+)\.(exp3|motion3)\.json$/.exec(name)
    if (!action) continue
    const data = JSON.parse(readFileSync(join('yumi', name), 'utf8').replace(/^\uFEFF/, ''))
    if (action[2] === 'exp3') expressions.push({ name: action[1], parameters: data.Parameters })
    else motions.push({ name: action[1], data })
  }
  const path = join(output, 'yumi.actions.json')
  const contents = JSON.stringify({ expressions, motions })
  if (!existsSync(path) || readFileSync(path, 'utf8') !== contents) writeFileSync(path, contents)
  console.log(`已准备 ${expressions.length} 个表情和造型、${motions.length} 段动作`)
}

async function prepareModel() {
  extractModel()
  mkdirSync(join(output, 'yumi.8192'), { recursive: true })
  for (const name of required) {
    const source = join('yumi', name)
    const target = join(output, name)
    if (!existsSync(source)) throw new Error('模型缺少文件 ' + source)
    if (existsSync(target) && statSync(target).mtimeMs >= statSync(source).mtimeMs) continue
    if (name === texture) {
      // Keep UV coordinates unchanged and cut the GPU texture footprint by 75%.
      console.log('正在为舞台生成 4096 像素贴图…')
      const png = await sharp(source).resize(4096, 4096).png().toBuffer()
      writeFileSync(target, png)
    } else copyFileSync(source, target)
  }
}

async function prepareCore() {
  if (existsSync(core)) return
  console.log('正在从 Live2D 官方托管地址获取 Cubism Core…')
  try {
    const response = await fetch(coreUrl, { signal: AbortSignal.timeout(30000) })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (createHash('sha256').update(bytes).digest('hex') !== expectedHash) {
      throw new Error('官方文件版本已变更，请核对版本。')
    }
    writeFileSync(core, bytes)
  } catch (cause) {
    throw new Error('获取 Cubism Core 失败。请将官方 Web Core 手动保存到 ' + core, { cause })
  }
}

if (process.argv.includes('--import') || ![...required, 'yumi.actions.json'].every(
  name => existsSync(join(output, name)),
)) {
  await prepareModel()
  prepareActions()
}
await prepareCore()
