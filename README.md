<img src="public/logo.svg" alt="" width="60">

# MoonTogether

**Two hearts, one screen.** A private, two-person watch party for videos you have permission to share.

[![Verify](https://github.com/iashwani69-code/MoonTogether/actions/workflows/verify.yml/badge.svg)](https://github.com/iashwani69-code/MoonTogether/actions/workflows/verify.yml)
[![MIT](https://img.shields.io/badge/license-MIT-d990bc)](LICENSE)

**Pre-release · self-hosted.** No public deployment has been verified. Read the [acceptance matrix](ACCEPTANCE.md), [test report](TEST_REPORT.md) and [limitations](LIMITATIONS.md) before relying on it.

![MoonTogether landing page](docs/home.png)

## Watch together

1. Enter a nickname, optionally set a 4–8 digit PIN and create a room.
2. Choose a local movie. Start with H.264 and AAC in an MP4. Both browsers need to decode the source.
3. Use **Invite** to share the private link. Send the PIN separately. Your guest opens the link and enters a nickname and PIN. Lock the room after they join.
4. Wait for buffering, then press **Play**. Either person can pause, seek or skip ten seconds. The host can restrict controls in **Viewing settings**.
5. Enable camera or mic as needed. Share a small image or GIF with **+**, reply with ↩ or react with a heart. Use theater mode to retain overlays. Closing the host tab ends the session.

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

Use one persistent Node instance behind a TLS proxy that forwards WebSocket upgrades to /signal. Set ORIGIN to the exact HTTPS frontend origin without a trailing slash. Set PORT if required. GET /health returns 204. Keep secrets in the host's runtime settings.

- **Render** — import render.yaml as a Blueprint on the free plan where available. The server defaults to RENDER_EXTERNAL_URL. Set ORIGIN explicitly if using a different frontend origin. Free instances may sleep. Enable continuous deployment after tests by adding the Render deploy hook as the GitHub production environment secret DEPLOY_HOOK and setting repository variable ENABLE_DEPLOY to true. Manual deploys also work.
- **Vercel frontend** — build with npm run build and serve dist. Set VITE_SIGNAL_URL before building to the separate wss endpoint ending in /signal. Configure the Node service's ORIGIN accordingly. Mirror server.mjs security headers on the static host, adding that exact WebSocket origin to connect-src. Never include relay secrets in a VITE variable.
- **NAT traversal** — default STUN is stun:stun.l.google.com:19302. Configure STUN_URL to replace it. Set TURN_URL (comma-separated) and TURN_SECRET for a coturn server with REST credentials. Restrict private destination addresses, bandwidth and allocations on the relay. Relay traffic can be expensive.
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
