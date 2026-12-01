// End-to-end check with two clients and fake media: the Electron host and a
// Chrome guest join a room, record, the guest's connection is cut mid-take,
// and the episode is created. Run `npm run build` first.
//
//   node scripts/e2e.mjs            (CHROME=/path/to/chrome to pick a browser)
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { _electron, chromium } from 'playwright-core'

const require = createRequire(import.meta.url)
const ffmpeg = require('ffmpeg-static')
const PORT = Number(process.env.E2E_PORT || 8799)
const SIGNAL = `http://localhost:${PORT}`
const TAKE_MS = Number(process.env.E2E_TAKE_MS || 16000)
const work = mkdtempSync(join(tmpdir(), 'rundown-local-e2e-'))
const recordings = join(work, 'recordings')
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

let server, app, browser
try {
  const hostArgs = fakeMedia('host', 'testsrc2', 440)
  const guestArgs = fakeMedia('guest', 'smptehdbars', 660)

  server = spawn(process.execPath, ['server/signal.mjs'], { env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' }, stdio: 'inherit' })
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${SIGNAL}/healthz`).then((r) => r.ok, () => false)) break
    await new Promise((r) => setTimeout(r, 100))
  }

  log('launch host')
  app = await _electron.launch({
    args: ['.', ...hostArgs],
    env: { ...process.env, RUNDOWN_LOCAL_SIGNAL_URL: SIGNAL, RUNDOWN_LOCAL_RECORDINGS: recordings, RUNDOWN_LOCAL_FAKE_MEDIA: '1' }
  })
  const host = await app.firstWindow()
  host.on('console', (m) => m.type() === 'error' && log('host console:', m.text()))
  await host.getByPlaceholder('Host').fill('Ido')
  await videosPlaying(host, 1)
  await host.screenshot({ path: join(work, 'host-lobby.png') })
  await host.getByRole('button', { name: 'Open studio' }).click()
  const invite = (await host.locator('header .invite code').textContent()).trim()
  log('invite', invite)

  log('launch guest')
  browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, channel: process.env.CHROME ? undefined : 'chrome', headless: !process.env.HEADED, args: guestArgs })
  const guest = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage()
  guest.on('console', (m) => m.type() === 'error' && log('guest console:', m.text().slice(0, 300)))
  guest.on('response', (r) => r.status() >= 400 && log('guest http', r.status(), r.url()))
  await guest.goto(`${invite}?debug=1`)
  await guest.getByPlaceholder('Name shown to the host').fill('Ada')
  await videosPlaying(guest, 1)
  await guest.waitForTimeout(500)
  await guest.screenshot({ path: join(work, 'guest-green-room.png') })
  await guest.getByRole('button', { name: 'Join studio' }).click()

  await videosPlaying(host, 2)
  await videosPlaying(guest, 2)
  log('live video both ways')

  await host.getByRole('button', { name: 'Record', exact: true }).click()
  await guest.getByText('Recording', { exact: true }).waitFor()
  log('recording')
  await host.waitForTimeout(TAKE_MS / 3)
  await host.screenshot({ path: join(work, 'host-recording.png') })
  await guest.screenshot({ path: join(work, 'guest-recording.png') })
  log('drop guest connection')
  await guest.evaluate(() => window.rundownGuest.simulateDrop(6000))
  await host.waitForTimeout(4500)
  const waiting = await guest.evaluate(() => window.rundownGuest.pending)
  log(`guest offline, ${waiting} chunks waiting on the guest`)
  assert(waiting > 0, 'chunks queue up on the guest while offline')
  await host.waitForTimeout(TAKE_MS * 2 / 3 - 4500)
  await videosPlaying(host, 2)
  await host.getByRole('button', { name: 'Stop', exact: true }).click()
  log('stopped; waiting for transfers')
  await host.locator('.take .badge', { hasText: 'Complete' }).nth(1).waitFor({ timeout: 60000 })
  await guest.getByText('Delivered', { exact: true }).waitFor({ timeout: 30000 })

  await host.getByRole('button', { name: 'Create episode' }).click()
  await host.getByText(/^Saved/).waitFor({ timeout: 120000 })
  log('episode created')
  await host.screenshot({ path: join(work, 'host-episode.png') })

  const [session] = readdirSync(recordings)
  const dir = join(recordings, session)
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  assert(manifest.tracks.length === 2, 'two tracks')
  for (const t of manifest.tracks) {
    assert(t.complete && t.receivedChunks === t.chunks, `${t.name} complete (${t.receivedChunks}/${t.chunks})`)
    const p = probe(join(dir, t.file))
    assert(p.video && p.audio, `${t.name} has audio and video`)
    const errors = decodeErrors(join(dir, t.file))
    assert(!errors, `${t.name} decodes cleanly: ${errors}`)
    log(`${t.name}: ${t.chunks} chunks, ${(t.bytes / 1e6).toFixed(1)} MB, starts +${(t.startedAtHost - manifest.tracks[0].startedAtHost).toFixed(0)} ms, offset ${t.offsetMs.toFixed(1)} ms, rtt ${t.rttMs.toFixed(1)} ms`)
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
  await browser?.close().catch(() => {})
  await app?.close().catch(() => {})
  server?.kill()
}
