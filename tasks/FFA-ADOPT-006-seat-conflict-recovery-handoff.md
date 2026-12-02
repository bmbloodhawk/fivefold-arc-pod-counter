# FFA-ADOPT-006 — local seat-conflict recovery candidate

Ready for independent lead review, December 2, 2026. This is a bounded core fix; Community and Subscriptions remain independent streams.

## Checkpoint

- Branch: `codex/adoption-seat-claim-20261202`.
- Worktree: `C:/Users/nibay/.codex/worktrees/fivefold-arc-adoption-seat-claim-20261202`.
- Base: exact public restart `d833d0a507db9926343626065879ce7fbd219a30`.
- Diagnosis and original characterization remain in `.local/FFA-ADOPT-005/`.
- No old branch imports, shared tracker edits, push, deployment, hosted writes, credential/account/service changes, or cleanup.

## Behavior and changed files

- `client/app.js`: known occupied-seat precheck and exact `403 SEAT_RESERVED` response now enter a conflict-only recovery path. It refreshes only unclaimed choices, clears selection, explains the collision, retains the existing form/deck state, and requires explicit confirmation using those details. It handles another collision, full Table, started game, and failed refresh on the visible seat screen. Manual Refresh seats only reads. It never calls the ordinary auto-reclaim/deck-loading refresh during conflict recovery.
- `client/index.html`: a visible-on-conflict status region, associated with the existing native selector, and a manual refresh button inside the seat step. Focus moves to the selector or blocker text. Modern Web Guidance informed the accessible status/focus behavior and explicit confirmation.
- `client/realtime.js`: the extra production file is necessary to add an opt-in `newSeatOnly` claim option. An explicitly confirmed replacement ignores an obsolete locally stored token for a now-free seat and sends the retained setup as a fresh claim. Ordinary and strict saved-seat reclaim retain their existing behavior.
- `client/join-seat-conflict.test.mjs`: 23 new behavioral cases execute actual client join handlers with independent form contexts and real isolated HTTP servers/MemoryPlaytestLedger. Account and DOM rendering are test fixtures, not native-browser acceptance.
- `client/realtime-race.test.mjs`: two transport regressions cover explicit fresh replacement versus ordinary stored-token behavior and storing the returned fresh credential.
- `client/join-format-flow.test.mjs`, `client/active-table-recovery.test.mjs`: focused fixture updates for the extracted join handler and navigation revision; existing behavior/assertions retained.

No server API/state, reservation/TTL, capacity, game rules, scoring, ownership checks, dependencies, or CSS were changed. Optional input fields and their commander-color datasets are kept in place rather than reconstructed. A blank name is resolved from the finally confirmed seat.

## Safety and verification

Only known seat conflicts or the exact game-start rejection enter recovery. An unconfirmed POST/network or server acknowledgement is shown as uncertain; it does not refresh into a supposedly free claim or automatically replay. Within that join intent, repeat submission is blocked. This does not establish transaction reconciliation or durable idempotency for an unknown response.

Navigation invalidates obsolete unsent/read-only work without locking a new Table join. Sent claims retain protection until they resolve; known seat/game rejection releases the read-only recovery intent for navigation. Responses from an older code/navigation cannot overwrite current choices. The adapter's inherited routing/adoption after a known successful POST is unchanged; this candidate does not claim a broader late-success navigation correction.

- Initial 16-case baseline: 3 passed, 13 failed before implementation.
- Obsolete free-seat credential regressions: 1 passed, 2 failed before the explicit fresh-claim option.
- Navigation supersession: 3 failed before the internal-review correction; they now pass while the old read/token/refresh is still held.
- `node --test client/*.test.mjs` — **1,035 passed**, zero failures/cancellations/skips.
- `node --test server/test/claimed-seat-order.test.js server/test/open-table-seats.test.js server/test/next-game-setup.test.js` — **20 passed**, zero failures/cancellations/skips.
- `node --check client/app.js`, `node --check client/realtime.js`, `git diff --check` passed.
- Two local-copy mutations caught: removing the explicit-choice placeholder caused four semantic failures among seven selected cases; ignoring the exact late `SEAT_RESERVED` branch caused one. Repository source remained byte-identical during the mutations.
- Internal read-only review found an obsolete-read navigation lock; it was corrected and the reviewer verified the correction with no remaining actionable findings. The lead owns independent final review/integration.

Logs and mutation runner/copies: `.local/FFA-ADOPT-006/` (`baseline-red.log`, `stale-credential-red.log`, `navigation-red.log`, `client-suite.log`, `server-focused.log`, `mutation-*.log`). All HTTP fixtures finish and close their own local servers.

## Limits and next step

The previous CUA denial was respected: no UI workaround or existing-tab access was attempted. No visual, physical-device, hosted, real signed-in deck, or live multiplayer acceptance is claimed. Native DOM rendering and accessibility announcements still need safe UI review. Reload before a successful claim does not gain durable draft persistence. Release asset/cache pins were left to the release owner; nothing is published.

Lead: independently review the local commit, then choose integration/acceptance. The shared `client/app.js` and `client/index.html` hunks must be integrated serially with any Community/Subscription work. The default-false transport option must remain limited to intentional replacement claims. Do not import the canceled recovery/scoring or deferred lobby-copy work.
