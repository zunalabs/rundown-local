// Builds and runs the FFmpeg job that turns a recording session (manifest.json
// plus one WebM per track) into one aligned episode MP4 and one aligned WAV
// stem per participant. Raw tracks are never modified.
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const BACKGROUND = '0x0a0a0a'
const PLACEHOLDER = '0x141414'

function even(n) {
  return Math.max(2, Math.floor(n / 2) * 2)
}

function slug(value, fallback) {
  const s = String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  return s || fallback
}

// Tile rectangles for n participants. "grid" keeps 16:9 tiles; "side-by-side"
// splits the frame into full-height columns and crops each camera to fit.
function layoutSlots(n, layout, width, height) {
  if (n <= 1) return [{ x: 0, y: 0, w: width, h: height }]
  const margin = Math.round(height * 0.04)
  const gap = Math.round(height * 0.02)
  if (layout === 'side-by-side') {
    const w = even((width - 2 * margin - (n - 1) * gap) / n)
    const h = even(height - 2 * margin)
    const left = Math.round((width - (n * w + (n - 1) * gap)) / 2)
    return Array.from({ length: n }, (_, i) => ({ x: left + i * (w + gap), y: margin, w, h }))
  }
  const cols = Math.ceil(Math.sqrt(n))
  const rows = Math.ceil(n / cols)
  const cellW = (width - 2 * margin - (cols - 1) * gap) / cols
  const cellH = (height - 2 * margin - (rows - 1) * gap) / rows
  const w = even(Math.min(cellW, (cellH * 16) / 9))
  const h = even((w * 9) / 16)
  const top = Math.round((height - (rows * h + (rows - 1) * gap)) / 2)
  const slots = []
  for (let r = 0; r < rows; r++) {
    const inRow = Math.min(cols, n - r * cols)
    const left = Math.round((width - (inRow * w + (inRow - 1) * gap)) / 2)
    for (let c = 0; c < inRow; c++) slots.push({ x: left + c * (w + gap), y: top + r * (h + gap), w, h })
  }
  return slots
}

