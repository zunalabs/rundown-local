# Rundown Local

**Local takes. Direct delivery.**

Rundown Local is an open-source, peer-to-peer remote recording studio: a self-hostable alternative to Riverside and PandaStudio. The host runs a desktop app. Guests join from a browser link, with no account and no install. Everyone records on their own device at full quality, and each guest's recording streams straight to the host's computer during the call. When you stop, one click turns the takes into an aligned episode MP4, and every raw track stays on disk.

There is no cloud storage. The only server is a small signaling server you run yourself, plus an optional TURN relay for guests behind strict networks.

## How it works

| Piece | What it does |
| --- | --- |
| Host app (Electron) | Opens a room, shows the call, records the host locally, receives guest takes, builds the episode with FFmpeg. |
| Guest page (browser) | `https://<signal>/join/<room>`. Green room with camera and mic pickers, a preview and a level meter, then the call. |
| Signaling server | `server/signal.mjs`. A WebSocket room server that relays WebRTC offers and ICE candidates, serves the guest page, and hands out STUN/TURN settings to clients that join a room. It never sees media. |

1. The live call is WebRTC. Each person also runs a `MediaRecorder` on their own camera and mic, in 2-second chunks.
2. Guest chunks are saved to the browser's origin private file system (OPFS) and sent to the host over a WebRTC data channel. The host checks each chunk's SHA-256, writes it to disk, and acknowledges it. Only then does the guest delete its copy.
3. If the connection drops, or the guest closes the tab, the chunks stay on the guest's device. On reconnect (or the next time they open the link), every unacknowledged chunk is sent again, so the host still ends up with the complete file.
4. At record-start each guest measures its clock offset against the host with an NTP-style exchange (lowest round trip of 8 pings). `manifest.json` stores every track's start and end in host time.
5. **Create episode** uses FFmpeg to place each track at its offset, lays the cameras out side by side or in a grid, mixes the audio with `loudnorm` (-16 LUFS), and writes one MP4 plus one WAV stem per person.

A session folder looks like this:

```
Documents/Rundown Local/2026-12-01-1430-3f9a/
  manifest.json
  host-5d0544.webm                 raw host take
  g-d08a796630d5720a-ca8660.webm   raw guest take
  episode-side-by-side.mp4         the joined episode
  stems/01-ido.wav                 per-person audio, aligned
  stems/02-ada.wav
```

## Run it locally

Requires Node.js 22 or newer.

```bash
npm install
npm run build          # type-check and build the host and guest pages
npm run signal         # signaling server on http://localhost:8787
npm run host           # in a second terminal: the desktop host app
```

In the host app, enter your name, pick a camera and mic, and press **Open studio**. Copy the invite link from the top bar and open it in a browser. Browsers only allow camera and mic access on `https://` or `localhost`, so guests on other machines need the signaling server behind HTTPS (see below).

npm 11 blocks dependency install scripts by default; the ones this project needs (Electron, esbuild, ffmpeg-static) are listed under `allowScripts` in `package.json`. If Electron or FFmpeg is missing after install, run `npm rebuild electron esbuild ffmpeg-static`.

For UI work, `npm run dev` starts Vite on port 5173 and `npm run host:dev` points the desktop app at it.

### Host app settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `RUNDOWN_LOCAL_SIGNAL_URL` | `http://localhost:8787` | Signaling server the host connects to; also the base of the invite link. |
| `RUNDOWN_LOCAL_RECORDINGS` | `~/Documents/Rundown Local` | Where sessions are saved. |
| `RUNDOWN_LOCAL_FAKE_MEDIA` | unset | `1` uses Chromium's fake camera and mic (testing). |

## Self-hosting

The signaling server is one Node process with a single dependency (`ws`). It serves the built guest page, so build first.

