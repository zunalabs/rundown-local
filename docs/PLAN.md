# Rundown Local — open-source P2P Riverside alternative (working plan)

## 1. PandaStudio teardown (the benchmark)
Source: writepanda.ai (features, docs/record-remote-podcast, podcast-recording, for/podcasters).

| Area | PandaStudio | TakeMesh angle |
|---|---|---|
| Model | Closed source desktop app (macOS/Windows) | Open source (MIT/AGPL), Linux too |
| Price | $19/mo or lifetime $99 / $199 / $499 | Free; optional paid relay/hosting later |
| Guests | Host + up to 3, browser link, no account/install | Same (browser link) + optional native Pear guest |
| Recording | Each person recorded locally, up to 1080p, mic only | Same; add 4K + WAV option |
| Transfer | Guest file streams P2P to host during the call | Same, plus chunk hashes, resume, ack before guest deletes |
| Signaling | join.writepanda.ai (their servers) | Self-hostable tiny signaling + TURN; Hyperswarm in Pear mode |
| Assembly | Tracks land on episode timeline; synced by start time / audio | Same: timestamp + waveform sync, auto layout |
| Editing | Transcript editing, filler removal, voice enhance, layouts, follow-speaker | V1: auto-episode + basic cuts/layouts; transcript later (whisper.cpp) |
| Extras | Live multistream RTMP, AI producer, MCP/CLI agent control, Shorts | Later; Rundown already has multistream + compositor |

Takeaway: the idea is proven and people pay for it. Our wedge is **open source + self-hostable + no vendor servers**, not features.

## 2. Architecture
- **Host app:** Electron + React/TypeScript. Bare worker for transfer + storage. FFmpeg for export.
- **Guest (V1):** browser page (static), WebRTC only. No install, no account.
- **Guest (later):** Pear client → Hyperswarm + Hypercore, zero servers except DHT.
- **Live call:** WebRTC audio/video (low quality is fine; it's not the recording).
- **Local recording:** MediaRecorder (WebM/Opus+VP9) in 2–5 s timeslices → OPFS on guest, filesystem on host.
- **Transfer:** WebRTC DataChannel (browser guest) or Hyperswarm/Hypercore (Pear guest). Each chunk = {trackId, seq, startTs, sha256}. Host writes, verifies, acks. Manifest tracks missing seqs → resume after reconnect. Guest keeps chunks until acked.
- **Clock sync:** NTP-style ping over DataChannel at start → per-peer offset; record wall-clock start per track; waveform cross-correlation to refine.
- **Infra (browser mode only):** signaling (one small WebSocket server or Cloudflare Worker), STUN, TURN (coturn). All self-hostable, documented.
- **Assembly:** FFmpeg filtergraph: align by offsets, layout (side-by-side / grid / active speaker by audio level), loudnorm mix → MP4. Raw tracks kept.

## 3. Milestones
| # | Milestone | Done when | Est. |
|---|---|---|---|
| M0 | Repo + scaffold (Electron+React+TS host, Vite guest page, signaling server) | Host opens; guest page loads from link | 1 day |
| M1 | Live call: host ↔ browser guest via signaling + STUN/TURN | Two networks connect, incl. TURN fallback | 1–2 days |
| M2 | Local recording on both sides, chunked to disk/OPFS | Stop → full local WebM on each side | 1–2 days |
| M3 | Chunk transfer over DataChannel with hash, ack, resume | Kill guest Wi-Fi mid-call → file still completes | 2–3 days |
| M4 | Sync + auto-episode export (FFmpeg side-by-side + mixed audio) | One click → aligned MP4, drift < 1 frame | 2–3 days |
| M5 | Green room, device picker, levels, transfer progress UI (the design) | Usable by a non-technical guest | 2 days |
| M6 | Basic editor: cut ranges, layout per section, re-export | Edit and re-export a 30-min episode | 3–5 days |
| Later | Pear guest mode, transcripts (whisper.cpp), multistream, >2 guests | — | — |

Two-person usable MVP: about 2–3 weeks focused. Hard parts: reconnects, disk backpressure, clock drift, Safari MediaRecorder quirks, TURN cost.

## 4. Open decisions
1. Name: Rundown Local (decided).
2. License: MIT (adoption) vs AGPL (protects against closed forks).
3. Reuse Rundown's compositor/scene model, or keep it independent?
4. V1 guest count: 1 guest (simpler) vs 3 (PandaStudio parity).
