# Compatibility and limits

| Environment | Host and guest status |
| --- | --- |
| Desktop Linux, Playwright Chromium | Two isolated browser contexts connected locally, including a narrow guest viewport. See TEST_REPORT.md. |
| Desktop Linux, Playwright WebKit | Playback and controls passed with local coturn available. Direct tests failed. This is not Safari. |
| Android Chrome, iOS/iPadOS Safari | Targeted with responsive UI, inline media, touch controls and service worker streaming. No physical-device, emulator or simulator verification. |
| Desktop Safari, Firefox, Edge, Windows, macOS | Untested. Requires WebRTC, Web Crypto, native file decoding and stream-capable service workers on the guest. |
| MP4 | Synthetic fast-start H.264 video verified in Chromium. AAC recommended for compatibility. |
| MOV, MKV, WebM | Recognized for native decoding only. Container support does not imply codec or audio support. WebM worker playback separately smoke-tested. |

- Screen sharing uses native desktop display capture where available, with optional browser-provided tab/system audio. Mobile browsers may receive a share but frequently do not expose capture. It replaces the local camera/mic during the share, and never automatically resumes capture on reconnection. Live screen share uses bandwidth-adaptive compressed WebRTC; resolution, frame rate, quality, audio capture and cross-network reachability are not guaranteed.
- No automatic conversion or lossless remux. An incompatible file may need manual conversion with the rights holder's permission. Browser metadata checks cannot establish every codec, track or hardware decoder capability. No movie quality selector or interpolation.
- One movie per room. Inputs above 10 GiB are rejected. The browser can still evict data, suspend the tab or struggle with very high bitrates. Bandwidth should comfortably exceed movie bitrate plus calls. Startup estimates use averages. Seeking and reconnecting can cause duplicate transfers. The guest prefetch cache is capped even if a longer buffer is requested.
- Native fullscreen may hide custom controls, overlays and chat, especially on iOS. Exit fullscreen for shared controls. Browser-native player actions may be overridden by the shared state. Autoplay may require an extra tap. Native volume control, PiP, device switching, resize gestures and PWA installation vary across browsers.
- No built-in GIF search, sticker library, recorded voice notes or shared subtitle upload. Send local GIFs, images and stickers up to 300 KB. Messages are temporary, with up to 80 displayed. Audio ducking follows active call audio rather than speech detection.
- The dashboard measures rendered FPS and average file bitrate. Encoded source FPS, isolated video bitrate and one-way call latency are unavailable. Drift is estimated at the guest. TURN requires separate credentials. Calls and transfer contend for the same network.
- This pre-release has not been validated for production, hostile clients, long movies, low-memory devices, relay-only networks, severe packet loss or traffic spikes.

On devices reporting four or fewer logical processors, the call camera starts with a 320 × 180 target at 12 fps for movies at least 1440 pixels tall. Other cases request HD capture and adapt on measured overload. Camera capture settings appear in the dashboard. The movie file is never resized or transcoded. Turning off camera video can free CPU for decoding.