### Signaling server settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | HTTP and WebSocket port. |
| `HOST` | `0.0.0.0` | Bind address. |
| `MAX_PEERS` | `8` | Maximum people per room, host included. |
| `ICE_SERVERS` | Google STUN | JSON `RTCIceServer[]` given to every client (also served at `/ice.json`). |
| `TURN_URLS` | unset | Comma-separated TURN URLs, for example `turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp`. |
| `TURN_SECRET` | unset | coturn `static-auth-secret`. With `TURN_URLS`, each client that joins a room gets short-lived TURN credentials. |
| `TURN_TTL` | `21600` | Lifetime of those credentials, in seconds. |
| `ROOM_TTL` | `604800` | How long an empty room stays reserved for its host, in seconds. |

### Docker

```bash
docker build -t rundown-local-signal .
docker run -p 8787:8787 rundown-local-signal
```

Put it behind a reverse proxy with HTTPS. Caddy example:

```
studio.example.com {
  reverse_proxy 127.0.0.1:8787
}
```

Caddy proxies WebSockets automatically. With nginx, forward the `Upgrade` and `Connection` headers.

Then start the host app with `RUNDOWN_LOCAL_SIGNAL_URL=https://studio.example.com`, and invites become `https://studio.example.com/join/<room>`.

### TURN

Most calls connect directly with STUN. Guests on corporate networks, some mobile carriers and symmetric NATs need a TURN relay, or the call never connects. Recording still works without TURN, but takes can only reach the host while a connection exists.

`docker-compose.yml` runs the signaling server and [coturn](https://github.com/coturn/coturn) together:

```bash
export PUBLIC_HOST=studio.example.com
export TURN_SECRET=$(openssl rand -hex 32)
docker compose up -d
```

- Open UDP and TCP `3478` and UDP `49160-49200` on the server's firewall.
- On a cloud VM behind NAT, set `external-ip=<public-ip>/<private-ip>` in `deploy/turnserver.conf`.
- The signaling server signs TURN credentials with `TURN_SECRET` (coturn's `use-auth-secret` REST scheme), so the secret itself never reaches a browser.
- `deploy/turnserver.conf` blocks relaying to private address ranges, so the relay cannot be used to reach your internal network.
- For guests on networks that only allow HTTPS, add a `turns:` URL on port 443 with a TLS certificate (`cert=` and `pkey=` in the coturn config).

To check it, join a room and open `chrome://webrtc-internals` on the guest: the ICE servers should include your TURN URLs, and the selected candidate pair is `relay` when the call goes through TURN.

## Re-create an episode

The desktop app's **Create episode** button does this, but you can also run it from a session folder:

```bash
node scripts/episode.mjs "~/Documents/Rundown Local/2026-12-01-1430-3f9a" --layout grid
```

## Tests

```bash
npm test               # unit tests: transfer resume, clock offset, layouts, FFmpeg episode
npm run build && npm run e2e
```

`npm run e2e` starts the signaling server, launches the Electron host and a Chrome guest with fake camera and mic files, records a take, cuts the guest's connection for 6 seconds in the middle, and checks that both tracks arrive complete, decode cleanly, and join into an episode of the right length. Set `CHROME=/path/to/chrome` if Chrome is not installed in the default location, and `HEADED=1` to watch the guest window.

Guests can open the invite with `?debug=1` to get a **Drop connection** button for testing resume by hand.

## Security notes

- Room names are random. Anyone with the invite link can join, up to `MAX_PEERS`.
- The host holds a secret room key, so nobody else can take over the host seat in that room.
- Guest identity is a random key stored in the guest's browser, so a reconnecting guest is matched to their earlier chunks.
- The host app is sandboxed with context isolation. The renderer can only write chunks, manifests and episodes inside the recordings folder, through a narrow preload API that validates every path.
- Media goes peer to peer (or through your TURN relay, which only sees encrypted DTLS/SRTP traffic).

## Roadmap

See [docs/PLAN.md](docs/PLAN.md). Next up: a basic editor (cut ranges, per-section layout, re-export), then a Pear/Hyperswarm guest mode with no signaling server, transcripts, and larger rooms.

## License

[MIT](LICENSE)
