<div align="center">
  <img src="public/logo.svg" alt="MoonTogether logo" width="82">

  <h1>MoonTogether</h1>
  <p><strong>Two hearts, one screen.</strong></p>
  <p>A private, synchronized watch party for two people — wherever they are.</p>

  <a href="https://moontogether.pages.dev/"><strong>🌙 Open MoonTogether →</strong></a>
  <br><br>

  <a href="https://moontogether.pages.dev/"><img alt="Live app" src="https://img.shields.io/badge/Live%20app-MoonTogether-cc7bb0?style=flat-square"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-d990bc?style=flat-square"></a>
  <a href="https://www.typescriptlang.org/"><img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white"></a>
  <a href="https://github.com/iashwani69-code/MoonTogether/actions/workflows/verify.yml"><img alt="CI" src="https://github.com/iashwani69-code/MoonTogether/actions/workflows/verify.yml/badge.svg"></a>
</div>

---

## What is MoonTogether?

MoonTogether lets two people watch a video they have permission to share, in a private browser room, while talking and reacting in real time. One person chooses a local movie; both viewers share playback controls and a synchronized timeline. No movie subscription, public video library, or user account is required to create or join a room.

It is designed for long-distance movie nights, friends watching a personal video, and shared viewing of independently owned or authorized media. The original compressed movie video is preserved on the file-playback path rather than recompressed to a lower resolution.

<p align="center">
  <img src="docs/demo/home.jpg" alt="MoonTogether landing page with private room creation and joining" width="90%">
</p>

## Why use it?

| Feature | What it does |
| :--- | :--- |
| **Private rooms for two** | Invite a partner using a room link or ID and a room password; lock the room after joining. |
| **Synchronized playback** | Shared play, pause, seek and skip controls, with host-only controls available. |
| **Original video quality** | Streams the original local file; actual smoothness depends on devices, codecs, network and buffering. |
| **Movie audio compatibility** | Optional guest-side AAC audio correction can restore missing dialogue without preparing or uploading a second full movie. |
| **Video and voice calls** | Optional camera, microphone and independent movie/call volume controls. |
| **Chat and reactions** | Temporary messages, image and GIF sharing, replies and reactions. |
| **Flexible connection** | Direct WebRTC file transfer where available, with an access-controlled private cloud beta fallback. |
| **Mobile-friendly interface** | Responsive browser UI, theater/fullscreen controls and support for local file selection, including Downloads. |

<p align="center">
  <img src="docs/demo/watch-room.jpg" alt="Actual local demo watch room showing shared playback and chat controls" width="90%">
</p>

## Product walkthrough

[Watch the 9.6-second silent demo (MP4)](docs/demo/walkthrough.mp4) — a guest plays, pauses, opens the audio correction panel, selects Hindi AAC, resumes, and restores the original audio.

<p align="center">
  <a href="docs/demo/walkthrough.mp4"><img src="docs/demo/guest-audio.jpg" alt="Actual guest audio correction controls with Hindi AAC selected" width="90%"></a>
</p>

*The screenshots and video show the actual application in an isolated local two-viewer Chromium demonstration with a generated test clip. No real movie, personal conversation or private room credentials are included. This is a UI walkthrough, not a physical-device or live-production performance certification.*

## Quick start

