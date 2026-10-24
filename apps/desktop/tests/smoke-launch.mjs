import { _electron as electron } from 'playwright-core'

const app = await electron.launch({ args: ['.'] })
const window = await app.firstWindow()
await window.waitForLoadState('domcontentloaded')
const title = await window.title()
console.log('window title:', title)
const hasRoot = await window.evaluate(() => !!document.getElementById('root')?.children.length)
console.log('renderer mounted:', hasRoot)
const errors = []
window.on('pageerror', (e) => errors.push(String(e)))
await window.waitForTimeout(2500)
console.log('page errors:', errors.length ? errors : 'none')
console.log('SMOKE', hasRoot && errors.length === 0 ? 'PASS' : 'FAIL')
await app.close()
process.exit(hasRoot && errors.length === 0 ? 0 : 1)
