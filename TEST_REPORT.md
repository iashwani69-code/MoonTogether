# Verification for 0.1.0 pre-release

## Local runs

Node 24, Linux cloud machine with two CPU cores, FFmpeg synthetic fast-start H.264 testsrc2 video, no movie audio, Playwright Chromium headless shell. Two browser contexts on one machine, direct ICE, synthetic camera and microphone. Desktop and 390 × 844 / 844 × 390 viewports. These are desktop browser runs. There were no physical phones, Android emulators, WebKit runs or iOS simulators.

Final npm run build passed. Final npm test passed 8/8. Six range tests, one WebSocket security suite and one two-browser journey. The latter verified guest playback, remote video and unmuted audio tracks, chat, a 1-pixel GIF, floating reaction, theater mode, host pause, host-only restriction, guest skip, landscape width, simulated WebSocket disconnect and position recovery. The final default run reached guest readyState 3 in 608 ms. This excludes subsequent prebuffer wait.

## Performance observations

The following separate runs were taken during tuning. They used different lengths, separate load conditions and successive builds. They are diagnostic samples, not a benchmark of physical devices. The two players were read concurrently at roughly one-second intervals. Drift is the absolute difference in their sampled media times. Dropped frames are cumulative browser counters at the last sample, including startup. Playable means readyState ≥ 3 after the guest form submission.

| Source | Samples | Playable ms | Median / max difference ms | Drops host / guest |
| --- | ---: | ---: | ---: | ---: |
| 360p30 | 60 | 563 | 14.4 / 58.8 | 68 / 78 |
| 720p60 | 12 | 808 | 2.3 / 29.3 | 104 / 135 |
| 1080p60 | 10 | 3096 | 34.5 / 138.6 | 366 / 384 |
| 1440p40 | 8 | 1364 | 24.5 / 55.9 | 134 / 148 |

The minute-long run used a 90-second file with calls enabled. Host and guest recorded respectively two and one waiting events after playback began, with approximately 96 and 9 ms total waiting-to-playing time. These events can include synchronization seeks. At the final sample Chromium reported coarse JS heaps of 10.0 and 15.2 MB. These exclude native memory and do not establish peak usage. The 1080p run overlapped other tests. An earlier 720p pause and 1440p timeout motivated changes to recovery, seek frequency, camera adaptation and startup gating. Reruns completed with the drops shown above. Smooth high-resolution playback remains unproven.

For the longer run set SOURCE=640x360:rate=30 LENGTH=90 SAMPLES=60 before node tests/watch.mjs. For a sparse test set SPARSE to the desired byte count instead. Sparse runs at 500 MB, 1 GB, 3 GB, 5 GB and 10 GB all reached guest playable state and retrieved the exact 12-byte end marker via a 206 range response. These were short clips extended with sparse padding. No full multi-gigabyte transfer or feature-length playback was verified.

## Security and gaps

npm audit reported zero known dependency advisories. Gitleaks 8.24.3 found no secrets in the local source or commit history. Signaling tests covered CSP, wrong origins, unknown rooms, wrong PINs, lock, duplicate roles, third participants, stale offers, isolation, slot recovery and cleanup. Code review checked text rendering, byte limits, room credentials and object URL cleanup. This is not an independent penetration test.

No hosted TLS/WSS, TURN-only routing, systematic bandwidth impairment, memory pressure, permission denials, full codec matrix, native fullscreen, multi-hour calls or iOS autoplay was verified. No reliable end-to-end call latency, throughput benchmark, total memory or input latency measurement is available. CI and deployment have not run remotely.
