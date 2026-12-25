# Security

Report issues privately using GitHub private vulnerability reporting if enabled, or request a private channel from the maintainer without disclosing sensitive details. Never attach live invitations, PINs, addresses, chat logs or private media to issues.

Treat the invitation as a bearer secret. URL fragments stay out of normal HTTP requests but remain visible to browser history, extensions and anyone who receives the link. Use a separate PIN and verify your partner before sharing sensitive material. Anyone admitted can retain the original video. Direct connections can reveal IP addresses. STUN and TURN operators see network metadata.

Use HTTPS and WSS with a trusted signaling operator. WebRTC encrypts the connection. There is no independent fingerprint verification. A compromised signaling service can substitute peers. No permanent server movie or chat storage is implemented. Tab memory, clipboard, OS caches and screenshots are outside server control.

New invitations expire after six hours. A room lasts at most 24 hours. Slots are reserved for about 90 seconds after network loss. A page reload loses the resume key. A host leave closes the room. A guest departure or expired guest reservation locks the room and stops capture on the connected host. The host must unlock for a new guest. PIN attempts, signals, payloads, rooms and connections are limited. Deploy edge rate limiting as well, especially behind shared proxies. Disable request-body logging.

Display capture requires an explicit button click, a connected private room and the browser’s permission/source picker. It is allowed only on the same origin, never embedded frames. The app does not start capture automatically, mixes in no microphone audio and stops the capture on browser stop, explicit stop, leaving or a detected peer disconnect. No browser screen recordings are stored by the service. Participants can still retain received media and should share only intended content.

Before production, audit relay abuse and image decoding resource limits, validate the deployment's origin and transport settings, and repeat cross-platform privacy and disconnect tests.
