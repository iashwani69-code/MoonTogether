# Release candidate test report

**Decision: hold production release.** [Acceptance matrix](ACCEPTANCE.md) · [Security review](SECURITY_REPORT.md) · [Reproduction](benchmarks/README.md)

## What ran

Linux cloud machine, two CPU cores of quota, no GPU device, Node 24, FFmpeg testsrc2 H.264 and Playwright Chromium. Two isolated browser contexts represented host and guest. Camera and microphone were simulated. Synthetic files had no movie soundtrack. The tests do not establish decoded movie-audio quality or acoustic echo handling. No Android emulator, iOS simulator or physical phone was available.

The default local suite passed 8/8 after room hardening. Six range tests, a signaling suite and an interactive two-browser test passed. [GitHub Actions](https://github.com/iashwani69-code/MoonTogether/actions/runs/51661089221) also passed its test job. Hosting was skipped. No live deployment was tested.

The interactive test verifies peer connectivity, guest play and seek, host pause and restriction, reconnection and position recovery, camera movement, remote video and unmuted audio tracks, independent volumes, audio ducking, switching simulated cameras, theater, Chromium fullscreen, WebVTT loading, chat, animated GIF, PNG meme, reply, reaction, mobile landscape width and capture release on guest departure. CSS checks at 320 × 680, 390 × 844, 844 × 390, 1024 × 768 and 1440 × 900 found no horizontal overflow. Assistive technologies were not tested.

## Non-sparse MP4 integrity

The host used real browser File objects containing complete encoded media, constructed from a repeated 1280 × 720, 25 fps moving H.264 segment. The backing storage was shared across repeated segments. No padding or uninitialized holes were used. The host decoded the expected duration. The guest played 30 samples and then read the full file through the service worker and WebRTC, comparing every byte to the expected MP4 header and frame data. Each comparison reached EOF with the exact length. The source and guest did not share a media cache.

| Bytes verified | Duration (s) | Guest playback reached (s) | Native buffer range (s) | Dropped frames | Approx. transfer Mbps | JS heap sample MB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 3,000,276,604 | 2,473 | 31.36 | 2.16–16.26 | 13 | 53 | 60.3 |
| 5,000,864,841 | 4,122 | 31.33 | 2.21–16.20 | 30 | 75 | 60.3 |
| 10,001,728,827 | 8,244 | 31.39 | 2.20–2.26 | 22 | 93 | 64.0 |

Throughput is the running mean at the last 100 MB checkpoint, over local ICE. Other tests overlapped portions of the runs. The player also prefetches in RAM outside the native buffer. JS heap stayed within the sampled ranges but excludes native caches, decoder and GPU allocations. These results verify full transfers, not full-duration playback or storage reading billions of unique bytes. A separate 90-second source ran for 60 samples with calls enabled. Median sampled difference was 14.4 ms, maximum 58.8 ms. Host/guest wait totals were 96/9 ms and drops 68/78.

## Network and engine tests

- Direct Chromium passed. Local coturn forced both candidate types to relay. TCP passed in the first run and UDP passed in the final relay regression. One UDP run reached guest readyState 3 in 3,135 ms including navigation, with 2,046,158 incoming bytes on the guest pair. A subsequent UDP regression reached the same state in 740 ms. This does not verify public TURN or remote NAT traversal.
- Playwright desktop WebKit 27.2 and Chromium used touch-enabled viewports. Mixed pairs timed out without STUN/TURN. One direct WebKit host also failed to load the source. With local coturn available, Chromium → WebKit, WebKit → Chromium and WebKit → WebKit all passed playback, pause, skip and theater checks. These runs do not prove relay selection or Safari compatibility.
- A controlled 430–580 ms delay per 256 KiB movie read imposed roughly 4 Mbps. An eight-second hold and seek outside the cached range paused both players. Playback passed the target by one second on both after 24.535 seconds including refill. The WebSocket interruption test rejoined and recovered position. Neither simulation models real packet loss or mobile network changes.

## Isolated playback profiles

Each 32-second synthetic source ran with two simulated video calls and microphones, direct WebRTC, 12 approximately one-second samples and no concurrent large transfer. Ready is guest readyState ≥ 3 from form submission, before the adaptive buffer threshold. H/G means host/guest. Drift compares concurrently read media times. Waiting-to-playing totals can include synchronization seeks. CPU is aggregate browser process time divided by elapsed time.

| Source | Ready ms | CPU cores | Dropped H/G | Waiting ms H/G | Median / max drift ms | Peak sampled JS heap MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 720p60 | 453 | 1.21 | 32 / 40 | 18 / 46 | 39.9 / 41.9 | 37.3 |
| 1080p60 | 747 | 1.56 | 33 / 51 | 30 / 32 | 22.7 / 24.3 | 68.0 |
| 1440p40 | 972 | 1.72 | 28 / 45 | 0 / 0 | 2.0 / 5.9 | 91.7 |
| 1440p60 | 1,091 | 1.97 | 228 / 260 | 1,912 / 3,599 | 39.3 / 138.9 | 91.7 |

| Source | Frame processing ms H/G | Call video delay ms H/G | Audio RTP RTT ms H/G | Audio jitter buffer ms H/G |
| --- | ---: | ---: | ---: | ---: |
| 720p60 | 16.7 / 16.6 | 27.3 / 27.2 | 1.3 / 4.2 | 78.5 / 86.1 |
| 1080p60 | 33.3 / 33.8 | 57.4 / 38.8 | 4.9 / 1.0 | 81.6 / 80.5 |
| 1440p40 | 49.9 / 50.0 | 61.9 / 36.3 | 1.0 / 13.9 | 97.3 / 122.8 |
| 1440p60 | 46.9 / 42.1 | 105.9 / 186.7 | 66.0 / 75.5 | 207.0 / 307.1 |

Processing and estimated call video delay are median requestVideoFrameCallback values. Capture-to-callback delay includes scheduling and decode. Audio metrics are browser RTP measurements, not one-way acoustic delay. JS heap is a coarse maximum across sampled contexts. The machine's two cores ran both decoders, both call encoders and all browser processes.

**Camera tuning experiment.** We compared reactive camera adaptation with starting capture at a lower resolution on machines reporting at most four logical processors. Early adaptation increased observed H/G drops to 53/69 at 720p60 and 164/190 at 1080p60. We kept reactive adaptation for these sizes. At 1440p40 early adaptation reduced drops from 72/91 to 28/45. At 1440p60 it reduced drops from 297/330 to 228/260 and peak drift from 335.4 to 138.9 ms, but increased guest waiting from 2,386 to 3,599 ms and audio buffering. The tables use the run corresponding to the selected policy for each size. Each variant ran once per resolution, so system variance could account for some differences. No movie conversion was performed. On this machine 1440p60 is unsuitable for smooth simultaneous playback and calls.
