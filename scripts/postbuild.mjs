// Strips files the Sites uploader refuses (hidden files and source maps)
// from the build output, and records every built Worker module in deploy.json
// so the Sites uploader includes all chunks the entry module imports.
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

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
