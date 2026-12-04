# Rundown Local

**Local takes. Direct delivery.**

Rundown Local is an open-source, peer-to-peer remote recording studio: a self-hostable alternative to Riverside and PandaStudio. Everyone runs the same desktop app. The host starts a room and sends guests its room code. Everyone records on their own computer at full quality, and each guest's recording replicates straight to the host's computer during the call. When you stop, one click turns the takes into an aligned episode MP4, and every raw track stays on disk.

There are no servers: no cloud storage, no signaling server, no TURN relay. Computers find each other and connect with [Holepunch](https://holepunch.to)'s Hyperswarm.

## How it works

| Piece | What it does |
| --- | --- |
| Room code | 40 bytes, z32-encoded: the host's public key plus a random room id. Guests paste it into the app. |
| [Hyperswarm](https://github.com/holepunchto/hyperswarm) | Host and guests join a topic derived from the room code on the HyperDHT. It hole-punches through home routers and gives an end-to-end encrypted (Noise) connection. A guest only accepts the connection whose key matches the host key in the code. |
| [Protomux](https://github.com/holepunchto/protomux) | One connection carries control messages (JSON), live media frames and take replication. |
| WebCodecs | The live call: the app encodes camera (VP8) and mic (Opus) itself and sends the frames over the connection, then decodes the other side's frames into a normal video element. |
| [Hypercore](https://github.com/holepunchto/hypercore) | Each guest take is an append-only, signed log in the guest's app storage. The host replicates it while you talk and writes it to the session folder. |
| FFmpeg | **Create episode** aligns the tracks, lays them out and mixes the audio. |

1. Each person runs a `MediaRecorder` on their own camera and mic, in 2-second pieces. The host writes its own straight to disk; guests append theirs to their take's Hypercore in 256 KB blocks.
2. The host downloads every block of the guest's Hypercore as it grows. Blocks are signed by the guest, so the host only ever writes verified data. The guest drops its copy once the host says the take is saved.
3. If the connection drops, or the guest quits the app, the take stays in the guest's Hypercore. When they rejoin with the same room code, replication picks up where it stopped, so the host still ends up with the complete file.
4. At record-start each guest measures its clock offset against the host with an NTP-style exchange (lowest round trip of 8 pings). `manifest.json` stores every track's start and end in host time.
5. **Create episode** places each track at its offset, lays the cameras out side by side or in a grid, mixes the audio with `loudnorm` (-16 LUFS), and writes one MP4 plus one WAV stem per person. Takes that are still arriving are left out.

A session folder looks like this:

```
Documents/Rundown Local/2026-12-01-1430-3f9a/
  manifest.json
  host-5d0544.webm                 raw host take
  d08a796630d5720a-ca8660.webm     raw guest take
  episode-side-by-side.mp4         the joined episode
  stems/01-ido.wav                 per-person audio, aligned
  stems/02-ada.wav
```

## Run it

Requires Node.js 22 or newer.

```bash
npm install
npm start              # type-check, build and open the app
```

- **Host:** pick **Start a room**, enter your name, pick a camera and mic, and press **Open studio**. Copy the room code from the top bar and send it to your guests.
- **Guest:** pick **Join a room**, paste the room code and press **Join studio**.

To try both sides on one computer, start a second copy with its own profile: `RUNDOWN_LOCAL_PROFILE=/tmp/rl-guest npx electron .`

npm 11 blocks dependency install scripts by default; the ones this project needs (Electron, esbuild, ffmpeg-static) are listed under `allowScripts` in `package.json`. If Electron or FFmpeg is missing after install, run `npm rebuild electron esbuild ffmpeg-static`.

For UI work, `npm run dev` starts Vite on port 5173 and `npm run app:dev` points the app at it.

### Installers

```bash
npm run dist           # installers for this OS in release/
```

This builds a `.deb` on Linux, a `.dmg` on macOS and an NSIS installer on Windows. Each OS builds its own, because FFmpeg and the Holepunch native modules are per-platform. The **Build installers** GitHub Action builds all three on every pull request and keeps them as run artifacts. Builds are unsigned for now, so macOS Gatekeeper and Windows SmartScreen warn on first open.

To run the end-to-end test against a packaged build: `RUNDOWN_LOCAL_APP=release/linux-unpacked/rundown-local npm run e2e`.

### Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `RUNDOWN_LOCAL_RECORDINGS` | `~/Documents/Rundown Local` | Where sessions are saved. |
| `RUNDOWN_LOCAL_PROFILE` | Electron's user data folder | App storage: identity key, guest takes, settings. Use a different one per copy when running two on one computer. |
| `RUNDOWN_LOCAL_BOOTSTRAP` | public HyperDHT bootstrap nodes | `host:port,host:port` to use your own DHT, for example a local testnet. |
| `RUNDOWN_LOCAL_FAKE_MEDIA` | unset | `1` uses Chromium's fake camera and mic (testing). |
| `RUNDOWN_LOCAL_DEBUG` | unset | `1` adds a **Drop connection** button for guests, to test resume by hand. |

## Re-create an episode

The app's **Create episode** button does this, but you can also run it from a session folder:

```bash
node scripts/episode.mjs "~/Documents/Rundown Local/2026-12-01-1430-3f9a" --layout grid
```

## Tests

```bash
npm test               # unit tests: P2P room, media and take replication over a local DHT, clock offset, layouts, FFmpeg episode
npm run build && npm run e2e
```

`npm run e2e` starts a local HyperDHT testnet, launches two copies of the app with fake camera and mic files, has one start a room and the other join by room code, records a take, cuts the guest's connection for 6 seconds in the middle, and checks that both tracks arrive complete, decode cleanly, and join into an episode of the right length. Nothing touches the public DHT.

To test two real computers over the public DHT, run `node scripts/net-test.mjs host` on one. It prints a room code; run `node scripts/net-test.mjs guest <room code>` on the other. The host checks both tracks and the episode and prints `PASS`. Two machines behind the same cloud NAT usually can't hole-punch each other, so put them on different networks.

## Security notes

- Every connection is end-to-end encrypted by Hyperswarm (Noise). Nobody in between sees media or recordings.
- A room code contains the host's public key, so a guest can only connect to that host. Anyone with the code can join the room, so share it like a meeting link.
- Each install has its own keypair, stored in the app's profile. Your guest id is derived from it, so a reconnecting guest is matched to their earlier takes.
- The renderer is sandboxed with context isolation. It can only reach the network and the disk through a narrow preload API that validates every id and path.
- Like any peer-to-peer app, peers learn each other's IP addresses.

## Roadmap

See [docs/PLAN.md](docs/PLAN.md). Next up: Pear OTA updates through `pear-runtime`, a basic editor (cut ranges, per-section layout, re-export), transcripts and larger rooms.

## License

[MIT](LICENSE)
