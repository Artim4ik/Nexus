// Post-build smoke check: the remote dashboard must be packaged as a real,
// self-contained renderer, not just a successful TypeScript compilation.
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { resolve, sep } from 'node:path'

const root = resolve(process.cwd(), 'out/renderer')
const html = await readFile(resolve(root, 'remote.html'), 'utf8')
assert.match(html, /id=["']remote-root["']/, 'remote.html must mount the React app')

const references = [...html.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/g)]
  .map(match => match[1])
  .filter(value => /(?:^|\/)assets\//.test(value) && /\.(?:js|css)$/.test(value))

assert(references.some(value => value.endsWith('.js')), 'remote page needs a JS bundle')
assert(references.some(value => value.endsWith('.css')), 'remote page needs Tailwind CSS')

const js = []
for (const reference of references) {
  assert(!/^(?:[a-z]+:)?\/\//i.test(reference), 'assets must be local to NEXUS')
  const target = resolve(root, reference.replace(/^\/?(?:\.\/)?/, ''))
  assert(target.startsWith(root + sep), 'asset must stay inside renderer output')
  const fileStat = await stat(target)
  assert(fileStat.isFile() && fileStat.size > 0, `missing or empty asset: ${reference}`)
  if (reference.endsWith('.js')) js.push(await readFile(target, 'utf8'))
}

const bundle = js.join('\n')
for (const endpoint of ['/api/status', '/api/tasks', '/api/projects', '/api/control', '/api/plan']) {
  assert(bundle.includes(endpoint), `remote UI is missing ${endpoint}`)
}
console.log(`Remote UI bundle smoke: PASS (${references.length} local assets, 5 API routes)`)
