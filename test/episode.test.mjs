import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { layoutSlots, planEpisode, runEpisode, resolveFfmpeg } = require('../electron/episode.cjs')
const ffmpeg = resolveFfmpeg()

function probeDuration(file) {
  let out = ''
  try { execFileSync(ffmpeg, ['-hide_banner', '-i', file], { stdio: 'pipe' }) } catch (e) { out = String(e.stderr) }
  const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(out)
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : NaN
}

function webm(file, seconds, color) {
  execFileSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=640x480:r=30:d=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-c:v', 'libvpx', '-b:v', '500k', '-c:a', 'libopus', file
  ])
}

describe('layoutSlots', () => {
  it('fills the frame for one person', () => {
    expect(layoutSlots(1, 'grid', 1920, 1080)).toEqual([{ x: 0, y: 0, w: 1920, h: 1080 }])
  })
  it('keeps grid tiles 16:9 and inside the frame', () => {
    for (const n of [2, 3, 4, 5]) {
      for (const s of layoutSlots(n, 'grid', 1920, 1080)) {
        expect(Math.abs(s.w / s.h - 16 / 9)).toBeLessThan(0.02)
        expect(s.x + s.w).toBeLessThanOrEqual(1920)
        expect(s.y + s.h).toBeLessThanOrEqual(1080)
        expect(s.w % 2 + s.h % 2).toBe(0)
      }
    }
  })
  it('splits side-by-side into full-height columns', () => {
    const [a, b] = layoutSlots(2, 'side-by-side', 1920, 1080)
    expect(a.h).toBe(b.h)
    expect(a.h).toBeGreaterThan(900)
    expect(b.x).toBeGreaterThan(a.x + a.w)
  })
})

describe('planEpisode + runEpisode', () => {
  it('aligns tracks by host start time and writes the episode and stems', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rl-episode-'))
    webm(join(dir, 'host.webm'), 4, 'blue')
    webm(join(dir, 'guest.webm'), 3, 'red')
    const t0 = 1_700_000_000_000
    const manifest = {
      version: 1,
      participants: [{ id: 'host', name: 'Ido', role: 'host' }, { id: 'g-1', name: 'Ada Lovelace', role: 'guest' }],
      stoppedAt: t0 + 4500,
      tracks: [
        { participant: 'host', name: 'Ido', file: 'host.webm', bytes: 1, startedAtHost: t0, endedAtHost: t0 + 4000, hasVideo: true, hasAudio: true },
        { participant: 'g-1', name: 'Ada Lovelace', file: 'guest.webm', bytes: 1, startedAtHost: t0 + 1500, endedAtHost: t0 + 4500, hasVideo: true, hasAudio: true }
      ]
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
    const plan = planEpisode(manifest, dir, { layout: 'side-by-side', preset: 'ultrafast' })
    expect(plan.duration).toBeCloseTo(4.5)
    expect(plan.args.join(' ')).toContain('-itsoffset 1.500')
    let last = 0
    const result = await runEpisode(plan, dir, { onProgress: (r) => (last = r) })
    expect(last).toBe(1)
    expect(result.stems).toEqual(['stems/01-ido.wav', 'stems/02-ada-lovelace.wav'])
    expect(probeDuration(join(dir, result.file))).toBeCloseTo(4.5, 0)
    for (const stem of result.stems) {
      expect(existsSync(join(dir, stem))).toBe(true)
      expect(probeDuration(join(dir, stem))).toBeCloseTo(4.5, 0)
    }
  }, 60_000)
})
