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
- `client/join-seat-conflict.test.mjs`: 32 new behavioral cases execute actual client join handlers with independent form contexts and real isolated HTTP servers/MemoryPlaytestLedger. Account and DOM rendering are test fixtures, not native-browser acceptance.
- `client/realtime-race.test.mjs`: two transport regressions cover explicit fresh replacement versus ordinary stored-token behavior and storing the returned fresh credential.
- `client/join-format-flow.test.mjs`, `client/active-table-recovery.test.mjs`: focused fixture updates for the extracted join handler and navigation revision; existing behavior/assertions retained.

No server API/state, reservation/TTL, capacity, game rules, scoring, ownership checks, dependencies, or CSS were changed. Optional input fields and their commander-color datasets are kept in place rather than reconstructed. A blank name is resolved from the finally confirmed seat.

## Safety and verification

Only known seat conflicts or the exact game-start rejection enter recovery. An unconfirmed POST/network or server acknowledgement is shown as uncertain; it does not refresh into a supposedly free claim or automatically replay. A page-session map records sent attempts by Table code before POST and retains unknown or ignored outcomes across navigation and other Table lookups. Both lookup and claim for that code remain blocked. This does not establish transaction reconciliation or durable idempotency across a page reload.

Navigation detaches the visible attempt so an unrelated Table can be joined; the per-Table map retains protection for a sent uncertain claim. Confirmed responses and definitive rejections clear only their own map entry, before visible-flow guards. Responses from an older code/navigation cannot overwrite current choices. The adapter's inherited routing/adoption after a known successful POST is unchanged; this candidate does not claim a broader late-success navigation correction.

- Initial 16-case baseline: 3 passed, 13 failed before implementation.
- Obsolete free-seat credential regressions: 1 passed, 2 failed before the explicit fresh-claim option.
- Navigation supersession: 3 failed before the internal-review correction; they now pass while the old read/token/refresh is still held.
- Final `node --test client/*.test.mjs` — **1,044 passed**, zero failures/cancellations/skips.
- `node --test server/test/claimed-seat-order.test.js server/test/open-table-seats.test.js server/test/next-game-setup.test.js` — **20 passed**, zero failures/cancellations/skips at the original candidate checkpoint. The P2 correction changes no server or transport source.
- `node --check client/app.js`, `node --check client/realtime.js`, `git diff --check` passed.
- Two local-copy mutations caught: removing the explicit-choice placeholder caused four semantic failures among seven selected cases; ignoring the exact late `SEAT_RESERVED` branch caused one. Repository source remained byte-identical during the mutations.
- Internal read-only review found an obsolete-read navigation lock; it was corrected. Lead independent review subsequently found the P2 uncertainty-loss cases below; this follow-up is ready for independent recheck. The lead owns final acceptance/integration.

Logs and mutation runner/copies: `.local/FFA-ADOPT-006/` (`baseline-red.log`, `stale-credential-red.log`, `navigation-red.log`, `client-suite.log`, `server-focused.log`, `mutation-*.log`). All HTTP fixtures finish and close their own local servers.

## P2 independent-review correction

The original frozen checkpoint `fb69a1d4974f8170fc14f567f40ae19f2adf6c2e` lost uncertainty after navigation before a failed response or after visiting another Table. The supplied independent artifacts were read and reproduced unchanged: both tests failed with three claimed seats instead of two. Those artifacts were not modified.

The six added regressions cover both reported cases, joining another Table while a lost/ignored response remains pending, definitive rejection after navigation, and presentation failure after a confirmed response. Four navigation cases were confirmed RED on `fb69a1d` before the correction. All six pass in the final full client run.

The correction is limited to `client/app.js`, the join test/fixture files, and this handoff. Unknown sent state is tracked separately from the current view, keyed by code for this page session. Lookup is blocked before auto-reclaim/deck loading, and submission is guarded before POST. Outcomes update the original code's entry even if the view is obsolete; identity-checked removal prevents an old outcome clearing another attempt. Ignored/missing responses retain uncertainty. A confirmed result clears uncertainty before any presentation work.

Exact focused command: `node --test client/join-seat-conflict.test.mjs client/join-format-flow.test.mjs client/realtime-race.test.mjs` — 49 passed at the first correction checkpoint, before the final two outcome-cleanup tests were added. The 1,041-test client checkpoint included all six review-correction cases.

Review evidence is under `.local/FFA-ADOPT-006/review-p2/`: `independent-red.log`, `repository-red.log`, `focused-green.log`, and final `client-suite.log`. No broad server suite, UI tool use, or live action was added for this correction.

Internal read-only review of the follow-up found no actionable core findings. Independent lead acceptance remains pending. VM harnesses extracting only the join functions must provide the new page-session `uncertainJoinTables` map, as the application's actual declaration is outside that extracted region; the supplied independent artifacts remain untouched.

## P2 delayed-lookup follow-up

Parent checkpoint: `e853ccc2d2d99406f9eef7cfe068284d2c93163e`. Lead recheck passed the preceding navigation cases but found a lookup already in flight before the claim could still apply its stale result after uncertainty began. The independent `Temp/ffa-adopt-006-recheck-jvYAvO/delayed-find.test.mjs` probe was read and reproduced unchanged: one failure, with P2 re-enabled and the selected deck cleared. The reviewer source copies were preserved.

The follow-up adds only two guards to `client/app.js`: after lookup returns and the code still matches, and inside the matching-code catch before failure rendering. Both return without changing views when that Table has an uncertain sent claim. They prevent stale seat/deck application, saved-seat auto-reclaim, and unrelated lookup errors from replacing pending guidance. Entry-time explicit lookup behavior, Map identity cleanup, and known-success routing are unchanged. No other production file changed.

Three regressions were added first and all failed on `e853ccc2`: delayed lookup success, delayed success with a saved credential that would otherwise trigger auto-reclaim, and delayed lookup failure. They verify the entire draft, seat choices, guidance, deck load count, and one committed guest claim. They use the existing real local HTTP/MemoryPlaytestLedger harness, with Node `v24.19.0`.

- RED: `node --test --test-name-pattern='a delayed Find' client/join-seat-conflict.test.mjs` — 3 failed before the production correction.
- GREEN: `node --test client/join-seat-conflict.test.mjs client/join-format-flow.test.mjs client/realtime-race.test.mjs` — 54 passed, zero failures/cancellations/skips.
- Final client command above — 1,044 passed, zero failures/cancellations/skips.
- `node --check client/app.js` and `git diff --check` passed. The previously verified 20 server checks were not repeated for this two-line client-only correction.
- Read-only internal review found no actionable findings; lead independent recheck remains the next step.

Evidence: `.local/FFA-ADOPT-006/delayed-find/independent-red.log`, `repository-red-final.log`, `focused-green.log`, `client-suite.log`. Follow-up changed files: `client/app.js`, `client/join-seat-conflict.test.mjs`, and this handoff. No browser, visual, hosted, physical-device or live action was performed.

## Limits and next step

The previous CUA denial was respected: no UI workaround or existing-tab access was attempted. No visual, physical-device, hosted, real signed-in deck, or live multiplayer acceptance is claimed. Native DOM rendering and accessibility announcements still need safe UI review. Reload before a successful claim does not gain durable draft persistence. Release asset/cache pins were left to the release owner; nothing is published.

Lead: independently review the local commit, then choose integration/acceptance. The shared `client/app.js` and `client/index.html` hunks must be integrated serially with any Community/Subscription work. The default-false transport option must remain limited to intentional replacement claims. Do not import the canceled recovery/scoring or deferred lobby-copy work.
