# MoonTogether acceptance matrix

Local release candidate · **Not production-ready**. VERIFIED applies only to the stated scope. See [test evidence](TEST_REPORT.md), [security review](SECURITY_REPORT.md) and [reproduction commands](benchmarks/README.md).

| # | Requirement | Status | Evidence and remaining gate |
| --- | --- | --- | --- |
| 1 | Smooth high-resolution playback | FAILED | 720p60, 1080p60, 1440p40 and 1440p60 completed playback and control checks. All dropped frames. 1440p60 approached the two-core limit and missed the sync target. |
| 2 | Valid large-file streaming and integrity | PARTIAL | VERIFIED all bytes of three non-sparse MP4 Files over 3, 5 and 10 GB and sampled 30 seconds of playback per file. Full-duration viewing, unique physical gigabyte-scale storage and native memory ceilings remain unverified. |
| 3 | Android Chrome and iPhone Safari pairings | UNTESTED | No physical phones, Android emulator, iOS simulator or hosted device lab. Desktop engine results are separate below. |
| 4 | Simultaneous communication and playback | PARTIAL | Both browsers received simulated microphone and camera tracks. During playback the test sent an animated GIF, meme, message reply, heart and floating reaction. Call timestamps and audio RTP RTT were measured. Physical call quality, mouth-to-ear latency and movie audio mixing need tests. |
| 5 | Shared controls, recovery, viewing modes | PARTIAL | Guest play and seek, host pause, host-only restriction, reconnection, independent volume, ducking, captions, fullscreen, camera drag and theater checks passed in Chromium. Native Safari and touch resizing need device tests. |
| 6 | ICE, relay and adverse networks | PARTIAL | Verified direct Chromium, forced local TURN and interruption recovery. Direct desktop WebKit pairing failed. Multi-network STUN traversal, packet loss, public relay and mobile handoff are pending. |
| 7 | UI and accessibility | PARTIAL | Five viewport widths, keyboard-accessible native controls, labels, focus styles, reduced motion and browser workflows checked. No comprehensive assistive technology, every-control or physical one-handed audit. |
| 8 | Battery and resources | PARTIAL | Camera adaptation, range cache, backpressure and idle work reduction implemented. JS heap and CPU sampled. No battery, GPU memory, thermal or long-run native memory measurements. |
| 9 | Security review | PARTIAL | Local admission, signaling, input validation, dependency and secret checks passed. Public TLS, proxy limits, TURN quotas and abuse resistance await deployment. |
| 10 | Fixes and regression | PARTIAL | Eight local tests and relay regression passed after fixes. Performance and network failures remain. |
| 11 | Publish main and deploy | PARTIAL | GitHub main and CI verified. Render blueprint supplied. No connected hosting service, deploy hook or running public signaling verified. |
| 12 | Live production test | UNTESTED | No live origin. Use LIVE_ORIGIN with the browser suite after deployment. |
| 13 | Repository and profile | PARTIAL | Public source, MIT, workflows, templates, screenshots, logo, profile README and release documentation. Settings APIs denied topics and description changes. Profile pinning unavailable. |
| 14 | Acceptance matrix | VERIFIED | This file maps each requested area to evidence and gaps. |

## Browser matrix

| Host → guest | Direct, local ICE without STUN/TURN | With local coturn available |
| --- | --- | --- |
| Chromium → Chromium | VERIFIED | VERIFIED, forced relay in separate test |
| Chromium → WebKit | FAILED | VERIFIED |
| WebKit → Chromium | FAILED | VERIFIED |
| WebKit → WebKit | FAILED | VERIFIED |

Desktop Linux engines only. The mixed-engine test intercepts the share sheet and verifies play, pause, forward seek and landscape theater. It does not force a relay or verify mixed-engine calls. One direct WebKit host failed before pairing. All four actual Android/iPhone pairings remain UNTESTED.


## Cloudflare migration checkpoint (2026-12-25)

- The existing Cloudflare Worker at [MoonTogether](https://moontogether.akshaynagar.workers.dev/) was verified to publish the landing page from GitHub main. Before this migration, production room creation remained stuck on “Reconnecting to room…” because there was no signaling Worker.
- This review change ports the existing signaling protocol to a SQLite-backed Durable Object, adds the hashed room route and security headers, and retains the Node server for local testing. Local workerd and Node signaling regressions passed. Full browser and production testing, remote mobile pairings, relay-only connectivity and long-form viewing remain pending.
- No paid provider, relay, purchased domain, or infrastructure upgrade has been enabled by this change. Free-plan limits and connections over restrictive networks still apply.
