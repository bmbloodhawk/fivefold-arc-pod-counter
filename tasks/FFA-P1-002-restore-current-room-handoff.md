# FFA-P1-002: preserve the current Table during explicit recovery

Local implementation checkpoint, December 2, 2026. No known public incident is established by this reproduction.

- Branch: `codex/restore-current-room-20261202`.
- Worktree: `C:/Users/nibay/.codex/worktrees/fivefold-arc-restore-current-room-20261202`.
- Base: released `d833d0a507db9926343626065879ce7fbd219a30`.

## Change

`server/src/app.js`: after the existing saved-record/key validation, recheck the room map before hydration. If a Table appeared while the read was pending, validate the supplied recovery key against that Table's current authority. A mismatch returns `HOST_RECOVERY_DENIED` (403). A match returns its snapshot with `restored: false`, without hydration, a version bump, a restore event, or a recovery write. The guard contains no further asynchronous work.

The already-present fast path and normal absent-room restore remain unchanged. Scoring, UI, the automatic-recovery path, dependencies, and service configuration are untouched.

## Evidence

`server/test/explicit-room-recovery.test.js` adds nine deterministic tests. A gated read captures a detached stale record while another request recovers and completes a game, starts a new game, creates a foreign Table using the same code, or completes another explicit restore. Tests verify room identity, public/private state, version, game ID, counters, ownership, and ledger records. Ordinary absent/present and missing/wrong-key behavior are also covered.

- Baseline: 5 passed, 4 failed on the reproduced races.
- Fixed: all 9 passed.
- Loader mutation removing the guard: 4 failures, 5 passes.
- Loader mutation bypassing current authority: 1 failure, 8 passes.
- Focused suites: `node --test server/test/explicit-room-recovery.test.js server/test/server.test.js server/test/counter-recovery.test.js server/test/verified-rewards.test.js` — 136 passed, 0 failed/skipped.
- `node --check server/src/app.js` and `git diff --check` passed.
- Independent read-only review: no actionable findings; reviewer did not duplicate the root's test runs.

Local logs and mutation loaders are under `.local/FFA-P1-002/`. Mutations affect only the test process's loaded module; repository source is not rewritten. The test fixture settles the ordinary completion archive acknowledgement before capturing preservation assertions.

## Integration and limits

Cherry-pick this isolated local commit after lead verification. The only production hunk is the eight-line insertion in `restoreRoom()`; the separate Win-tally owner's files are untouched. If `restoreRoom()` changes during integration, preserve the authority check and the absence of an `await` between the room-map check and return/hydration.

Per lead direction, no broad suite was started; run the full combined repository suite on the frozen integration candidate. No browser, physical-device, live recovery, or durable terminal-proof claim is made. No push, merge, deployment, live-service/data change, external contact, or shared lead-index edit was performed.