**Visit the live app:** [moontogether.pages.dev](https://moontogether.pages.dev/)

| Host | Guest |
| :--- | :--- |
| 1. Enter a nickname, choose a room password or let the app generate one, then select **Create room**. | 1. Open the private invite link, or enter the room ID in **Join room**. |
| 2. Select **Choose movie** and pick a local video from your device. | 2. Enter your nickname and the password supplied by the host. |
| 3. Send the invite and password separately to your trusted partner. | 3. Wait until the movie is ready; tap playback if your browser requires it. |
| 4. Wait for sufficient buffering, then press **Play**. Lock the room if desired. | 4. Use play, pause, seek, volume, chat, mic or camera as permitted. |

**Recommended starting format:** MP4 with H.264 video and AAC audio. MKV, MOV and WebM may also be selected, but both browsers must support the media's codecs and container. One movie is supported per room. Direct file selection supports up to 10 GiB, subject to device and network limits.

An access-controlled private cloud upload is available for authorized beta hosts when direct connection is unavailable. It is not unlimited public storage; current shared active-storage constraints and connection limits apply. Access codes must never be posted publicly.

### Missing movie dialogue on the guest?

When video plays but dialogue is missing, try the optional local correction on the **guest** device:

1. Wait for the movie to become ready.
2. Open **Fix movie audio** → **Find audio tracks**.
3. Select a supported track and press **Use alternate audio**.
4. To return to the ordinary player, select **Restore original audio**.

The guest reads bounded portions of the existing movie stream and produces compatible stereo output for supported AAC mono, stereo and 5.1 tracks. This does not re-encode the video or require a second movie upload. Microphone/call audio remains separate. Unsupported codecs, a slow track scan or an unsupported container may prevent the correction; the native player is restored on failure. AC-3, E-AC-3, DTS and 7.1 are not supported by this alternate mode. On the host, the separate optional stereo-preparation feature can create an H.264/AAC-compatible copy, but may take considerable time and temporary storage for large files.

### Viewing, calls and accessibility

- Use **Viewing settings** to choose shared or host-only controls and adjust audio, captions and buffering settings where available.
- The responsive interface supports small viewports, landscape scrolling, keyboard-accessible controls and reduced-motion styling. Native browser accessibility, fullscreen and device behaviors vary.
- On supported desktop browsers, **Share screen** lets you choose a tab, window or display with explicit consent. Screen capture is bandwidth-adaptive compressed streaming, not original-file playback, and may not be available on Android or iPhone.
- If a tab is accidentally closed or disconnected, the room can be resumed within the configured 15-minute window when the browser retains its room state. Explicit **Leave** ends the host's room; file recovery depends on local state and transfer availability.

## Project status & verification

**Live private beta** — [web app](https://moontogether.pages.dev/) and [Worker fallback](https://moontogether.akshaynagar.workers.dev/). Deployment is distinct from production-scale certification.

| Check | Evidence |
| :--- | :--- |
| Physical Android-to-Android | Small-file video/audio, shared controls, mic and camera confirmed. A large MKV played smooth video in an earlier test, but guest dialogue was missing. |
| Guest audio correction | Synthetic dual-AAC 60-second MKV: direct and private-cloud test paths recovered spoken dialogue and effects in both channels; seek, pause, volume and fallback passed. |
| Virtual iPhone Safari engine | WebKit emulation passed 60-second original MP4 guest audio and seek checks. This is not physical iPhone or MKV playback certification. |
| Regression checks | Latest 60-second diagnostic run: 26/26 regression checks, 2/2 virtual WebKit checks and 2/2 targeted checks passed. Earlier intermittent direct-scan and progressive-upload timeouts were observed. |
| Remaining validation | Actual physical-device post-fix long-movie test, iPhone combinations, all codecs, severe network conditions and concurrent-room scale. |

[Latest audio test evidence](https://github.com/iashwani69-code/MoonTogether/actions/runs/51810872661) · [Guest audio implementation](https://github.com/iashwani69-code/MoonTogether/pull/20) · [Compatibility & limits](LIMITATIONS.md)

There is no promise of zero lag, unlimited storage, guaranteed cross-network connections or universal codec support. The free deployment does not provide a paid TURN relay. Historical release-candidate benchmarks and their limitations are retained in [TEST_REPORT.md](TEST_REPORT.md) and [ACCEPTANCE.md](ACCEPTANCE.md).

## Architecture

```mermaid
flowchart LR
  H[Host browser] <-->|WSS signaling| R[Cloudflare room service]
  G[Guest browser] <-->|WSS signaling| R
  H <-->|WebRTC controls, calls and direct file ranges| G
  H -.->|Authorized private beta upload| C[Private storage]
  C -.->|Authorized ranges| G
  G --> W[Service worker range responses]
  W --> V[Native video player]
  W --> A[Optional guest AAC stereo path]
```

The application uses TypeScript, Vite, browser WebRTC, WebSockets and service-worker range streaming. Cloudflare Workers and Durable Objects coordinate rooms; Cloudflare Pages serves the frontend. The Node server is retained for local development. See [architecture](ARCHITECTURE.md) for implementation details.

## Developer setup

Requires Node.js 24 and npm.

```sh
git clone https://github.com/iashwani69-code/MoonTogether.git
cd MoonTogether
npm ci
npm run build
npm start
```

Open <http://localhost:3000> in two separate browser contexts. Remote clients need HTTPS. Rebuild after source edits.

```sh
npm test
npm run test:cloudflare
npm run test:cloudflare-assets
```

For automated browser tests, install the project's Playwright browsers and media-test prerequisites as documented in the [test report](TEST_REPORT.md) and [benchmarks](benchmarks/README.md). To probe an authorized deployed origin, run `LIVE_ORIGIN=https://your-host.example node tests/watch.mjs`.

### Deployment

The existing production targets are Cloudflare Worker `moontogether` (build `npm run build`, deploy `npx wrangler deploy`) and Pages `moontogether` (production branch `main`, root `pages`, build `npm run build`, output `dist`). The Pages configuration binds the existing room Durable Object. Preview deployments deliberately do not create production rooms. Keep the Free plan and review the [architecture](ARCHITECTURE.md) and [security policy](SECURITY.md) before enabling any external storage or relay.

## Privacy & responsible use

- Rooms are intended for two trusted viewers. Share the invite link and password privately.
- Recipients can capture or save received media. Use only content you have permission to share.
- Camera, microphone and screen capture require browser consent. Do not enable capture without the other person's knowledge.
- Keep credentials, private media, and access codes out of the repository and static assets.
- Report security issues privately according to [SECURITY.md](SECURITY.md).

## Contribute

Contributions that improve compatibility, reliability, accessibility and documentation are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), report reproducible bugs in [GitHub Issues](https://github.com/iashwani69-code/MoonTogether/issues), and include browser/device details, media metadata and relevant test evidence. Please do not attach confidential or copyrighted media to public issues.

[Architecture](ARCHITECTURE.md) · [Acceptance matrix](ACCEPTANCE.md) · [Test report](TEST_REPORT.md) · [Limitations](LIMITATIONS.md) · [Security review](SECURITY_REPORT.md) · [Progress](PROGRESS.md)

## License

MoonTogether is licensed under the [MIT License](LICENSE). Made by [Akshay Nagar](https://github.com/iashwani69-code).

<div align="center">
  <strong>Make distance feel a little smaller. 🌙</strong><br>
  <a href="https://moontogether.pages.dev/">Start a private watch party</a>
</div>
