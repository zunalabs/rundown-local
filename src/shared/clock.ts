// Milliseconds since the epoch with sub-millisecond resolution, monotonic for
// the life of the page.
export function now() {
  return performance.timeOrigin + performance.now()
}

export type ClockSample = { t0: number; t1: number; t2: number }

// NTP-style estimate of how far the remote clock is ahead of ours. The sample
// with the shortest round trip has the least queuing error.
export function estimateOffset(samples: ClockSample[]): { offsetMs: number; rttMs: number } | null {
  let best: { offsetMs: number; rttMs: number } | null = null
  for (const { t0, t1, t2 } of samples) {
    const rttMs = t2 - t0
    if (rttMs < 0) continue
    if (!best || rttMs < best.rttMs) best = { offsetMs: t1 - (t0 + t2) / 2, rttMs }
  }
  return best
}
