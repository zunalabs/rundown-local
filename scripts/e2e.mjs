// End-to-end check with two copies of the desktop app and fake media: one
// starts a room, the other joins with its room code over a local Hyperswarm
// testnet (no servers), both record, the guest's connection is cut mid-take,
// and the episode is created. Run `npm run build` first.
//
//   node scripts/e2e.mjs
//   RUNDOWN_LOCAL_APP=release/linux-unpacked/rundown-local node scripts/e2e.mjs   (packaged build)
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { _electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const ffmpeg = require('ffmpeg-static')
const createTestnet = require('hyperdht/testnet')
const TAKE_MS = Number(process.env.E2E_TAKE_MS || 16000)
const work = mkdtempSync(join(tmpdir(), 'rundown-local-e2e-'))
const recordings = join(work, 'host-recordings')
const log = (...a) => console.log(`[e2e ${new Date().toISOString().slice(11, 19)}]`, ...a)

function fakeMedia(name, video, freq) {
  const y4m = join(work, `${name}.y4m`)
  const wav = join(work, `${name}.wav`)
  execFileSync(ffmpeg, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `${video}=s=640x360:r=30:d=4`, '-pix_fmt', 'yuv420p', y4m])
  execFileSync(ffmpeg, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=48000:duration=4`, '-ac', '1', wav])
  return [`--use-fake-device-for-media-stream`, `--use-fake-ui-for-media-stream`, `--use-file-for-fake-video-capture=${y4m}`, `--use-file-for-fake-audio-capture=${wav}`]
}

function probe(file) {
  try {
    execFileSync(ffmpeg, ['-hide_banner', '-i', file], { stdio: 'pipe' })
  } catch (e) {
    const out = String(e.stderr)
    const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(out)
    return { duration: m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : NaN, video: /Video:/.test(out), audio: /Audio:/.test(out) }
  }
}

// Decodes the whole file; corrupt or truncated WebM shows up as errors here.
function decodeErrors(file) {
  const out = execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 'null', '-'], { stdio: 'pipe' }).toString()
  return out.trim()
}

const assert = (cond, msg) => { if (!cond) throw new Error(`Assertion failed: ${msg}`) }
const videosPlaying = (page, n) => page.waitForFunction((n) => [...document.querySelectorAll('video')].filter((v) => v.videoWidth > 0 && !v.paused).length >= n, n, { timeout: 30000 })

let testnet, hostApp, guestApp
const launch = async (who, args, bootstrap) => {
  const app = await _electron.launch({
    executablePath: process.env.RUNDOWN_LOCAL_APP || undefined,
    args: process.env.RUNDOWN_LOCAL_APP ? args : ['.', ...args],
    env: {
      ...process.env,
      RUNDOWN_LOCAL_PROFILE: join(work, `${who}-profile`),
      RUNDOWN_LOCAL_RECORDINGS: join(work, `${who}-recordings`),
      RUNDOWN_LOCAL_BOOTSTRAP: bootstrap,
      RUNDOWN_LOCAL_FAKE_MEDIA: '1',
      RUNDOWN_LOCAL_DEBUG: '1'
    }
  })
  const page = await app.firstWindow()
  page.on('console', (m) => m.type() === 'error' && log(`${who} console:`, m.text().slice(0, 300)))
  return { app, page }
}

try {
  const hostArgs = fakeMedia('host', 'testsrc2', 440)
  const guestArgs = fakeMedia('guest', 'smptehdbars', 660)
  testnet = await createTestnet(3)
  const bootstrap = testnet.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')

  log('launch host')
  const h = await launch('host', hostArgs, bootstrap)
  hostApp = h.app
  const host = h.page
  await host.getByLabel('Your name').fill('Ido')
  await videosPlaying(host, 1)
  await host.screenshot({ path: join(work, 'host-lobby.png') })
  await host.getByRole('button', { name: 'Open studio' }).click()
  await host.locator('.invite-code').filter({ hasText: /^[a-z0-9]{40,}$/ }).waitFor()
  const code = (await host.locator('.invite-code').textContent()).trim()
  log('room code', code)

  log('launch guest')
  const g = await launch('guest', guestArgs, bootstrap)
  guestApp = g.app
  const guest = g.page
  await guest.getByRole('radio', { name: 'Join a room' }).click()
  await guest.getByLabel('Your name').fill('Ada')
  await guest.getByLabel('Room code').fill(code)
  await videosPlaying(guest, 1)
  await guest.waitForTimeout(500)
  await guest.screenshot({ path: join(work, 'guest-green-room.png') })
  await guest.getByRole('button', { name: 'Join studio' }).click()

  await videosPlaying(host, 2)
  await videosPlaying(guest, 2)
  log('live video both ways over Hyperswarm')

  await host.getByRole('button', { name: 'Record', exact: true }).click()
  await guest.locator('.live-tag').waitFor()
  log('recording')
  await host.waitForTimeout(TAKE_MS / 3)
  await host.screenshot({ path: join(work, 'host-recording.png') })
  await guest.screenshot({ path: join(work, 'guest-recording.png') })
  log('drop guest connection')
  await guest.evaluate(() => window.rundownGuest.simulateDrop(6000))
  await host.waitForTimeout(4500)
  const waiting = await guest.evaluate(() => window.rundownGuest.unsent)
  log(`guest offline, ${waiting} bytes waiting on the guest`)
  assert(waiting > 0, 'the take keeps growing on the guest while offline')
  await host.waitForTimeout(TAKE_MS * 2 / 3 - 4500)
  await videosPlaying(host, 2)
  await host.getByRole('button', { name: /^Stop/ }).click()
  log('stopped; waiting for transfers')
  await host.locator('.take-row[data-state="saved"]').nth(1).waitFor({ timeout: 60000 })
  await guest.getByText('All sent', { exact: true }).waitFor({ timeout: 30000 })

  await host.getByRole('button', { name: 'Create episode' }).click()
  await host.locator('.dock-note.is-ok', { hasText: /^Saved/ }).waitFor({ timeout: 120000 })
  log('episode created')
  await host.screenshot({ path: join(work, 'host-episode.png') })

  const [session] = readdirSync(recordings)
  const dir = join(recordings, session)
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  assert(manifest.tracks.length === 2, 'two tracks')
  for (const t of manifest.tracks) {
    assert(t.complete && t.blocks > 0, `${t.name} complete (${t.blocks} blocks)`)
    const p = probe(join(dir, t.file))
    assert(p.video && p.audio, `${t.name} has audio and video`)
    const errors = decodeErrors(join(dir, t.file))
    assert(!errors, `${t.name} decodes cleanly: ${errors}`)
    log(`${t.name}: ${t.blocks} blocks, ${(t.bytes / 1e6).toFixed(1)} MB, starts +${(t.startedAtHost - manifest.tracks[0].startedAtHost).toFixed(0)} ms, offset ${t.offsetMs.toFixed(1)} ms, rtt ${t.rttMs.toFixed(1)} ms`)
  }
  assert(!existsSync(join(dir, '.parts')) || !readdirSync(join(dir, '.parts')).length, 'parts cleaned up')
  const episode = probe(join(dir, 'episode-side-by-side.mp4'))
  const span = (manifest.stoppedAt - Math.min(...manifest.tracks.map((t) => t.startedAtHost))) / 1000
  assert(episode.video && episode.audio, 'episode has audio and video')
  assert(Math.abs(episode.duration - span) < 1.5, `episode duration ${episode.duration}s matches take ${span.toFixed(2)}s`)
  log(`episode-side-by-side.mp4 ${episode.duration}s; files in ${dir}:`, readdirSync(dir).join(', '))
  execFileSync(ffmpeg, ['-loglevel', 'error', '-y', '-ss', String(span / 2), '-i', join(dir, 'episode-side-by-side.mp4'), '-frames:v', '1', join(work, 'episode-frame.png')])
  log('frame', join(work, 'episode-frame.png'))
  log('PASS')
} catch (err) {
  console.error(err)
  process.exitCode = 1
} finally {
  await guestApp?.close().catch(() => {})
  await hostApp?.close().catch(() => {})
  await testnet?.destroy().catch(() => {})
}
