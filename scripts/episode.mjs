// Re-create an episode from a session folder without the desktop app:
//   node scripts/episode.mjs "<Documents>/Rundown Local/<session>" [--layout grid|side-by-side] [--no-stems]
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { planEpisode, runEpisode } = require('../electron/episode.cjs')

const args = process.argv.slice(2)
const dir = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--layout')
if (!dir) {
  console.error('Usage: node scripts/episode.mjs <session folder> [--layout grid|side-by-side] [--no-stems]')
  process.exit(1)
}
const at = args.indexOf('--layout')
const layout = at !== -1 ? args[at + 1] : 'side-by-side'
const sessionDir = resolve(dir)
const manifest = JSON.parse(readFileSync(join(sessionDir, 'manifest.json'), 'utf8'))
const plan = planEpisode(manifest, sessionDir, { layout, stems: !args.includes('--no-stems') })
let last = -1
const result = await runEpisode(plan, sessionDir, {
  onProgress: (r) => {
    const pct = Math.floor(r * 100)
    if (pct !== last && pct % 10 === 0) process.stdout.write(`${pct}% `)
    last = pct
  }
})
console.log(`\n${join(sessionDir, result.file)}`)
for (const stem of result.stems) console.log(join(sessionDir, stem))
