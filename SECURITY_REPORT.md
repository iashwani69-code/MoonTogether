# Security review · local release candidate

The local build passed the checks below. These checks cover the source tree and local signaling server. There has been no public deployment audit or independent penetration test.

| Area | Evidence and changes |
| --- | --- |
| Admission and isolation | tests/signaling.mjs asserts missing rooms, duplicate roles, PIN failures and lockout, room locks, third participants, stale signaling, role restrictions, resume keys, room shutdown and isolation. The host's 256-bit credential is distinct from the guest invitation. The guest fragment is cleared upon connection. |
| Guest departure | The server reserves a disconnected guest for about 90 seconds. A deliberate departure or expired reservation locks the room. The client stops the call, clears track references and rejects pending device requests from the previous session. Regression tests verify the lock and capture release. |
| Signaling limits | 64 KiB individual WebSocket messages, 1 MiB and 600 messages per connection per minute, 10 restarts per minute, one offer/answer per negotiation role, 120 upgrades per socket source address per minute, 2,000 connections and 1,000 rooms. ICE fields are type-checked and allowlisted. Tests verify the byte budget and removal of extra ICE fields. |
| Transport | Origin checks, CSP and response headers were inspected locally. Browser WebRTC uses DTLS/SRTP and encrypted data channels. A temporary, local-only authenticated coturn instance passed forced relay tests. TURN credentials are reused across retries and expire with the room. |
| Media | File size and signature checks precede sharing. Blocks use SHA-256 verification, bounded queues and an evicting RAM cache. The service worker answers only the requesting client and does not persist media. Large-file benchmarks separately compare the response to the source. No server-side media endpoint is provided. |
| Chat | Text rendering uses DOM text nodes. Before decoding, both sides check image headers, type, bytes and dimensions. Up to eight images and 80 visible messages are retained. Image reads are lazy, reactions are capped and the receiver limits chat events. |
| Supply chain | npm audit found zero reported vulnerabilities in the lockfile. Gitleaks 8.24.3 reported no findings in local Git history or the working directory. Dependabot and CI are configured. Remote checks are pending. |

## Remaining risks

- Anyone with an invitation and valid PIN can claim the available guest slot. Use a separate PIN and verify identity. The two participants can save the original bytes. There is no DRM or independent identity verification.
- The signaling service is trusted. The service sees credentials during join and peer addresses during negotiation. Direct peers learn network addresses. Secure hosting must use HTTPS/WSS and an exact ORIGIN, with no body logging.
- Shared proxies can concentrate rate limits. Edge limits, TURN destination restrictions, allocation quotas, secret rotation, logging policy, TLS headers and limits under load need live validation. Anonymous room creation can incur relay costs. Do not offer an unrestricted public TURN service.
- Browser decoder behavior, including animated-image resource consumption and file parser vulnerabilities, remains outside application-level checks. Keep browsers current. Do not accept untrusted files.
- There is no guarantee of erasure from browser or OS caches. Tests do not prove the absence of all memory leaks or vulnerabilities. See SECURITY.md for disclosure guidance.
