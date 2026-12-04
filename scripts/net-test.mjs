// Real-network check over the public HyperDHT, for two computers on
// different networks. Each side runs one copy of the app with fake media.
//
//   computer A:  node scripts/net-test.mjs host           (prints a room code)
//   computer B:  node scripts/net-test.mjs guest <code>
//
// The host waits for the guest, records a take, waits for the guest's track
// to arrive, creates the episode and checks it. The guest stays until its
// take is sent. Run `npm run build` first; on a headless Linux box wrap the
// command in `xvfb-run -a`.
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { _electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const ffmpeg = require('ffmpeg-static')
const [role, code] = process.argv.slice(2)
if (!['host', 'guest'].includes(role) || (role === 'guest' && !code)) {
  console.error('usage: node scripts/net-test.mjs host | guest <room code>')
  process.exit(2)
}
const TAKE_MS = Number(process.env.NET_TAKE_MS || 30000)
const WAIT_MS = Number(process.env.NET_WAIT_MS || 45 * 60000)
const work = mkdtempSync(join(tmpdir(), `rundown-local-net-${role}-`))
const log = (...a) => console.log(`[${role} ${new Date().toISOString().slice(11, 19)}]`, ...a)
const assert = (cond, msg) => { if (!cond) throw new Error(`Assertion failed: ${msg}`) }
const videosPlaying = (page, n, timeout = 60000) => page.waitForFunction((n) => [...document.querySelectorAll('video')].filter((v) => v.videoWidth > 0 && !v.paused).length >= n, n, { timeout })

function fakeMedia(video, freq) {
  const y4m = join(work, 'cam.y4m')
  const wav = join(work, 'mic.wav')
  execFileSync(ffmpeg, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `${video}=s=640x360:r=30:d=4`, '-pix_fmt', 'yuv420p', y4m])
  execFileSync(ffmpeg, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=48000:duration=4`, '-ac', '1', wav])
  return [`--use-fake-device-for-media-stream`, `--use-fake-ui-for-media-stream`, `--use-file-for-fake-video-capture=${y4m}`, `--use-file-for-fake-audio-capture=${wav}`]
}

function probe(file) {
  // MediaRecorder WebM has no duration in its header, so decode it to measure.
  const out = String(spawnSync(ffmpeg, ['-hide_banner', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' }).stderr)
  const times = [...out.matchAll(/time=(\d+):(\d+):([\d.]+)/g)]
  const m = times.at(-1)
  return { duration: m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : NaN, video: /Video:/.test(out), audio: /Audio:/.test(out) }
}

let app
try {
  const recordings = join(work, 'recordings')
  app = await _electron.launch({
    args: ['.', ...(role === 'host' ? fakeMedia('testsrc2', 440) : fakeMedia('smptehdbars', 660))],
    env: { ...process.env, RUNDOWN_LOCAL_PROFILE: join(work, 'profile'), RUNDOWN_LOCAL_RECORDINGS: recordings, RUNDOWN_LOCAL_FAKE_MEDIA: '1' }
  })
  const page = await app.firstWindow()
  page.on('console', (m) => m.type() === 'error' && log('console:', m.text().slice(0, 300)))

  if (role === 'host') {
    await page.getByLabel('Your name').fill('Host')
    await videosPlaying(page, 1)
    await page.getByRole('button', { name: 'Open studio' }).click()
    await page.locator('.invite-code').filter({ hasText: /^[a-z0-9]{40,}$/ }).waitFor()
    const room = (await page.locator('.invite-code').textContent()).trim()
    writeFileSync(join(process.cwd(), '.net-room-code'), room, { mode: 0o600 })
    chmodSync(join(process.cwd(), '.net-room-code'), 0o600)
    log('ROOM CODE', room)
    log(`waiting up to ${WAIT_MS / 60000} min for the guest`)
    await videosPlaying(page, 2, WAIT_MS)
    const joinedAt = Date.now()
    log('guest connected; live video both ways')
    await page.waitForTimeout(3000)
    await page.screenshot({ path: join(work, 'host-call.png') })
    await page.getByRole('button', { name: 'Record', exact: true }).click()
    log(`recording ${TAKE_MS / 1000}s`)
    await page.waitForTimeout(TAKE_MS / 2)
    await page.screenshot({ path: join(work, 'host-recording.png') })
    await page.waitForTimeout(TAKE_MS / 2)
    await page.getByRole('button', { name: /^Stop/ }).click()
    const stoppedAt = Date.now()
    await page.locator('.take-row[data-state="saved"]').nth(1).waitFor({ timeout: 10 * 60000 })
    log(`guest take saved ${((Date.now() - stoppedAt) / 1000).toFixed(1)}s after stop`)
    await page.getByRole('button', { name: 'Create episode' }).click()
    await page.locator('.dock-note.is-ok', { hasText: /^Saved/ }).waitFor({ timeout: 5 * 60000 })
    await page.screenshot({ path: join(work, 'host-episode.png') })
    const [session] = readdirSync(recordings)
    const dir = join(recordings, session)
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
    assert(manifest.tracks.length === 2, 'two tracks')
    for (const t of manifest.tracks) {
      const p = probe(join(dir, t.file))
      assert(t.complete && p.video && p.audio, `${t.name} complete with audio and video`)
      log(`${t.name}: ${(t.bytes / 1e6).toFixed(1)} MB, ${p.duration}s, offset ${t.offsetMs.toFixed(1)} ms, rtt ${t.rttMs.toFixed(1)} ms`)
    }
    const episode = probe(join(dir, 'episode-side-by-side.mp4'))
    assert(episode.video && episode.audio, 'episode has audio and video')
    log(`episode ${episode.duration}s; call lasted ${((Date.now() - joinedAt) / 1000).toFixed(0)}s`)
    execFileSync(ffmpeg, ['-loglevel', 'error', '-y', '-ss', String(episode.duration / 2), '-i', join(dir, 'episode-side-by-side.mp4'), '-frames:v', '1', join(work, 'episode-frame.png')])
    log('artifacts in', work)
    log('PASS')
  } else {
    await page.getByRole('radio', { name: 'Join a room' }).click()
    await page.getByLabel('Your name').fill('Guest')
    await page.getByLabel('Room code').fill(code)
    await videosPlaying(page, 1)
    const t0 = Date.now()
    await page.getByRole('button', { name: 'Join studio' }).click()
    await videosPlaying(page, 2, 5 * 60000)
    log(`connected to the host in ${((Date.now() - t0) / 1000).toFixed(1)}s; live video both ways`)
    await page.waitForTimeout(3000)
    await page.screenshot({ path: join(work, 'guest-call.png') })
    await page.locator('.live-tag').waitFor({ timeout: 5 * 60000 })
    log('recording')
    await page.waitForTimeout(TAKE_MS / 2)
    await page.screenshot({ path: join(work, 'guest-recording.png') })
    await page.getByText('All sent', { exact: true }).waitFor({ timeout: 15 * 60000 })
    log('take sent and saved on the host')
    await page.waitForTimeout(60000)
    log('artifacts in', work)
    log('PASS')
  }
} catch (err) {
  console.error(err)
  process.exitCode = 1
} finally {
  await app?.close().catch(() => {})
}
