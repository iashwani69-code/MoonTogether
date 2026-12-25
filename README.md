<img src="public/logo.svg" alt="" width="60">

# MoonTogether

**Two hearts, one screen.** A private, two-person watch party for videos you have permission to share.

[![Verify](https://github.com/iashwani69-code/MoonTogether/actions/workflows/verify.yml/badge.svg)](https://github.com/iashwani69-code/MoonTogether/actions/workflows/verify.yml)
[![MIT](https://img.shields.io/badge/license-MIT-d990bc)](LICENSE)

**Pre-release · Cloudflare.** The public landing page exists; full live room/media acceptance is pending. Read the [acceptance matrix](ACCEPTANCE.md), [test report](TEST_REPORT.md) and [limitations](LIMITATIONS.md) before relying on it.

![MoonTogether landing page](docs/home.png)

## Watch together

1. Enter a nickname, choose a custom 4–64 character room password (or leave it blank to generate a secure one automatically), and create a room.
2. Choose a local movie before inviting if you want byte-for-byte file playback. Start with H.264 and AAC in an MP4. Both browsers need to decode the source. For a screen-only room, skip this step and invite directly.
3. Use **Invite** to share the private link. Send the room password separately. Your guest opens the link and enters a nickname and PIN. Lock the room after they join.
4. Wait for buffering, then press **Play**. Either person can pause, seek or skip ten seconds. The host can restrict controls in **Viewing settings**.
5. Enable camera or mic as needed. On a connected room, a supported desktop browser can choose **Share screen**, select the intended tab, window or display in the native browser picker, and stop with **Stop sharing**. The partner sees the shared display in the watch stage. Capture replaces your camera and mic; audio is included only if the browser grants it. It stops on leaving or losing the connection. Screen capture is compressed live video, not lossless file playback, and is not universally available on phones. Share a small image or GIF with **+**, reply with ↩ or react with a heart. Use theater mode to retain overlays. Closing the host tab ends the session.

The recipient can capture or save received bytes. Share only with someone you trust. Never post room links publicly.

![Two test viewers watching synthetic media with simulated cameras](docs/room.png)

## Run locally

Use Node 24 and npm. From the repository root run

```sh
npm ci
npm run build
npm start
```

Open http://localhost:3000 in two browser contexts. Localhost is a secure context. Remote devices require HTTPS. Rebuild after editing. The production server serves the frontend and handles signaling.

## Deploy

Cloudflare Workers with Static Assets is the production target. Connect only this repository to the existing `moontogether` Worker. Keep the Workers plan **Free**. The configured build/deploy commands are `npm run build` and `npx wrangler deploy`. The `wrangler.jsonc` file adds a SQLite-backed Durable Object for each hashed room, hibernating WebSockets, `/signal`, and `/health` (204). Commit the configuration before building; do not replace the Worker manually with a static-only deployment.

The free address is [MoonTogether](https://moontogether.akshaynagar.workers.dev/). Before deploying, verify the PR checks, confirm that the account stays on Free, and do not enable paid relay or billing products. No credentials or movie files belong in the repository or the static asset upload.

- **Local fallback** — `npm start` is retained for developer testing with Node.js, not production hosting.
- **NAT traversal** — the Worker defaults to Cloudflare's free STUN service. It does not provide an internet relay by default. A TURN relay can only be added when its no-spend cap has been verified; the optional explicit `ENABLE_VERIFIED_FREE_TURN` gate is off by default. Direct peer connection can fail across carrier NAT or restricted networks.
- **Tests** — `npm run test:cloudflare` runs the same signaling suite against a local workerd/SQLite Durable Object runtime. `npm run test:cloudflare-assets` also checks Wrangler's local asset routing. Neither runs a live external relay.

- **Verify** — check /health and WSS, open two different networks, verify the dashboard path, transfer, controls and calls, then test lock, leave and reconnection. Run LIVE_ORIGIN=https://your-host.example node tests/watch.mjs from a test machine against your own deployment. The probe checks /health and exercises a complete two-browser room over the deployed origin.

## Architecture

```mermaid
flowchart LR
 H[Host browser] <-->|WSS signaling| S[Node room registry]
 S <-->|WSS signaling| G[Guest browser]
 H <-->|WebRTC control, call and file data| G
 G --> W[Service worker range responses]
 W --> V[Native player]
```

[Architecture](ARCHITECTURE.md) · [Progress](PROGRESS.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Audit](SECURITY_REPORT.md) · [License](LICENSE)

### Neutral public URL (Cloudflare Pages)

After the `moontogether` Worker has been deployed with the `Room` namespace, create a separate **Pages** project named `moontogether` if available, selecting this repository only. Production branch: `main`; root directory: `pages`; build command: `npm run build`; output directory: `dist`. Its `wrangler.jsonc` binds the existing SQLite room namespace from the Worker. No other Worker or the account-wide workers.dev name needs to change. The intended public address is `https://moontogether.pages.dev/`. Pages previews deliberately reject room creation instead of touching production room state. Only `/signal` and `/health` invoke Pages Functions; movie files never pass through Pages, and the existing Worker link remains a fallback. Verify project-name availability and live room behavior before promising the address.
