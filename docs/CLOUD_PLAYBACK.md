# Private cloud playback — review candidate

## Behavior
- Both phones read the same original user-authorized video bytes. A host chooses an original MP4, MOV or WebM and explicitly presses **Upload privately to cloud**; the guest does not need a local copy.
- MP4 whose complete `moov` box precedes `mdat` in the first 8 MiB can begin playback before upload completes, subject to the connection and browser's range behavior. Other files wait for completion. This is not a promise that an arbitrary codec/container works on Safari; H.264/AAC MP4 is the preferred compatibility target.
- Authenticated room WebSocket messages synchronize play/pause/seek independently of the optional direct WebRTC camera, screen share and chat path. Screen-share quality cannot be guaranteed lossless.
- The production Tigris path issues short-lived signed direct PUT/GET requests to the private bucket. No access key is delivered to the browser, no media bytes flow through the Worker to viewers, and the service worker adapts chunks to the browser's native range player.
- Server enforces host-only upload, per-room distinct read tokens, sequential verified chunk sizes, 4 GiB aggregate active reservations, conservative monthly upload/GET operation quota, and rejects over-limit requests. The current cloud cap is **4 GiB**, not the 10 GiB direct mode limit. Limit is global, not per person.
- Close or expire rooms to delete objects. A dedicated bucket lifecycle expiration after one day is a backstop. Failed deletion does not release budget, preventing oversubscription. Encryption at rest and HTTPS rely on the storage provider; this is not application-level E2EE.

## Zero-budget gate
Cloud upload is disabled by default. Configure only a dedicated private Standard-tier bucket, without payment details or metered upgrades. Verify provider's usage and access policies before enabling. Store credential values as runtime secrets only, never in Git or the browser. The Tigris adapter expects `TIGRIS_BUCKET`, `TIGRIS_ACCESS_KEY`, `TIGRIS_SECRET_KEY`, `CLOUD_UPLOAD_ENABLED=true` plus a strong `CLOUD_HOST_CODE_HASH` private-beta gate and a single explicitly allowed CSP/CORS origin. Do not enable for unbounded public use: signed URLs have short lifetimes but are bearer capabilities and provider limits still apply. A provider's free allowance is not a promise of unlimited users, permanent pricing or zero buffering.

## Evidence
- Local R2-compatible Worker test: authenticated chunk upload, early fast-start prefix/range, blocked unauthorized guest upload, invalid read access, host/guest control forwarding and deletion pass.
- Local synthetic 3,000,000,000 byte transfer: SHA-256 matched for the full read; cleanup passed. Local timings 68.5s upload and 11.7s read are test-machine figures, **not** mobile network estimates.
- GitHub local two-browser cloud playback with RTCPeerConnection disabled passed at prior review revision. Rerun after provider adapter changes.
- Real Tigris signed PUT/GET/CORS, actual Android Chrome to iPhone Safari, long movie playback and operational free-tier limits remain pending until verified live.
