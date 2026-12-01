export async function getMedia(videoId?: string, audioId?: string) {
  return navigator.mediaDevices.getUserMedia({
    video: { deviceId: videoId ? { exact: videoId } : undefined, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
    audio: { deviceId: audioId ? { exact: audioId } : undefined, echoCancellation: true, noiseSuppression: false, autoGainControl: false }
  })
}

export function stopStream(stream: MediaStream | null) {
  for (const track of stream?.getTracks() ?? []) track.stop()
}

export function formatBytes(n: number) {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export function formatTime(ms: number) {
  const s = Math.floor(ms / 1000)
  const pad = (v: number) => String(v).padStart(2, '0')
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
}
