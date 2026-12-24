# Contributing

Use Node 24, npm and FFmpeg with libx264. Run npm ci, npx playwright install --with-deps chromium --only-shell, npm run build, npm test and npm audit. Browser tests need local sockets, working WebRTC networking and permission to launch Chromium. They generate synthetic media in temporary directories and refresh screenshots in docs.

Keep changes focused. Document privacy impact, fallback behavior and measured results. Distinguish synthetic, simulated and real-device runs. Do not submit media files, credentials or personal data. Check the diff including screenshots before committing.