function planEpisode(manifest, dir, options = {}) {
  const layout = options.layout === 'side-by-side' ? 'side-by-side' : 'grid'
  const width = options.width || 1920
  const height = options.height || 1080
  const fps = options.fps || 30
  const stems = options.stems !== false

  const tracks = (manifest.tracks || []).filter(
    (t) => t.file && t.bytes > 0 && Number.isFinite(t.startedAtHost) && fs.existsSync(path.join(dir, t.file))
  )
  if (!tracks.length) throw new Error('No recorded tracks in this session yet.')

  const t0 = Math.min(...tracks.map((t) => t.startedAtHost))
  const stop = Number.isFinite(manifest.stoppedAt) ? manifest.stoppedAt : Infinity
  // A guest that was offline at Stop keeps recording until it hears about it;
  // the episode ends when the host pressed Stop.
  const end = Math.min(stop, Math.max(...tracks.map((t) => t.endedAtHost || manifest.stoppedAt || t.startedAtHost)))
  const duration = Math.max(1, (end - t0) / 1000)
  const dur = duration.toFixed(3)

  const order = (manifest.participants || []).map((p) => p.id)
  const ids = [...new Set(tracks.map((t) => t.participant))].sort((a, b) => {
    const ia = order.indexOf(a)
    const ib = order.indexOf(b)
    return (ia === -1 ? 1e9 : ia) - (ib === -1 ? 1e9 : ib)
  })
  const people = ids.map((id) => ({
    id,
    name: (manifest.participants || []).find((p) => p.id === id)?.name || tracks.find((t) => t.participant === id)?.name || id,
    tracks: tracks.filter((t) => t.participant === id)
  }))
  const slots = layoutSlots(people.length, layout, width, height)

  const args = ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats']
  const inputIndex = new Map()
  for (const t of tracks) {
    inputIndex.set(t, inputIndex.size)
    // -itsoffset shifts audio and video of a track together, keeping lip sync.
    args.push('-itsoffset', ((t.startedAtHost - t0) / 1000).toFixed(3), '-i', path.join(dir, t.file))
  }

  const graph = [`color=c=${BACKGROUND}:s=${width}x${height}:r=${fps}:d=${dur}[base]`]
  let canvas = 'base'
  let step = 0
  const overlay = (label, slot, extra = '') => {
    const out = `c${step++}`
    graph.push(`[${canvas}][${label}]overlay=x=${slot.x}:y=${slot.y}${extra}[${out}]`)
    canvas = out
  }
  const mixInputs = []
  const stemOutputs = []

  people.forEach((p, pi) => {
    const slot = slots[pi]
    graph.push(`color=c=${PLACEHOLDER}:s=${slot.w}x${slot.h}:r=${fps}:d=${dur}[ph${pi}]`)
    overlay(`ph${pi}`, slot)
    for (const t of p.tracks.filter((t) => t.hasVideo !== false)) {
      const i = inputIndex.get(t)
      graph.push(`[${i}:v]fps=${fps},scale=${slot.w}:${slot.h}:force_original_aspect_ratio=increase,crop=${slot.w}:${slot.h},setsar=1[v${i}]`)
      overlay(`v${i}`, slot, ':eof_action=pass')
    }
    const audio = p.tracks.filter((t) => t.hasAudio !== false).map((t) => {
      const i = inputIndex.get(t)
      // first_pts=0 pads the gap before a late-starting track with silence.
      graph.push(`[${i}:a]aresample=48000:async=1:first_pts=0[a${i}]`)
      return `[a${i}]`
    })
    if (!audio.length) return
    const voice = `p${pi}`
    graph.push(audio.length === 1 ? `${audio[0]}anull[${voice}]` : `${audio.join('')}amix=inputs=${audio.length}:duration=longest:normalize=0[${voice}]`)
    if (stems) {
      graph.push(`[${voice}]asplit=2[m${pi}][s${pi}]`, `[s${pi}]apad=whole_dur=${dur}[stem${pi}]`)
      mixInputs.push(`[m${pi}]`)
      stemOutputs.push({ label: `stem${pi}`, file: path.posix.join('stems', `${String(pi + 1).padStart(2, '0')}-${slug(p.name, p.id)}.wav`) })
    } else {
      mixInputs.push(`[${voice}]`)
    }
  })

  graph.push(`[${canvas}]format=yuv420p[vout]`)
  if (!mixInputs.length) graph.push(`anullsrc=r=48000:cl=stereo,atrim=0:${dur}[mix]`)
  else if (mixInputs.length === 1) graph.push(`${mixInputs[0]}anull[mix]`)
  else graph.push(`${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=longest:normalize=0[mix]`)
  graph.push(`[mix]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]`)

  const output = options.output || `episode-${layout}.mp4`
  args.push('-filter_complex', graph.join(';'))
  args.push(
    '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', options.preset || 'veryfast', '-crf', '20', '-r', String(fps),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-movflags', '+faststart', '-t', dur, path.join(dir, output)
  )
  for (const s of stemOutputs) args.push('-map', `[${s.label}]`, '-c:a', 'pcm_s16le', '-ar', '48000', '-t', dur, path.join(dir, s.file))

  return {
    args,
    duration,
    output,
    stems: stemOutputs.map((s) => s.file),
    layout,
    participants: people.map((p, i) => ({ id: p.id, name: p.name, slot: slots[i], tracks: p.tracks.map((t) => t.file) }))
  }
}

function resolveFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH
  try {
    const bundled = require('ffmpeg-static')
    // In a packaged app the binary sits outside the asar archive.
    if (bundled) return bundled.replace('app.asar', 'app.asar.unpacked')
  } catch {}
  return 'ffmpeg'
}

function runEpisode(plan, dir, { ffmpeg = resolveFfmpeg(), onProgress = () => {} } = {}) {
  fs.mkdirSync(path.join(dir, 'stems'), { recursive: true })
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, plan.args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let log = ''
    let buffered = ''
    child.stdout.on('data', (data) => {
      buffered += data
      const lines = buffered.split('\n')
      buffered = lines.pop()
      for (const line of lines) {
        const m = /^out_time_us=(\d+)/.exec(line)
        if (m) onProgress(Math.min(1, Number(m[1]) / 1e6 / plan.duration))
      }
    })
    child.stderr.on('data', (data) => {
      log = (log + data).slice(-8000)
    })
    child.on('error', (err) => reject(new Error(`Could not start FFmpeg (${ffmpeg}): ${err.message}`)))
    child.on('close', (code) => {
      if (code === 0) {
        onProgress(1)
        resolve({ file: plan.output, stems: plan.stems, duration: plan.duration })
      } else {
        reject(new Error(`FFmpeg exited with code ${code}\n${log.split('\n').slice(-12).join('\n')}`))
      }
    })
  })
}

module.exports = { layoutSlots, planEpisode, runEpisode, resolveFfmpeg }
