# Extended verification

Run from the repository root with Node 24, FFmpeg including libx264, a built dist directory and Playwright browsers. Use a development machine with local sockets. Synthetic tests generate disposable fixtures. The network benchmarks are separate from the default CI gate.

| Command | Scope |
| --- | --- |
| npm run build && npm test | Build, range checks, signaling and two isolated Chromium contexts. Generates actual screenshots under docs. |
| node benchmarks/large.mjs 3 5 10 | Sequential browser File objects over 3, 5 and 10 decimal GB. Two real peers first exercise playback and then compare every byte of a separate full service-worker read. Allow substantial time and at least 18 GB of loopback traffic. |
| node --test benchmarks/relay.mjs | Requires coturn on PATH or TURNSERVER pointing to its executable. Local-only forced relay with random credentials. Never use the test relay configuration for deployment. |
| node benchmarks/browsers.mjs CC CW WC WW | Desktop Chromium and desktop WebKit in both roles, with touch-enabled phone viewports. Pass TURNSERVER to offer STUN and TURN. With no TURNSERVER local ICE has no STUN/TURN. The invitation share dialog is intercepted by the test. |
| OUTAGE=1 SOURCE=640x360:rate=30 LENGTH=98 node tests/watch.mjs | Delay movie block reads by 430–580 ms, then hold them for eight seconds and seek outside the available buffer. WebRTC, native playback and calls remain live. This is an application-layer impairment, not packet shaping. |
| SOURCE=1280x720:rate=60 LENGTH=32 SAMPLES=12 node tests/watch.mjs | Profile both browsers with synthetic cameras and microphones. Change SOURCE to 1920x1080:rate=60, 2560x1440:rate=40 or 2560x1440:rate=60. Run one at a time. |

The large-file generator uses FFmpeg's single-track, 25 fps, all-keyframe layout. It repeats real moving H.264 video with a rebuilt MP4 sample table, durations, offsets and extended media-data length. It uses the browser File API to reference a small physical source multiple times, with no zero-filled gaps. The benchmark requires the host to decode the exact expected duration. The guest then plays for 30 samples before an independent byte comparison. Only the verifier receives the expected segment and header, after playback. No sample loop represents a complete feature-length viewing session. The small physical source does not simulate storage hardware reading unique gigabytes.

The Playwright probes measure currentTime, frame counters, waiting and playing events, coarse JS heap, frame processing time, call capture-to-callback time where available, RTP round trip, jitter buffer delay and aggregate browser CPU time. They cannot measure panel presentation, acoustic mouth-to-ear delay, GPU memory or battery drain. Use separate physical devices to evaluate those.

## Live smoke test

Set LIVE_ORIGIN to your deployed HTTPS origin, with no trailing slash, and run node tests/watch.mjs. This skips the local server, checks GET /health for 204, and opens two real browser contexts against that installation. Use only an instance you are authorized to test. The test creates a temporary room and uses synthetic video, camera and microphone inputs. Run npm test separately with LIVE_ORIGIN unset for local regression.
