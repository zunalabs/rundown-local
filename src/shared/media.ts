export type Devices = { cameras: MediaDeviceInfo[]; mics: MediaDeviceInfo[] }

export async function getMedia(videoId?: string, audioId?: string, wantVideo = true) {
  return navigator.mediaDevices.getUserMedia({
    video: wantVideo
      ? { deviceId: videoId ? { exact: videoId } : undefined, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }
      : false,
    audio: { deviceId: audioId ? { exact: audioId } : undefined, echoCancellation: true, noiseSuppression: false, autoGainControl: false }
  })
}

export async function listDevices(): Promise<Devices> {
  const all = await navigator.mediaDevices.enumerateDevices()
  return {
    cameras: all.filter((d) => d.kind === 'videoinput' && d.deviceId),
    mics: all.filter((d) => d.kind === 'audioinput' && d.deviceId)
  }
}

export function stopStream(stream: MediaStream | null) {
  for (const track of stream?.getTracks() ?? []) track.stop()
}

export function setTrackEnabled(stream: MediaStream | null, kind: 'audio' | 'video', enabled: boolean) {
  for (const track of stream?.getTracks() ?? []) if (track.kind === kind) track.enabled = enabled
}

export function formatBytes(n: number) {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function formatTime(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const pad = (v: number) => String(v).padStart(2, '0')
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
}
