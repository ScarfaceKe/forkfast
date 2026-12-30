// Strips files the Sites uploader refuses (hidden files and source maps)
// from the build output, and records every built Worker module in deploy.json
// so the Sites uploader includes all chunks the entry module imports.
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync, createReadStream } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

function clean(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (name.startsWith('.') || name.endsWith('.map')) {
      rmSync(path, { recursive: true, force: true })
      continue
    }
    if (statSync(path).isDirectory()) clean(path)
  }
}

const dist = fileURLToPath(new URL('../dist', import.meta.url))
clean(dist)

const workerDir = join(dist, 'food_ordering')

function listModules(dir, prefix = '') {
  const modules = []
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name)
    const relative = prefix ? `${prefix}/${name}` : name
    if (statSync(path).isDirectory()) {
      modules.push(...listModules(path, relative))
    } else if (name.endsWith('.js')) {
      modules.push({ name: relative, type: 'esm', path: `./dist/food_ordering/${relative}` })
    }
  }
  return modules
}

const modules = listModules(workerDir).sort((a, b) => {
  if (a.name === 'index.js') return -1
  if (b.name === 'index.js') return 1
  return a.name.localeCompare(b.name)
})

const deployPath = fileURLToPath(new URL('../deploy.json', import.meta.url))
const deploy = JSON.parse(readFileSync(deployPath, 'utf8'))
deploy.entrypoint = 'index.js'
deploy.modules = modules
writeFileSync(deployPath, `${JSON.stringify(deploy, null, 2)}\n`)

// Regenerate the build id from the marketing content (blog + landing pages +
// llms.txt + home page) so the worker can detect a content change after deploy
// and ping IndexNow automatically.
function hashFile(path, hash) {
  try {
    hash.update(readFileSync(path))
  } catch {}
}
function hashDir(dir, hash) {
  let entries = []
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) hashDir(full, hash)
    else if (entry.isFile()) hashFile(full, hash)
  }
}
const hash = createHash('sha256')
const root = fileURLToPath(new URL('..', import.meta.url))
for (const rel of ['public/blog', 'public/restaurant-website-kenya', 'public/restaurant-website-cost-kenya', 'public/online-ordering-system-kenya', 'public/llms.txt', 'index.html']) {
  const full = join(root, rel)
  try { if (statSync(full).isDirectory()) hashDir(full, hash); else hashFile(full, hash) } catch { hashFile(full, hash) }
}
const buildId = hash.digest('hex').slice(0, 16)
const buildIdPath = fileURLToPath(new URL('../src/shared/buildId.ts', import.meta.url))
writeFileSync(buildIdPath, `// Build identifier regenerated on every deploy by scripts/postbuild.mjs.
// Used to detect content changes and trigger an automatic IndexNow ping.
export const BUILD_ID: string = ${JSON.stringify(buildId)}
`)
