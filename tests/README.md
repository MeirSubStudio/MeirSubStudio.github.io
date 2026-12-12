# SubStudio checks

Run `node tests/smoke.mjs`, `node tests/ranked-ass.mjs`, `node tests/romaji-layout.mjs` and `node tests/fullscreen-continuity.mjs` with Node.js 22 or newer. They do not make live requests.

For the browser checks, install `playwright-core@1.66.0` and use a locally installed Chromium or Chrome. Run `CHROME=/path/to/chrome node tests/browser.mjs` under a graphical desktop or `xvfb-run -a -s '-screen 0 1440x950x24' node tests/browser.mjs` on Linux. Screenshots land in `test-screenshots/` unless `PROOF` is set. The test starts its own local HTTP server and blocks or mocks every nonlocal request. API keys and translation responses in the test are dummy data. The short video is synthetic color bars.

The browser test checks caption selection in actual native fullscreen and the in-page fallback, transparent regions, touch, editor controls, offline app startup, saved access-key status, masked multi-credential management, credential rotation only on an explicit credential rejection (never on shared 429/quota), malformed-reply splitting into smaller groups on the same model, exhaustion with no false 100% and resume, approved model fallback and resume through mocked routes, including carried terminology and role-specific grammatical gender evidence. No media file or subtitle track from a user project is included.
