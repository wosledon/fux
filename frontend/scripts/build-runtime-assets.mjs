import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const root = resolve(scriptDir, '../..')
const outputDir = resolve(root, 'frontend/dist/runtime')

const targets = {
  'windows-x86_64': { triple: 'x86_64-pc-windows-msvc', binary: 'fux-runtime.exe' },
  'linux-x86_64': { triple: 'x86_64-unknown-linux-gnu', binary: 'fux-runtime' },
  'linux-aarch64': { triple: 'aarch64-unknown-linux-gnu', binary: 'fux-runtime' },
  'macos-x86_64': { triple: 'x86_64-apple-darwin', binary: 'fux-runtime' },
  'macos-aarch64': { triple: 'aarch64-apple-darwin', binary: 'fux-runtime' },
}

function hostTarget() {
  if (process.platform === 'win32' && process.arch === 'x64') return 'windows-x86_64'
  if (process.platform === 'linux' && process.arch === 'x64') return 'linux-x86_64'
  if (process.platform === 'linux' && process.arch === 'arm64') return 'linux-aarch64'
  if (process.platform === 'darwin' && process.arch === 'x64') return 'macos-x86_64'
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'macos-aarch64'
  throw new Error(`不支持的主机平台：${process.platform}-${process.arch}`)
}

const targetId = process.env.FUX_RUNTIME_TARGET || hostTarget()
const target = targets[targetId]
if (!target) {
  throw new Error(
    `未知的 FUX_RUNTIME_TARGET：${targetId}，可选值为 ${Object.keys(targets).join(', ')}`,
  )
}

const cargoToml = await readFile(resolve(root, 'Cargo.toml'), 'utf8')
const version = cargoToml.match(/^version\s*=\s*"([^"]+)"/m)?.[1]
if (!version) throw new Error('无法从 Cargo.toml 读取版本号')

await rm(outputDir, { recursive: true, force: true })
await mkdir(resolve(outputDir, targetId), { recursive: true })

const build = spawnSync(
  'cargo',
  ['build', '--release', '--locked', '--bin', 'fux-runtime', '--target', target.triple],
  { cwd: root, stdio: 'inherit' },
)
if (build.error) throw build.error
if (build.status !== 0) process.exit(build.status ?? 1)

const sourceBinary = resolve(root, 'target', target.triple, 'release', target.binary)
const outputBinary = resolve(outputDir, targetId, target.binary)
await copyFile(sourceBinary, outputBinary)
await chmod(outputBinary, 0o755)

for (const script of ['install-runtime.sh', 'install-runtime.ps1']) {
  const destination = resolve(outputDir, script)
  await copyFile(resolve(root, 'scripts', script), destination)
  await chmod(destination, 0o755)
}
await copyFile(resolve(root, 'docs/RUNTIME.md'), resolve(outputDir, 'README.md'))

const binary = await readFile(outputBinary)
const sha256 = createHash('sha256').update(binary).digest('hex')
const size = (await stat(outputBinary)).size
await writeFile(resolve(outputDir, 'SHA256SUMS'), `${sha256}  ${targetId}/${target.binary}\n`)
await writeFile(
  resolve(outputDir, 'manifest.json'),
  `${JSON.stringify(
    {
      version,
      defaultTarget: targetId,
      targets: [{ id: targetId, binary: `${targetId}/${target.binary}`, sha256, size }],
    },
    null,
    2,
  )}\n`,
)

console.log(`runtime 静态资源已生成：frontend/dist/runtime (${targetId})`)
